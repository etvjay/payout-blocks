import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  ChainRejected,
  type Appeal,
  type Block,
  type CallOutcome,
  type ContractEventData,
  type ContractState,
  type DenyReason,
  type Ruling,
  type Status,
} from '../src/chain.ts';
import { DENIAL_BACKOFF_MS, eligibility, overdueBlocks, runReleaseOnce, useAgentDeps, type Action } from '../src/agent.ts';

const ADMIN = '44Rt6Ck5ZtvHdDdjY3sH5kz2FbkxYrCWPmhaBMXY1pf9yrbegE';
const PAYEE = '3Zjf3XEanV48Bfj4qdEhsVd3tU9aSJmUY423CsRymPiEoEs8mm';
const JUDGE = '3nECVr1DQDue9LMkuCpPPa7UdU332u5EyXS78g8VdRaRkC5Eyp';
const BRIEF_HASH = '11'.repeat(32);
const DELIVERY_HASH = '22'.repeat(32);
const DECISION_ID = '33'.repeat(32);
const APPEAL_DECISION_ID = '34'.repeat(32);
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DUE = new Date('2026-12-01T00:00:00.000Z');
const START = new Date('2026-12-02T12:00:00.000Z');
const WINDOW_END = new Date(START.getTime() + MINUTE_MS);
const DECISION_DEADLINE = new Date(START.getTime() + 3 * HOUR_MS);
const APPEAL_DEADLINE = new Date(START.getTime() + 4 * HOUR_MS);
const LATER = new Date(START.getTime() + 30 * 24 * HOUR_MS);

/** The time the release loop reads. Each test moves it. */
let clock = new Date(START);

function shift(time: Date, ms: number): Date {
  return new Date(time.getTime() + ms);
}

function block(id: number, status: Status, changes: Partial<Block> = {}): Block {
  return {
    id,
    payee: PAYEE,
    amountMicroCcd: 1_000_000n,
    due: DUE,
    status,
    briefHash: BRIEF_HASH,
    deliveryHash: null,
    deliveredAt: null,
    decisionDeadline: null,
    windowMs: MINUTE_MS,
    decisionMs: 3 * HOUR_MS,
    ruling: null,
    appeal: null,
    ...changes,
  };
}

/** A delivered block with its decision deadline set. It has no ruling and no appeal unless the changes add them. */
function delivered(id: number, changes: Partial<Block> = {}): Block {
  return block(id, 'Delivered', {
    deliveryHash: DELIVERY_HASH,
    deliveredAt: START,
    decisionDeadline: DECISION_DEADLINE,
    ...changes,
  });
}

function ruling(outcome: 'Accepted' | 'Rejected', windowEnd = WINDOW_END): Ruling {
  return { decisionId: DECISION_ID, adjudicator: JUDGE, outcome, windowEnd };
}

function appeal(changes: Partial<Appeal> = {}): Appeal {
  return { byPayee: false, deadline: APPEAL_DEADLINE, decisionId: null, outcome: null, adjudicator: null, ...changes };
}

function stateWith(changes: Partial<ContractState> = {}): ContractState {
  return {
    admin: ADMIN,
    policyVersion: 3,
    pausedUntil: null,
    perBlockMaxMicroCcd: 10_000_000n,
    dailyCapMicroCcd: 20_000_000n,
    verifierKey: '00'.repeat(32),
    adjudicators: [{ address: JUDGE, active: true }],
    nextId: 0,
    reservedMicroCcd: 0n,
    ledger: [],
    replayIds: [],
    blocks: [],
    ...changes,
  };
}

type Script = {
  /** The first n calls fail with a network error before they reach the contract. */
  transientFailures?: number;
  /** The first call that lands loses its reply, as when finalization times out. */
  lostReplyOnce?: boolean;
  /** Every call is refused by the node with this contract error. */
  refuseWith?: string;
  /** Calls to these blocks are refused by the node with the contract error given. */
  refuse?: Record<number, string>;
  /** Calls to these blocks are denied by the contract with this reason. A denial moves no money. */
  deny?: Record<number, DenyReason>;
  /** A call that finalizes without logging the event its action should log. */
  silentSuccess?: boolean;
  /** A call that finalizes and logs a Split for its block, which a release never logs. */
  otherEvent?: boolean;
  /** The first n outcome reads fail with a timeout. */
  unreadableOutcomes?: number;
  /** Contract settings that differ from the defaults. */
  settings?: Partial<ContractState>;
};

