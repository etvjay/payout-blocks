import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { beforeEach, test } from 'node:test';
import type { ReceiptEvent } from '../src/chain.ts';
import { useDatabase } from '../src/db.ts';
import { decisionRows, receiptsCsv, syncReceipts, useReceiptDeps } from '../src/receipts.ts';

/** A 64-character hash for a label, so each fixture value stays readable in the expected output. */
const h = (label: string): string => createHash('sha256').update(label).digest('hex');

const PAYEE = '3Zjf3XEanV48Bfj4qdEhsVd3tU9aSJmUY423CsRymPiEoEs8mm';
const DUE = new Date('2026-12-01T00:00:00.000Z');
const HEADER =
  'block_id,payee,amount_ccd,status,path,decision_id,appeal_decision_id,delivery_hash,brief_hash,transaction_hash';
/** The events above hold the facts of these blocks, so the contract view is read here for the brief hashes. */
const BLOCKS = [0, 1, 2, 3, 4].map((id) => ({
  id,
  payee: PAYEE,
  briefHash: h(`brief-${id}`),
  deliveryHash: h(`delivery-${id}`),
  ruling: null,
  appeal: null,
}));

/** Block 5 was created, delivered and ruled before the cache started, so the cache holds none of those events. */
const BLOCK_5 = {
  id: 5,
  payee: PAYEE,
  briefHash: h('brief-5'),
  deliveryHash: h('delivery-5'),
  ruling: { decisionId: h('decision-5'), adjudicator: '3nECVr1DQDue9LMkuCpPPa7UdU332u5EyXS78g8VdRaRkC5Eyp', outcome: 'Accepted' as const, windowEnd: DUE },
  appeal: null,
};

/** Where an event sits on chain: its block height, that block's time, and its transaction. */
function at(height: number, label: string): Pick<ReceiptEvent, 'blockHeight' | 'blockTime' | 'transactionHash'> {
  return {
    blockHeight: BigInt(height),
    blockTime: new Date(Date.UTC(2026, 11, 2, 10, height)),
    transactionHash: h(label),
  };
}

/**
 * Five blocks, each ending a different way:
 * 0 released on the approval path; 1 released on the judgment path after a refused release;
 * 2 refunded after a rejection the payee appealed; 3 split with no ruling, after an undetermined attempt;
 * 4 released on the appeal path after a rejection the payee appealed.
 */
const EVENTS: ReceiptEvent[] = [
  { name: 'Deposited', amountMicroCcd: 5_000_000n, ...at(6, 'deposit') },
  { name: 'BlockCreated', id: 0, payee: PAYEE, amountMicroCcd: 500_000n, due: DUE, windowMs: 60_000, decisionMs: 3_600_000, ...at(7, 'create-0') },
  { name: 'DeliverySubmitted', id: 0, deliveryHash: h('delivery-0'), decisionDeadline: new Date('2026-12-02T12:00:00.000Z'), ...at(8, 'deliver-0') },
  { name: 'ReleaseApproved', id: 0, ...at(10, 'approve-0') },
  { name: 'Released', id: 0, payee: PAYEE, amountMicroCcd: 500_000n, deliveryHash: h('delivery-0'), path: 'Approval', decisionId: null, ...at(12, 'release-0') },
  { name: 'BlockCreated', id: 1, payee: PAYEE, amountMicroCcd: 1_000_000n, due: DUE, windowMs: 60_000, decisionMs: 3_600_000, ...at(13, 'create-1') },
  { name: 'DeliverySubmitted', id: 1, deliveryHash: h('delivery-1'), decisionDeadline: new Date('2026-12-02T12:00:00.000Z'), ...at(14, 'deliver-1') },
  { name: 'DecisionRecorded', block: 1, role: 'First', decisionId: h('decision-1'), outcome: 'Accepted', evidenceHash: h('evidence-1'), ...at(20, 'ruling-1') },
  { name: 'WindowOpened', block: 1, windowEnd: new Date('2026-12-02T10:01:00.000Z'), ...at(20, 'ruling-1') },
  { name: 'Denied', block: 1, reason: 'DailyCap', ...at(25, 'denied-1') },
  { name: 'Released', id: 1, payee: PAYEE, amountMicroCcd: 1_000_000n, deliveryHash: h('delivery-1'), path: 'Judgment', decisionId: h('decision-1'), ...at(30, 'judged-release-1') },
  { name: 'BlockCreated', id: 2, payee: PAYEE, amountMicroCcd: 2_000_000n, due: DUE, windowMs: 60_000, decisionMs: 3_600_000, ...at(31, 'create-2') },
  { name: 'DeliverySubmitted', id: 2, deliveryHash: h('delivery-2'), decisionDeadline: new Date('2026-12-02T12:00:00.000Z'), ...at(32, 'deliver-2') },
  { name: 'DecisionRecorded', block: 2, role: 'First', decisionId: h('decision-2'), outcome: 'Rejected', evidenceHash: h('evidence-2'), ...at(33, 'ruling-2') },
  { name: 'AppealOpened', block: 2, byPayee: true, deadline: new Date('2026-12-02T13:00:00.000Z'), ...at(34, 'appeal-2') },
  { name: 'DecisionRecorded', block: 2, role: 'Appeal', decisionId: h('appeal-decision-2'), outcome: 'Rejected', evidenceHash: h('evidence-appeal-2'), ...at(35, 'appeal-ruling-2') },
  { name: 'Refunded', id: 2, amountMicroCcd: 2_000_000n, reason: 'Rejected', ...at(36, 'refund-2') },
  { name: 'BlockCreated', id: 3, payee: PAYEE, amountMicroCcd: 4_000_000n, due: DUE, windowMs: 60_000, decisionMs: 3_600_000, ...at(37, 'create-3') },
  { name: 'DeliverySubmitted', id: 3, deliveryHash: h('delivery-3'), decisionDeadline: new Date('2026-12-02T12:00:00.000Z'), ...at(38, 'deliver-3') },
  { name: 'DecisionRecorded', block: 3, role: 'First', decisionId: h('decision-3-undetermined'), outcome: 'Undetermined', evidenceHash: h('evidence-3'), ...at(39, 'undetermined-3') },
  { name: 'Split', id: 3, workerMicroCcd: 2_000_000n, ownerMicroCcd: 2_000_000n, reason: 'NoRuling', ...at(40, 'split-3') },
  { name: 'BlockCreated', id: 4, payee: PAYEE, amountMicroCcd: 1_500_000n, due: DUE, windowMs: 60_000, decisionMs: 3_600_000, ...at(41, 'create-4') },
  { name: 'DeliverySubmitted', id: 4, deliveryHash: h('delivery-4'), decisionDeadline: new Date('2026-12-02T12:00:00.000Z'), ...at(42, 'deliver-4') },
  { name: 'DecisionRecorded', block: 4, role: 'First', decisionId: h('decision-4'), outcome: 'Rejected', evidenceHash: h('evidence-4'), ...at(43, 'ruling-4') },
  { name: 'AppealOpened', block: 4, byPayee: true, deadline: new Date('2026-12-02T13:00:00.000Z'), ...at(44, 'appeal-4') },
  { name: 'DecisionRecorded', block: 4, role: 'Appeal', decisionId: h('appeal-decision-4'), outcome: 'Accepted', evidenceHash: h('evidence-appeal-4'), ...at(45, 'appeal-ruling-4') },
  { name: 'Released', id: 4, payee: PAYEE, amountMicroCcd: 1_500_000n, deliveryHash: h('delivery-4'), path: 'Appeal', decisionId: h('appeal-decision-4'), ...at(46, 'appeal-release-4') },
];

