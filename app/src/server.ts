import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { fileURLToPath } from 'node:url';
import * as sdk from '@concordium/web-sdk';
import { encodePaymentRequiredHeader, encodePaymentResponseHeader } from '@x402/core/http';
import { isOverdue } from './agent.ts';
import { acceptanceAttestation } from './attestation.ts';
import { boundToPayee, checkBadge } from './badge.ts';
import * as chain from './chain.ts';
import { ChainRejected, formatCcd, parseCcd, type Block } from './chain.ts';
import {
  BRIEF_MAX_CHARS,
  DEFAULT_DECISION_SECONDS,
  DEFAULT_WINDOW_SECONDS,
  TIMING_MAX_SECONDS,
  TIMING_MIN_SECONDS,
  VERIFIER_SEED_HEX,
  loadDeployRecord,
} from './config.ts';
import { db } from './db.ts';
import type { AttestationInput } from './encoding.ts';
import { decisionRows, receiptsCsv } from './receipts.ts';
import {
  HashMismatch,
  MAX_DELIVERY_BYTES,
  TooLarge,
  briefText as storedBriefText,
  checkDelivery,
  removeDelivery,
  saveBrief,
  sha256Hex,
  storeDelivery,
} from './uploads.ts';
import { recordHandler } from './x402/record.ts';

// The owner and payee routes and the pages they serve. A call the contract refuses on policy comes back as 409 with the
// reason. A payee's accept checks the agent's badge first, and the chain is asked only when the badge is valid. The
// judges and the release loop run in their own processes. This process holds the owner, payee and release keys.

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));
const WHOLE_NUMBER = /^\d+$/;
const SHA256_HEX = /^[0-9a-f]{64}$/i;
/** The host names this machine answers to. */
const LOCAL_NAMES = new Set(['127.0.0.1', 'localhost']);

export type ServerDeps = {
  createBlock: typeof chain.createBlock;
  acceptBlock: typeof chain.acceptBlock;
  submitDelivery: typeof chain.submitDelivery;
  approveRelease: typeof chain.approveRelease;
  cancelBlock: typeof chain.cancelBlock;
  appeal: typeof chain.appeal;
  release: typeof chain.release;
  settle: typeof chain.settle;
  withdraw: typeof chain.withdraw;
  setPaused: typeof chain.setPaused;
  registerAdjudicator: typeof chain.registerAdjudicator;
  revokeAdjudicator: typeof chain.revokeAdjudicator;
  outcomeOf: typeof chain.outcomeOf;
  readState: typeof chain.readState;
  contractBalance: typeof chain.contractBalance;
  /** The verifier seed this server signs badge attestations with. Empty when this server has none. */
  verifierSeedHex: string;
  /** The contract's address. Every attestation signs it. */
  contractAddress: () => { index: bigint; subindex: bigint };
};

let deps: ServerDeps = {
  createBlock: chain.createBlock,
  acceptBlock: chain.acceptBlock,
  submitDelivery: chain.submitDelivery,
  approveRelease: chain.approveRelease,
  cancelBlock: chain.cancelBlock,
  appeal: chain.appeal,
  release: chain.release,
  settle: chain.settle,
  withdraw: chain.withdraw,
  setPaused: chain.setPaused,
  registerAdjudicator: chain.registerAdjudicator,
  revokeAdjudicator: chain.revokeAdjudicator,
  outcomeOf: chain.outcomeOf,
  readState: chain.readState,
  contractBalance: chain.contractBalance,
  verifierSeedHex: VERIFIER_SEED_HEX,
  contractAddress: () => {
    const record = loadDeployRecord();
    return { index: BigInt(record.contractIndex), subindex: BigInt(record.contractSubindex) };
  },
};

/** Replaces the chain calls. Tests use it to feed fakes. */
export function useServerDeps(next: Partial<ServerDeps>): void {
  deps = { ...deps, ...next };
}

