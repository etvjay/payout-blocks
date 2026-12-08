import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { BRIEF_MAX_CHARS } from '../src/config.ts';
import { ChainRejected, type Block, type CallOutcome, type ContractState } from '../src/chain.ts';
import { db, useDatabase } from '../src/db.ts';
import { createApp, useServerDeps } from '../src/server.ts';
import {
  MAX_DELIVERY_BYTES,
  briefText,
  markClosed,
  purgeExpired,
  saveBrief,
  sha256Hex,
  startRetentionClocks,
  storeDelivery,
  useUploadDir,
} from '../src/uploads.ts';

const DAY_MS = 86_400_000;
const ADMIN = '44Rt6Ck5ZtvHdDdjY3sH5kz2FbkxYrCWPmhaBMXY1pf9yrbegE';

const PAYEE = '3Zjf3XEanV48Bfj4qdEhsVd3tU9aSJmUY423CsRymPiEoEs8mm';
const TX = 'ab'.repeat(32);
const BRIEF = 'Write the three-page report on the pilot.';
const BRIEF_SHA = sha256Hex(BRIEF);

let base = '';
let server: Server;
let dir = '';
let state: ContractState;
let submitted: Array<[number, string]> = [];
let created: Array<{ briefHash: string }> = [];
let outcome: CallOutcome = { ok: true, events: [] };
let submitFailure: Error | null = null;

function block(id: number, status: Block['status']): Block {
  return {
    id,
    payee: PAYEE,
    amountMicroCcd: 1_000_000n,
    due: new Date('2099-01-01T00:00:00Z'),
    status,
    deliveryHash: null,
    briefHash: BRIEF_SHA,
    deliveredAt: null,
    decisionDeadline: null,
    windowMs: 172_800_000,
    decisionMs: 259_200_000,
    ruling: null,
    appeal: null,
  };
}

function stateWith(blocks: Block[]): ContractState {
  return {
    admin: ADMIN,
    policyVersion: 3,
    pausedUntil: null,
    perBlockMaxMicroCcd: 10_000_000n,
    dailyCapMicroCcd: 20_000_000n,
    verifierKey: '11'.repeat(32),
    adjudicators: [],
    nextId: blocks.length,
    reservedMicroCcd: 0n,
    ledger: [],
    replayIds: [],
    blocks,
  };
}

async function send(method: string, path: string, body?: Buffer | string, headers: Record<string, string> = {}) {
  const payload = typeof body === 'string' || body === undefined ? body : new Uint8Array(body);
  const response = await fetch(`${base}${path}`, { method, headers, body: payload });
  return { status: response.status, text: await response.text() };
}

function uploadBody(bytes: Buffer, sha = sha256Hex(bytes), contentType = 'text/plain') {
  return send('POST', '/blocks/0/delivery-file', bytes, { 'content-type': contentType, 'X-Delivery-Sha256': sha });
}

