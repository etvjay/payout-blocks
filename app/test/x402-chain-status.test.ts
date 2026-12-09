import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadDeployRecord } from '../src/config.ts';
import { isNotFound, statusOf } from '../src/x402/chain-status.ts';

/** A status captured from testnet, in the plain JSON form that transferStatus produces. */
function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8'));
}

test('maps a finalized transfer', () => {
  // The spike paid 0.1 CCD from the owner to judge A (tx 60ea97b4...). The parties come from the deploy record, not the mapping.
  const deploy = loadDeployRecord();
  assert.deepEqual(statusOf(fixture('x402-transfer-finalized.json')), {
    state: 'final',
    sender: deploy.admin,
    recipient: deploy.judgeA,
    amountMicroCcd: '100000',
    asset: 'CCD',
  });
});

test('maps a failed transaction to failed', () => {
  // A spike gate call that the contract rejected on chain (tx 4611d088...), finalized with a reject reason.
  assert.deepEqual(statusOf(fixture('x402-tx-failed.json')), { state: 'failed' });
});

test('maps a known but unfinalized transaction to pending', () => {
  assert.deepEqual(statusOf({ status: 'received' }), { state: 'pending' });
  assert.deepEqual(
    statusOf({
      status: 'committed',
      outcomes: [{ blockHash: 'b', summary: { transactionType: 'transfer', sender: 'a', transfer: { to: 'c', amount: '100000' } } }],
    }),
    { state: 'pending' },
  );
});

test('maps an unknown hash to unknown', () => {
  // The node answers a hash it has never seen with NOT_FOUND, as captured for the all-zero hash on testnet.
  const notFound = Object.assign(new Error('transaction not found.'), { name: 'RpcError', code: 'NOT_FOUND' });
  assert.equal(isNotFound(notFound), true);
  assert.deepEqual(statusOf(null), { state: 'unknown' });
});

test('a network error is not an unknown hash', () => {
  assert.equal(isNotFound(new Error('connect ECONNREFUSED 127.0.0.1:20000')), false);
});

test('a finalized item whose summary this SDK cannot read stays pending, never unknown', () => {
  assert.deepEqual(statusOf({ status: 'finalized', outcome: { blockHash: 'b', summary: null } }), { state: 'pending' });
});

test('an item status this SDK does not name stays pending', () => {
  assert.deepEqual(statusOf({ status: 'some-future-status' }), { state: 'pending' });
});