/** The contract's status rules for each call. A call the rules refuse is refused by the node with WrongStatus. */
function allowed(action: Action, found: Block, now: Date): boolean {
  if (action === 'cancel') {
    return (found.status === 'Created' || found.status === 'Accepted') && now.getTime() >= found.due.getTime();
  }
  if (found.status === 'Approved') return action === 'release';
  if (found.status !== 'Delivered') return false;
  if (action === 'release') return (found.appeal ? found.appeal.outcome : found.ruling?.outcome) === 'Accepted';
  if (found.appeal) return found.appeal.outcome !== 'Accepted';
  return found.ruling ? found.ruling.outcome === 'Rejected' : true;
}

/** Applies a call the contract would accept, and returns the event it logs. */
function apply(action: Action, found: Block): ContractEventData {
  const { id, amountMicroCcd } = found;
  if (action === 'release') {
    const path = found.status === 'Approved' ? 'Approval' : found.appeal ? 'Appeal' : 'Judgment';
    const decisionId = path === 'Approval' ? null : path === 'Appeal' ? APPEAL_DECISION_ID : DECISION_ID;
    found.status = 'Released';
    return { name: 'Released', id, payee: found.payee, amountMicroCcd, deliveryHash: DELIVERY_HASH, path, decisionId };
  }
  if (action === 'cancel') {
    found.status = 'Refunded';
    return { name: 'Refunded', id, amountMicroCcd, reason: 'Expired' };
  }
  const verdict = found.appeal ? found.appeal.outcome : (found.ruling?.outcome ?? null);
  if (verdict === 'Rejected') {
    found.status = 'Refunded';
    return { name: 'Refunded', id, amountMicroCcd, reason: 'Rejected' };
  }
  found.status = 'Split';
  const workerMicroCcd = amountMicroCcd / 2n;
  return {
    name: 'Split',
    id,
    workerMicroCcd,
    ownerMicroCcd: amountMicroCcd - workerMicroCcd,
    reason: found.appeal ? 'NoAppealRuling' : 'NoRuling',
  };
}

/**
 * A contract in memory. Each call the contract allows changes its block and logs its event. A call the rules refuse is
 * refused by the node. A call the contract denies finalizes with a Denied outcome, and it moves nothing.
 */
function chainFake(blocks: Block[], script: Script = {}) {
  const table = new Map(blocks.map((found) => [found.id, structuredClone(found)]));
  const outcomes = new Map<string, CallOutcome>();
  const sent: Array<{ action: Action; id: number }> = [];
  const paid: number[] = [];
  let transient = script.transientFailures ?? 0;
  let lost = script.lostReplyOnce ?? false;
  let unreadable = script.unreadableOutcomes ?? 0;
  let serial = 0;
  return {
    sent,
    paid,
    async readState(): Promise<ContractState> {
      return stateWith({
        ...script.settings,
        nextId: table.size,
        blocks: [...table.values()].map((found) => structuredClone(found)),
      });
    },
    async send(action: Action, id: number): Promise<string> {
      sent.push({ action, id });
      if (transient > 0) {
        transient -= 1;
        throw new Error('socket hang up');
      }
      if (script.refuseWith) throw new ChainRejected(`payout_blocks.${action} was refused: ${script.refuseWith}`);
      const refusal = script.refuse?.[id];
      if (refusal) throw new ChainRejected(`payout_blocks.${action} was refused: ${refusal}`);
      const hash = `tx-${action}-${id}-${++serial}`;
      const found = table.get(id);
      if (!found || !allowed(action, found, clock)) {
        throw new ChainRejected(`payout_blocks.${action} was refused: WrongStatus (code -6)`);
      }
      const denied = script.deny?.[id];
      if (denied) {
        outcomes.set(hash, { ok: false, reason: denied, block: id });
        return hash;
      }
      if (script.silentSuccess) {
        outcomes.set(hash, { ok: true, events: [] });
        return hash;
      }
      if (script.otherEvent) {
        outcomes.set(hash, { ok: true, events: [{ name: 'Split', id, workerMicroCcd: 0n, ownerMicroCcd: 0n, reason: 'NoRuling' }] });
        return hash;
      }
      const event = apply(action, found);
      if (event.name === 'Released') paid.push(id);
      outcomes.set(hash, { ok: true, events: [event] });
      if (lost) {
        lost = false;
        throw new Error('transaction did not finalize');
      }
      return hash;
    },
    async outcomeOf(hash: string): Promise<CallOutcome> {
      if (unreadable > 0) {
        unreadable -= 1;
        throw new Error('the gateway did not answer within 20000 ms');
      }
      const found = outcomes.get(hash);
      if (!found) throw new Error(`no transaction ${hash}`);
      return found;
    },
  };
}

