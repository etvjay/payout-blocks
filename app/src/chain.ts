import * as sdk from '@concordium/web-sdk';
import {
  CHAIN_ID,
  CONTRACT_NAME,
  DEPLOY_FILE,
  POLICY_VERSION,
  RELEASE_SPONSOR,
  accountOf,
  grpcClient,
  loadDeployRecord,
  loadKeystore,
  type Role,
} from './config.ts';
import {
  encodeAcceptParams,
  encodeAccount,
  encodeAmount,
  encodeBool,
  encodeCreateBlockParams,
  encodeSubmitDecisionParams,
  encodeSubmitDeliveryParams,
  encodeU64,
  type AttestationInput,
  type DecisionFields,
} from './encoding.ts';

// Chain client for the payout_blocks v3 contract on Concordium testnet. Byte layouts, entrypoint names and error codes
// mirror contract/src/lib.rs; a change there must change this file and encoding.ts.

/** Block statuses, in the contract's order. */
export const STATUSES = ['Created', 'Accepted', 'Delivered', 'Approved', 'Released', 'Refunded', 'Split'] as const;
export type Status = (typeof STATUSES)[number];

/** Contract errors, in the order of the Error enum. A refused call reports -(index + 1). */
export const CONTRACT_ERRORS = [
  'ParseParams',
  'NotAdmin',
  'NotPayee',
  'NotAdjudicator',
  'NotParty',
  'UnknownBlock',
  'WrongStatus',
  'InsufficientFreeBalance',
  'AttestationInvalid',
  'TransferFailed',
  'LogFull',
  'Accounting',
  'RoleConflict',
  'BadTerms',
  'EmptyDelivery',
] as const;

/** Why the contract refused a call, in the order of the DenyReason enum. Each refusal is logged as Denied. */
export const DENY_REASONS = [
  'PerBlockMax',
  'DailyCap',
  'Paused',
  'WindowOpen',
  'WindowClosed',
  'AppealOpen',
  'NotFinal',
  'NotDelivered',
  'Replay',
  'Expired',
  'StaleBinding',
  'PolicyVersion',
  'AlreadyDecided',
  'AlreadyApproved',
  'AlreadyAppealed',
  'SameJudge',
  'JudgeIsPayee',
  'PastDeadline',
  'NoSecondJudge',
  'DuePassed',
] as const;
export type DenyReason = (typeof DENY_REASONS)[number];

const RELEASE_PATHS = ['Approval', 'Judgment', 'Appeal'] as const;
export type ReleasePath = (typeof RELEASE_PATHS)[number];
const REFUND_REASONS = ['Cancelled', 'Expired', 'Rejected'] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];
const SPLIT_REASONS = ['NoRuling', 'NoAppealRuling'] as const;
export type SplitReason = (typeof SPLIT_REASONS)[number];
const DECISION_ROLES = ['First', 'Appeal'] as const;
export type DecisionRole = (typeof DECISION_ROLES)[number];
export const DECISION_OUTCOMES = ['Accepted', 'Rejected', 'Undetermined'] as const;
export type DecisionOutcome = (typeof DECISION_OUTCOMES)[number];

/** The first ruling on a block. Accepted and Rejected both open a window, and the other party may appeal in it. */
export type Ruling = { decisionId: string; adjudicator: string; outcome: DecisionOutcome; windowEnd: Date };

/** The one appeal a block can have. `byPayee` is true when the payee appealed a rejection. */
export type Appeal = {
  byPayee: boolean;
  deadline: Date;
  decisionId: string | null;
  outcome: DecisionOutcome | null;
  adjudicator: string | null;
};

export type Block = {
  id: number;
  payee: string;
  amountMicroCcd: bigint;
  due: Date;
  status: Status;
  briefHash: string;
  deliveryHash: string | null;
  deliveredAt: Date | null;
  decisionDeadline: Date | null;
  windowMs: number;
  decisionMs: number;
  ruling: Ruling | null;
  appeal: Appeal | null;
};

export type Adjudicator = { address: string; active: boolean };
export type LedgerEntry = { at: Date; amountMicroCcd: bigint };

export type ContractState = {
  admin: string;
  policyVersion: number;
  pausedUntil: Date | null;
  perBlockMaxMicroCcd: bigint;
  dailyCapMicroCcd: bigint;
  verifierKey: string;
  adjudicators: Adjudicator[];
  nextId: number;
  reservedMicroCcd: bigint;
  ledger: LedgerEntry[];
  replayIds: string[];
  blocks: Block[];
};

