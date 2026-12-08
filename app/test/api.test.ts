import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { attestationMessage, verifierPublicKey } from '../src/attestation.ts';
import { ChainRejected, type Block, type CallOutcome, type ContractState, type ReceiptEvent, type Status } from '../src/chain.ts';
import { useBadgeDeps } from '../src/badge.ts';
import { db, useDatabase } from '../src/db.ts';
import { syncReceipts, useReceiptDeps } from '../src/receipts.ts';
import { createApp, useServerDeps } from '../src/server.ts';

// Registry answers captured on 21 Nov 2026 (see badge.test.ts), keyed by badge id.
const VALID = JSON.parse(readFileSync(new URL('./fixtures/badge-valid.json', import.meta.url), 'utf8'));
const INVALID = JSON.parse(readFileSync(new URL('./fixtures/badge-invalid.json', import.meta.url), 'utf8'));
// OTHER_BADGE is valid and owned by another project's account. PAYEE_BADGE is valid and owned by the payee account.
const OTHER_BADGE = 'JyP9TwhskJ6cKHDzW23Yj';
const PAYEE_BADGE = 'PayeeBadge1';
const INPAYEE_BADGE = 'JyP9VsLzkvyGx1Ti9UY4V';
const MAINNET_BADGE = 'MainnetBadge1';

const ADMIN = '44Rt6Ck5ZtvHdDdjY3sH5kz2FbkxYrCWPmhaBMXY1pf9yrbegE';
const PAYEE = '3Zjf3XEanV48Bfj4qdEhsVd3tU9aSJmUY423CsRymPiEoEs8mm';
const REGISTRY_ANSWERS: Record<string, unknown> = {
  [OTHER_BADGE]: VALID,
  [PAYEE_BADGE]: { ...VALID, on_chain: { ...VALID.on_chain, owner_account: PAYEE } },
  [INPAYEE_BADGE]: INVALID,
  [MAINNET_BADGE]: { ...VALID, network: 'mainnet' },
};
const JUDGE = '3nECVr1DQDue9LMkuCpPPa7UdU332u5EyXS78g8VdRaRkC5Eyp';
const TX = 'ab'.repeat(32);
const DUE = '2026-12-01T00:00:00.000Z';
const PAST = '2020-01-01T00:00:00.000Z';
const FUTURE = '2099-01-01T00:00:00.000Z';
const BRIEF = 'Write the three-page report on the pilot.';
const BRIEF_HASH = createHash('sha256').update(BRIEF, 'utf8').digest('hex');
const BLOCK_BRIEF = '11'.repeat(32);
const CONTRACT = { index: 13116n, subindex: 0n };
// A verifier seed for tests only. It is a public test key; the contract in these tests holds its public key.
const SEED = '42'.repeat(32);
const WRONG_SEED = '07'.repeat(32);
const WINDOW_DEFAULT_SECONDS = 172_800;
const DECISION_DEFAULT_SECONDS = 259_200;

type Call = [string, ...unknown[]];
type Reply = { status: number; headers: Headers; text: string };

let base = '';
let server: Server;
let calls: Call[] = [];
let state: ContractState = stateWith([]);
let balance = 0n;
let outcome: CallOutcome = { ok: true, events: [] };
let registryCalls: string[] = [];

function block(id: number, status: Status, due = DUE, changes: Partial<Block> = {}): Block {
  return {
    id,
    payee: PAYEE,
    amountMicroCcd: 1_000_000n,
    due: new Date(due),
    status,
    briefHash: BLOCK_BRIEF,
    deliveryHash: null,
    deliveredAt: null,
    decisionDeadline: null,
    windowMs: 172_800_000,
    decisionMs: 259_200_000,
    ruling: null,
    appeal: null,
    ...changes,
  };
}

function stateWith(blocks: Block[], changes: Partial<ContractState> = {}): ContractState {
  return {
    admin: ADMIN,
    policyVersion: 3,
    pausedUntil: null,
    perBlockMaxMicroCcd: 10_000_000n,
    dailyCapMicroCcd: 20_000_000n,
    verifierKey: verifierPublicKey(SEED),
    adjudicators: [],
    nextId: blocks.length,
    reservedMicroCcd: 0n,
    ledger: [],
    replayIds: [],
    blocks,
    ...changes,
  };
}