const json = (reply: { text: string }) => JSON.parse(reply.text) as Record<string, unknown>;
const stored = () => readdirSync(dir).sort();
const rows = (table: string) => (db().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

before(async () => {
  server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pb-uploads-'));
  useUploadDir(dir);
  useDatabase(':memory:');
  state = stateWith([block(0, 'Accepted')]);
  submitted = [];
  created = [];
  outcome = { ok: true, events: [] };
  submitFailure = null;
  useServerDeps({
    createBlock: async (p) => {
      created.push({ briefHash: p.briefHash });
      return TX;
    },
    submitDelivery: async (id, hash) => {
      if (submitFailure) throw submitFailure;
      submitted.push([id, hash]);
      return TX;
    },
    outcomeOf: async () => outcome,
    readState: async () => state,
  });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test('upload_rejects_wrong_hash_and_oversize', async () => {
  const wrong = await uploadBody(Buffer.from('delivered work'), sha256Hex('something else'));
  assert.equal(wrong.status, 400);
  assert.equal(json(wrong).code, 'HASH_MISMATCH');
  assert.deepEqual(stored(), []);
  assert.deepEqual(submitted, []);

  const tooBig = await uploadBody(Buffer.alloc(MAX_DELIVERY_BYTES + 1, 0x61));
  assert.equal(tooBig.status, 413);
  assert.deepEqual(stored(), []);
  assert.deepEqual(submitted, []);

  const edge = Buffer.alloc(MAX_DELIVERY_BYTES, 0x62);
  const accepted = await uploadBody(edge);
  assert.equal(accepted.status, 201);
  assert.match(String(json(accepted).txHash), /^[0-9a-f]{64}$/);
  assert.deepEqual(stored(), [`${sha256Hex(edge)}.bin`]);
  assert.deepEqual(submitted, [[0, sha256Hex(edge)]]);
});

test('a missing or malformed hash header is refused before the chain is asked', async () => {
  const missing = await send('POST', '/blocks/0/delivery-file', Buffer.from('work'), { 'content-type': 'text/plain' });
  assert.equal(missing.status, 400);
  const malformed = await uploadBody(Buffer.from('work'), 'not-a-hash');
  assert.equal(malformed.status, 400);
  assert.deepEqual(stored(), []);
  assert.deepEqual(submitted, []);
});

test('an empty upload is refused', async () => {
  const empty = await uploadBody(Buffer.alloc(0));
  assert.equal(empty.status, 400);
  assert.deepEqual(stored(), []);
  assert.deepEqual(submitted, []);
});

test('upload_refused_when_block_not_accepted', async () => {
  submitFailure = new ChainRejected('WrongStatus');
  const reverted = await uploadBody(Buffer.from('work'));
  assert.equal(reverted.status, 409);
  assert.deepEqual(stored(), []);

  submitFailure = null;
  outcome = { ok: false, reason: 'DuePassed', block: 0 };
  const late = await uploadBody(Buffer.from('work'));
  assert.equal(late.status, 409);
  assert.equal(json(late).reason, 'DuePassed');
  assert.deepEqual(stored(), []);
  assert.equal(rows('uploads'), 0);
});

test('the file is stored before the chain is asked for the delivery', async () => {
  const bytes = Buffer.from('work stored before the chain');
  const filesAtSubmit: string[][] = [];
  useServerDeps({
    submitDelivery: async (id, hash) => {
      filesAtSubmit.push(stored());
      submitted.push([id, hash]);
      return TX;
    },
  });
  const reply = await uploadBody(bytes);
  assert.equal(reply.status, 201);
  assert.deepEqual(filesAtSubmit, [[`${sha256Hex(bytes)}.bin`]]);
});

test('a block that is not accepted takes no file, and the chain is not asked', async () => {
  state = stateWith([block(0, 'Created')]);
  const reply = await uploadBody(Buffer.from('early work'));
  assert.equal(reply.status, 409);
  assert.equal(json(reply).reason, 'WrongStatus');
  assert.deepEqual(stored(), []);
  assert.equal(rows('uploads'), 0);
  assert.deepEqual(submitted, []);
});

test('a block past its due time takes no file, and the chain is not asked', async () => {
  state = stateWith([{ ...block(0, 'Accepted'), due: new Date('2000-01-01T00:00:00Z') }]);
  const reply = await uploadBody(Buffer.from('late work'));
  assert.equal(reply.status, 409);
  assert.equal(json(reply).reason, 'DuePassed');
  assert.deepEqual(stored(), []);
  assert.equal(rows('uploads'), 0);
  assert.deepEqual(submitted, []);
});

test('a chain that gives no answer keeps the file, since the delivery may have landed', async () => {
  const bytes = Buffer.from('work whose answer never came');
  useServerDeps({
    outcomeOf: async () => {
      throw new Error('the node did not answer');
    },
  });
  const reply = await uploadBody(bytes);
  assert.equal(reply.status, 503);
  assert.deepEqual(stored(), [`${sha256Hex(bytes)}.bin`]);
  assert.equal(rows('uploads'), 1);
});

test('a refusal is answered even when the chain cannot be read to settle the file', async () => {
  const bytes = Buffer.from('work refused while the chain is down');
  let reads = 0;
  useServerDeps({
    readState: async () => {
      reads += 1;
      if (reads > 1) throw new Error('the node is down');
      return state;
    },
    submitDelivery: async () => {
      throw new ChainRejected('WrongStatus', 'WrongStatus');
    },
  });
  const reply = await uploadBody(bytes);
  assert.equal(reply.status, 409);
  assert.equal(json(reply).reason, 'WrongStatus');
  assert.deepEqual(stored(), [`${sha256Hex(bytes)}.bin`], 'no block can be checked for this file, so it stays');
});

test('a refused delivery keeps a file that another call is still sending', async () => {
  const bytes = Buffer.from('one file sent for two blocks');
  const sha = sha256Hex(bytes);
  const TX_REFUSED = 'cd'.repeat(32);
  state = stateWith([block(0, 'Accepted'), block(1, 'Accepted')]);
  let atChain!: () => void;
  const reachedChain = new Promise<void>((resolve) => {
    atChain = resolve;
  });
  let mayLand!: () => void;
  const landing = new Promise<void>((resolve) => {
    mayLand = resolve;
  });
  useServerDeps({
    submitDelivery: async (id, hash) => {
      submitted.push([id, hash]);
      if (id !== 0) return TX_REFUSED;
      atChain();
      await landing;
      return TX;
    },
    outcomeOf: async (txHash) => (txHash === TX_REFUSED ? { ok: false, reason: 'DuePassed', block: 1 } : { ok: true, events: [] }),
  });
  const upload = (id: number) => send('POST', `/blocks/${id}/delivery-file`, bytes, { 'content-type': 'text/plain', 'X-Delivery-Sha256': sha });
  const first = upload(0);
  try {
    await Promise.race([reachedChain, first]);
    const refused = await upload(1);
    assert.equal(refused.status, 409);
    assert.deepEqual(stored(), [`${sha}.bin`], 'block 0 is still sending this file, so the refusal keeps it');
  } finally {
    mayLand();
  }
  const accepted = await first;
  assert.equal(accepted.status, 201);
  assert.deepEqual(stored(), [`${sha}.bin`]);
});

test('non_text_upload_stored', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
  const reply = await uploadBody(png, sha256Hex(png), 'image/png');
  assert.equal(reply.status, 201);
  assert.deepEqual(stored(), [`${sha256Hex(png)}.bin`]);
  const row = db().prepare('SELECT content_type, size FROM uploads WHERE sha256 = ?').get(sha256Hex(png)) as Record<string, unknown>;
  assert.deepEqual({ ...row }, { content_type: 'image/png', size: png.length });
});

test('brief_hash_matches_text', () => {
  const text = 'Pilot report: méthod, results, and open risks';
  const { sha256 } = saveBrief(text);
  assert.equal(sha256, createHash('sha256').update(text, 'utf8').digest('hex'));
  assert.equal(briefText(sha256), text);
});

test('brief_over_limit_refused', () => {
  assert.equal(saveBrief('a'.repeat(BRIEF_MAX_CHARS)).sha256.length, 64);
  assert.throws(() => saveBrief('a'.repeat(BRIEF_MAX_CHARS + 1)), /at most 20000/);
});

test('brief_stored_only_when_the_block_is_created', async () => {
  const body = { payee: PAYEE, amountCcd: '1', dueIso: '2099-01-01T00:00:00.000Z', briefText: BRIEF };
  const headers = { 'content-type': 'application/json' };

  const ok = await send('POST', '/blocks', JSON.stringify(body), headers);
  assert.equal(ok.status, 201);
  assert.equal(created[0].briefHash, BRIEF_SHA);
  assert.equal(briefText(BRIEF_SHA), BRIEF);

  useDatabase(':memory:');
  outcome = { ok: false, reason: 'Paused', block: null };
  const refused = await send('POST', '/blocks', JSON.stringify(body), headers);
  assert.equal(refused.status, 409);
  assert.equal(json(refused).reason, 'Paused');
  assert.equal(rows('briefs'), 0);
});

test('payee_reads_the_brief_until_it_is_purged', async () => {
  const { sha256 } = saveBrief(BRIEF);
  assert.equal(sha256, BRIEF_SHA);
  const reply = await send('GET', '/blocks/0/brief');
  assert.equal(reply.status, 200);
  assert.equal(json(reply).text, BRIEF);

  const closed = new Date('2026-11-01T00:00:00Z');
  markClosed(BRIEF_SHA, null, closed);
  purgeExpired(new Date(closed.getTime() + 31 * DAY_MS));
  const gone = await send('GET', '/blocks/0/brief');
  assert.equal(gone.status, 404);
});

test('retention_clock_waits_for_open_blocks', () => {
  const text = 'A brief that two blocks share';
  const { sha256: briefSha } = saveBrief(text);
  const first = Buffer.from('first delivery');
  const firstSha = sha256Hex(first);
  storeDelivery({ sha256: firstSha, bytes: first, contentType: 'text/plain', now: new Date('2026-11-01T00:00:00Z') });
  const closedAt = (table: 'briefs' | 'uploads', sha: string) =>
    (db().prepare(`SELECT closed_at FROM ${table} WHERE sha256 = ?`).get(sha) as { closed_at: string | null }).closed_at;

  const released = { ...block(0, 'Released'), briefHash: briefSha, deliveryHash: firstSha };
  const open = { ...block(1, 'Delivered'), briefHash: briefSha, deliveryHash: null };
  const t1 = new Date('2026-11-02T00:00:00Z');
  startRetentionClocks([released, open], t1);
  assert.equal(closedAt('briefs', briefSha), null, 'block 1 still uses the brief, so its clock has not started');
  assert.equal(closedAt('uploads', firstSha), t1.toISOString(), 'the delivery of the released block is closed');

  const t2 = new Date('2026-11-05T00:00:00Z');
  startRetentionClocks([released, { ...open, status: 'Released' }], t2);
  assert.equal(closedAt('briefs', briefSha), t2.toISOString(), 'the brief closes when its last block closes');
  assert.equal(closedAt('uploads', firstSha), t1.toISOString(), 'the first close time is kept');

  purgeExpired(new Date(t2.getTime() + 29 * DAY_MS));
  assert.equal(briefText(briefSha), text, 'the brief is kept until 30 days after its last block closed');
  purgeExpired(new Date(t2.getTime() + 31 * DAY_MS));
  assert.equal(briefText(briefSha), null);
});

test('a file no block uses is closed an hour after it was stored', () => {
  const orphan = Buffer.from('a file whose delivery never reached the chain');
  const used = Buffer.from('a file that a block uses');
  const orphanSha = sha256Hex(orphan);
  const usedSha = sha256Hex(used);
  const storedAt = new Date('2026-11-01T00:00:00Z');
  storeDelivery({ sha256: orphanSha, bytes: orphan, contentType: 'text/plain', now: storedAt });
  storeDelivery({ sha256: usedSha, bytes: used, contentType: 'text/plain', now: storedAt });
  const delivered = { ...block(1, 'Delivered'), deliveryHash: usedSha };
  const closedAt = (sha: string) =>
    (db().prepare('SELECT closed_at FROM uploads WHERE sha256 = ?').get(sha) as { closed_at: string | null }).closed_at;

  startRetentionClocks([block(0, 'Accepted'), delivered], new Date(storedAt.getTime() + 30 * 60_000));
  assert.equal(closedAt(orphanSha), null, 'within its first hour the upload may still reach the chain');

  const later = new Date(storedAt.getTime() + 2 * 60 * 60_000);
  startRetentionClocks([block(0, 'Accepted'), delivered], later);
  assert.equal(closedAt(orphanSha), later.toISOString());
  assert.equal(closedAt(usedSha), null, 'a block still uses this file, so its clock has not started');

  purgeExpired(new Date(later.getTime() + 31 * DAY_MS));
  assert.deepEqual(stored(), [`${usedSha}.bin`]);
});

test('purge_after_30_days', async () => {
  const text = 'Client brief kept for the retention test';
  const { sha256: briefSha } = saveBrief(text);
  const file = Buffer.from('delivered work for the retention test');
  const deliverySha = sha256Hex(file);
  const reply = await uploadBody(file);
  assert.equal(reply.status, 201);

  const closed = new Date('2026-11-01T00:00:00Z');
  markClosed(briefSha, deliverySha, closed);

  purgeExpired(new Date(closed.getTime() + 29 * DAY_MS));
  assert.equal(briefText(briefSha), text);
  assert.deepEqual(stored(), [`${deliverySha}.bin`]);

  purgeExpired(new Date(closed.getTime() + 31 * DAY_MS));
  assert.equal(briefText(briefSha), null);
  assert.deepEqual(stored(), []);
  assert.equal(
    (db().prepare('SELECT COUNT(*) AS n FROM briefs WHERE sha256 = ?').get(briefSha) as { n: number }).n,
    1,
  );
  assert.equal(
    (db().prepare('SELECT COUNT(*) AS n FROM uploads WHERE sha256 = ?').get(deliverySha) as { n: number }).n,
    1,
  );
});