export type ContractEventData =
  | { name: 'Deposited'; amountMicroCcd: bigint }
  | { name: 'BlockCreated'; id: number; payee: string; amountMicroCcd: bigint; due: Date; windowMs: number; decisionMs: number }
  | { name: 'BlockAccepted'; id: number }
  | { name: 'DeliverySubmitted'; id: number; deliveryHash: string; decisionDeadline: Date }
  | { name: 'ReleaseApproved'; id: number }
  | {
      name: 'Released';
      id: number;
      payee: string;
      amountMicroCcd: bigint;
      deliveryHash: string;
      path: ReleasePath;
      decisionId: string | null;
    }
  | { name: 'Refunded'; id: number; amountMicroCcd: bigint; reason: RefundReason }
  | { name: 'Split'; id: number; workerMicroCcd: bigint; ownerMicroCcd: bigint; reason: SplitReason }
  | { name: 'PausedChanged'; paused: boolean; until: Date | null }
  | { name: 'Withdrawn'; amountMicroCcd: bigint }
  | { name: 'Denied'; block: number | null; reason: DenyReason }
  | {
      name: 'DecisionRecorded';
      block: number;
      role: DecisionRole;
      decisionId: string;
      outcome: DecisionOutcome;
      evidenceHash: string;
    }
  | { name: 'WindowOpened'; block: number; windowEnd: Date }
  | { name: 'AppealOpened'; block: number; byPayee: boolean; deadline: Date }
  | { name: 'AdjudicatorRegistered'; adjudicator: string }
  | { name: 'AdjudicatorRevoked'; adjudicator: string };

/** A contract event, with the block that logged it, that block's time, and the transaction hash. */
export type ReceiptEvent = ContractEventData & { blockHeight: bigint; blockTime: Date; transactionHash: string };

/**
 * What a finalized call did. A policy refusal completes the call and logs Denied, so it reads as `ok: false` here. The
 * node's own refusal of a call throws ChainRejected instead.
 */
export type CallOutcome = { ok: true; events: ContractEventData[] } | { ok: false; reason: DenyReason; block: number | null };

/**
 * The contract refused the call. The message names the contract error. `contractError` is the bare error name, such as
 * WrongStatus, when the contract named it.
 */
export class ChainRejected extends Error {
  readonly contractError: string | undefined;

  constructor(message: string, contractError?: string) {
    super(message);
    this.contractError = contractError;
  }
}

export type ChainDeps = {
  client: sdk.ConcordiumGRPCWebClient;
  contract: sdk.ContractAddress.Type;
  initTx: sdk.TransactionHash.Type;
  /** The keys this process signs with. A role missing here cannot send its calls from this process. */
  accounts: Partial<Record<Role, { address: string; signer: sdk.AccountSigner }>>;
  /** Waits between retries of a chain read. Tests replace it so they do not wait. */
  pause?: (ms: number) => Promise<void>;
  /** How long a chain call may take to answer before it is aborted and tried again. Tests shorten it. */
  readTimeoutMs?: number;
};

let deps: ChainDeps | undefined;

/** Sets the client, contract and accounts that the chain functions use. Tests inject fakes. */
export function useChainDeps(next: ChainDeps): void {
  deps = next;
}

function activeDeps(): ChainDeps {
  deps ??= liveDeps(SERVER_ROLES);
  return deps;
}

/** The roles the server signs for. The judge keys stay out of it, so the server never loads them. */
const SERVER_ROLES: Role[] = ['owner', 'payee', 'release'];

/** Starts this process with the keys for `roles` only. Call it before the first chain call. */
export function useProcessRoles(roles: Role[]): void {
  deps = liveDeps(roles);
}

/** The key for a role. Refuses the call when this process has no key for it. */
function signerFor(accounts: ChainDeps['accounts'], role: Role) {
  const account = accounts[role];
  if (!account) throw new Error(`this process has no ${role} key, so it cannot send this call`);
  return account;
}

/** The testnet deployment recorded in the deploy record, with the keystore accounts for `roles`. */
function liveDeps(roles: Role[]): ChainDeps {
  const record = loadDeployRecord();
  if (record.network !== 'testnet' || record.chainId !== CHAIN_ID) {
    throw new Error(`${DEPLOY_FILE} does not describe the testnet`);
  }
  if (record.policyVersion !== POLICY_VERSION) {
    throw new Error(`${DEPLOY_FILE} records policy version ${record.policyVersion}, not ${POLICY_VERSION}`);
  }
  const keystore = loadKeystore();
  const accounts: ChainDeps['accounts'] = {};
  for (const role of roles) accounts[role] = accountOf(keystore, role);
  const recorded: Partial<Record<Role, string>> = {
    owner: record.admin,
    payee: record.payee,
    judgeA: record.judgeA,
    judgeB: record.judgeB,
    release: record.release,
  };
  for (const role of roles) {
    const address = recorded[role];
    if (address !== undefined && accounts[role]?.address !== address) {
      throw new Error(`the keystore ${role} account does not match the deploy record`);
    }
  }
  return {
    client: grpcClient(),
    contract: sdk.ContractAddress.create(BigInt(record.contractIndex), BigInt(record.contractSubindex)),
    initTx: sdk.TransactionHash.fromHexString(record.initTx),
    accounts,
  };
}