function registry(url: string): Response {
  const id = new URL(url).pathname.split('/').pop() ?? '';
  const answer = REGISTRY_ANSWERS[id];
  if (answer === undefined) return new Response('not found', { status: 404 });
  return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
}

async function send(method: string, path: string, body?: unknown): Promise<Reply> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, headers: response.headers, text: await response.text() };
}

/** Checks an Ed25519 signature with a public key, as the contract does. */
function signatureValid(publicKeyHex: string, message: Buffer, signatureHex: string): boolean {
  const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(publicKeyHex, 'hex')]);
  return verify(null, message, createPublicKey({ key: spki, format: 'der', type: 'spki' }), Buffer.from(signatureHex, 'hex'));
}

before(async () => {
  server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  calls = [];
  state = stateWith([]);
  balance = 0n;
  outcome = { ok: true, events: [] };
  registryCalls = [];
  useDatabase(':memory:');
  useBadgeDeps({
    fetch: async (url) => {
      registryCalls.push(url);
      return registry(url);
    },
    now: () => 0,
  });
  useServerDeps({
    createBlock: async (params) => {
      calls.push(['createBlock', params]);
      return TX;
    },
    acceptBlock: async (id, attestation) => {
      calls.push(['acceptBlock', id, attestation]);
      return TX;
    },
    approveRelease: async (id) => {
      calls.push(['approveRelease', id]);
      return TX;
    },
    cancelBlock: async (id) => {
      calls.push(['cancelBlock', id]);
      return TX;
    },
    appeal: async (id, by) => {
      calls.push(['appeal', id, by]);
      return TX;
    },
    release: async (id) => {
      calls.push(['release', id]);
      return TX;
    },
    settle: async (id) => {
      calls.push(['settle', id]);
      return TX;
    },
    withdraw: async (amountCcd) => {
      calls.push(['withdraw', amountCcd]);
      return TX;
    },
    setPaused: async (paused) => {
      calls.push(['setPaused', paused]);
      return TX;
    },
    registerAdjudicator: async (address) => {
      calls.push(['registerAdjudicator', address]);
      return TX;
    },
    revokeAdjudicator: async (address) => {
      calls.push(['revokeAdjudicator', address]);
      return TX;
    },
    outcomeOf: async () => outcome,
    readState: async () => state,
    contractBalance: async () => balance,
    verifierSeedHex: SEED,
    contractAddress: () => CONTRACT,
  });
});

test('accept refused with 403 when the badge is invalid', async () => {
  const reply = await send('POST', '/blocks/0/accept', { agentId: INPAYEE_BADGE });
  assert.equal(reply.status, 403);
  assert.match(JSON.parse(reply.text).reason, /no agent_uri/);
  assert.equal(registryCalls.length, 1, 'the badge is checked first');
  assert.deepEqual(calls, [], 'the chain is not asked to accept');
});

test('accept refused with 403 when the badge is on another network', async () => {
  const reply = await send('POST', '/blocks/0/accept', { agentId: MAINNET_BADGE });
  assert.equal(reply.status, 403);
  assert.match(JSON.parse(reply.text).reason, /mainnet/);
  assert.deepEqual(calls, []);
});

test('accept refused with 403 when the badge belongs to another account', async () => {
  state = stateWith([block(0, 'Created')]);
  const reply = await send('POST', '/blocks/0/accept', { agentId: OTHER_BADGE });
  assert.equal(reply.status, 403);
  assert.match(JSON.parse(reply.text).reason, /belongs to 3wT8KDVg/);
  assert.deepEqual(calls, [], 'the chain is not asked to accept');
});

