import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from '@x402/core/http';
import { CHAIN_ID, loadDeployRecord } from '../src/config.ts';
import { db, useDatabase } from '../src/db.ts';
import { createApp } from '../src/server.ts';
import type { TransferState } from '../src/x402/chain-status.ts';
import type { FacilitatorClient } from '../src/x402/facilitator-client.ts';
import { useRecordDeps } from '../src/x402/record.ts';
import { paymentPayload, signedPayment } from './x402-fixtures.ts';

// The payee of a paid read is the owner account, the deploy record's admin. The sponsor is the second account the
// facilitator holds. Both are public addresses; the sender key is a test value, not an account key.
const OWNER = loadDeployRecord().admin;
const SPONSOR = '35edpyAXu6hAAA9fnHfenqbUnTbBE8YJGUWjQPgXxN44KP6WtP';
const SENDER = '44Rt6Ck5ZtvHdDdjY3sH5kz2FbkxYrCWPmhaBMXY1pf9yrbegE';
const SENDER_KEY = '11'.repeat(32);
const HASH = 'cd'.repeat(32);
const FINAL: TransferState = { state: 'final', sender: SENDER, recipient: OWNER, amountMicroCcd: '100000', asset: 'CCD' };

type Calls = { supported: number; verify: number; settle: number; chain: string[] };
type Reply = { status: number; headers: Headers; body: unknown };

let base = '';
let server: Server;

before(async () => {
  server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => useDatabase(':memory:'));

/** Installs fake facilitator and chain calls, and returns the count of every call. */
function useFakes(): Calls {
  const calls: Calls = { supported: 0, verify: 0, settle: 0, chain: [] };
  const facilitator: FacilitatorClient = {
    supported: async () => {
      calls.supported += 1;
      return { network: CHAIN_ID, feePayer: SPONSOR };
    },
    verify: async () => {
      calls.verify += 1;
      return { isValid: true, payer: SENDER };
    },
    settle: async () => {
      calls.settle += 1;
      return { success: true, transaction: HASH, network: CHAIN_ID, payer: SENDER };
    },
  };
  useRecordDeps({
    facilitator,
    chain: async (hash) => {
      calls.chain.push(hash);
      return FINAL;
    },
  });
  return calls;
}

function addReceipt(blockId: number): void {
  db()
    .prepare(
      `INSERT INTO receipts (block_id, payee, amount_micro_ccd, status, path, decision_id, appeal_decision_id,
                             delivery_hash, brief_hash, transaction_hash)
       VALUES (?, 'payee-test', '2000000', 'Released', 'accept', 'dec-1', NULL, 'delivery-hash', 'brief-hash', 'tx-release')`,
    )
    .run(blockId);
}

/** Sends a GET and parses the body when the answer is JSON. */
async function get(path: string, headers: Record<string, string> = {}): Promise<Reply> {
  const response = await fetch(`${base}${path}`, { headers });
  const text = await response.text();
  const isJson = (response.headers.get('content-type') ?? '').includes('application/json');
  return { status: response.status, headers: response.headers, body: isJson ? JSON.parse(text) : text };
}

test('GET record answers 404 for a block with no receipts row', async () => {
  const calls = useFakes();
  const reply = await get('/api/v1/records/4');
  assert.equal(reply.status, 404);
  assert.deepEqual(reply.body, { error: 'record_not_found' });
  assert.deepEqual(calls, { supported: 0, verify: 0, settle: 0, chain: [] });
});

test('GET record answers 402 whose PAYMENT-REQUIRED header decodes to amount 100000, asset CCD, the owner payTo, and the fee payer', async () => {
  addReceipt(4);
  useFakes();
  const reply = await get('/api/v1/records/4');
  assert.equal(reply.status, 402);
  assert.deepEqual(reply.body, { error: 'payment_required' });
  const required = decodePaymentRequiredHeader(reply.headers.get('PAYMENT-REQUIRED') ?? '');
  assert.equal(required.resource?.url, `${base}/api/v1/records/4`);
  assert.equal(required.accepts.length, 1);
  const [accepted] = required.accepts;
  assert.equal(accepted.scheme, 'exact');
  assert.equal(accepted.network, CHAIN_ID);
  assert.equal(accepted.asset, 'CCD');
  assert.equal(accepted.amount, '100000');
  assert.equal(accepted.payTo, OWNER);
  assert.equal(accepted.maxTimeoutSeconds, 120);
  assert.equal(accepted.extra?.feePayer, SPONSOR);
});

test('GET record answers 200 with PAYMENT-RESPONSE after a settled payment', async () => {
  addReceipt(4);
  const calls = useFakes();
  const first = await get('/api/v1/records/4');
  const [accepted] = decodePaymentRequiredHeader(first.headers.get('PAYMENT-REQUIRED') ?? '').accepts;
  const signed = await signedPayment({
    senderKeyHex: SENDER_KEY,
    sender: SENDER,
    payTo: OWNER,
    amountMicroCcd: '100000',
    sponsor: SPONSOR,
    nonce: 1n,
    expiry: Math.floor(Date.now() / 1000) + 600,
  });
  const envelope = { ...paymentPayload(accepted, signed), resource: { url: `${base}/api/v1/records/4` } };
  const header = Buffer.from(JSON.stringify(envelope)).toString('base64');
  const paid = await get('/api/v1/records/4', { 'PAYMENT-SIGNATURE': header });
  assert.equal(paid.status, 200);
  assert.equal((paid.body as { blockId: number }).blockId, 4);
  assert.equal((paid.body as { payment: { transactionHash: string } }).payment.transactionHash, HASH);
  const response = decodePaymentResponseHeader(paid.headers.get('PAYMENT-RESPONSE') ?? '');
  assert.equal(response.success, true);
  assert.equal(response.transaction, HASH);
  assert.equal(response.payer, SENDER);
  assert.equal(calls.settle, 1);
  assert.deepEqual(calls.chain, [HASH]);
});

test('malformed block id and header answer 400 with no facilitator call', async () => {
  addReceipt(4);
  const calls = useFakes();
  for (const id of ['abc', '-1', '1.5', '99999999999999999999']) {
    const reply = await get(`/api/v1/records/${id}`);
    assert.equal(reply.status, 400, `block id ${id}`);
    assert.deepEqual(reply.body, { error: 'the block id must be a whole number' }, `block id ${id}`);
  }
  const header = await get('/api/v1/records/4', { 'PAYMENT-SIGNATURE': 'not base64 json!!' });
  assert.equal(header.status, 400);
  assert.deepEqual(header.body, { error: 'malformed_payment' });
  assert.deepEqual(calls, { supported: 0, verify: 0, settle: 0, chain: [] });
});
