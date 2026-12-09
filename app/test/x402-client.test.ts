import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { encodePaymentRequiredHeader } from '@x402/core/http';
import type { PaymentRequired, PaymentRequirements } from '@x402/core/types';
import { CHAIN_ID, loadDeployRecord } from '../src/config.ts';
import { db, useDatabase } from '../src/db.ts';
import type { TransferState } from '../src/x402/chain-status.ts';
import { payForRecord } from '../src/x402/client.ts';
import type { FacilitatorClient } from '../src/x402/facilitator-client.ts';
import { useRecordDeps } from '../src/x402/record.ts';
import { createApp } from '../src/server.ts';
import { signedPayment } from './x402-fixtures.ts';

// The payee of a paid read is the owner account, the deploy record's admin. The sponsor and the sender are public test
// addresses; the sender key is a test value, not an account key.
const OWNER = loadDeployRecord().admin;
const SPONSOR = '35edpyAXu6hAAA9fnHfenqbUnTbBE8YJGUWjQPgXxN44KP6WtP';
const SENDER = '44Rt6Ck5ZtvHdDdjY3sH5kz2FbkxYrCWPmhaBMXY1pf9yrbegE';
const SENDER_KEY = '11'.repeat(32);
const HASH = 'cd'.repeat(32);
const FINAL: TransferState = { state: 'final', sender: SENDER, recipient: OWNER, amountMicroCcd: '100000', asset: 'CCD' };

let base = '';
let server: Server;
let settles = 0;

before(async () => {
  server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  useDatabase(':memory:');
  settles = 0;
  const facilitator: FacilitatorClient = {
    supported: async () => ({ network: CHAIN_ID, feePayer: SPONSOR }),
    verify: async () => ({ isValid: true, payer: SENDER }),
    settle: async () => {
      settles += 1;
      return { success: true, transaction: HASH, network: CHAIN_ID, payer: SENDER };
    },
  };
  useRecordDeps({ facilitator, chain: async () => FINAL });
});

function addReceipt(blockId: number): void {
  db()
    .prepare(
      `INSERT INTO receipts (block_id, payee, amount_micro_ccd, status, path, decision_id, appeal_decision_id,
                             delivery_hash, brief_hash, transaction_hash)
       VALUES (?, 'payee-test', '2000000', 'Released', 'accept', 'dec-1', NULL, 'delivery-hash', 'brief-hash', 'tx-release')`,
    )
    .run(blockId);
}

test('payForRecord completes the 402 round trip against the test server, using a fake facilitator', async () => {
  addReceipt(4);
  let asked: PaymentRequirements | undefined;
  const answer = await payForRecord({
    url: `${base}/api/v1/records/4`,
    createPayload: async (accepted) => {
      asked = accepted;
      const payload = await signedPayment({
        senderKeyHex: SENDER_KEY,
        sender: SENDER,
        payTo: accepted.payTo,
        amountMicroCcd: accepted.amount,
        sponsor: SPONSOR,
        nonce: 1n,
        expiry: Math.floor(Date.now() / 1000) + 100,
      });
      return { x402Version: 2, payload };
    },
  });
  assert.equal(answer.status, 200);
  assert.equal((answer.body as { blockId: number }).blockId, 4);
  assert.equal(answer.paymentResponse?.transaction, HASH);
  assert.equal(asked?.payTo, OWNER);
  assert.equal(asked?.extra?.feePayer, SPONSOR);
  assert.equal(settles, 1);
});

test('a first answer that is not 402 is returned unchanged', async () => {
  let asked = 0;
  const answer = await payForRecord({
    url: `${base}/api/v1/records/9`,
    createPayload: async () => {
      asked += 1;
      throw new Error('createPayload must not run');
    },
  });
  assert.deepEqual(answer, { status: 404, body: { error: 'record_not_found' } });
  assert.equal(asked, 0);
  assert.equal(settles, 0);
});

test('a 402 without accepts throws', async () => {
  const header = encodePaymentRequiredHeader({
    x402Version: 2,
    resource: { url: 'http://127.0.0.1/api/v1/records/4' },
    accepts: [],
  } as unknown as PaymentRequired);
  const stub = createServer((_request, response) => {
    response.writeHead(402, { 'content-type': 'application/json', 'PAYMENT-REQUIRED': header });
    response.end('{"error":"payment_required"}');
  });
  stub.listen(0, '127.0.0.1');
  await once(stub, 'listening');
  const { port } = stub.address() as AddressInfo;
  try {
    await assert.rejects(
      payForRecord({
        url: `http://127.0.0.1:${port}/api/v1/records/4`,
        createPayload: async () => {
          throw new Error('createPayload must not run');
        },
      }),
      /names no accepted payment/,
    );
  } finally {
    stub.closeAllConnections();
    await new Promise<void>((resolve) => stub.close(() => resolve()));
  }
});