test('accept sends a badge attestation the contract can check, bound to the payee', async () => {
  state = stateWith([block(0, 'Created')]);
  const sentAt = Date.now();
  const reply = await send('POST', '/blocks/0/accept', { agentId: PAYEE_BADGE });
  assert.equal(reply.status, 200);
  assert.deepEqual(JSON.parse(reply.text), { txHash: TX });
  const [, id, attestation] = calls[0] as [string, number, { badgeId: string; expiry: Date; signature: string }];
  assert.equal(id, 0);
  assert.equal(attestation.badgeId, PAYEE_BADGE);
  assert.ok(attestation.expiry.getTime() > sentAt, 'the attestation has not expired yet');
  assert.ok(attestation.expiry.getTime() <= sentAt + 900_000, 'the attestation lasts at most 15 minutes');
  const message = attestationMessage({
    contractIndex: CONTRACT.index,
    contractSubindex: CONTRACT.subindex,
    blockId: 0n,
    payee: PAYEE,
    badgeId: PAYEE_BADGE,
    expiry: attestation.expiry,
  });
  assert.ok(signatureValid(verifierPublicKey(SEED), message, attestation.signature), 'the signature checks');
});

test('accept with no verifier seed on this server is refused with 503 and not sent', async () => {
  state = stateWith([block(0, 'Created')]);
  useServerDeps({ verifierSeedHex: '' });
  const reply = await send('POST', '/blocks/0/accept', { agentId: PAYEE_BADGE });
  assert.equal(reply.status, 503);
  assert.match(JSON.parse(reply.text).error, /verifier seed/);
  assert.deepEqual(calls, []);
});

test('accept with a seed that does not match the chain key is refused with 503 and not sent', async () => {
  state = stateWith([block(0, 'Created')]);
  useServerDeps({ verifierSeedHex: WRONG_SEED });
  const reply = await send('POST', '/blocks/0/accept', { agentId: PAYEE_BADGE });
  assert.equal(reply.status, 503);
  assert.match(JSON.parse(reply.text).error, /does not match/);
  assert.deepEqual(calls, []);
});

test('accept for an unknown block is refused with 404', async () => {
  state = stateWith([]);
  const reply = await send('POST', '/blocks/7/accept', { agentId: PAYEE_BADGE });
  assert.equal(reply.status, 404);
  assert.deepEqual(calls, []);
});

test('accept refused by the contract comes back as 409 with the reason', async () => {
  state = stateWith([block(0, 'Created')]);
  outcome = { ok: false, reason: 'DuePassed', block: 0 };
  const reply = await send('POST', '/blocks/0/accept', { agentId: PAYEE_BADGE });
  assert.equal(reply.status, 409);
  assert.equal(JSON.parse(reply.text).reason, 'DuePassed');
});

test("GET /blocks lists each block's status", async () => {
  state = stateWith([
    block(0, 'Created'),
    block(1, 'Accepted'),
    block(2, 'Delivered'),
    block(3, 'Approved'),
    block(4, 'Released'),
    block(5, 'Refunded'),
    block(6, 'Split'),
  ]);
  const reply = await send('GET', '/blocks');
  assert.equal(reply.status, 200);
  assert.deepEqual(
    JSON.parse(reply.text).map((row: { id: number; status: string }) => [row.id, row.status]),
    [
      [0, 'Created'],
      [1, 'Accepted'],
      [2, 'Delivered'],
      [3, 'Approved'],
      [4, 'Released'],
      [5, 'Refunded'],
      [6, 'Split'],
    ],
  );
});

test('GET /blocks flags an unpaid block whose due date has passed', async () => {
  state = stateWith([block(0, 'Accepted', PAST), block(1, 'Released', PAST), block(2, 'Accepted', FUTURE)]);
  const reply = await send('GET', '/blocks');
  assert.equal(reply.status, 200);
  assert.deepEqual(
    JSON.parse(reply.text).map((row: { id: number; overdue: boolean }) => [row.id, row.overdue]),
    [
      [0, true],
      [1, false],
      [2, false],
    ],
  );
});

