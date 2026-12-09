import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FacilitatorConcordiumSigner } from '@x402/concordium';
import { ExactConcordiumScheme } from '@x402/concordium/exact/facilitator';
import type { PaymentPayload, PaymentRequirements } from '@x402/core/types';
import { CHAIN_ID } from '../src/config.ts';
import { paymentPayload, signedPayment } from './x402-fixtures.ts';

// Public testnet addresses from the v3 deploy record and the spike fixtures. The sender key is a test value, not an account key.
const SPONSOR = '35edpyAXu6hAAA9fnHfenqbUnTbBE8YJGUWjQPgXxN44KP6WtP';
const SENDER = '44Rt6Ck5ZtvHdDdjY3sH5kz2FbkxYrCWPmhaBMXY1pf9yrbegE';
const PAY_TO = '3nECVr1DQDue9LMkuCpPPa7UdU332u5EyXS78g8VdRaRkC5Eyp';
const SENDER_KEY = '11'.repeat(32);

/** Holds only the sponsor. Every chain call throws, so a check that needs the chain fails loudly. */
function offlineSigner(address: string): FacilitatorConcordiumSigner {
  const offline = async (): Promise<never> => {
    throw new Error('offline');
  };
  return {
    getAddress: () => address,
    getNetwork: () => CHAIN_ID,
    getAccountInfo: offline,
    addSponsorSignature: offline,
    submitTransaction: offline,
    waitForFinalization: offline,
    getTokenBalance: offline,
    getTokenDecimals: offline,
  };
}

function facilitator(): ExactConcordiumScheme {
  return new ExactConcordiumScheme({
    signer: offlineSigner(SPONSOR),
    requireFinalization: true,
    finalizationTimeoutMs: 120_000,
    maxExpiryOffsetSeconds: 600,
  });
}

function requirements(feePayer = SPONSOR): PaymentRequirements {
  return {
    scheme: 'exact',
    network: CHAIN_ID,
    asset: 'CCD',
    amount: '100000',
    payTo: PAY_TO,
    maxTimeoutSeconds: 120,
    extra: { feePayer },
  } as PaymentRequirements;
}

/** A payment as the client would sign it, with the sender, sponsor, expiry, and fee payer under test. */
async function payment(
  options: { sender?: string; sponsor?: string; expiry?: number; feePayer?: string } = {},
): Promise<{ payload: PaymentPayload; requirements: PaymentRequirements }> {
  const req = requirements(options.feePayer);
  const signed = await signedPayment({
    senderKeyHex: SENDER_KEY,
    sender: options.sender ?? SENDER,
    payTo: PAY_TO,
    amountMicroCcd: '100000',
    sponsor: options.sponsor ?? SPONSOR,
    nonce: 1n,
    expiry: options.expiry ?? Math.floor(Date.now() / 1000) + 100,
  });
  return { payload: paymentPayload(req, signed), requirements: req };
}

async function reasonFor(options: Parameters<typeof payment>[0]): Promise<string | undefined> {
  const { payload, requirements: req } = await payment(options);
  const result = await facilitator().verify(payload, req);
  assert.equal(result.isValid, false);
  return result.invalidReason;
}

test('a well-formed payment passes every offline check and stops at the chain', async () => {
  const { payload, requirements: req } = await payment();
  const result = await facilitator().verify(payload, req);
  // The first call that needs the chain is the account lookup. Its reason shows that the offline checks all passed.
  assert.deepEqual(result, { isValid: false, invalidReason: 'signature_verification_failed: offline', payer: SENDER });
});

test('sponsor in the payload differs from feePayer gives sponsor_mismatch', async () => {
  assert.equal(await reasonFor({ sponsor: PAY_TO }), 'sponsor_mismatch');
});

test('sender is the sponsor gives sponsor_as_sender', async () => {
  assert.equal(await reasonFor({ sender: SPONSOR, sponsor: SPONSOR }), 'sponsor_as_sender');
});

test('expiry in the past gives transaction_expired', async () => {
  assert.equal(await reasonFor({ expiry: Math.floor(Date.now() / 1000) - 60 }), 'transaction_expired');
});

test('expiry 600 s ahead with maxTimeoutSeconds 120 gives expiry_too_far_in_future', async () => {
  const farAhead = Math.floor(Date.now() / 1000) + 600;
  assert.equal(await reasonFor({ expiry: farAhead }), 'expiry_too_far_in_future: max offset is 120s');
});

test('feePayer not held here gives fee_payer_not_managed_by_facilitator', async () => {
  assert.equal(await reasonFor({ sponsor: PAY_TO, feePayer: PAY_TO }), 'fee_payer_not_managed_by_facilitator');
});