const CCD_TEXT = /^(0|[1-9]\d*)(\.\d{1,6})?$/;

/** Reads a CCD amount such as "2.5" as micro CCD. Up to six decimals; anything else is refused. */
export function parseCcd(text: string): bigint {
  const match = CCD_TEXT.exec(text);
  if (!match) throw new Error(`not a CCD amount: "${text}"`);
  const fraction = (match[2] ?? '.').slice(1).padEnd(6, '0');
  return BigInt(match[1]) * 1_000_000n + BigInt(fraction);
}

export function formatCcd(micro: bigint): string {
  return `${micro / 1_000_000n}.${(micro % 1_000_000n).toString().padStart(6, '0')}`;
}

function safeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`${value} is too large for a block id, count or time`);
  return Number(value);
}

/** Reads the contract's byte layout: little-endian integers, raw 32-byte addresses, and tagged enums. */
class Reader {
  private offset = 0;

  constructor(private readonly bytes: Uint8Array) {}

  private take(length: number): Uint8Array {
    if (this.offset + length > this.bytes.length) throw new Error(`contract data ends early at byte ${this.offset}`);
    const out = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return out;
  }

  private view(length: number): DataView {
    const part = this.take(length);
    return new DataView(part.buffer, part.byteOffset, part.byteLength);
  }

  u8(): number {
    return this.take(1)[0];
  }

  bool(): boolean {
    const value = this.u8();
    if (value > 1) throw new Error(`bad boolean byte ${value}`);
    return value === 1;
  }

  u32(): number {
    return this.view(4).getUint32(0, true);
  }

  u64(): bigint {
    return this.view(8).getBigUint64(0, true);
  }

  /** A u64 that holds a block id, a count, a time or a window. Each one stays below 2^53. */
  number(): number {
    return safeNumber(this.u64());
  }

  date(): Date {
    return new Date(this.number());
  }

  address(): string {
    return sdk.AccountAddress.toBase58(sdk.AccountAddress.fromBuffer(new Uint8Array(this.take(32)).buffer));
  }

  hash(): string {
    return Buffer.from(this.take(32)).toString('hex');
  }

  /** An Option: a tag byte, then the value when the tag is 1. */
  optional<T>(read: () => T): T | null {
    const tag = this.u8();
    if (tag === 0) return null;
    if (tag === 1) return read();
    throw new Error(`bad option tag ${tag}`);
  }

  optionalHash(): string | null {
    return this.optional(() => this.hash());
  }

  /** A plain enum: one tag byte that indexes the variant names. */
  choice<T extends string>(names: readonly T[], label: string): T {
    const tag = this.u8();
    const name = names[tag];
    if (name === undefined) throw new Error(`unknown ${label} ${tag}`);
    return name;
  }

  /** The first ruling: the decision id, the judge, the outcome, then the window end. */
  ruling(): Ruling | null {
    return this.optional((): Ruling => {
      const decisionId = this.hash();
      const adjudicator = this.address();
      const outcome = this.choice(DECISION_OUTCOMES, 'decision outcome');
      return { decisionId, adjudicator, outcome, windowEnd: this.date() };
    });
  }

  /** The appeal: who filed it, its deadline, then the decision, its outcome and its judge once one exists. */
  appeal(): Appeal | null {
    return this.optional((): Appeal => {
      const byPayee = this.bool();
      const deadline = this.date();
      const decisionId = this.optionalHash();
      const outcome = this.optional(() => this.choice(DECISION_OUTCOMES, 'decision outcome'));
      const adjudicator = this.optional(() => this.address());
      return { byPayee, deadline, decisionId, outcome, adjudicator };
    });
  }

  end(): void {
    const left = this.bytes.length - this.offset;
    if (left > 0) throw new Error(`${left} trailing bytes after the contract data`);
  }
}

/** Reads `count` items in order. */
function repeat<T>(count: number, read: () => T): T[] {
  const items: T[] = [];
  for (let i = 0; i < count; i++) items.push(read());
  return items;
}