/** A chain that serves the events up to the requested block. The test sets the tip. */
function chain(events: ReceiptEvent[], tip: bigint) {
  const world = { tip };
  const reads: Array<[bigint, bigint]> = [];
  return {
    world,
    reads,
    readEvents: async (from: bigint, to: bigint) => {
      reads.push([from, to]);
      return events.filter((event) => event.blockHeight >= from && event.blockHeight <= to);
    },
    chainTip: async () => world.tip,
    readBlocks: async () => BLOCKS,
  };
}

/** A chain whose new cache starts at height 5, just before the fixture's first event. The test sets the tip after this. */
async function startedChain(events: ReceiptEvent[]) {
  const fake = chain(events, 5n);
  useReceiptDeps(fake);
  await syncReceipts();
  return fake;
}

const csvLines = (): string[] => receiptsCsv().trimEnd().split('\n');

beforeEach(() => useDatabase(':memory:'));

test('syncReceipts is idempotent', async () => {
  const fake = await startedChain(EVENTS);
  fake.world.tip = 50n;
  assert.equal(await syncReceipts(), 5, 'the first sync after the start stores one receipt per final payout');
  const csv = receiptsCsv();
  assert.equal(await syncReceipts(), 0, 'a second sync over the same events stores nothing new');
  assert.equal(receiptsCsv(), csv);
});

test('receipts_columns_v3', async () => {
  const fake = await startedChain(EVENTS);
  fake.world.tip = 50n;
  await syncReceipts();
  assert.equal(csvLines()[0], HEADER);
});

test('receipts_csv_has_one_row_per_final_payout', async () => {
  const fake = await startedChain(EVENTS);
  fake.world.tip = 50n;
  await syncReceipts();
  assert.deepEqual(csvLines(), [
    HEADER,
    `0,${PAYEE},0.500000,Released,Approval,,,${h('delivery-0')},${h('brief-0')},${h('release-0')}`,
    `1,${PAYEE},1.000000,Released,Judgment,${h('decision-1')},,${h('delivery-1')},${h('brief-1')},${h('judged-release-1')}`,
    `2,${PAYEE},2.000000,Refunded,Rejected,${h('decision-2')},${h('appeal-decision-2')},${h('delivery-2')},${h('brief-2')},${h('refund-2')}`,
    `3,${PAYEE},4.000000,Split,NoRuling,,,${h('delivery-3')},${h('brief-3')},${h('split-3')}`,
    `4,${PAYEE},1.500000,Released,Appeal,${h('decision-4')},${h('appeal-decision-4')},${h('delivery-4')},${h('brief-4')},${h('appeal-release-4')}`,
  ]);
});

