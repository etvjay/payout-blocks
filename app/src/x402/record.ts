import { ExactConcordiumScheme } from '@x402/concordium/exact/server';
import type { Network, PaymentPayload, PaymentRequired, PaymentRequirements, SettleResponse, VerifyResponse } from '@x402/core/types';
import {
  CHAIN_ID,
  X402_ASSET,
  X402_FACILITATOR_URL,
  X402_MAX_TIMEOUT_SECONDS,
  X402_PRICE_MICRO_CCD,
  X402_SETTLE_TIMEOUT_MS,
  X402_VERIFY_TIMEOUT_MS,
  loadDeployRecord,
} from '../config.ts';
import { transferStatus, type TransferState } from './chain-status.ts';
import { createFacilitatorClient, FacilitatorUnavailable, type FacilitatorClient } from './facilitator-client.ts';
import { recordFor, type RecordBody } from './record-content.ts';
import { findPayment, insertSettling, markFailed, markFinal, markSubmitted, paymentKey, type Payment } from './store.ts';

/** What the record route answers. Refusals carry the reason only; a 402 for a missing payment carries the requirements. */
export type Answer =
  | {
      status: 200;
      body: RecordBody & { payment: { network: string; transactionHash: string } };
      paymentResponse: { success: true; transaction: string; network: Network; payer: string };
    }
  | { status: 402; body: { error: string; reason?: string }; paymentRequired?: PaymentRequired }
  | { status: 400 | 404 | 503; body: { error: string; transactionHash?: string } };

export type RecordRequest = { blockId: number; signatureHeader: string | undefined; requestUrl: string };

export type RecordDeps = {
  facilitator: FacilitatorClient;
  chain: (hash: string) => Promise<TransferState>;
  recordFor: (blockId: number) => RecordBody | undefined;
  store: {
    findPayment: (key: string) => Payment | undefined;
    insertSettling: (payment: Omit<Payment, 'state' | 'txHash' | 'reason'>) => void;
    markSubmitted: (key: string, txHash: string) => void;
    markFinal: (key: string) => void;
    markFailed: (key: string, reason: string) => void;
  };
  requirementsFor: (feePayer: string) => PaymentRequirements | Promise<PaymentRequirements>;
  now: () => Date;
};

/** A payment envelope that passed the shape checks, with the fields the route keys and checks it by. */
type Envelope = {
  payload: PaymentPayload;
  key: string;
  sender: string;
  nonce: string;
  expiresAt: number;
};

/**
 * Answers one record request, in the design's order: no receipts row (404); no payment (402 with requirements); a malformed
 * header (400); then the payment checks, verify and settle, and the chain check. Identical requests in flight share one
 * answer. A second payload for a payment that is in flight answers 503 and touches nothing. The in-flight state lives in
 * this process, so one record server must own the database.
 */
export function createRecordHandler(deps: RecordDeps): (request: RecordRequest) => Promise<Answer> {
  const answers = new Map<string, Promise<Answer>>();
  const busy = new Set<string>();

  return async (request) => {
    const record = deps.recordFor(request.blockId);
    if (!record) return { status: 404, body: { error: 'record_not_found' } };
    if (request.signatureHeader === undefined) {
      try {
        const feePayer = (await deps.facilitator.supported()).feePayer;
        return {
          status: 402,
          body: { error: 'payment_required' },
          paymentRequired: paymentRequiredFor(request.requestUrl, await deps.requirementsFor(feePayer)),
        };
      } catch (error) {
        return unavailable(error);
      }
    }
    const envelope = readEnvelope(request.signatureHeader);
    if (!envelope) return { status: 400, body: { error: 'malformed_payment' } };
    const flight = `${request.blockId}:${request.signatureHeader}`;
    const shared = answers.get(flight);
    if (shared) return shared;
    if (busy.has(envelope.key)) return { status: 503, body: { error: 'payment_in_progress' } };
    busy.add(envelope.key);
    const answer = answerPayment(deps, request, record, envelope).finally(() => {
      busy.delete(envelope.key);
      answers.delete(flight);
    });
    answers.set(flight, answer);
    return answer;
  };
}

