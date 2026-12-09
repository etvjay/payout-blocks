import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { PaymentRequirements, SettleResponse } from '@x402/core/types';
import { CHAIN_ID } from '../src/config.ts';
import { useDatabase } from '../src/db.ts';
import type { TransferState } from '../src/x402/chain-status.ts';
import { FacilitatorUnavailable, type FacilitatorClient } from '../src/x402/facilitator-client.ts';
import type { RecordBody } from '../src/x402/record-content.ts';
import { type Answer, createRecordHandler, type RecordDeps } from '../src/x402/record.ts';
import { findPayment, insertSettling, markFailed, markFinal, markSubmitted, paymentKey } from '../src/x402/store.ts';
import { paymentPayload, signedPayment } from './x402-fixtures.ts';

// Public testnet addresses from the v3 deploy record and the spike fixtures. The sender key is a test value, not an account key.
const SPONSOR = '35edpyAXu6hAAA9fnHfenqbUnTbBE8YJGUWjQPgXxN44KP6WtP';
const SENDER = '44Rt6Ck5ZtvHdDdjY3sH5kz2FbkxYrCWPmhaBMXY1pf9yrbegE';
const PAY_TO = '3nECVr1DQDue9LMkuCpPPa7UdU332u5EyXS78g8VdRaRkC5Eyp';
const SENDER_KEY = '11'.repeat(32);
const NOW_S = 1_765_000_000;
const KEY = paymentKey(SENDER, '1');
const FINAL_MATCH: TransferState = { state: 'final', sender: SENDER, recipient: PAY_TO, amountMicroCcd: '100000', asset: 'CCD' };
const hashOf = (letter: string): string => letter.repeat(64);
const HASH = hashOf('a');
const resourceOf = (blockId: number): string => `http://127.0.0.1:3000/api/v1/records/${blockId}`;

const RECORD: RecordBody = {
  blockId: 4,
  payee: 'payee-test',
  amountMicroCcd: '10000000',
  status: 'Released',
  path: 'accepted',
  decisionId: 'decision-test',
  appealDecisionId: null,
  deliveryHash: 'delivery-hash-test',
  briefHash: 'brief-hash-test',
  transactionHash: 'release-hash-test',
  judgment: { modelId: 'model-test', promptVersion: 'prompt-test', temperature: 0, evidenceHash: 'evidence-hash-test' },
};

beforeEach(() => useDatabase(':memory:'));

function requirementsFor(feePayer: string): PaymentRequirements {
  return { scheme: 'exact', network: CHAIN_ID, asset: 'CCD', amount: '100000', payTo: PAY_TO, maxTimeoutSeconds: 120, extra: { feePayer } } as PaymentRequirements;
}

type Calls = { supported: number; verify: number; settle: number; chain: string[] };

/** Fake facilitator and chain. Each call is counted; overrides replace the default answer. */
function harness(options: { noRecord?: boolean; facilitator?: Partial<FacilitatorClient>; chain?: (hash: string) => Promise<TransferState> } = {}) {
  const calls: Calls = { supported: 0, verify: 0, settle: 0, chain: [] };
  const defaults: FacilitatorClient = {
    supported: async () => ({ network: CHAIN_ID, feePayer: SPONSOR }),
    verify: async () => ({ isValid: true, payer: SENDER }),
    settle: async () => ({ success: true, transaction: HASH, network: CHAIN_ID, payer: SENDER }),
  };
  const impl: FacilitatorClient = { ...defaults, ...options.facilitator } as FacilitatorClient;
  const facilitator: FacilitatorClient = {
    supported: () => {
      calls.supported += 1;
      return impl.supported();
    },
    verify: (payload, requirements) => {
      calls.verify += 1;
      return impl.verify(payload, requirements);
    },
    settle: (payload, requirements) => {
      calls.settle += 1;
      return impl.settle(payload, requirements);
    },
  };
  const deps: RecordDeps = {
    facilitator,
    chain: async (hash) => {
      calls.chain.push(hash);
      return options.chain ? options.chain(hash) : FINAL_MATCH;
    },
    recordFor: (blockId) => (options.noRecord ? undefined : { ...RECORD, blockId }),
    store: { findPayment, insertSettling, markSubmitted, markFinal, markFailed },
    requirementsFor,
    now: () => new Date(NOW_S * 1000),
  };
  return { handler: createRecordHandler(deps), calls };
}

type Handler = ReturnType<typeof createRecordHandler>;

function ask(handler: Handler, blockId: number, signatureHeader?: string): Promise<Answer> {
  return handler({ blockId, signatureHeader, requestUrl: resourceOf(blockId) });
}

