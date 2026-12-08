import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PAUSE_MS, pauseEndOk, pausePlanProblems, pauseStatus } from '../src/pause.ts';

const HOUR_MS = 3_600_000;
const SENT_AT = new Date('2026-11-28T05:30:00Z');

test('a pause lasts 72 hours, the same as the contract constant', () => {
  assert.equal(PAUSE_MS, 72 * HOUR_MS);
});

test('a new pause can be planned when the contract is not paused', () => {
  assert.deepEqual(pausePlanProblems(null, SENT_AT), []);
});

test('a pause that has already ended does not block a new one', () => {
  assert.deepEqual(pausePlanProblems(new Date('2026-11-28T04:00:00Z'), SENT_AT), []);
});

test('a pause still in force blocks a new plan and names the end time', () => {
  const problems = pausePlanProblems(new Date('2026-12-01T05:30:00Z'), SENT_AT);
  assert.deepEqual(problems, ['the contract is already paused until 2026-12-01T05:30:00.000Z']);
});

test('a pause end 72 hours after the call is accepted, within the tolerance', () => {
  assert.equal(pauseEndOk(new Date(SENT_AT.getTime() + PAUSE_MS), SENT_AT), true);
  assert.equal(pauseEndOk(new Date(SENT_AT.getTime() + PAUSE_MS + 5 * 60_000), SENT_AT), true);
});

test('a pause end that is not 72 hours after the call is refused', () => {
  assert.equal(pauseEndOk(new Date(SENT_AT.getTime() + HOUR_MS), SENT_AT), false);
  assert.equal(pauseEndOk(new Date(SENT_AT.getTime() + PAUSE_MS + 60 * 60_000), SENT_AT), false);
});

test('the status reports a pause in force with its time left', () => {
  const status = pauseStatus(new Date(SENT_AT.getTime() + PAUSE_MS), SENT_AT);
  assert.deepEqual(status, { paused: true, remainingMs: PAUSE_MS });
});

test('the status reports no pause once its end time has passed or none is set', () => {
  assert.deepEqual(pauseStatus(null, SENT_AT), { paused: false, remainingMs: 0 });
  assert.deepEqual(pauseStatus(new Date(SENT_AT.getTime() - 1), SENT_AT), { paused: false, remainingMs: 0 });
});
