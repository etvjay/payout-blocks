import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { boundToPayee, checkBadge, useBadgeDeps } from '../src/badge.ts';

// Registry answers captured on 21 Nov 2026: a valid testnet badge, and our own badge, which has no agent card yet.
const VALID = JSON.parse(readFileSync(new URL('./fixtures/badge-valid.json', import.meta.url), 'utf8'));
const INVALID = JSON.parse(readFileSync(new URL('./fixtures/badge-invalid.json', import.meta.url), 'utf8'));
const BADGE = 'JyP9TwhskJ6cKHDzW23Yj';
const OWNER = VALID.on_chain.owner_account as string;
const PAYEE = '4MMcTyrPBboJ8r6jPg1uzZNZce5z7guj1xa1QdFuoweSwXUEa2';
const ANSWER_URL = `https://agent-registry-mcp.concordium.com/v1/badge-check/${BADGE}`;

let calls: string[] = [];
let clockMs = 0;
let respond: () => Response | Promise<Response>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => {
  calls = [];
  clockMs = 0;
  respond = () => json(VALID);
  useBadgeDeps({
    fetch: async (url) => {
      calls.push(url);
      return respond();
    },
    now: () => clockMs,
  });
});

test('a valid testnet badge passes and names the account that owns it', async () => {
  assert.deepEqual(await checkBadge(BADGE), { valid: true, network: 'testnet', owner: OWNER });
  assert.deepEqual(calls, [ANSWER_URL]);
});

test('a valid badge is bound to its owner account', async () => {
  const result = await checkBadge(BADGE);
  assert.deepEqual(boundToPayee(result, OWNER), result);
});

test('a valid badge owned by another account is refused for this payee', async () => {
  const result = boundToPayee(await checkBadge(BADGE), PAYEE);
  assert.equal(result.valid, false);
  assert.equal(result.owner, OWNER);
  assert.ok((result.reason ?? '').includes(OWNER), 'the reason names the owner account');
});

test('a valid badge the registry gives no owner for is refused when a payee is named', async () => {
  const onChain = Object.fromEntries(Object.entries(VALID.on_chain).filter(([key]) => key !== 'owner_account'));
  respond = () => json({ ...VALID, on_chain: onChain });
  const result = boundToPayee(await checkBadge(BADGE), OWNER);
  assert.equal(result.valid, false);
  assert.match(result.reason ?? '', /owner/);
});

test('a badge with badge_valid false fails and gives the registry reason', async () => {
  respond = () => json(INVALID);
  const result = await checkBadge(BADGE);
  assert.equal(result.valid, false);
  assert.match(result.reason ?? '', /no agent_uri/);
});

test('a badge on mainnet fails even when the registry says it is valid', async () => {
  respond = () => json({ ...VALID, network: 'mainnet' });
  const result = await checkBadge(BADGE);
  assert.equal(result.valid, false);
  assert.equal(result.network, 'mainnet');
  assert.match(result.reason ?? '', /mainnet/);
});

test('an agent whose on-chain status is not Active fails', async () => {
  respond = () => json({ ...VALID, on_chain: { ...VALID.on_chain, status: 'Revoked' } });
  const result = await checkBadge(BADGE);
  assert.equal(result.valid, false);
  assert.match(result.reason ?? '', /Revoked/);
});

test('a network error fails closed', async () => {
  respond = () => {
    throw new TypeError('fetch failed');
  };
  const result = await checkBadge(BADGE);
  assert.equal(result.valid, false);
  assert.match(result.reason ?? '', /fetch failed/);
});

test('an HTTP error from the registry fails closed', async () => {
  respond = () => json({ error: 'unavailable' }, 503);
  const result = await checkBadge(BADGE);
  assert.equal(result.valid, false);
  assert.match(result.reason ?? '', /HTTP 503/);
});

test('an id the registry cannot read as a badge id fails with a clear reason', async () => {
  respond = () => json({ error: 'bad_request', message: 'config error: not a badge token address' }, 400);
  const result = await checkBadge(BADGE);
  assert.equal(result.valid, false);
  assert.match(result.reason ?? '', /does not recognise this as a badge id/);
  assert.equal(calls.length, 1);
});

test('an answer without a badge_valid field fails closed', async () => {
  respond = () => json({ network: 'testnet', on_chain: { status: 'Active' } });
  assert.equal((await checkBadge(BADGE)).valid, false);
});

test('an agent id that is not base58 is refused without calling the registry', async () => {
  const result = await checkBadge('../v1/get-badge-JSON/x');
  assert.equal(result.valid, false);
  assert.equal(calls.length, 0);
});

test('a definitive answer is reused for 60 seconds, then asked again', async () => {
  await checkBadge(BADGE);
  clockMs = 59_000;
  assert.equal((await checkBadge(BADGE)).valid, true);
  assert.equal(calls.length, 1, 'a call within 60 seconds uses the cache');
  clockMs = 61_000;
  assert.equal((await checkBadge(BADGE)).valid, true);
  assert.equal(calls.length, 2, 'a call after 60 seconds asks the registry again');
});

test('a failed check is not cached, so the next call asks again', async () => {
  respond = () => {
    throw new TypeError('fetch failed');
  };
  assert.equal((await checkBadge(BADGE)).valid, false);
  respond = () => json(VALID);
  assert.equal((await checkBadge(BADGE)).valid, true);
  assert.equal(calls.length, 2);
});