type HeaderOptions = { blockId?: number; nonce?: bigint; expiry?: number; sender?: string; accepted?: Partial<PaymentRequirements> };

/** A PAYMENT-SIGNATURE header: a signed sponsored transfer in a payload that names the block's record URL. */
async function headerFor(options: HeaderOptions = {}): Promise<string> {
  const issued = requirementsFor(SPONSOR);
  const signed = await signedPayment({
    senderKeyHex: SENDER_KEY,
    sender: options.sender ?? SENDER,
    payTo: PAY_TO,
    amountMicroCcd: '100000',
    sponsor: SPONSOR,
    nonce: options.nonce ?? 1n,
    expiry: options.expiry ?? NOW_S + 100,
  });
  const accepted = { ...issued, ...options.accepted } as PaymentRequirements;
  const envelope = { ...paymentPayload(accepted, signed), resource: { url: resourceOf(options.blockId ?? 4) } };
  return Buffer.from(JSON.stringify(envelope)).toString('base64');
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function until(condition: () => boolean): Promise<void> {
  for (let turn = 0; turn < 1000 && !condition(); turn += 1) await new Promise((done) => setImmediate(done));
  assert.ok(condition(), 'the condition was never reached');
}

test('returns 404 without asking for payment when no receipts row exists', async () => {
  const h = harness({ noRecord: true });
  assert.deepEqual(await ask(h.handler, 4), { status: 404, body: { error: 'record_not_found' } });
  assert.deepEqual(await ask(h.handler, 4, await headerFor()), { status: 404, body: { error: 'record_not_found' } });
  assert.deepEqual(h.calls, { supported: 0, verify: 0, settle: 0, chain: [] });
});

test('answers 402 with requirements when no payment is sent', async () => {
  const h = harness();
  const answer = (await ask(h.handler, 4)) as Extract<Answer, { status: 402 }>;
  assert.equal(answer.status, 402);
  assert.deepEqual(answer.body, { error: 'payment_required' });
  assert.deepEqual(answer.paymentRequired?.accepts, [requirementsFor(SPONSOR)]);
  assert.equal(answer.paymentRequired?.resource?.url, resourceOf(4));
  assert.deepEqual(h.calls, { supported: 1, verify: 0, settle: 0, chain: [] });
});

test('answers 503 when supported() is unreachable and no payment is sent', async () => {
  const h = harness({
    facilitator: {
      supported: async () => {
        throw new FacilitatorUnavailable('down');
      },
    },
  });
  assert.deepEqual(await ask(h.handler, 4), { status: 503, body: { error: 'facilitator_unavailable' } });
  assert.equal(h.calls.verify, 0);
});

test('answers 400 for a signature header that is not base64 JSON', async () => {
  const h = harness();
  const headers = ['not base64 json!!', Buffer.from('[]').toString('base64'), Buffer.from('{"accepted":{}}').toString('base64')];
  for (const header of headers) {
    assert.deepEqual(await ask(h.handler, 4, header), { status: 400, body: { error: 'malformed_payment' } });
  }
  assert.deepEqual(h.calls, { supported: 0, verify: 0, settle: 0, chain: [] });
});

test('refuses an envelope that names another block (402 resource_mismatch, no verify)', async () => {
  const h = harness();
  assert.deepEqual(await ask(h.handler, 4, await headerFor({ blockId: 7 })), { status: 402, body: { error: 'resource_mismatch' } });
  assert.equal(h.calls.verify, 0);
  assert.equal(h.calls.settle, 0);
});

test('refuses requirements that differ from the issued ones (402 requirements_mismatch, no verify)', async () => {
  const h = harness();
  assert.deepEqual(await ask(h.handler, 4, await headerFor({ accepted: { amount: '200000' } })), {
    status: 402,
    body: { error: 'requirements_mismatch' },
  });
  assert.equal(h.calls.verify, 0);
  assert.equal(h.calls.settle, 0);
});

test('returns the verify reason and stores no key when verify is invalid', async () => {
  const h = harness({ facilitator: { verify: async () => ({ isValid: false, invalidReason: 'transaction_expired', payer: SENDER }) } });
  assert.deepEqual(await ask(h.handler, 4, await headerFor()), {
    status: 402,
    body: { error: 'payment_invalid', reason: 'transaction_expired' },
  });
  assert.equal(findPayment(KEY), undefined);
  assert.equal(h.calls.settle, 0);
});

test('answers 503 and stores no key when verify is unreachable', async () => {
  const h = harness({
    facilitator: {
      verify: async () => {
        throw new FacilitatorUnavailable('down');
      },
    },
  });
  assert.deepEqual(await ask(h.handler, 4, await headerFor()), { status: 503, body: { error: 'facilitator_unavailable' } });
  assert.equal(findPayment(KEY), undefined);
  assert.equal(h.calls.settle, 0);
});

test('settles once and serves the record with PAYMENT-RESPONSE data', async () => {
  const h = harness();
  assert.deepEqual(await ask(h.handler, 4, await headerFor()), {
    status: 200,
    body: { ...RECORD, payment: { network: CHAIN_ID, transactionHash: HASH } },
    paymentResponse: { success: true, transaction: HASH, network: CHAIN_ID, payer: SENDER },
  });
  assert.equal(h.calls.settle, 1);
  assert.equal(findPayment(KEY)?.state, 'final');
});

test('refuses a final key with payment_already_used and no second settle', async () => {
  const h = harness();
  const header = await headerFor();
  assert.equal((await ask(h.handler, 4, header)).status, 200);
  assert.deepEqual(await ask(h.handler, 4, header), { status: 402, body: { error: 'payment_already_used' } });
  assert.equal(h.calls.settle, 1);
});

test('shares one settle and one answer between identical requests in flight', async () => {
  const gate = deferred<SettleResponse>();
  const h = harness({ facilitator: { settle: () => gate.promise } });
  const header = await headerFor();
  const first = ask(h.handler, 4, header);
  const second = ask(h.handler, 4, header);
  await until(() => h.calls.settle === 1);
  gate.resolve({ success: true, transaction: HASH, network: CHAIN_ID, payer: SENDER });
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.status, 200);
  assert.deepEqual(b, a);
  assert.equal(h.calls.settle, 1);
  assert.equal(h.calls.verify, 1);
});