test('decisions_list_includes_appeals_and_splits', async () => {
  const fake = await startedChain(EVENTS);
  fake.world.tip = 50n;
  await syncReceipts();
  const rows = decisionRows();
  assert.deepEqual(
    rows.map((row) => [row.kind, row.block, row.role, row.outcome ?? row.reason]),
    [
      ['DecisionRecorded', 4, 'Appeal', 'Accepted'],
      ['AppealOpened', 4, null, null],
      ['DecisionRecorded', 4, 'First', 'Rejected'],
      ['Split', 3, null, 'NoRuling'],
      ['DecisionRecorded', 3, 'First', 'Undetermined'],
      ['Refunded', 2, null, 'Rejected'],
      ['DecisionRecorded', 2, 'Appeal', 'Rejected'],
      ['AppealOpened', 2, null, null],
      ['DecisionRecorded', 2, 'First', 'Rejected'],
      ['Denied', 1, null, 'DailyCap'],
      ['DecisionRecorded', 1, 'First', 'Accepted'],
    ],
  );
  const appealRow = rows.find((row) => row.kind === 'AppealOpened' && row.block === 2);
  assert.equal(appealRow?.byPayee, true, 'an appeal row says who filed it');
  const appealRuling = rows.find((row) => row.kind === 'DecisionRecorded' && row.role === 'Appeal' && row.block === 2);
  assert.equal(appealRuling?.decisionId, h('appeal-decision-2'));
  assert.equal(appealRuling?.evidenceHash, h('evidence-appeal-2'));
});

test('a new cache reads nothing when it starts, so blocks already final are left out', async () => {
  const fake = chain(EVENTS, 50n);
  useReceiptDeps(fake);
  assert.equal(await syncReceipts(), 0, 'the start stores no receipts');
  assert.deepEqual(fake.reads, [], 'no block up to the tip is read');
  assert.equal(csvLines().length, 1, 'only the header is written');
});

test('a new cache starts at the chain tip, then reads from the block after it', async () => {
  const fake = chain(EVENTS, 12n);
  useReceiptDeps(fake);
  await syncReceipts();
  fake.world.tip = 13n;
  await syncReceipts();
  assert.deepEqual(fake.reads.map(([from]) => from), [13n]);
});

test('an event above the last finalized block waits for the next sync', async () => {
  const fake = await startedChain(EVENTS);
  fake.world.tip = 12n;
  await syncReceipts();
  assert.equal(csvLines().length, 2, 'only block 0 is final at height 12');
  fake.world.tip = 50n;
  await syncReceipts();
  assert.equal(csvLines().length, 6, 'the rest are stored once they are final');
});

test('syncReceipts reads the blocks in chunks of at most 20', async () => {
  const fake = chain(EVENTS, 0n);
  useReceiptDeps(fake);
  await syncReceipts(); // the new cache starts at height 0
  fake.world.tip = 100n;
  await syncReceipts();
  assert.deepEqual(fake.reads, [
    [1n, 20n],
    [21n, 40n],
    [41n, 60n],
    [61n, 80n],
    [81n, 100n],
  ]);
});

test('a failed read keeps the chunks stored before it, and the next sync resumes at the failed chunk', async () => {
  const fake = chain(EVENTS, 0n);
  useReceiptDeps(fake);
  await syncReceipts(); // the new cache starts at height 0
  fake.world.tip = 30n;
  let failed = false;
  useReceiptDeps({
    ...fake,
    readEvents: async (from: bigint, to: bigint) => {
      if (from === 21n && !failed) {
        failed = true;
        throw new Error('gateway timeout');
      }
      return fake.readEvents(from, to);
    },
  });
  await assert.rejects(syncReceipts, /gateway timeout/);
  assert.equal(csvLines().length, 2, 'the first chunk, with block 0, is kept');
  assert.equal(await syncReceipts(), 1, 'the next sync stores block 1 from the failed chunk on');
  assert.equal(csvLines().length, 3);
});

test('a release whose block the cache never saw created is stored from the contract block', async () => {
  // Block 5 was created, delivered and ruled before the cache started, so the cache holds only its release.
  const release5 = {
    name: 'Released',
    id: 5,
    payee: PAYEE,
    amountMicroCcd: 1_000_000n,
    deliveryHash: h('delivery-5'),
    path: 'Judgment',
    decisionId: h('decision-5'),
    ...at(60, 'release-5'),
  } as ReceiptEvent;
  const fake = chain([release5], 5n);
  useReceiptDeps({ ...fake, readBlocks: async () => [...BLOCKS, BLOCK_5] });
  await syncReceipts(); // the new cache starts at height 5
  fake.world.tip = 70n;
  assert.equal(await syncReceipts(), 1, 'the release is stored');
  assert.equal(
    csvLines().at(-1),
    `5,${PAYEE},1.000000,Released,Judgment,${h('decision-5')},,${h('delivery-5')},${h('brief-5')},${h('release-5')}`,
  );
});