/** A revoked judge is not registered again. Registering it would let it rule on new blocks. */
async function revokedBefore(address: string): Promise<boolean> {
  const onChain = (await deps.readState()).adjudicators.find((entry) => entry.address === address);
  if (onChain !== undefined && !onChain.active) return true;
  const revoked = db()
    .prepare("SELECT 1 FROM events WHERE name = 'AdjudicatorRevoked' AND json_extract(data, '$.adjudicator') = ? LIMIT 1")
    .get(address);
  return revoked !== undefined;
}

export function createApp(): Express {
  const app = express();
  app.use(guardRequest);
  // Registered before the JSON parser: this route reads the raw bytes of the delivery file.
  app.post(
    '/blocks/:id/delivery-file',
    rawDelivery,
    route(async (req, res) => {
      const id = blockIdOf(req, res);
      if (id === undefined) return;
      const claimed = req.get('X-Delivery-Sha256');
      if (claimed === undefined) return refuse(res, 400, 'the X-Delivery-Sha256 header is required');
      if (!SHA256_HEX.test(claimed)) return refuse(res, 400, 'X-Delivery-Sha256 must be 64 hex characters');
      const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (bytes.byteLength === 0) return refuse(res, 400, 'the file is empty');
      let sha256: string;
      try {
        sha256 = checkDelivery({ bytes, claimedSha256: claimed });
      } catch (error) {
        if (error instanceof TooLarge) return refuse(res, 413, error.message);
        if (error instanceof HashMismatch) {
          res.status(400).json({ error: error.message, code: 'HASH_MISMATCH' });
          return;
        }
        throw error;
      }
      // A block that cannot take a delivery takes no file either. The chain still decides every call it is sent.
      const block = (await deps.readState()).blocks.find((candidate) => candidate.id === id);
      if (block === undefined) return refuse(res, 404, `there is no block ${id}`);
      if (block.status !== 'Accepted') {
        res.status(409).json({ error: 'The block is not accepted, so it takes no delivery.', reason: 'WrongStatus' });
        return;
      }
      if (new Date() >= block.due) {
        res.status(409).json({ error: 'The due date has passed.', reason: 'DuePassed' });
        return;
      }
      // The file is stored before the delivery goes to the chain, so the judge finds it once the chain shows the delivery.
      const contentType = req.get('content-type') ?? 'application/octet-stream';
      const settle = holdDelivery({ sha256, bytes, contentType, now: new Date() });
      let settled = false;
      const settleOnce = async (refused: boolean): Promise<void> => {
        if (settled) return;
        settled = true;
        await settle(refused);
      };
      try {
        const txHash = await deps.submitDelivery(id, sha256).catch(async (error: unknown) => {
          // A refusal by the node means the transaction did not change the chain. Any other error leaves the outcome unknown.
          await settleOnce(error instanceof ChainRejected);
          throw error;
        });
        await answerCall(res, txHash, 201, { onAccepted: () => settleOnce(false), onRefused: () => settleOnce(true) });
      } finally {
        await settleOnce(false);
      }
    }),
  );
  app.use(express.json());
  app.use(express.static(PUBLIC_DIR));

  // The paid record read. Without a payment the answer is 402 with the requirements in PAYMENT-REQUIRED. A settled payment
  // answers 200 with the record and PAYMENT-RESPONSE.
  app.get(
    '/api/v1/records/:id',
    route(async (req, res) => {
      const id = blockIdOf(req, res);
      if (id === undefined) return;
      const answer = await recordHandler({
        blockId: id,
        signatureHeader: req.get('PAYMENT-SIGNATURE'),
        requestUrl: `${req.protocol}://${req.get('host') ?? ''}${req.originalUrl}`,
      });
      if (answer.status === 200) {
        res.set('PAYMENT-RESPONSE', encodePaymentResponseHeader(answer.paymentResponse));
        res.status(200).json(answer.body);
        return;
      }
      if (answer.status === 402 && answer.paymentRequired) {
        res.set('PAYMENT-REQUIRED', encodePaymentRequiredHeader(answer.paymentRequired));
      }
      res.status(answer.status).json(answer.body);
    }),
  );

  app.get(
    '/state',
    route(async (_req, res) => {
      const state = await deps.readState();
      const now = new Date();
      const free = (await deps.contractBalance()) - state.reservedMicroCcd;
      res.json({
        paused: state.pausedUntil !== null && now < state.pausedUntil,
        pausedUntil: state.pausedUntil?.toISOString() ?? null,
        policyVersion: state.policyVersion,
        perBlockMaxCcd: formatCcd(state.perBlockMaxMicroCcd),
        dailyCapCcd: formatCcd(state.dailyCapMicroCcd),
        judges: state.adjudicators,
        freeBalanceCcd: formatCcd(free > 0n ? free : 0n),
        blocks: blockRows(state.blocks, now),
      });
    }),
  );

  app.get(
    '/blocks',
    route(async (_req, res) => {
      const { blocks } = await deps.readState();
      res.json(blockRows(blocks, new Date()));
    }),
  );

  app.post(
    '/blocks',
    route(async (req, res) => {
      const { payee, amountCcd, dueIso, briefText, windowSeconds, decisionSeconds } = bodyOf(req);
      if (typeof payee !== 'string' || !isAccount(payee)) {
        return refuse(res, 400, 'payee must be a Concordium account address');
      }
      if (!isCcdText(amountCcd, true)) return refuse(res, 400, 'amount must be CCD above zero, with at most six decimals');
      const due = typeof dueIso === 'string' ? new Date(dueIso) : new Date(Number.NaN);
      if (Number.isNaN(due.getTime())) return refuse(res, 400, 'due must be a date and time');
      if (typeof briefText !== 'string' || briefText.trim() === '') return refuse(res, 400, 'the brief must not be empty');
      if ([...briefText].length > BRIEF_MAX_CHARS) {
        return refuse(res, 400, `the brief must be at most ${BRIEF_MAX_CHARS} characters`);
      }
      const windowTerm = termSeconds(windowSeconds, DEFAULT_WINDOW_SECONDS);
      if (windowTerm === undefined) return refuse(res, 400, termMessage('the window'));
      const decisionTerm = termSeconds(decisionSeconds, DEFAULT_DECISION_SECONDS);
      if (decisionTerm === undefined) return refuse(res, 400, termMessage('the decision time'));
      const txHash = await deps.createBlock({
        payee,
        amountCcd,
        due,
        briefHash: sha256Hex(briefText),
        windowSeconds: windowTerm,
        decisionSeconds: decisionTerm,
      });
      await answerCall(res, txHash, 201, { onAccepted: () => saveBrief(briefText) });
    }),
  );

  app.post(
    '/blocks/:id/accept',
    route(async (req, res) => {
      const id = blockIdOf(req, res);
      if (id === undefined) return;
      const { agentId } = bodyOf(req);
      if (typeof agentId !== 'string' || agentId.trim() === '') return refuse(res, 400, 'agentId is required');
      const badgeId = agentId.trim();
      const badge = await checkBadge(badgeId);
      if (!badge.valid) {
        res.status(403).json({
          error: 'The agent badge is not valid, so the block was not accepted.',
          reason: badge.reason ?? null,
          network: badge.network,
        });
        return;
      }
      // The badge must belong to the block's payee. A block that does not exist is left to attestationFor, which answers 404.
      const block = (await deps.readState()).blocks.find((candidate) => candidate.id === id);
      const owned = block === undefined ? badge : boundToPayee(badge, block.payee);
      if (!owned.valid) {
        res.status(403).json({
          error: "The agent badge does not belong to this block's payee, so the block was not accepted.",
          reason: owned.reason ?? null,
          network: owned.network,
        });
        return;
      }
      const attestation = await attestationFor(id, badgeId);
      const txHash = await deps.acceptBlock(id, attestation);
      await answerCall(res, txHash, 200);
    }),
  );

  app.post(
    '/blocks/:id/approve',
    route(async (req, res) => {
      const id = blockIdOf(req, res);
      if (id === undefined) return;
      await answerCall(res, await deps.approveRelease(id), 200);
    }),
  );

  app.post(
    '/blocks/:id/cancel',
    route(async (req, res) => {
      const id = blockIdOf(req, res);
      if (id === undefined) return;
      await answerCall(res, await deps.cancelBlock(id), 200);
    }),
  );

  app.post(
    '/blocks/:id/appeal',
    route(async (req, res) => {
      const id = blockIdOf(req, res);
      if (id === undefined) return;
      const { by } = bodyOf(req);
      if (by !== 'owner' && by !== 'payee') return refuse(res, 400, 'by must be owner or payee');
      await answerCall(res, await deps.appeal(id, by), 200);
    }),
  );

  app.post(
    '/blocks/:id/release',
    route(async (req, res) => {
      const id = blockIdOf(req, res);
      if (id === undefined) return;
      await answerCall(res, await deps.release(id), 200);
    }),
  );

  app.post(
    '/blocks/:id/settle',
    route(async (req, res) => {
      const id = blockIdOf(req, res);
      if (id === undefined) return;
      await answerCall(res, await deps.settle(id), 200);
    }),
  );

  app.post(
    '/withdraw',
    route(async (req, res) => {
      const { amountCcd } = bodyOf(req);
      if (!isCcdText(amountCcd, true)) return refuse(res, 400, 'amount must be CCD above zero, with at most six decimals');
      await answerCall(res, await deps.withdraw(amountCcd), 200);
    }),
  );

  app.post(
    '/paused',
    route(async (req, res) => {
      const { paused } = bodyOf(req);
      if (typeof paused !== 'boolean') return refuse(res, 400, 'paused must be true or false');
      const txHash = await deps.setPaused(paused);
      await answerCall(res, txHash, 200, {
        extra: async () => ({ pausedUntil: (await deps.readState()).pausedUntil?.toISOString() ?? null }),
      });
    }),
  );

  app.post(
    '/judges',
    route(async (req, res) => {
      const { address } = bodyOf(req);
      if (typeof address !== 'string' || !isAccount(address)) {
        return refuse(res, 400, 'the judge must be a Concordium account address');
      }
      if (await revokedBefore(address)) {
        return refuse(res, 409, `${address} was revoked before, and a revoked judge is not registered again`);
      }
      await answerCall(res, await deps.registerAdjudicator(address), 200);
    }),
  );

  app.post(
    '/judges/:address/revoke',
    route(async (req, res) => {
      const address = String(req.params.address);
      if (!isAccount(address)) return refuse(res, 400, 'the judge must be a Concordium account address');
      await answerCall(res, await deps.revokeAdjudicator(address), 200);
    }),
  );

  app.get(
    '/blocks/:id/brief',
    route(async (req, res) => {
      const id = blockIdOf(req, res);
      if (id === undefined) return;
      const block = (await deps.readState()).blocks.find((candidate) => candidate.id === id);
      if (!block) return refuse(res, 404, `there is no block ${id}`);
      const text = storedBriefText(block.briefHash);
      if (text === null) return refuse(res, 404, 'the brief is not stored, or its 30-day retention has ended');
      res.json({ text, briefHash: block.briefHash });
    }),
  );

  app.get(
    '/decisions',
    route(async (_req, res) => {
      res.json(decisionRows());
    }),
  );

  app.get(
    '/receipts.csv',
    route(async (_req, res) => {
      // The background sync keeps the saved receipts current, so the download never waits for the chain.
      res.attachment('receipts.csv').send(receiptsCsv());
    }),
  );

  return app;
}