/** Decodes the whole contract state: the admin, the policy, the pause, the caps, the judges, the ledger, and every block. */
export function decodeState(bytes: Uint8Array): ContractState {
  const reader = new Reader(bytes);
  const admin = reader.address();
  const policyVersion = reader.u32();
  const pausedUntil = reader.optional(() => reader.date());
  const perBlockMaxMicroCcd = reader.u64();
  const dailyCapMicroCcd = reader.u64();
  const verifierKey = reader.hash();
  const adjudicators = repeat(reader.u32(), (): Adjudicator => ({ address: reader.address(), active: reader.bool() }));
  const nextId = reader.number();
  const reservedMicroCcd = reader.u64();
  const ledger = repeat(reader.u32(), (): LedgerEntry => ({ at: reader.date(), amountMicroCcd: reader.u64() }));
  const replayIds = repeat(reader.u32(), () => reader.hash());
  const blocks = repeat(reader.u32(), (): Block => {
    const id = reader.number();
    const payee = reader.address();
    const amountMicroCcd = reader.u64();
    const due = reader.date();
    const status = reader.choice(STATUSES, 'block status');
    const briefHash = reader.hash();
    const deliveryHash = reader.optionalHash();
    const deliveredAt = reader.optional(() => reader.date());
    const decisionDeadline = reader.optional(() => reader.date());
    const windowMs = reader.number();
    const decisionMs = reader.number();
    const ruling = reader.ruling();
    const appeal = reader.appeal();
    return {
      id,
      payee,
      amountMicroCcd,
      due,
      status,
      briefHash,
      deliveryHash,
      deliveredAt,
      decisionDeadline,
      windowMs,
      decisionMs,
      ruling,
      appeal,
    };
  });
  reader.end();
  return {
    admin,
    policyVersion,
    pausedUntil,
    perBlockMaxMicroCcd,
    dailyCapMicroCcd,
    verifierKey,
    adjudicators,
    nextId,
    reservedMicroCcd,
    ledger,
    replayIds,
    blocks,
  };
}

/** Decodes one event the contract logged. The tag is the event's index in the Event enum. */
export function decodeEvent(bytes: Uint8Array): ContractEventData {
  const reader = new Reader(bytes);
  const tag = reader.u8();
  let event: ContractEventData;
  switch (tag) {
    case 0:
      event = { name: 'Deposited', amountMicroCcd: reader.u64() };
      break;
    case 1: {
      const id = reader.number();
      const payee = reader.address();
      const amountMicroCcd = reader.u64();
      const due = reader.date();
      const windowMs = reader.number();
      event = { name: 'BlockCreated', id, payee, amountMicroCcd, due, windowMs, decisionMs: reader.number() };
      break;
    }
    case 2:
      event = { name: 'BlockAccepted', id: reader.number() };
      break;
    case 3: {
      const id = reader.number();
      const deliveryHash = reader.hash();
      event = { name: 'DeliverySubmitted', id, deliveryHash, decisionDeadline: reader.date() };
      break;
    }
    case 4:
      event = { name: 'ReleaseApproved', id: reader.number() };
      break;
    case 5: {
      const id = reader.number();
      const payee = reader.address();
      const amountMicroCcd = reader.u64();
      const deliveryHash = reader.hash();
      const path = reader.choice(RELEASE_PATHS, 'release path');
      event = { name: 'Released', id, payee, amountMicroCcd, deliveryHash, path, decisionId: reader.optionalHash() };
      break;
    }
    case 6: {
      const id = reader.number();
      const amountMicroCcd = reader.u64();
      event = { name: 'Refunded', id, amountMicroCcd, reason: reader.choice(REFUND_REASONS, 'refund reason') };
      break;
    }
    case 7: {
      const id = reader.number();
      const workerMicroCcd = reader.u64();
      const ownerMicroCcd = reader.u64();
      event = { name: 'Split', id, workerMicroCcd, ownerMicroCcd, reason: reader.choice(SPLIT_REASONS, 'split reason') };
      break;
    }
    case 8: {
      const paused = reader.bool();
      event = { name: 'PausedChanged', paused, until: reader.optional(() => reader.date()) };
      break;
    }
    case 9:
      event = { name: 'Withdrawn', amountMicroCcd: reader.u64() };
      break;
    case 10: {
      const block = reader.optional(() => reader.number());
      event = { name: 'Denied', block, reason: reader.choice(DENY_REASONS, 'deny reason') };
      break;
    }
    case 11: {
      const block = reader.number();
      const role = reader.choice(DECISION_ROLES, 'decision role');
      const decisionId = reader.hash();
      const outcome = reader.choice(DECISION_OUTCOMES, 'decision outcome');
      event = { name: 'DecisionRecorded', block, role, decisionId, outcome, evidenceHash: reader.hash() };
      break;
    }
    case 12: {
      const block = reader.number();
      event = { name: 'WindowOpened', block, windowEnd: reader.date() };
      break;
    }
    case 13: {
      const block = reader.number();
      const byPayee = reader.bool();
      event = { name: 'AppealOpened', block, byPayee, deadline: reader.date() };
      break;
    }
    case 14:
      event = { name: 'AdjudicatorRegistered', adjudicator: reader.address() };
      break;
    case 15:
      event = { name: 'AdjudicatorRevoked', adjudicator: reader.address() };
      break;
    default:
      throw new Error(`unknown contract event tag ${tag}`);
  }
  reader.end();
  return event;
}