test('GET /blocks reports the terms and the ruling of each block', async () => {
  state = stateWith([
    block(0, 'Delivered', FUTURE, {
      windowMs: 60_000,
      decisionMs: 604_800_000,
      deliveryHash: BLOCK_BRIEF,
      deliveredAt: new Date('2026-11-23T10:00:00.000Z'),
      decisionDeadline: new Date('2026-11-30T10:00:00.000Z'),
      ruling: {
        decisionId: '03'.repeat(32),
        adjudicator: JUDGE,
        outcome: 'Rejected',
        windowEnd: new Date('2026-11-23T10:01:00.000Z'),
      },
    }),
  ]);
  const [row] = JSON.parse((await send('GET', '/blocks')).text);
  assert.equal(row.windowMs, 60_000);
  assert.equal(row.decisionMs, 604_800_000);
  assert.equal(row.decisionDeadline, '2026-11-30T10:00:00.000Z');
  assert.equal(row.ruling.outcome, 'Rejected');
  assert.equal(row.ruling.windowEnd, '2026-11-23T10:01:00.000Z');
  assert.equal(row.appeal, null);
  assert.equal(row.held, undefined, 'v3 has no hold');
});

test('POST /blocks sends the payee, amount, due date, brief hash and the default terms', async () => {
  const reply = await send('POST', '/blocks', { payee: PAYEE, amountCcd: '2.5', dueIso: DUE, briefText: BRIEF });
  assert.equal(reply.status, 201);
  assert.deepEqual(JSON.parse(reply.text), { txHash: TX });
  assert.deepEqual(calls, [
    [
      'createBlock',
      {
        payee: PAYEE,
        amountCcd: '2.5',
        due: new Date(DUE),
        briefHash: BRIEF_HASH,
        windowSeconds: WINDOW_DEFAULT_SECONDS,
        decisionSeconds: DECISION_DEFAULT_SECONDS,
      },
    ],
  ]);
});

test('POST /blocks sends the window and decision time the owner gives', async () => {
  const reply = await send('POST', '/blocks', {
    payee: PAYEE,
    amountCcd: '1',
    dueIso: DUE,
    briefText: BRIEF,
    windowSeconds: 60,
    decisionSeconds: 604_800,
  });
  assert.equal(reply.status, 201);
  assert.equal((calls[0][1] as { windowSeconds: number }).windowSeconds, 60);
  assert.equal((calls[0][1] as { decisionSeconds: number }).decisionSeconds, 604_800);
});

test('POST /blocks refuses a window or decision time outside 60 to 604,800 whole seconds', async () => {
  const valid = { payee: PAYEE, amountCcd: '1', dueIso: DUE, briefText: BRIEF };
  const refused = [
    { windowSeconds: 59 },
    { windowSeconds: 604_801 },
    { windowSeconds: 1.5 },
    { windowSeconds: '60' },
    { windowSeconds: 0 },
    { windowSeconds: -60 },
    { decisionSeconds: 59 },
    { decisionSeconds: 604_801 },
    { decisionSeconds: 0 },
    { decisionSeconds: null },
  ];
  for (const change of refused) {
    const reply = await send('POST', '/blocks', { ...valid, ...change });
    assert.equal(reply.status, 400, JSON.stringify(change));
  }
  assert.deepEqual(calls, [], 'no refused term reaches the chain');
  for (const terms of [
    { windowSeconds: 60, decisionSeconds: 60 },
    { windowSeconds: 604_800, decisionSeconds: 604_800 },
  ]) {
    const reply = await send('POST', '/blocks', { ...valid, ...terms });
    assert.equal(reply.status, 201, JSON.stringify(terms));
  }
});

test('POST /blocks refuses a payee, amount, due date or brief it cannot use', async () => {
  const valid = { payee: PAYEE, amountCcd: '1', dueIso: DUE, briefText: BRIEF };
  const changes = [
    { payee: 'not-an-address' },
    { amountCcd: '1.1234567' },
    { amountCcd: '-1' },
    { amountCcd: '0' },
    { dueIso: 'soon' },
    { briefText: '' },
    { briefText: '   ' },
  ];
  for (const change of changes) {
    const reply = await send('POST', '/blocks', { ...valid, ...change });
    assert.equal(reply.status, 400, JSON.stringify(change));
  }
  assert.deepEqual(calls, []);
});

test('POST /blocks accepts a brief of 20,000 characters and refuses 20,001', async () => {
  const exact = await send('POST', '/blocks', { payee: PAYEE, amountCcd: '1', dueIso: DUE, briefText: 'a'.repeat(20_000) });
  assert.equal(exact.status, 201);
  const over = await send('POST', '/blocks', { payee: PAYEE, amountCcd: '1', dueIso: DUE, briefText: 'a'.repeat(20_001) });
  assert.equal(over.status, 400);
  assert.equal(calls.length, 1, 'only the brief of 20,000 characters went to the chain');
});

