import type { DatabaseSync } from 'node:sqlite';
import * as chain from './chain.ts';
import { formatCcd, type Block, type ReceiptEvent } from './chain.ts';
import { db } from './db.ts';

// Receipts come from the contract's events. A sync copies each event into the SQLite cache, then writes one receipt for
// each final payout: a release, a refund, or a split. Each sync starts after the last block it stored, and inserts ignore
// repeats, so no receipt is stored twice.

/** A block as the contract holds it: the facts a receipt takes when the cache did not see the block created. */
type ContractBlock = Pick<Block, 'id' | 'payee' | 'briefHash' | 'deliveryHash' | 'ruling' | 'appeal'>;

type ReceiptDeps = {
  readEvents: (fromBlock: bigint, toBlock: bigint) => Promise<ReceiptEvent[]>;
  chainTip: () => Promise<bigint>;
  /**
   * The blocks as the contract holds them now. They give the facts of a block the cache did not see, as for a block created
   * before the cache started. A payee, hash or kept ruling never changes once set, so the current list is enough.
   */
  readBlocks: () => Promise<ContractBlock[]>;
};

let deps: ReceiptDeps = {
  readEvents: chain.readEvents,
  chainTip: chain.chainTip,
  readBlocks: async () => (await chain.readState()).blocks,
};

/** Replaces the chain reads. Tests use it to feed fixtures. */
export function useReceiptDeps(next: Partial<ReceiptDeps>): void {
  deps = { ...deps, ...next };
}

const CURSOR = 'events';
// A sync reads this many blocks per chunk and stores each chunk whole, so a failed read repeats at most one chunk.
const CHUNK_BLOCKS = 20n;
const CSV_COLUMNS = [
  'block_id',
  'payee',
  'amount_ccd',
  'status',
  'path',
  'decision_id',
  'appeal_decision_id',
  'delivery_hash',
  'brief_hash',
  'transaction_hash',
];

/** One row of the decision log: a recorded ruling, an appeal, a refused call, a refund, or a split. */
export type DecisionRow = {
  kind: 'DecisionRecorded' | 'AppealOpened' | 'Denied' | 'Refunded' | 'Split';
  block: number | null;
  /** First or Appeal, on a recorded ruling. */
  role: string | null;
  /** Accepted, Rejected, or Undetermined, on a recorded ruling. */
  outcome: string | null;
  /** The reason for a refused call, a refund, or a split. */
  reason: string | null;
  /** On an appeal, true when the payee filed it. */
  byPayee: boolean | null;
  decisionId: string | null;
  evidenceHash: string | null;
  txHash: string;
  blockTime: string;
};

/** A final payout: the event that closes a block, as a release, a refund, or a split. */
type Payout = {
  id: number;
  status: 'Released' | 'Refunded' | 'Split';
  path: string;
  amountMicroCcd: bigint;
  transactionHash: string;
};

/**
 * Stores the contract events up to the last finalized block, and one receipt per final payout. Returns the new receipts.
 * A new cache starts at the last finalized block: its first sync stores nothing and reads no older block, so a block that
 * was final before the cache started gets no receipt, unless its payout comes after the start. Then its facts come from the
 * contract block.
 * Blocks are read a chunk at a time. Each chunk's events, receipts, and cursor are stored in one transaction, so a failed
 * read keeps the chunks before it, and the next sync resumes at the chunk that failed.
 */
export async function syncReceipts(): Promise<number> {
  const database = db();
  const tip = await deps.chainTip();
  const cursor = readCursor(database);
  if (cursor === undefined) {
    writeCursor(database, tip);
    return 0;
  }
  let from = cursor + 1n;
  const blocks = new Map((await deps.readBlocks()).map((block) => [block.id, block]));
  let stored = 0;
  // No chunk goes above the tip, so every stored block is final.
  while (from <= tip) {
    const to = min(from + CHUNK_BLOCKS - 1n, tip);
    const events = (await deps.readEvents(from, to)).filter(
      (event) => event.blockHeight >= from && event.blockHeight <= to,
    );
    stored += inTransaction(database, () => storeChunk(database, events, to, blocks));
    from = to + 1n;
  }
  return stored;
}

