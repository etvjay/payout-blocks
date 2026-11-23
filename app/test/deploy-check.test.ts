import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ContractState } from '../src/chain.ts';
import { stateProblems } from '../src/deploy-check.ts';

const ADMIN = '44Rt6Ck5ZtvHdDdjY3sH5kz2FbkxYrCWPmhaBMXY1pf9yrbegE';
const JUDGE_A = '3nECVr1DQDue9LMkuCpPPa7UdU332u5EyXS78g8VdRaRkC5Eyp';
// judgeB has no chain account until Task 14 creates it. The check compares addresses as text, so a test value does.
const JUDGE_B = 'TEST-JUDGE-B';
const VERIFIER_KEY = 'ab'.repeat(32);
const NOW = new Date('2026-11-23T10:00:00Z');

const RECORD = {
  admin: ADMIN,
  policyVersion: 3,
  perBlockMaxMicroCcd: 10_000_000,
  dailyCapMicroCcd: 20_000_000,
  verifierKeyPublic: VERIFIER_KEY,
  judgeA: JUDGE_A,
  judgeB: JUDGE_B,
};

/** The state a contract has straight after deployment: the settings the deploy record promises. */
function stateOf(overrides: Partial<ContractState> = {}): ContractState {
  return {
    admin: ADMIN,
    policyVersion: 3,
    pausedUntil: null,
    perBlockMaxMicroCcd: 10_000_000n,
    dailyCapMicroCcd: 20_000_000n,
    verifierKey: VERIFIER_KEY,
    adjudicators: [],
    nextId: 0,
    reservedMicroCcd: 0n,
    ledger: [],
    replayIds: [],
    blocks: [],
    ...overrides,
  };
}

test('a fresh contract that matches the record has no problems', () => {
  assert.deepEqual(stateProblems(stateOf(), RECORD, { fresh: true, now: NOW }), []);
});

test('the admin, policy version, caps, and verifier key are checked on every check', () => {
  const wrong: Array<[Partial<ContractState>, RegExp]> = [
    [{ admin: JUDGE_A }, /admin/],
    [{ policyVersion: 2 }, /policy version/],
    [{ perBlockMaxMicroCcd: 12_000_000n }, /per-block maximum/],
    [{ dailyCapMicroCcd: 30_000_000n }, /daily cap/],
    [{ verifierKey: 'cd'.repeat(32) }, /verifier key/],
  ];
  for (const fresh of [true, false]) {
    for (const [change, pattern] of wrong) {
      const state = stateOf({ ...change, nextId: fresh ? 0 : 3 });
      assert.match(stateProblems(state, RECORD, { fresh, now: NOW }).join(';'), pattern, `fresh ${fresh}: ${pattern}`);
    }
  }
});

test('a used contract may be paused or have its judges changed, so a non-fresh check ignores them', () => {
  const used = stateOf({
    nextId: 4,
    pausedUntil: new Date('2026-11-25T00:00:00Z'),
    adjudicators: [{ address: 'someone-else', active: true }],
  });
  assert.deepEqual(stateProblems(used, RECORD, { fresh: false, now: NOW }), []);
});

test('a fresh check requires an unpaused contract and only the recorded judges', () => {
  const cases: Array<[Partial<ContractState>, RegExp]> = [
    [{ pausedUntil: new Date('2026-11-25T00:00:00Z') }, /paused/],
    [{ adjudicators: [{ address: 'someone-else', active: true }] }, /someone-else/],
  ];
  for (const [change, pattern] of cases) {
    assert.match(stateProblems(stateOf(change), RECORD, { fresh: true, now: NOW }).join(';'), pattern);
  }
});

test('a pause that has already ended is not a problem', () => {
  const ended = stateOf({ pausedUntil: new Date('2026-11-22T12:00:00Z') });
  assert.deepEqual(stateProblems(ended, RECORD, { fresh: true, now: NOW }), []);
});

test('the two judges the record names may be registered on a fresh contract', () => {
  const judges = stateOf({ adjudicators: [{ address: JUDGE_A, active: true }, { address: JUDGE_B, active: true }] });
  assert.deepEqual(stateProblems(judges, RECORD, { fresh: true, now: NOW }), []);
});