test('a block the contract refuses while paused comes back as 409 with the reason', async () => {
  outcome = { ok: false, reason: 'Paused', block: null };
  const reply = await send('POST', '/blocks', { payee: PAYEE, amountCcd: '1', dueIso: DUE, briefText: BRIEF });
  assert.equal(reply.status, 409);
  assert.equal(JSON.parse(reply.text).reason, 'Paused');
  assert.match(JSON.parse(reply.text).error, /Paused/);
});

test('a create the contract refuses on the per-block maximum comes back as 409 with the reason', async () => {
  outcome = { ok: false, reason: 'PerBlockMax', block: null };
  const reply = await send('POST', '/blocks', { payee: PAYEE, amountCcd: '11', dueIso: DUE, briefText: BRIEF });
  assert.equal(reply.status, 409);
  assert.equal(JSON.parse(reply.text).reason, 'PerBlockMax');
  assert.equal(JSON.parse(reply.text).txHash, TX);
});

test('approve sends the block id to the chain', async () => {
  const reply = await send('POST', '/blocks/2/approve');
  assert.equal(reply.status, 200);
  assert.deepEqual(calls, [['approveRelease', 2]]);
});

test('approve the contract refuses after a ruling comes back as 409 with the reason', async () => {
  outcome = { ok: false, reason: 'AlreadyDecided', block: 2 };
  const reply = await send('POST', '/blocks/2/approve');
  assert.equal(reply.status, 409);
  assert.equal(JSON.parse(reply.text).reason, 'AlreadyDecided');
});

test('a refusal from the chain comes back as 409 with the contract error', async () => {
  useServerDeps({
    approveRelease: async () => {
      throw new ChainRejected('payout_blocks.approve_release was refused: WrongStatus (code -6)', 'WrongStatus');
    },
  });
  const reply = await send('POST', '/blocks/2/approve');
  assert.equal(reply.status, 409);
  assert.match(JSON.parse(reply.text).error, /WrongStatus/);
  assert.equal(JSON.parse(reply.text).reason, 'WrongStatus');
});

test('a block id that is not a whole number is refused before the chain is asked', async () => {
  for (const id of ['x', '1.5', '-1']) {
    const reply = await send('POST', `/blocks/${id}/approve`);
    assert.equal(reply.status, 400, `id ${id}`);
  }
  assert.deepEqual(calls, []);
});

test('cancel sends the block id, and a refusal comes back as 409 with the reason', async () => {
  assert.equal((await send('POST', '/blocks/4/cancel')).status, 200);
  assert.deepEqual(calls, [['cancelBlock', 4]]);
  outcome = { ok: false, reason: 'DuePassed', block: 4 };
  const reply = await send('POST', '/blocks/4/cancel');
  assert.equal(reply.status, 409);
  assert.equal(JSON.parse(reply.text).reason, 'DuePassed');
});

test('withdraw sends the amount to the chain', async () => {
  assert.equal((await send('POST', '/withdraw', { amountCcd: '3.25' })).status, 200);
  assert.deepEqual(calls, [['withdraw', '3.25']]);
});

test('withdraw refuses zero and text that is not CCD', async () => {
  for (const amountCcd of ['0', 'x', '-1']) {
    assert.equal((await send('POST', '/withdraw', { amountCcd })).status, 400, amountCcd);
  }
  assert.deepEqual(calls, []);
});

test('pause sends one boolean and answers with the time the pause ends', async () => {
  const until = new Date(Date.now() + 259_200_000);
  state = stateWith([], { pausedUntil: until });
  const reply = await send('POST', '/paused', { paused: true });
  assert.equal(reply.status, 200);
  assert.deepEqual(JSON.parse(reply.text), { txHash: TX, pausedUntil: until.toISOString() });
  assert.deepEqual(calls, [['setPaused', true]]);
});