test('marks a failed on-chain transfer failed and answers 402', async () => {
  const h = harness({ chain: async () => ({ state: 'failed' }) });
  const header = await headerFor();
  assert.deepEqual(await ask(h.handler, 4, header), { status: 402, body: { error: 'payment_failed', reason: 'payment_failed' } });
  assert.equal(findPayment(KEY)?.state, 'failed');
  assert.deepEqual(await ask(h.handler, 4, header), { status: 402, body: { error: 'payment_failed', reason: 'payment_failed' } });
  assert.equal(h.calls.settle, 1);
});

test('marks a settle without a hash failed and refuses the same payload', async () => {
  const h = harness({
    facilitator: {
      settle: async () => ({ success: false, errorReason: 'transaction_expired', transaction: '', network: CHAIN_ID, payer: SENDER }),
    },
  });
  const header = await headerFor();
  assert.deepEqual(await ask(h.handler, 4, header), { status: 402, body: { error: 'payment_failed', reason: 'transaction_expired' } });
  assert.equal(findPayment(KEY)?.state, 'failed');
  assert.equal(findPayment(KEY)?.reason, 'transaction_expired');
  assert.deepEqual(await ask(h.handler, 4, header), { status: 402, body: { error: 'payment_failed', reason: 'transaction_expired' } });
  assert.equal(h.calls.settle, 1);
});

test('keeps the key settling when the facilitator is unreachable at settle, then answers 402 settle_interrupted', async () => {
  const h = harness({
    facilitator: {
      settle: async () => {
        throw new FacilitatorUnavailable('down');
      },
    },
  });
  const header = await headerFor();
  assert.deepEqual(await ask(h.handler, 4, header), { status: 503, body: { error: 'facilitator_unavailable' } });
  assert.equal(findPayment(KEY)?.state, 'settling');
  assert.deepEqual(await ask(h.handler, 4, header), { status: 402, body: { error: 'payment_failed', reason: 'settle_interrupted' } });
  assert.equal(findPayment(KEY)?.state, 'failed');
  assert.equal(h.calls.settle, 1);
});