const UPDATE_ENERGY = 60_000;
const EXPIRY_MS = 15 * 60_000;
const FINALIZE_WAIT_MS = 5 * 60_000;
/** A chain call that has not answered after this long is aborted and tried again. */
const READ_TIMEOUT_MS = 20_000;
/** Blocks whose events are read at once. */
const BLOCKS_AT_ONCE = 8;

/** Calls from one account run one at a time, so each reads a fresh nonce after the last one finalized. */
const lanes = new Map<string, Promise<void>>();

function inLane<T>(address: string, job: () => Promise<T>): Promise<T> {
  const run = (lanes.get(address) ?? Promise.resolve()).then(job);
  lanes.set(
    address,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

async function nextMetadata(client: sdk.ConcordiumGRPCWebClient, address: string) {
  const sender = sdk.AccountAddress.fromBase58(address);
  const { nonce } = await withRetry(() => timed(() => client.getNextAccountNonce(sender)));
  return { sender, nonce, expiry: sdk.TransactionExpiry.fromDate(new Date(Date.now() + EXPIRY_MS)) };
}

/**
 * Sends a signed transaction. A send the gateway refuses or does not answer is tried again with the same bytes, never with
 * a new nonce, so the account nonce lets the transaction run at most once. A retry is skipped when the node already holds it.
 */
async function send(
  client: sdk.ConcordiumGRPCWebClient,
  transaction: sdk.Transaction.Finalized,
): Promise<sdk.TransactionHash.Type> {
  const hash = sdk.TransactionHash.fromHexString(
    Buffer.from(sdk.Transaction.getAccountTransactionHash(transaction)).toString('hex'),
  );
  return withRetry(async () => {
    try {
      return await timed(() => client.sendTransaction(transaction));
    } catch (error) {
      if (await holds(client, hash)) return hash;
      throw error;
    }
  });
}

/** Whether the node holds the transaction. The node answers with an error for a hash it does not know. */
async function holds(client: sdk.ConcordiumGRPCWebClient, hash: sdk.TransactionHash.Type): Promise<boolean> {
  try {
    await timed(() => client.getBlockItemStatus(hash));
    return true;
  } catch {
    return false;
  }
}

/** Waits for finalization. A wait that times out or fails is retried until the deadline. */
async function awaitFinal(client: sdk.ConcordiumGRPCWebClient, hash: sdk.TransactionHash.Type) {
  const deadline = Date.now() + FINALIZE_WAIT_MS;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      return await timed(() => client.waitForTransactionFinalization(hash, 15_000));
    } catch (error) {
      lastError = error;
      await sleep(1_000);
    }
  }
  throw new Error(`transaction ${sdk.TransactionHash.toHexString(hash)} did not finalize: ${String(lastError)}`);
}

function rejection(reason: sdk.RejectReason | null): ChainRejected {
  if (reason?.tag === sdk.RejectReasonTag.RejectedReceive) {
    const name = CONTRACT_ERRORS[-reason.rejectReason - 1];
    const error = name ? `${name} (code ${reason.rejectReason})` : `code ${reason.rejectReason}`;
    return new ChainRejected(`${String(reason.receiveName)} was refused: ${error}`, name);
  }
  return new ChainRejected(`the transaction was refused${reason ? `: ${reason.tag}` : ''}`);
}

/**
 * The finalized summary of a transaction, once the SDK knows it. Throws ChainRejected when the node refused the
 * transaction. A policy refusal is not a node refusal, so it passes.
 */
function knownSummary(raw: sdk.Upward<sdk.BlockItemSummary>, hash: sdk.TransactionHash.Type): sdk.BlockItemSummary {
  if (!sdk.isKnown(raw)) {
    throw new Error(`transaction ${sdk.TransactionHash.toHexString(hash)} has an outcome this SDK does not know`);
  }
  if (sdk.isRejectTransaction(raw)) throw rejection(raw.rejectReason);
  return raw;
}

/** The events this contract logged in a finalized transaction, decoded, in the order they were logged. */
function loggedEvents(summary: sdk.BlockItemSummary, contract: sdk.ContractAddress.Type): ContractEventData[] {
  if (!sdk.isUpdateContractSummary(summary)) return [];
  const events: ContractEventData[] = [];
  for (const log of sdk.getSummaryContractUpdateLogs(summary)) {
    if (!sdk.isKnown(log) || !sdk.ContractAddress.equals(log.address, contract)) continue;
    for (const event of log.events) events.push(decodeEvent(sdk.ContractEvent.toBuffer(event)));
  }
  return events;
}

type CallOptions = { amountMicroCcd?: bigint; sponsor?: Role };