test('resume answers with no pause end, and pause needs true or false', async () => {
  state = stateWith([], { pausedUntil: null });
  const reply = await send('POST', '/paused', { paused: false });
  assert.equal(reply.status, 200);
  assert.equal(JSON.parse(reply.text).pausedUntil, null);
  assert.equal((await send('POST', '/paused', { paused: 'yes' })).status, 400);
  assert.deepEqual(calls, [['setPaused', false]]);
});

test('owner judge calls reach the chain', async () => {
  assert.equal((await send('POST', '/judges', { address: JUDGE })).status, 200);
  assert.equal((await send('POST', `/judges/${JUDGE}/revoke`)).status, 200);
  assert.deepEqual(calls, [
    ['registerAdjudicator', JUDGE],
    ['revokeAdjudicator', JUDGE],
  ]);
});

test('judge addresses must be account addresses', async () => {
  assert.equal((await send('POST', '/judges', { address: 'nope' })).status, 400);
  assert.equal((await send('POST', '/judges/nope/revoke')).status, 400);
  assert.deepEqual(calls, []);
});

test('a revoked judge cannot be registered again, even when the chain shows it active', async () => {
  // The revoke is in the synced history. Registering it again would let it rule on new blocks.
  db()
    .prepare(
      "INSERT INTO events (tx_hash, position, block_height, block_time, name, block_id, data) VALUES (?, 0, 1, ?, 'AdjudicatorRevoked', NULL, ?)",
    )
    .run(TX, '2026-11-22T10:00:00.000Z', JSON.stringify({ name: 'AdjudicatorRevoked', adjudicator: JUDGE }));
  state = stateWith([], { adjudicators: [{ address: JUDGE, active: true }] });
  const reply = await send('POST', '/judges', { address: JUDGE });
  assert.equal(reply.status, 409);
  assert.match(reply.text, /revoked before/);
  assert.deepEqual(calls, []);
});

test('a judge the chain shows as revoked cannot be registered again', async () => {
  state = stateWith([], { adjudicators: [{ address: JUDGE, active: false }] });
  assert.equal((await send('POST', '/judges', { address: JUDGE })).status, 409);
  assert.deepEqual(calls, []);
});

test('the appeal is sent by the side that files it', async () => {
  assert.equal((await send('POST', '/blocks/2/appeal', { by: 'owner' })).status, 200);
  assert.equal((await send('POST', '/blocks/2/appeal', { by: 'payee' })).status, 200);
  assert.equal((await send('POST', '/blocks/2/appeal', { by: 'judge' })).status, 400);
  assert.deepEqual(calls, [
    ['appeal', 2, 'owner'],
    ['appeal', 2, 'payee'],
  ]);
});

test('an appeal from the wrong side is refused with the NotParty reason', async () => {
  useServerDeps({
    appeal: async () => {
      throw new ChainRejected('payout_blocks.appeal was refused: NotParty (code -5)', 'NotParty');
    },
  });
  const reply = await send('POST', '/blocks/2/appeal', { by: 'payee' });
  assert.equal(reply.status, 409);
  assert.equal(JSON.parse(reply.text).reason, 'NotParty');
});

test('release and settle are open to anyone and send the block id', async () => {
  assert.equal((await send('POST', '/blocks/3/release')).status, 200);
  assert.equal((await send('POST', '/blocks/3/settle')).status, 200);
  assert.deepEqual(calls, [
    ['release', 3],
    ['settle', 3],
  ]);
  outcome = { ok: false, reason: 'WindowOpen', block: 3 };
  const reply = await send('POST', '/blocks/3/release');
  assert.equal(reply.status, 409);
  assert.equal(JSON.parse(reply.text).reason, 'WindowOpen');
});

test('the v2 controls for hold, auto-release, window and envelope are gone', async () => {
  assert.equal((await send('POST', '/blocks/0/hold', { held: true })).status, 404);
  assert.equal((await send('POST', '/auto-release', { on: true })).status, 404);
  assert.equal((await send('POST', '/window', { seconds: 60 })).status, 404);
  assert.equal((await send('POST', '/envelope', { perBlockCcd: '1', dailyCcd: '2' })).status, 404);
  assert.deepEqual(calls, []);
});