test('resumes a submitted payment after restart', async () => {
  const cases = [
    { nonce: '2', letter: 'a', expiresAt: NOW_S + 100 },
    { nonce: '3', letter: 'b', expiresAt: NOW_S + 100 },
    { nonce: '4', letter: 'c', expiresAt: NOW_S + 100 },
    { nonce: '5', letter: 'd', expiresAt: NOW_S - 10 },
    { nonce: '6', letter: 'e', expiresAt: NOW_S + 100 },
  ];
  const states: Record<string, TransferState> = {
    [hashOf('a')]: FINAL_MATCH,
    [hashOf('b')]: { state: 'failed' },
    [hashOf('c')]: { state: 'pending' },
    [hashOf('d')]: { state: 'unknown' },
    [hashOf('e')]: { state: 'unknown' },
  };
  const h = harness({ chain: async (hash) => states[hash] ?? { state: 'unknown' } });
  for (const c of cases) {
    const key = paymentKey(SENDER, c.nonce);
    insertSettling({ key, blockId: 4, sender: SENDER, nonce: c.nonce, amountMicroCcd: '100000', expiresAt: c.expiresAt });
    markSubmitted(key, hashOf(c.letter));
  }
  const request = async (nonce: string, expiry: number) => ask(h.handler, 4, await headerFor({ nonce: BigInt(nonce), expiry }));

  assert.deepEqual(await request('2', NOW_S + 100), {
    status: 200,
    body: { ...RECORD, payment: { network: CHAIN_ID, transactionHash: hashOf('a') } },
    paymentResponse: { success: true, transaction: hashOf('a'), network: CHAIN_ID, payer: SENDER },
  });
  assert.deepEqual(await request('2', NOW_S + 100), { status: 402, body: { error: 'payment_already_used' } });
  assert.deepEqual(await request('3', NOW_S + 100), { status: 402, body: { error: 'payment_failed', reason: 'payment_failed' } });
  assert.deepEqual(await request('4', NOW_S + 100), { status: 503, body: { error: 'payment_pending', transactionHash: hashOf('c') } });
  assert.deepEqual(await request('5', NOW_S - 10), { status: 402, body: { error: 'payment_failed', reason: 'not_submitted' } });
  assert.deepEqual(await request('6', NOW_S + 100), { status: 503, body: { error: 'payment_pending', transactionHash: hashOf('e') } });
  assert.equal(h.calls.settle, 0);
  assert.equal(h.calls.verify, 0);
  assert.deepEqual(h.calls.chain, [hashOf('a'), hashOf('b'), hashOf('c'), hashOf('d'), hashOf('e')]);
  assert.equal(findPayment(paymentKey(SENDER, '2'))?.state, 'final');
  assert.equal(findPayment(paymentKey(SENDER, '3'))?.state, 'failed');
  assert.equal(findPayment(paymentKey(SENDER, '4'))?.state, 'submitted');
  assert.equal(findPayment(paymentKey(SENDER, '5'))?.state, 'failed');
  assert.equal(findPayment(paymentKey(SENDER, '6'))?.state, 'submitted');
});

test('refuses a final transfer whose on-chain amount differs (402 on_chain_mismatch)', async () => {
  const h = harness({ chain: async () => ({ state: 'final', sender: SENDER, recipient: PAY_TO, amountMicroCcd: '200000', asset: 'CCD' }) });
  assert.deepEqual(await ask(h.handler, 4, await headerFor()), { status: 402, body: { error: 'payment_failed', reason: 'on_chain_mismatch' } });
  assert.equal(findPayment(KEY)?.state, 'failed');
  assert.equal(findPayment(KEY)?.reason, 'on_chain_mismatch');
});

test('refuses a stored payment key sent for another block (402 resource_mismatch, no settle)', async () => {
  const h = harness();
  assert.equal((await ask(h.handler, 4, await headerFor())).status, 200);
  assert.deepEqual(await ask(h.handler, 5, await headerFor({ blockId: 5 })), { status: 402, body: { error: 'resource_mismatch' } });
  assert.equal(h.calls.settle, 1);
});

test('a chain read that throws leaves the payment submitted and answers 503 with the hash', async () => {
  const h = harness({
    chain: async () => {
      throw new Error('gRPC unavailable');
    },
  });
  assert.deepEqual(await ask(h.handler, 4, await headerFor()), { status: 503, body: { error: 'payment_pending', transactionHash: HASH } });
  assert.equal(findPayment(KEY)?.state, 'submitted');
  assert.equal(h.calls.settle, 1);
});

test('refuses a second payload for a payment already in flight (503 payment_in_progress)', async () => {
  const gate = deferred<SettleResponse>();
  const h = harness({ facilitator: { settle: () => gate.promise } });
  const first = ask(h.handler, 4, await headerFor({ expiry: NOW_S + 100 }));
  const second = await ask(h.handler, 4, await headerFor({ expiry: NOW_S + 101 }));
  assert.deepEqual(second, { status: 503, body: { error: 'payment_in_progress' } });
  await until(() => h.calls.settle === 1);
  gate.resolve({ success: true, transaction: HASH, network: CHAIN_ID, payer: SENDER });
  assert.equal((await first).status, 200);
  assert.equal(h.calls.settle, 1);
});