/** A sponsored transaction is format version 1. The SDK types a signed transaction as either format, so this narrows it. */
type SponsoredTransaction = Extract<sdk.Transaction.Signable, { version: 1 }>;

function asSponsored(transaction: sdk.Transaction.Signable): SponsoredTransaction {
  if (transaction.version !== 1) throw new Error('a sponsored transaction must use format version 1');
  return transaction;
}

/**
 * Signs, sends and waits for one contract call. Returns the transaction hash once it finalizes. A call the node refuses
 * throws ChainRejected. A policy refusal finalizes as a call that logged Denied, so read it with outcomeOf.
 */
async function invoke(role: Role, entrypoint: string, parameter: Uint8Array, options: CallOptions = {}): Promise<string> {
  const { client, contract, accounts } = activeDeps();
  const sender = signerFor(accounts, role);
  const payload = {
    amount: sdk.CcdAmount.fromMicroCcd(options.amountMicroCcd ?? 0n),
    address: contract,
    receiveName: sdk.ReceiveName.fromString(`${CONTRACT_NAME}.${entrypoint}`),
    message: sdk.Parameter.fromBuffer(new Uint8Array(parameter).buffer),
  };
  return inLane(sender.address, async () => {
    const metadata = await nextMetadata(client, sender.address);
    const energy = sdk.Energy.create(UPDATE_ENERGY);
    const sponsor = options.sponsor === undefined ? undefined : signerFor(accounts, options.sponsor);
    const signed = sponsor
      ? await sdk.Transaction.sponsor(
          asSponsored(
            await sdk.Transaction.sign(
              sdk.Transaction.updateContract(payload, energy)
                .addSponsor(sdk.AccountAddress.fromBase58(sponsor.address))
                .addMetadata(metadata)
                .build(),
              sender.signer,
            ),
          ),
          sponsor.signer,
        )
      : await sdk.Transaction.sign(
          sdk.Transaction.updateContract(payload, energy).addMetadata(metadata).build(),
          sender.signer,
        );
    const hash = await send(client, sdk.Transaction.finalize(signed));
    const { summary } = await awaitFinal(client, hash);
    knownSummary(summary, hash);
    return sdk.TransactionHash.toHexString(hash);
  });
}

/** A window or decision time in seconds, as milliseconds. The contract takes milliseconds, and this layer takes whole seconds. */
function secondsToMs(seconds: number, label: string): number {
  if (!Number.isSafeInteger(seconds) || seconds < 0) throw new Error(`the ${label} must be a whole number of seconds`);
  return seconds * 1000;
}

/**
 * Creates a block that pays `amountCcd` to `payee` once it is released. The owner sends it. The review window and the
 * decision time are whole seconds; the contract checks they fall inside the testnet bounds.
 */
export async function createBlock(p: {
  payee: string;
  amountCcd: string;
  due: Date;
  briefHash: string;
  windowSeconds: number;
  decisionSeconds: number;
}): Promise<string> {
  const parameter = encodeCreateBlockParams({
    payee: p.payee,
    amountMicroCcd: parseCcd(p.amountCcd),
    due: p.due,
    briefHash: p.briefHash,
    windowMs: secondsToMs(p.windowSeconds, 'window'),
    decisionMs: secondsToMs(p.decisionSeconds, 'decision time'),
  });
  return invoke('owner', 'create_block', parameter);
}

/** Adds CCD to the contract's balance. The owner sends it. */
export async function deposit(amountCcd: string): Promise<string> {
  return invoke('owner', 'deposit', new Uint8Array(0), { amountMicroCcd: parseCcd(amountCcd) });
}

/** Takes free CCD out of the contract. The owner sends it. */
export async function withdraw(amountCcd: string): Promise<string> {
  return invoke('owner', 'withdraw', encodeAmount(parseCcd(amountCcd)));
}

/** The payee accepts a block. The call carries the badge attestation the server signed for it, or no attestation. */
export async function acceptBlock(id: number, attestation?: AttestationInput): Promise<string> {
  return invoke('payee', 'accept_block', encodeAcceptParams(id, attestation ?? null));
}

/** The payee submits the hash of the delivered work. The hash must be 64 hex characters. */
export async function submitDelivery(id: number, hashHex: string): Promise<string> {
  return invoke('payee', 'submit_delivery', encodeSubmitDeliveryParams(id, hashHex));
}

/** The owner approves a delivered block for release. */
export async function approveRelease(id: number): Promise<string> {
  return invoke('owner', 'approve_release', encodeU64(id));
}

/** The release account sends a block's payment. The owner pays the fee unless RELEASE_SPONSOR is none. */
export async function release(id: number): Promise<string> {
  return invoke('release', 'release', encodeU64(id), releaseCallOptions());
}