type ChainFake = ReturnType<typeof chainFake>;

function useContract(fake: ChainFake): void {
  useAgentDeps({
    readState: fake.readState,
    send: fake.send,
    outcomeOf: fake.outcomeOf,
    now: () => clock,
    sleep: async () => {},
  });
}

beforeEach(() => {
  clock = new Date(START);
  useAgentDeps({ sleep: async () => {} });
});

test('eligibility_matches_contract_rules', () => {
  const accepted = ruling('Accepted');
  const rejected = ruling('Rejected');
  const cases: Array<[string, Block, Partial<ContractState>, Date, Action | null]> = [
    ['an approved block is released at once', block(0, 'Approved'), {}, START, 'release'],
    ['an approved block waits while the contract is paused', block(0, 'Approved'), { pausedUntil: LATER }, START, null],
    ['a pause that has ended no longer holds', block(0, 'Approved'), { pausedUntil: START }, START, 'release'],
    ['an accepted ruling waits for its window to close', delivered(0, { ruling: accepted }), {}, shift(WINDOW_END, -1), null],
    ['an accepted ruling is released once its window closes', delivered(0, { ruling: accepted }), {}, WINDOW_END, 'release'],
    [
      'an accepted ruling waits while the owner appeal is open',
      delivered(0, { ruling: accepted, appeal: appeal() }),
      {},
      shift(WINDOW_END, 1),
      null,
    ],
    [
      'an accepted ruling splits when its open appeal passes the deadline',
      delivered(0, { ruling: accepted, appeal: appeal() }),
      {},
      APPEAL_DEADLINE,
      'settle',
    ],
    [
      'an accepted appeal releases the block',
      delivered(0, { ruling: accepted, appeal: appeal({ outcome: 'Accepted', decisionId: APPEAL_DECISION_ID }) }),
      {},
      shift(WINDOW_END, 1),
      'release',
    ],
    [
      'a rejected owner appeal refunds the block',
      delivered(0, { ruling: accepted, appeal: appeal({ outcome: 'Rejected', decisionId: APPEAL_DECISION_ID }) }),
      {},
      shift(WINDOW_END, 1),
      'settle',
    ],
    ['a rejected ruling waits for its window to close', delivered(0, { ruling: rejected }), {}, shift(WINDOW_END, -1), null],
    ['a rejected ruling refunds once its window closes', delivered(0, { ruling: rejected }), {}, WINDOW_END, 'settle'],
    [
      'a rejected ruling waits while the payee appeal is open',
      delivered(0, { ruling: rejected, appeal: appeal({ byPayee: true }) }),
      {},
      shift(WINDOW_END, 1),
      null,
    ],
    [
      'an accepted payee appeal releases the block',
      delivered(0, { ruling: rejected, appeal: appeal({ byPayee: true, outcome: 'Accepted', decisionId: APPEAL_DECISION_ID }) }),
      {},
      shift(WINDOW_END, 1),
      'release',
    ],
    [
      'a rejected payee appeal refunds the block',
      delivered(0, { ruling: rejected, appeal: appeal({ byPayee: true, outcome: 'Rejected', decisionId: APPEAL_DECISION_ID }) }),
      {},
      shift(WINDOW_END, 1),
      'settle',
    ],
    ['a delivered block with no ruling waits for the decision deadline', delivered(0), {}, shift(DECISION_DEADLINE, -1), null],
    ['a delivered block with no ruling splits at the decision deadline', delivered(0), {}, DECISION_DEADLINE, 'settle'],
    ['a created block waits for its due time', block(0, 'Created'), {}, shift(DUE, -1), null],
    ['a created block is refunded at its due time', block(0, 'Created'), {}, DUE, 'cancel'],
    ['an accepted block without delivery waits for its due time', block(0, 'Accepted'), {}, shift(DUE, -1), null],
    ['an accepted block without delivery is refunded at its due time', block(0, 'Accepted'), {}, DUE, 'cancel'],
    ['a delivered block is never cancelled', delivered(0), {}, DUE, null],
    ['a created block is not called while the contract is paused', block(0, 'Created'), { pausedUntil: LATER }, DUE, null],
    ['a released block is final', block(0, 'Released'), {}, LATER, null],
    ['a refunded block is final', block(0, 'Refunded'), {}, LATER, null],
    ['a split block is final', block(0, 'Split'), {}, LATER, null],
  ];
  for (const [label, found, changes, now, expected] of cases) {
    assert.equal(eligibility(found, stateWith(changes), now), expected, label);
  }
});