/** A request the server refuses with its own status, before or instead of a chain call. */
class Refusal extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Handler = (req: Request, res: Response) => Promise<unknown>;

/** Answers a failed call: the refusal's own status, 409 when the chain refuses it, or 503 when the chain did not answer. */
function route(handler: Handler): (req: Request, res: Response) => void {
  return (req, res) => {
    handler(req, res).catch((error: unknown) => {
      if (error instanceof Refusal) return refuse(res, error.status, error.message);
      if (error instanceof ChainRejected) {
        res.status(409).json({ error: error.message, reason: error.contractError });
        return;
      }
      console.error(`request failed: ${error instanceof Error ? error.message : String(error)}`);
      return refuse(res, 503, 'The chain did not answer. Try again.');
    });
  };
}

type CallExtras = {
  onAccepted?: () => unknown;
  onRefused?: () => unknown;
  extra?: () => Promise<Record<string, unknown>>;
};

/**
 * A call the contract may refuse on policy. A refusal runs `onRefused` and answers 409 with the reason. An accepted call
 * runs `onAccepted` and answers with its transaction, plus any extra fields.
 */
async function answerCall(
  res: Response,
  txHash: string,
  status: number,
  { onAccepted, onRefused, extra }: CallExtras = {},
): Promise<void> {
  const outcome = await deps.outcomeOf(txHash);
  if (!outcome.ok) {
    await onRefused?.();
    res.status(409).json({ error: `The contract refused the call: ${outcome.reason}.`, reason: outcome.reason, txHash });
    return;
  }
  await onAccepted?.();
  res.status(status).json({ txHash, ...(extra === undefined ? {} : await extra()) });
}

