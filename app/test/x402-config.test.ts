import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as config from '../src/config.ts';
import { db, useDatabase } from '../src/db.ts';

test('settle timeout exceeds the finalization wait', () => {
  // The facilitator may still be waiting for finality when the record server gives up. A shorter timeout marks a payment
  // failed while its transfer may still land.
  assert.ok(
    config.X402_SETTLE_TIMEOUT_MS > config.X402_FINALIZATION_WAIT_MS,
    'the settle timeout must outlast the finalization wait',
  );
});

test('payment table keeps one row per key and reads back what was written', () => {
  useDatabase(':memory:');
  const row = {
    key: 'sender-test:7',
    block_id: 4,
    sender: 'sender-test',
    nonce: '7',
    amount_micro_ccd: '100000',
    expires_at: 1_765_000_000,
    state: 'settling',
    tx_hash: null,
    reason: null,
    created_at: '2026-12-09T08:00:00Z',
    updated_at: '2026-12-09T08:00:00Z',
  };
  const columns = Object.keys(row).join(', ');
  const marks = Object.keys(row).map(() => '?').join(', ');
  const insert = `INSERT INTO x402_payments (${columns}) VALUES (${marks})`;
  db().prepare(insert).run(...Object.values(row));
  const stored = db().prepare('SELECT * FROM x402_payments WHERE key = ?').get(row.key);
  assert.deepEqual({ ...stored }, row);
  assert.throws(() => db().prepare(insert).run(...Object.values(row)), /UNIQUE constraint failed/);
});
