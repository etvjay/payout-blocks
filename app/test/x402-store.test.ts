import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { useDatabase } from '../src/db.ts';
import { findPayment, insertSettling, markFailed, markFinal, markSubmitted, paymentKey } from '../src/x402/store.ts';

const SENDER = 'sender-test';
const EXPIRES = 1_765_000_000;

function settle(nonce: string): string {
  const key = paymentKey(SENDER, nonce);
  insertSettling({ key, blockId: 4, sender: SENDER, nonce, amountMicroCcd: '100000', expiresAt: EXPIRES });
  return key;
}

beforeEach(() => useDatabase(':memory:'));

test('insert then find returns the settling payment', () => {
  const key = settle('1');
  assert.deepEqual(findPayment(key), {
    key,
    blockId: 4,
    sender: SENDER,
    nonce: '1',
    amountMicroCcd: '100000',
    expiresAt: EXPIRES,
    state: 'settling',
    txHash: null,
    reason: null,
  });
});

test('a second insert of the same key throws', () => {
  settle('1');
  assert.throws(() => settle('1'), /UNIQUE constraint failed/);
});

test('a key that does not name its sender and nonce is refused', () => {
  assert.throws(
    () => insertSettling({ key: 'other:1', blockId: 4, sender: SENDER, nonce: '1', amountMicroCcd: '100000', expiresAt: EXPIRES }),
    /does not match/,
  );
});

test('submitted is reachable only from settling', () => {
  const sent = settle('1');
  markSubmitted(sent, 'hash-1');
  assert.equal(findPayment(sent)?.state, 'submitted');
  assert.equal(findPayment(sent)?.txHash, 'hash-1');
  assert.throws(() => markSubmitted(sent, 'hash-2'), /cannot move to submitted/);

  const failed = settle('2');
  markFailed(failed, 'refused');
  assert.throws(() => markSubmitted(failed, 'hash-3'), /cannot move to submitted/);
  assert.equal(findPayment(failed)?.state, 'failed');
});

test('final needs a submitted payment', () => {
  const key = settle('5');
  assert.throws(() => markFinal(key), /cannot move to final/);
  assert.equal(findPayment(key)?.state, 'settling');
});

test('final and failed cannot move', () => {
  const done = settle('3');
  markSubmitted(done, 'hash-4');
  markFinal(done);
  assert.equal(findPayment(done)?.state, 'final');
  assert.throws(() => markFailed(done, 'late'), /cannot move to failed/);
  assert.throws(() => markFinal(done), /cannot move to final/);
  assert.equal(findPayment(done)?.state, 'final');

  const refused = settle('4');
  markFailed(refused, 'expired');
  assert.throws(() => markFailed(refused, 'again'), /cannot move to failed/);
  assert.throws(() => markFinal(refused), /cannot move to final/);
  assert.equal(findPayment(refused)?.reason, 'expired');
});

test('failed keeps the hash of a submitted transfer', () => {
  const key = settle('6');
  markSubmitted(key, 'hash-6');
  markFailed(key, 'transfer rejected');
  const found = findPayment(key);
  assert.deepEqual({ state: found?.state, txHash: found?.txHash, reason: found?.reason }, {
    state: 'failed',
    txHash: 'hash-6',
    reason: 'transfer rejected',
  });
});