type DeliveryFile = Parameters<typeof storeDelivery>[0];

/** Delivery files a chain call has stored and not yet settled, by hash. A file held this way is not removed. */
const heldDeliveries = new Map<string, number>();

/**
 * Stores a delivery's file before its chain call. The returned function settles that call. A refused call's file is
 * removed when no other call holds it and no block uses it. A file stays when the chain cannot be read to tell, and a
 * call that never got an answer keeps its file, because the delivery may still have landed.
 */
function holdDelivery(delivery: DeliveryFile): (refused: boolean) => Promise<void> {
  storeDelivery(delivery);
  const { sha256 } = delivery;
  heldDeliveries.set(sha256, (heldDeliveries.get(sha256) ?? 0) + 1);
  return async (refused) => {
    const left = (heldDeliveries.get(sha256) ?? 1) - 1;
    if (left > 0) heldDeliveries.set(sha256, left);
    else heldDeliveries.delete(sha256);
    if (!refused || left > 0) return;
    // A chain that cannot be read now keeps the file, since a block may use it.
    const blocks = await deps.readState().then(
      (state) => state.blocks,
      () => null,
    );
    if (blocks !== null && !blocks.some((block) => block.deliveryHash === sha256)) removeDelivery(sha256);
  };
}

/** The badge attestation the contract checks when a block is accepted. This server must hold the verifier seed. */
async function attestationFor(blockId: number, badgeId: string): Promise<AttestationInput> {
  const state = await deps.readState();
  const block = state.blocks.find((candidate) => candidate.id === blockId);
  if (!block) throw new Refusal(404, `there is no block ${blockId}`);
  if (deps.verifierSeedHex === '') {
    throw new Refusal(503, 'This server has no verifier seed, so it cannot attest the badge. The contract needs the attestation.');
  }
  const address = deps.contractAddress();
  try {
    return acceptanceAttestation({
      seedHex: deps.verifierSeedHex,
      verifierKey: state.verifierKey,
      contractIndex: address.index,
      contractSubindex: address.subindex,
      blockId,
      payee: block.payee,
      badgeId,
      now: new Date(),
    });
  } catch (error) {
    throw new Refusal(503, `The badge attestation could not be signed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function blockRows(blocks: Block[], now: Date) {
  return blocks.map((block) => ({
    id: block.id,
    payee: block.payee,
    amountCcd: formatCcd(block.amountMicroCcd),
    due: block.due.toISOString(),
    status: block.status,
    deliveredAt: block.deliveredAt?.toISOString() ?? null,
    decisionDeadline: block.decisionDeadline?.toISOString() ?? null,
    windowMs: block.windowMs,
    decisionMs: block.decisionMs,
    ruling:
      block.ruling === null
        ? null
        : {
            decisionId: block.ruling.decisionId,
            adjudicator: block.ruling.adjudicator,
            outcome: block.ruling.outcome,
            windowEnd: block.ruling.windowEnd.toISOString(),
          },
    appeal:
      block.appeal === null
        ? null
        : {
            byPayee: block.appeal.byPayee,
            deadline: block.appeal.deadline.toISOString(),
            decisionId: block.appeal.decisionId,
            outcome: block.appeal.outcome,
            adjudicator: block.appeal.adjudicator,
          },
    overdue: isOverdue(block, now),
  }));
}

/** Reads a delivery's raw bytes up to the cap. A larger body answers 413 with the same JSON error as the other refusals. */
const rawBody = express.raw({ type: () => true, limit: MAX_DELIVERY_BYTES });

function rawDelivery(req: Request, res: Response, next: NextFunction): void {
  rawBody(req, res, (error?: unknown) => {
    if (error === undefined) return next();
    if ((error as { status?: number }).status === 413) {
      return refuse(res, 413, `the file is larger than ${MAX_DELIVERY_BYTES} bytes`);
    }
    return refuse(res, 400, 'the file could not be read');
  });
}

/**
 * Refuses a request that names another host, and a change that another page sent. A page that rebinds its own host
 * name to this machine sends that name, and a cross-site form or script sends its own Origin. Browsers send an Origin
 * on every cross-site change and never let a page choose its Host, so these two checks close the browser routes. A
 * program that sends no Origin, such as the end-to-end scripts, is answered when it names this machine.
 */
function guardRequest(req: Request, res: Response, next: NextFunction): void {
  const host = req.get('host') ?? '';
  if (!LOCAL_NAMES.has(host.replace(/:\d+$/, ''))) {
    res.status(403).json({ error: 'The app answers only on this computer, so it did not run the request.' });
    return;
  }
  const origin = req.get('origin');
  const change = req.method !== 'GET' && req.method !== 'HEAD';
  if (change && origin !== undefined && origin !== `http://${host}`) {
    res.status(403).json({ error: 'The request came from another page, so the app did not run it.' });
    return;
  }
  next();
}

function refuse(res: Response, status: number, error: string): void {
  res.status(status).json({ error });
}

function bodyOf(req: Request): Record<string, unknown> {
  return (req.body ?? {}) as Record<string, unknown>;
}

function blockIdOf(req: Request, res: Response): number | undefined {
  const raw = req.params.id;
  const id = typeof raw === 'string' && WHOLE_NUMBER.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(id)) {
    refuse(res, 400, 'the block id must be a whole number');
    return undefined;
  }
  return id;
}

/** A block's window or decision time in seconds: the default when omitted, otherwise a whole number in the testnet range. */
function termSeconds(value: unknown, fallback: number): number | undefined {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return undefined;
  return value >= TIMING_MIN_SECONDS && value <= TIMING_MAX_SECONDS ? value : undefined;
}

function termMessage(what: string): string {
  return `${what} must be a whole number of seconds from ${TIMING_MIN_SECONDS} to ${TIMING_MAX_SECONDS}`;
}

function isAccount(text: string): boolean {
  try {
    sdk.AccountAddress.fromBase58(text);
    return true;
  } catch {
    return false;
  }
}

/** Text that reads as a CCD amount. When `positive` is set, zero is refused too. */
function isCcdText(value: unknown, positive: boolean): value is string {
  if (typeof value !== 'string') return false;
  try {
    const micro = parseCcd(value);
    return !positive || micro > 0n;
  } catch {
    return false;
  }
}