async function answerPayment(deps: RecordDeps, request: RecordRequest, record: RecordBody, envelope: Envelope): Promise<Answer> {
  const { payload, key, sender, nonce, expiresAt } = envelope;
  if (!namesBlock(payload, request.blockId)) return refusal('resource_mismatch');

  let requirements: PaymentRequirements;
  try {
    requirements = await deps.requirementsFor((await deps.facilitator.supported()).feePayer);
  } catch (error) {
    return unavailable(error);
  }
  if (!sameRequirements(payload.accepted, requirements)) return refusal('requirements_mismatch');

  const stored = deps.store.findPayment(key);
  if (stored && stored.blockId !== request.blockId) return refusal('resource_mismatch');
  if (stored?.state === 'final') return refusal('payment_already_used');
  if (stored?.state === 'failed') return failed(stored.reason ?? 'payment_failed');
  if (stored?.state === 'settling') {
    // This process holds the key's lock, so no request is settling it: the settle was cut short.
    deps.store.markFailed(key, 'settle_interrupted');
    return failed('settle_interrupted');
  }
  if (stored?.state === 'submitted' && stored.txHash !== null) {
    return settledAnswer(deps, record, requirements, envelope, stored.txHash);
  }

  let verdict: VerifyResponse;
  try {
    verdict = await deps.facilitator.verify(payload, requirements);
  } catch (error) {
    return unavailable(error);
  }
  if (!verdict.isValid) {
    return { status: 402, body: { error: 'payment_invalid', reason: verdict.invalidReason ?? 'payment_invalid' } };
  }

  deps.store.insertSettling({ key, blockId: request.blockId, sender, nonce, amountMicroCcd: requirements.amount, expiresAt });
  let settled: SettleResponse;
  try {
    settled = await deps.facilitator.settle(payload, requirements);
  } catch (error) {
    // The key stays settling. The next request finds it with no request in flight and marks it interrupted.
    return unavailable(error);
  }
  if (!settled.transaction) {
    const reason = settled.errorReason ?? 'settle_failed';
    deps.store.markFailed(key, reason);
    return failed(reason);
  }
  deps.store.markSubmitted(key, settled.transaction);
  return settledAnswer(deps, record, requirements, envelope, settled.transaction);
}

/** The chain check. A read that fails leaves the payment submitted, because a failed read says nothing about the transfer. */
async function settledAnswer(
  deps: RecordDeps,
  record: RecordBody,
  requirements: PaymentRequirements,
  envelope: Envelope,
  hash: string,
): Promise<Answer> {
  const { key, sender, expiresAt } = envelope;
  let state: TransferState;
  try {
    state = await deps.chain(hash);
  } catch {
    return pending(hash);
  }
  switch (state.state) {
    case 'final':
      if (state.sender !== sender || state.recipient !== requirements.payTo || state.amountMicroCcd !== requirements.amount) {
        deps.store.markFailed(key, 'on_chain_mismatch');
        return failed('on_chain_mismatch');
      }
      deps.store.markFinal(key);
      return {
        status: 200,
        body: { ...record, payment: { network: requirements.network, transactionHash: hash } },
        paymentResponse: { success: true, transaction: hash, network: requirements.network, payer: sender },
      };
    case 'failed':
      deps.store.markFailed(key, 'payment_failed');
      return failed('payment_failed');
    case 'pending':
      return pending(hash);
    case 'unknown':
      // The node has never seen the hash. Past its expiry the transfer cannot finalize, so the payment is over.
      if (Math.floor(deps.now().getTime() / 1000) >= expiresAt) {
        deps.store.markFailed(key, 'not_submitted');
        return failed('not_submitted');
      }
      return pending(hash);
  }
}

/** Reads a PAYMENT-SIGNATURE header (base64 of the JSON payload). A header that does not read as a complete payload is malformed. */
function readEnvelope(header: string): Envelope | undefined {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
  } catch {
    return undefined;
  }
  if (!isRecord(value) || !isRecord(value.accepted) || !isRecord(value.payload)) return undefined;
  const signed = value.payload.signedTransaction;
  if (!isRecord(signed) || !isRecord(signed.header)) return undefined;
  const signedHeader = signed.header;
  const { sender, nonce, expiry } = signedHeader;
  if (typeof sender !== 'string') return undefined;
  if (typeof nonce !== 'number' && typeof nonce !== 'string') return undefined;
  if (typeof expiry !== 'number' && typeof expiry !== 'string') return undefined;
  const nonceText = String(nonce);
  const expiresAt = Number(expiry);
  if (!/^\d+$/.test(nonceText) || !Number.isSafeInteger(expiresAt)) return undefined;
  return {
    payload: value as unknown as PaymentPayload,
    key: paymentKey(sender, nonceText),
    sender,
    nonce: nonceText,
    expiresAt,
  };
}