test('split_eligible_only_after_deadline', () => {
  const noRuling = delivered(0);
  assert.equal(eligibility(noRuling, stateWith(), shift(DECISION_DEADLINE, -1)), null);
  assert.equal(eligibility(noRuling, stateWith(), DECISION_DEADLINE), 'settle');
  const openAppeal = delivered(1, { ruling: ruling('Accepted'), appeal: appeal() });
  assert.equal(eligibility(openAppeal, stateWith(), shift(APPEAL_DEADLINE, -1)), null);
  assert.equal(eligibility(openAppeal, stateWith(), APPEAL_DEADLINE), 'settle');
});

test('cancel_eligible_after_due', () => {
  for (const status of ['Created', 'Accepted'] as const) {
    assert.equal(eligibility(block(0, status), stateWith(), shift(DUE, -1)), null, `${status} before due`);
    assert.equal(eligibility(block(0, status), stateWith(), DUE), 'cancel', `${status} at due`);
  }
  assert.equal(eligibility(delivered(1), stateWith(), DUE), null, 'a delivered block is never cancelled');
});

test('runReleaseOnce pays an approved block once', async () => {
  const fake = chainFake([block(0, 'Approved')]);
  useContract(fake);
  const outcomes = await runReleaseOnce();
  assert.deepEqual(outcomes.map((o) => [o.id, o.action, o.outcome]), [[0, 'release', 'released']]);
  assert.deepEqual(fake.paid, [0]);
  assert.deepEqual(await runReleaseOnce(), [], 'a later run finds nothing to release');
});

test('two overlapping runs pay a block once', async () => {
  const fake = chainFake([block(0, 'Approved')]);
  useContract(fake);
  const [first, second] = await Promise.all([runReleaseOnce(), runReleaseOnce()]);
  const released = [...first, ...second].filter((o) => o.outcome === 'released');
  assert.equal(released.length, 1);
  assert.deepEqual(fake.paid, [0]);
});

test('runReleaseOnce releases only the blocks that are eligible', async () => {
  clock = shift(WINDOW_END, 60_000);
  const fake = chainFake([
    block(0, 'Approved'),
    delivered(1, { ruling: ruling('Accepted') }),
    delivered(2, { ruling: ruling('Accepted', LATER) }),
    block(3, 'Created', { due: LATER }),
    block(4, 'Released'),
    block(5, 'Created'),
  ]);
  useContract(fake);
  const outcomes = await runReleaseOnce();
  assert.deepEqual(outcomes.map((o) => [o.id, o.action, o.outcome]), [
    [0, 'release', 'released'],
    [1, 'release', 'released'],
    [5, 'cancel', 'refunded'],
  ]);
});

test('a release the node refuses is not retried, and it is reported failed with the contract error', async () => {
  const fake = chainFake([block(0, 'Approved')], { refuseWith: 'WrongStatus' });
  useContract(fake);
  const [outcome] = await runReleaseOnce();
  assert.equal(outcome.outcome, 'failed');
  assert.match(outcome.reason ?? '', /WrongStatus/);
  assert.equal(fake.sent.length, 1, 'a refused call is not sent again');
});

test('a transient error is retried, and the block is paid on the third attempt', async () => {
  const fake = chainFake([block(0, 'Approved')], { transientFailures: 2 });
  useContract(fake);
  const [outcome] = await runReleaseOnce();
  assert.equal(outcome.outcome, 'released');
  assert.equal(fake.sent.length, 3);
  assert.deepEqual(fake.paid, [0]);
});