test('GET /state summarises the contract, the pause, the caps, the judges and the free balance', async () => {
  const until = new Date(Date.now() + 1_000_000);
  state = stateWith([block(0, 'Released'), block(1, 'Approved', PAST)], {
    pausedUntil: until,
    adjudicators: [{ address: JUDGE, active: true }],
    reservedMicroCcd: 1_000_000n,
  });
  balance = 10_000_000n;
  const reply = await send('GET', '/state');
  assert.equal(reply.status, 200);
  const body = JSON.parse(reply.text);
  assert.equal(body.paused, true);
  assert.equal(body.pausedUntil, until.toISOString());
  assert.equal(body.perBlockMaxCcd, '10.000000');
  assert.equal(body.dailyCapCcd, '20.000000');
  assert.deepEqual(body.judges, [{ address: JUDGE, active: true }]);
  assert.equal(body.freeBalanceCcd, '9.000000', 'the balance less the reserve');
  assert.equal(body.autoRelease, undefined, 'v3 has no automatic release');
  assert.equal(body.envelope, undefined, 'v3 has no envelope');
  assert.equal(body.windowSeconds, undefined, 'the window is per block in v3');
  assert.deepEqual(
    body.blocks.map((row: { id: number; status: string }) => [row.id, row.status]),
    [
      [0, 'Released'],
      [1, 'Approved'],
    ],
  );
});

test('GET /state reports the pause as over once its end has passed', async () => {
  state = stateWith([], { pausedUntil: new Date(Date.now() - 1000) });
  const body = JSON.parse((await send('GET', '/state')).text);
  assert.equal(body.paused, false);
});

test('the free balance reads as zero when the reserve is larger than the balance', async () => {
  state = stateWith([], { reservedMicroCcd: 3_000_000n });
  balance = 1_000_000n;
  const body = JSON.parse((await send('GET', '/state')).text);
  assert.equal(body.freeBalanceCcd, '0.000000');
});

test('GET /receipts.csv answers from the saved receipts when the chain does not answer', async () => {
  useDatabase(':memory:');
  useReceiptDeps({
    chainTip: async () => {
      throw new Error('the chain is down');
    },
  });
  const reply = await send('GET', '/receipts.csv');
  assert.equal(reply.status, 200);
  assert.equal(reply.text, 'block_id,payee,amount_ccd,status,path,decision_id,appeal_decision_id,delivery_hash,brief_hash,transaction_hash\n');
});

test('GET /decisions lists the denials and recorded decisions the sync has saved', async () => {
  useDatabase(':memory:');
  const denial: ReceiptEvent = {
    name: 'Denied',
    block: 0,
    reason: 'DailyCap',
    blockHeight: 20n,
    blockTime: new Date('2026-12-02T10:01:30.000Z'),
    transactionHash: TX,
  };
  // The new cache starts at the tip, 19, so the next sync reads the denial at height 20.
  let tip = 19n;
  useReceiptDeps({
    chainTip: async () => tip,
    readEvents: async () => [denial],
    readBlocks: async () => [],
  });
  assert.equal(await syncReceipts(), 0, 'the new cache stores nothing at its start');
  tip = 20n;
  assert.equal(await syncReceipts(), 0, 'the denial is stored, and a denial is not a receipt');
  const reply = await send('GET', '/decisions');
  assert.equal(reply.status, 200);
  assert.deepEqual(JSON.parse(reply.text), [
    {
      kind: 'Denied',
      block: 0,
      role: null,
      reason: 'DailyCap',
      outcome: null,
      byPayee: null,
      decisionId: null,
      evidenceHash: null,
      txHash: TX,
      blockTime: '2026-12-02T10:01:30.000Z',
    },
  ]);
});

test('GET /receipts.csv serves the receipt columns as CSV', async () => {
  useDatabase(':memory:');
  useReceiptDeps({ chainTip: async () => 0n, readEvents: async () => [] });
  const reply = await send('GET', '/receipts.csv');
  assert.equal(reply.status, 200);
  assert.match(reply.headers.get('content-type') ?? '', /text\/csv/);
  assert.equal(reply.text, 'block_id,payee,amount_ccd,status,path,decision_id,appeal_decision_id,delivery_hash,brief_hash,transaction_hash\n');
});