/** True when the envelope's resource URL names this block's record path. */
function namesBlock(payload: PaymentPayload, blockId: number): boolean {
  const url = payload.resource?.url;
  if (typeof url !== 'string') return false;
  try {
    return new URL(url).pathname === `/api/v1/records/${blockId}`;
  } catch {
    return false;
  }
}

/** True when the envelope accepted exactly the requirements issued for this request. */
function sameRequirements(accepted: unknown, issued: PaymentRequirements): boolean {
  if (!isRecord(accepted)) return false;
  const extra = isRecord(accepted.extra) ? accepted.extra : {};
  return (
    accepted.scheme === issued.scheme &&
    accepted.network === issued.network &&
    accepted.asset === issued.asset &&
    accepted.amount === issued.amount &&
    accepted.payTo === issued.payTo &&
    accepted.maxTimeoutSeconds === issued.maxTimeoutSeconds &&
    extra.feePayer === issued.extra?.feePayer
  );
}

function paymentRequiredFor(url: string, requirements: PaymentRequirements): PaymentRequired {
  return {
    x402Version: 2,
    resource: { url, description: 'Payout Blocks record', mimeType: 'application/json' },
    accepts: [requirements],
  };
}

const refusal = (error: string): Answer => ({ status: 402, body: { error } });
const failed = (reason: string): Answer => ({ status: 402, body: { error: 'payment_failed', reason } });
const pending = (transactionHash: string): Answer => ({ status: 503, body: { error: 'payment_pending', transactionHash } });

function unavailable(error: unknown): Answer {
  if (error instanceof FacilitatorUnavailable) return { status: 503, body: { error: 'facilitator_unavailable' } };
  throw error;
}

/** The library's server scheme prices the read and names the fee payer. One instance serves the process. */
const scheme = new ExactConcordiumScheme();

/** The requirements a 402 names: the design's price in CCD, paid to the owner account, with the facilitator's fee payer. */
async function requirementsFor(feePayer: string): Promise<PaymentRequirements> {
  const price = await scheme.parsePrice({ amount: X402_PRICE_MICRO_CCD, asset: X402_ASSET }, CHAIN_ID);
  return scheme.enhancePaymentRequirements(
    {
      scheme: 'exact',
      network: CHAIN_ID,
      asset: price.asset,
      amount: price.amount,
      payTo: loadDeployRecord().admin,
      maxTimeoutSeconds: X402_MAX_TIMEOUT_SECONDS,
      extra: price.extra,
    } as PaymentRequirements,
    { x402Version: 2, scheme: 'exact', network: CHAIN_ID, extra: { feePayer } },
    [],
  );
}

function defaultDeps(): RecordDeps {
  return {
    facilitator: createFacilitatorClient(X402_FACILITATOR_URL, { verifyMs: X402_VERIFY_TIMEOUT_MS, settleMs: X402_SETTLE_TIMEOUT_MS }),
    chain: transferStatus,
    recordFor,
    store: { findPayment, insertSettling, markSubmitted, markFinal, markFailed },
    requirementsFor,
    now: () => new Date(),
  };
}

let activeDeps: RecordDeps = defaultDeps();
let handler = createRecordHandler(activeDeps);

/** Replaces the record route's facilitator, chain, and store calls. Tests use it to feed fakes. A new handler starts with no in-flight state. */
export function useRecordDeps(next: Partial<RecordDeps>): void {
  activeDeps = { ...activeDeps, ...next };
  handler = createRecordHandler(activeDeps);
}

/** The record route's handler. One handler serves the process, so the in-flight state covers every request. */
export function recordHandler(request: RecordRequest): Promise<Answer> {
  return handler(request);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