test('a block that keeps failing transiently is reported failed after three retries', async () => {
  const fake = chainFake([block(0, 'Approved')], { transientFailures: 10 });
  useContract(fake);
  const [outcome] = await runReleaseOnce();
  assert.equal(outcome.outcome, 'failed');
  assert.match(outcome.reason ?? '', /socket hang up/);
  assert.equal(fake.sent.length, 4);
  assert.deepEqual(fake.paid, []);
});

test('released_outcome_from_events', async () => {
  // Each action's outcome comes from the event its own call logged.
  clock = shift(DECISION_DEADLINE, MINUTE_MS);
  const fake = chainFake([block(0, 'Approved'), delivered(1), block(2, 'Created')]);
  useContract(fake);
  const outcomes = await runReleaseOnce();
  assert.deepEqual(outcomes.map((o) => [o.id, o.action, o.outcome]), [
    [0, 'release', 'released'],
    [1, 'settle', 'split'],
    [2, 'cancel', 'refunded'],
  ]);
  assert.deepEqual(fake.paid, [0]);
});

test('a call that logs no matching event is reported failed, and nothing is paid', async () => {
  const fake = chainFake([block(0, 'Approved')], { silentSuccess: true });
  useContract(fake);
  const [outcome] = await runReleaseOnce();
  assert.equal(outcome.outcome, 'failed');
  assert.match(outcome.reason ?? '', /logged no Released of block 0/);
  assert.deepEqual(fake.paid, []);
});

test('a call that logs a Split for an approved block is reported failed, not released', async () => {
  const fake = chainFake([block(0, 'Approved')], { otherEvent: true });
  useContract(fake);
  const [outcome] = await runReleaseOnce();
  assert.equal(outcome.outcome, 'failed');
  assert.match(outcome.reason ?? '', /logged no Released of block 0/);
  assert.deepEqual(fake.paid, []);
});

test('an outcome that cannot be read is reported failed, and the block is not paid twice', async () => {
  const fake = chainFake([block(0, 'Approved')], { unreadableOutcomes: 1 });
  useContract(fake);
  const [first] = await runReleaseOnce();
  assert.equal(first.outcome, 'failed');
  assert.match(first.reason ?? '', /could not read the outcome/);
  assert.deepEqual(await runReleaseOnce(), [], 'the chain shows the block paid, so the next pass has nothing to do');
  assert.deepEqual(fake.paid, [0]);
});

test('backoff_prevents_repeat_calls', async () => {
  const base = shift(WINDOW_END, MINUTE_MS);
  clock = base;
  const fake = chainFake([delivered(0, { ruling: ruling('Accepted') }), block(1, 'Approved')], {
    deny: { 0: 'DailyCap' },
    refuse: { 1: 'WrongStatus' },
  });
  useContract(fake);
  const first = await runReleaseOnce();
  assert.deepEqual(first.map((o) => [o.id, o.outcome]), [
    [0, 'denied'],
    [1, 'failed'],
  ]);
  assert.equal(first[0].reason, 'DailyCap');
  assert.equal(fake.sent.length, 2);
  clock = new Date(base.getTime() + DENIAL_BACKOFF_MS - 1);
  assert.deepEqual(await runReleaseOnce(), [], 'one millisecond before 15 minutes, both blocks are still in backoff');
  assert.equal(fake.sent.length, 2, 'no call was sent during the backoff');
  clock = new Date(base.getTime() + DENIAL_BACKOFF_MS);
  const retry = await runReleaseOnce();
  assert.deepEqual(retry.map((o) => o.id), [0, 1]);
  assert.equal(fake.sent.length, 4);
});

test('loop_keeps_clear_of_deadlines', async () => {
  clock = shift(WINDOW_END, 10_000);
  const fake = chainFake([delivered(0, { ruling: ruling('Accepted') })]);
  useContract(fake);
  assert.deepEqual(await runReleaseOnce(), [], 'ten seconds after the window closes, the loop still waits');
  clock = shift(WINDOW_END, 30_000);
  const [outcome] = await runReleaseOnce();
  assert.equal(outcome.outcome, 'released');
});

test('overdueBlocks lists unpaid past-due blocks', async () => {
  const fake = chainFake([block(0, 'Created'), block(1, 'Accepted'), delivered(2), block(3, 'Created', { due: LATER })]);
  useContract(fake);
  const overdue = await overdueBlocks(START);
  assert.deepEqual(overdue.map((found) => found.id), [0, 1]);
});