/** Stores one chunk's events, then a receipt for each final payout in it, then the cursor at the chunk's last block. */
function storeChunk(
  database: DatabaseSync,
  events: ReceiptEvent[],
  cursor: bigint,
  blocks: Map<number, ContractBlock>,
): number {
  const insertEvent = database.prepare(
    'INSERT OR IGNORE INTO events (tx_hash, position, block_height, block_time, name, block_id, data) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const positions = new Map<string, number>();
  for (const event of events) {
    // Events of one transaction come together in a batch, so their positions count up from zero.
    const position = positions.get(event.transactionHash) ?? 0;
    positions.set(event.transactionHash, position + 1);
    const { blockHeight, blockTime, transactionHash, ...data } = event;
    const blockId = 'id' in event ? event.id : 'block' in event ? event.block : null;
    insertEvent.run(
      transactionHash,
      position,
      Number(blockHeight),
      blockTime.toISOString(),
      event.name,
      blockId,
      JSON.stringify(data, bigintAsText),
    );
  }
  // Receipts are written after the chunk's events are stored, so each one sees every stored event of its block.
  let stored = 0;
  for (const event of events) {
    const payout = payoutOf(event);
    if (payout !== null) stored += Number(insertReceipt(database, payout, blocks).changes);
  }
  writeCursor(database, cursor);
  return stored;
}

function payoutOf(event: ReceiptEvent): Payout | null {
  switch (event.name) {
    case 'Released':
      return {
        id: event.id,
        status: 'Released',
        path: event.path,
        amountMicroCcd: event.amountMicroCcd,
        transactionHash: event.transactionHash,
      };
    case 'Refunded':
      return {
        id: event.id,
        status: 'Refunded',
        path: event.reason,
        amountMicroCcd: event.amountMicroCcd,
        transactionHash: event.transactionHash,
      };
    case 'Split':
      return {
        id: event.id,
        status: 'Split',
        path: event.reason,
        amountMicroCcd: event.workerMicroCcd + event.ownerMicroCcd,
        transactionHash: event.transactionHash,
      };
    default:
      return null;
  }
}

/**
 * Writes the receipt for a final payout. A block has one final payout, so a repeat finds its row and changes nothing.
 * Only that conflict is skipped: any other constraint failure stops the sync, so no receipt is lost silently.
 */
function insertReceipt(database: DatabaseSync, payout: Payout, blocks: Map<number, ContractBlock>) {
  const block = blocks.get(payout.id);
  const facts = blockFacts(database, payout.id, block);
  return database
    .prepare(
      `INSERT INTO receipts (block_id, payee, amount_micro_ccd, status, path, decision_id, appeal_decision_id,
         delivery_hash, brief_hash, transaction_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(block_id) DO NOTHING`,
    )
    .run(
      payout.id,
      facts.payee,
      payout.amountMicroCcd.toString(),
      payout.status,
      payout.path,
      facts.decisionId,
      facts.appealDecisionId,
      facts.deliveryHash,
      block?.briefHash ?? null,
      payout.transactionHash,
    );
}

type BlockFacts = {
  payee: string | null;
  deliveryHash: string | null;
  /** The first ruling's decision id. Only a kept ruling counts, so an Undetermined one does not. */
  decisionId: string | null;
  /** The appeal ruling's decision id, under the same rule. */
  appealDecisionId: string | null;
};

/**
 * What a block's facts are. The stored events come first. A fact they do not hold comes from the contract block, as for a
 * block created before the cache started.
 */
function blockFacts(database: DatabaseSync, id: number, block: ContractBlock | undefined): BlockFacts {
  const events = database
    .prepare('SELECT data FROM events WHERE block_id = ? ORDER BY block_height, position')
    .all(id)
    .map((row) => JSON.parse(String(row.data)) as Record<string, unknown>);
  const keptRuling = (role: string) =>
    events.find((event) => event.name === 'DecisionRecorded' && event.role === role && event.outcome !== 'Undetermined');
  return {
    payee: textOrNull(events.find((event) => event.name === 'BlockCreated')?.payee) ?? block?.payee ?? null,
    deliveryHash:
      textOrNull(events.find((event) => event.name === 'DeliverySubmitted')?.deliveryHash) ?? block?.deliveryHash ?? null,
    decisionId: textOrNull(keptRuling('First')?.decisionId) ?? keptDecisionId(block?.ruling),
    appealDecisionId: textOrNull(keptRuling('Appeal')?.decisionId) ?? keptDecisionId(block?.appeal),
  };
}

/** A kept ruling's decision id, read the way the events are read: an Undetermined ruling counts for nothing. */
function keptDecisionId(ruling: { decisionId: string | null; outcome: string | null } | null | undefined): string | null {
  if (!ruling || ruling.outcome === null || ruling.outcome === 'Undetermined') return null;
  return ruling.decisionId;
}

/** The receipts as CSV: one row per final payout, with the columns the owner's export promises. */
export function receiptsCsv(): string {
  const rows = db()
    .prepare(
      `SELECT block_id, payee, amount_micro_ccd, status, path, decision_id, appeal_decision_id, delivery_hash,
         brief_hash, transaction_hash FROM receipts ORDER BY block_id`,
    )
    .all();
  const lines = [CSV_COLUMNS.join(',')];
  for (const row of rows) {
    const cells = [
      row.block_id,
      row.payee,
      formatCcd(BigInt(String(row.amount_micro_ccd))),
      row.status,
      row.path,
      row.decision_id,
      row.appeal_decision_id,
      row.delivery_hash,
      row.brief_hash,
      row.transaction_hash,
    ];
    lines.push(cells.map(csvCell).join(','));
  }
  return `${lines.join('\n')}\n`;
}

/** The decision log: rulings, appeals, refused calls, refunds, and splits, newest first. */
export function decisionRows(limit = 200): DecisionRow[] {
  const rows = db()
    .prepare(
      `SELECT name, block_id, tx_hash, block_time, data FROM events
       WHERE name IN ('AppealOpened', 'Denied', 'DecisionRecorded', 'Refunded', 'Split')
       ORDER BY block_height DESC, position DESC LIMIT ?`,
    )
    .all(limit) as Array<Record<string, unknown>>;
  return rows.map((row) => {
    const data = JSON.parse(String(row.data)) as Record<string, unknown>;
    return {
      kind: row.name as DecisionRow['kind'],
      block: typeof row.block_id === 'number' ? row.block_id : null,
      role: textOrNull(data.role),
      outcome: textOrNull(data.outcome),
      reason: textOrNull(data.reason),
      byPayee: typeof data.byPayee === 'boolean' ? data.byPayee : null,
      decisionId: textOrNull(data.decisionId),
      evidenceHash: textOrNull(data.evidenceHash),
      txHash: String(row.tx_hash),
      blockTime: String(row.block_time),
    };
  });
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function bigintAsText(_key: string, value: unknown): unknown {
  return typeof value === 'bigint' ? value.toString() : value;
}

function readCursor(database: DatabaseSync): bigint | undefined {
  const row = database.prepare('SELECT height FROM sync_state WHERE name = ?').get(CURSOR);
  return row === undefined ? undefined : BigInt(row.height as number);
}

function writeCursor(database: DatabaseSync, height: bigint): void {
  database
    .prepare('INSERT INTO sync_state (name, height) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET height = excluded.height')
    .run(CURSOR, Number(height));
}

function min(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

function inTransaction<T>(database: DatabaseSync, work: () => T): T {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}