/** The release account settles a block that no judgment will release. The owner pays the fee unless RELEASE_SPONSOR is none. */
export async function settle(id: number): Promise<string> {
  return invoke('release', 'settle', encodeU64(id), releaseCallOptions());
}

/** The release account refunds a block still Created or Accepted past its due time. The contract lets anyone send it. */
export async function refundExpired(id: number): Promise<string> {
  return invoke('release', 'cancel_block', encodeU64(id), releaseCallOptions());
}

/** Release calls are sponsored by the owner unless RELEASE_SPONSOR is none (cut line 2). */
function releaseCallOptions(): CallOptions {
  return RELEASE_SPONSOR === 'owner' ? { sponsor: 'owner' } : {};
}

/** The owner pauses the contract (true) or resumes it (false). A pause ends by itself after at most 72 hours. */
export async function setPaused(paused: boolean): Promise<string> {
  return invoke('owner', 'set_paused', encodeBool(paused));
}

/** The owner cancels a block that is still Created. */
export async function cancelBlock(id: number): Promise<string> {
  return invoke('owner', 'cancel_block', encodeU64(id));
}

/** The owner registers an adjudicator account. */
export async function registerAdjudicator(address: string): Promise<string> {
  return invoke('owner', 'register_adjudicator', encodeAccount(address));
}

/** The owner revokes an adjudicator. A revoked judge can no longer decide, and its earlier rulings still stand. */
export async function revokeAdjudicator(address: string): Promise<string> {
  return invoke('owner', 'revoke_adjudicator', encodeAccount(address));
}

/** The first judge (judgeA or judgeB) records a ruling, or the appeal judge records the appeal ruling. The named judge sends it. */
export async function submitDecision(fields: DecisionFields, judge: 'judgeA' | 'judgeB'): Promise<string> {
  return invoke(judge, 'submit_decision', encodeSubmitDecisionParams(fields));
}

/** The owner appeals an acceptance, or the payee appeals a rejection. A block gets one appeal. */
export async function appeal(id: number, by: 'owner' | 'payee'): Promise<string> {
  return invoke(by, 'appeal', encodeU64(id));
}

/**
 * The outcome of a finalized contract call, read from the events it logged. A call the node refused throws ChainRejected.
 * A policy refusal returns `{ ok: false }` with its reason and block.
 */
export async function outcomeOf(transactionHash: string): Promise<CallOutcome> {
  const { client, contract } = activeDeps();
  const hash = sdk.TransactionHash.fromHexString(transactionHash);
  const { summary } = await awaitFinal(client, hash);
  const events = loggedEvents(knownSummary(summary, hash), contract);
  const denied = events.find((event) => event.name === 'Denied');
  if (denied?.name === 'Denied') return { ok: false, reason: denied.reason, block: denied.block };
  return { ok: true, events };
}

/**
 * Reads the contract state at the last finalized block through the contract's `view`, which serializes the whole state.
 * The state entry is not decoded: concordium-std 11.0.0 never shrinks an entry, so a state that got shorter (a pause
 * that ended) keeps stale bytes at its end.
 */
export async function readStateFrom(client: sdk.ConcordiumGRPCWebClient, contract: sdk.ContractAddress.Type): Promise<ContractState> {
  const result = await client.invokeContract({ contract, method: sdk.ReceiveName.fromString(`${CONTRACT_NAME}.view`) });
  if (result.tag !== 'success' || result.returnValue === undefined) {
    throw new Error(`the contract view did not return the state (${result.tag})`);
  }
  return decodeState(sdk.ReturnValue.toBuffer(result.returnValue));
}

/** Reads the contract state at the last finalized block, through the contract's view. */
export async function readState(): Promise<ContractState> {
  const { client, contract } = activeDeps();
  return withRetry(() => timed(async () => readStateFrom(client, contract)));
}

/** The CCD the contract holds, in micro CCD. The reserve for blocks not yet final is part of it. */
export async function contractBalance(): Promise<bigint> {
  const { client, contract } = activeDeps();
  const info = await withRetry(() => timed(async () => client.getInstanceInfo(contract)));
  return BigInt(info.amount.microCcdAmount);
}

/** The CCD an account holds, in micro CCD, at the last finalized block. */
export async function accountBalance(address: string): Promise<bigint> {
  const { client } = activeDeps();
  const info = await withRetry(() => timed(async () => client.getAccountInfo(sdk.AccountAddress.fromBase58(address))));
  return BigInt(info.accountAmount.microCcdAmount);
}

export async function readBlock(id: number): Promise<Block> {
  const block = (await readState()).blocks.find((candidate) => candidate.id === id);
  if (!block) throw new Error(`no block ${id}`);
  return block;
}

/** Chain calls that the gateway refuses under load are retried: six attempts, waiting 0.5, 1, 2, 4 and 8 seconds. */
const READ_ATTEMPTS = 6;
const FIRST_RETRY_MS = 500;

