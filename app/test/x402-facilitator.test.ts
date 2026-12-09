import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { Express } from 'express';
import { CHAIN_ID } from '../src/config.ts';
import { assertTestnet, createFacilitator, loadSponsorKey, type FacilitatorScheme } from '../src/x402/facilitator.ts';

const SPONSOR = 'sponsor-test';
const KEY = '0123456789abcdef'.repeat(4);
const MAINNET = 'ccd:9dd9ca4d19e9393877d2c44b70f89acb';
const good = JSON.stringify({ address: SPONSOR, signingKeyHex: KEY });

/** A key file in a fresh temp directory, written with the given mode. The directory is removed when the test ends. */
function keyFile(t: TestContext, content: string, mode: number): string {
  const dir = mkdtempSync(join(tmpdir(), 'x402-key-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'sponsor.key.json');
  writeFileSync(file, content);
  chmodSync(file, mode);
  return file;
}

function fakeScheme(feePayer: string): FacilitatorScheme {
  return {
    getExtra: () => ({ feePayer }),
    verify: async () => ({ isValid: true, payer: 'payer-test' }),
    settle: async () => ({ success: true, transaction: 'tx-test', network: CHAIN_ID, payer: 'payer-test' }),
  };
}

/** Serves an app on loopback. close() also drops open connections. */
async function serve(app: Express): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = await new Promise((resolve) => {
    const started: Server = app.listen(0, '127.0.0.1', () => resolve(started));
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

function post(url: string, body: unknown): Promise<Response> {
  return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

test('loads a 0600 key file with both fields', (t) => {
  assert.deepEqual(loadSponsorKey(keyFile(t, good, 0o600)), { address: SPONSOR, signingKeyHex: KEY });
});

test('loadSponsorKey refuses a file that is not mode 0600', (t) => {
  assert.throws(() => loadSponsorKey(keyFile(t, good, 0o644)), /must have mode 0600/);
});

test('a missing field is refused', (t) => {
  assert.throws(() => loadSponsorKey(keyFile(t, JSON.stringify({ address: SPONSOR }), 0o600)), /signingKeyHex/);
});

test('the error text never contains the key', (t) => {
  // The file is not valid JSON. The parser's own message would quote part of it, so the loader must not pass it on.
  const broken = `{"address":"${SPONSOR}","signingKeyHex":"${KEY}",`;
  assert.throws(
    () => loadSponsorKey(keyFile(t, broken, 0o600)),
    (error: Error) => {
      assert.ok(!error.message.includes(KEY));
      assert.ok(!String(error.stack).includes(KEY));
      return true;
    },
  );
});

test('a key that is not 64 hex characters is refused without echoing it', (t) => {
  const short = 'k3y-too-short';
  assert.throws(
    () => loadSponsorKey(keyFile(t, JSON.stringify({ address: SPONSOR, signingKeyHex: short }), 0o600)),
    (error: Error) => {
      assert.match(error.message, /64 hex/);
      assert.ok(!error.message.includes(short));
      return true;
    },
  );
});

test('assertTestnet accepts testnet and refuses mainnet', () => {
  assert.doesNotThrow(() => assertTestnet(CHAIN_ID));
  assert.throws(() => assertTestnet(MAINNET), /testnet/);
});

test('createFacilitator refuses a scheme that signs for another sponsor', () => {
  assert.throws(() => createFacilitator(fakeScheme('other-sponsor'), CHAIN_ID, SPONSOR), /sponsor/);
});

test('GET /supported lists the fee payer', async () => {
  const s = await serve(createFacilitator(fakeScheme(SPONSOR), CHAIN_ID, SPONSOR));
  try {
    const res = await fetch(`${s.url}/supported`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      kinds: [{ x402Version: 2, scheme: 'exact', network: CHAIN_ID, extra: { feePayer: SPONSOR } }],
    });
  } finally {
    await s.close();
  }
});

test('POST /verify forwards to the scheme', async () => {
  const calls: unknown[][] = [];
  const scheme: FacilitatorScheme = {
    ...fakeScheme(SPONSOR),
    verify: async (payload, requirements) => {
      calls.push([payload, requirements]);
      return { isValid: true, payer: 'payer-test' };
    },
  };
  const s = await serve(createFacilitator(scheme, CHAIN_ID, SPONSOR));
  try {
    const payload = { marker: 'payload' };
    const requirements = { marker: 'requirements' };
    const res = await post(`${s.url}/verify`, { paymentPayload: payload, paymentRequirements: requirements });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { isValid: true, payer: 'payer-test' });
    assert.deepEqual(calls, [[payload, requirements]]);
  } finally {
    await s.close();
  }
});

test('a missing body field answers 400 and calls no scheme', async () => {
  let called = false;
  const scheme: FacilitatorScheme = {
    ...fakeScheme(SPONSOR),
    verify: async () => {
      called = true;
      return { isValid: true };
    },
  };
  const s = await serve(createFacilitator(scheme, CHAIN_ID, SPONSOR));
  try {
    const res = await post(`${s.url}/verify`, { paymentPayload: { marker: 'payload' } });
    assert.equal(res.status, 400);
    assert.equal(called, false);
  } finally {
    await s.close();
  }
});

test('a thrown scheme error answers 500 without key material', async () => {
  const scheme: FacilitatorScheme = {
    ...fakeScheme(SPONSOR),
    settle: async () => {
      throw new Error(`signing failed with ${KEY}`);
    },
  };
  const s = await serve(createFacilitator(scheme, CHAIN_ID, SPONSOR));
  try {
    const res = await post(`${s.url}/settle`, { paymentPayload: { marker: 'payload' }, paymentRequirements: { marker: 'requirements' } });
    const body = await res.text();
    assert.equal(res.status, 500);
    assert.ok(!body.includes(KEY));
  } finally {
    await s.close();
  }
});
