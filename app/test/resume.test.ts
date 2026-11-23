import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resumeProblems, toResumeView, type ResumeView } from '../src/resume.ts';

const JUDGE_A = '3nECVr1DQDue9LMkuCpPPa7UdU332u5EyXS78g8VdRaRkC5Eyp';

/** The chain as the smoke run left it: blocks A, B and C released, 15 CCD judged, nothing reserved, not paused. */
function stopped(): ResumeView {
  return {
    nextId: 3,
    pausedUntil: null,
    reservedMicroCcd: 0n,
    blocks: [
      { id: 0, status: 'Released' },
      { id: 1, status: 'Released' },
      { id: 2, status: 'Released' },
    ],
    ledger: [{ amountMicroCcd: 5_000_000n }, { amountMicroCcd: 10_000_000n }],
    adjudicators: [{ address: JUDGE_A, active: true }],
  };
}

test('the chain the run left can be resumed', () => {
  assert.deepEqual(resumeProblems(stopped(), JUDGE_A), []);
});

test('a block that is not released stops the resume', () => {
  const view = stopped();
  view.blocks[1] = { id: 1, status: 'Delivered' };
  assert.deepEqual(resumeProblems(view, JUDGE_A), ['block 1 is Delivered, expected Released']);
});

test('a pause, a reserve, another active judge, or another next id each stop the resume', () => {
  const view = stopped();
  view.pausedUntil = new Date('2026-11-24T06:00:00Z');
  view.reservedMicroCcd = 10_000_000n;
  view.adjudicators.push({ address: 'OTHER', active: true });
  view.nextId = 4;
  const problems = resumeProblems(view, JUDGE_A);
  assert.equal(problems.length, 4);
  assert.match(problems.join('\n'), /the contract is paused/);
  assert.match(problems.join('\n'), /10000000 micro CCD is reserved/);
  assert.match(problems.join('\n'), /judge A is not the only active judge/);
  assert.match(problems.join('\n'), /the next block id is 4/);
});

test('the view keeps only the chain fields the check reads', () => {
  const view = toResumeView({
    nextId: 3,
    pausedUntil: null,
    reservedMicroCcd: 0n,
    blocks: [
      { id: 0, status: 'Released' },
      { id: 1, status: 'Released' },
      { id: 2, status: 'Released' },
    ],
    ledger: [
      { at: new Date('2026-11-23T06:02:12Z'), amountMicroCcd: 5_000_000n },
      { at: new Date('2026-11-23T06:04:30Z'), amountMicroCcd: 10_000_000n },
    ],
    adjudicators: [{ address: JUDGE_A, active: true }],
  });
  assert.deepEqual(view, stopped());
});