/**
 * Runs a chain call again after a failure. Any error is retried, since the gateway's error texts vary. Only use it for
 * calls that are safe to repeat: reads, and a send of the same signed transaction.
 */
export async function withRetry<T>(call: () => Promise<T>): Promise<T> {
  const { pause = sleep } = activeDeps();
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await call();
    } catch (error) {
      if (attempt === READ_ATTEMPTS) throw error;
      await pause(FIRST_RETRY_MS * 2 ** (attempt - 1));
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Gives one chain call `readTimeoutMs` to answer. A call that misses the deadline is aborted through its signal, which
 * closes any stream it reads, and then fails.
 */
async function timed<T>(call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const { readTimeoutMs = READ_TIMEOUT_MS } = activeDeps();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`the gateway did not answer within ${readTimeoutMs} ms`));
    }, readTimeoutMs);
  });
  try {
    return await Promise.race([call(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs `work` on each item, `limit` at a time, and returns the results in item order. After a failure no new item
 * starts, and the call fails once the items already running have finished.
 */
async function inOrder<I, O>(items: readonly I[], limit: number, work: (item: I) => Promise<O>): Promise<O[]> {
  const results: O[] = new Array(items.length);
  let next = 0;
  let failure: { error: unknown } | undefined;
  const worker = async (): Promise<void> => {
    while (failure === undefined && next < items.length) {
      const index = next;
      next += 1;
      try {
        results[index] = await work(items[index]);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure) throw failure.error;
  return results;
}

/** The contract's events in the block at `height`. The lookup and the read are both bounded by `timed`. */
async function eventsAtHeight(
  client: sdk.ConcordiumGRPCWebClient,
  contract: sdk.ContractAddress.Type,
  height: bigint,
): Promise<ReceiptEvent[]> {
  const hashes = await timed(() => client.getBlocksAtHeight(height));
  // The SDK takes the last hash listed for a height as its block, and so does this.
  const hash = hashes[hashes.length - 1];
  if (!hash) throw new Error(`the gateway lists no block at height ${height}`);
  return timed((signal) => eventsInBlock(client, contract, { hash, height }, signal));
}

/**
 * The contract's events in one block, in item order. A retry reads from the block's first item, so no event repeats.
 */
async function eventsInBlock(
  client: sdk.ConcordiumGRPCWebClient,
  contract: sdk.ContractAddress.Type,
  block: { hash: sdk.BlockHash.Type; height: bigint },
  signal: AbortSignal,
): Promise<ReceiptEvent[]> {
  const events: ReceiptEvent[] = [];
  let blockTime: Date | undefined;
  for await (const item of client.getBlockTransactionEvents(block.hash, signal)) {
    if (!sdk.isKnown(item)) throw new Error(`block ${block.height} holds an item this SDK does not know`);
    if (!sdk.isUpdateContractSummary(item)) continue;
    for (const log of sdk.getSummaryContractUpdateLogs(item)) {
      if (!sdk.isKnown(log) || !sdk.ContractAddress.equals(log.address, contract)) continue;
      blockTime ??= (await client.getBlockInfo(block.hash)).blockSlotTime;
      for (const event of log.events) {
        events.push({
          ...decodeEvent(sdk.ContractEvent.toBuffer(event)),
          blockHeight: block.height,
          blockTime,
          transactionHash: sdk.TransactionHash.toHexString(item.hash),
        });
      }
    }
  }
  return events;
}

/** Every event this contract logged from `fromBlock` to `toBlock` (default: the last finalized block), in chain order. */
export async function readEvents(fromBlock: bigint, toBlock?: bigint): Promise<ReceiptEvent[]> {
  const { client, contract } = activeDeps();
  const end = toBlock ?? (await chainTip());
  const heights: bigint[] = [];
  for (let height = fromBlock; height <= end; height += 1n) heights.push(height);
  // Blocks are read a few at a time, each with its own retries.
  const perBlock = await inOrder(heights, BLOCKS_AT_ONCE, (height) =>
    withRetry(() => eventsAtHeight(client, contract, height)),
  );
  return perBlock.flat();
}

/** The height of the last finalized block on testnet. */
export async function chainTip(): Promise<bigint> {
  const { client } = activeDeps();
  return (await withRetry(() => timed(() => client.getConsensusStatus()))).lastFinalizedBlockHeight;
}

/** The height of the block that holds the contract's init transaction. No event of the contract is earlier. */
export async function initHeight(): Promise<bigint> {
  const { client, initTx } = activeDeps();
  const { blockHash } = await withRetry(() => timed(() => client.waitForTransactionFinalization(initTx, 15_000)));
  return (await withRetry(() => timed(() => client.getBlockInfo(blockHash)))).blockHeight;
}
