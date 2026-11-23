import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { createApp, useServerDeps } from '../src/server.ts';

// The owner and payee routes answer only this machine, and a change must come from the app's own page. A page on
// another site, or a page that rebinds its own host name to 127.0.0.1, must not reach the chain through them.

const TX = 'ab'.repeat(32);
const ADJUDICATOR = '3nECVr1DQDue9LMkuCpPPa7UdU332u5EyXS78g8VdRaRkC5Eyp';

let server: Server;
let port = 0;
let calls: unknown[][] = [];

type Reply = { status: number; text: string };

/** Sends a request with the given headers. A Host or Origin header set here is what a browser page would send. */
function send(method: string, path: string, headers: Record<string, string> = {}, body?: unknown): Promise<Reply> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const sent = payload === undefined ? headers : { 'content-type': 'application/json', ...headers };
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: sent }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

before(async () => {
  server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  port = (server.address() as AddressInfo).port;
});

after(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  calls = [];
  // Every chain call the tested routes can reach is a recorder, so no test can send a transaction.
  useServerDeps({
    approveRelease: async (id) => {
      calls.push(['approveRelease', id]);
      return TX;
    },
    outcomeOf: async () => ({ ok: true, events: [] }),
    revokeAdjudicator: async (address) => {
      calls.push(['revokeAdjudicator', address]);
      return TX;
    },
  });
});

test('a page from another site cannot approve a block', async () => {
  const reply = await send('POST', '/blocks/0/approve', { origin: 'http://evil.example' });
  assert.equal(reply.status, 403);
  assert.match(JSON.parse(reply.text).error, /another page/);
  assert.deepEqual(calls, [], 'the approval never reaches the chain');
});

test('a page that rebinds a host name to this machine can neither read nor change', async () => {
  const host = `attacker.example:${port}`;
  const change = await send('POST', '/paused', { host }, { paused: true });
  assert.equal(change.status, 403);
  assert.match(JSON.parse(change.text).error, /only on this computer/);
  const read = await send('GET', '/owner.html', { host });
  assert.equal(read.status, 403);
  assert.deepEqual(calls, [], 'the envelope never reaches the chain');
});

test('a change whose origin is not the app itself is refused, including the null origin of a file page', async () => {
  const origins = ['null', `http://localhost:${port + 1}`, `http://127.0.0.1:${port + 1}`];
  for (const origin of origins) {
    const reply = await send('POST', `/judges/${ADJUDICATOR}/revoke`, { origin });
    assert.equal(reply.status, 403, `origin ${origin}`);
  }
  assert.deepEqual(calls, [], 'no revocation reaches the chain');
});

test('the app serves its page and answers its own requests on 127.0.0.1 and on localhost', async () => {
  assert.equal((await send('GET', '/owner.html')).status, 200);
  const local = await send('POST', '/blocks/0/approve', { host: `localhost:${port}`, origin: `http://localhost:${port}` });
  assert.equal(local.status, 200);
  assert.deepEqual(JSON.parse(local.text), { txHash: TX });
  const own = await send('POST', `/judges/${ADJUDICATOR}/revoke`, { origin: `http://127.0.0.1:${port}` });
  assert.equal(own.status, 200);
  assert.deepEqual(calls, [
    ['approveRelease', 0],
    ['revokeAdjudicator', ADJUDICATOR],
  ]);
});

test('a program that sends no Origin header is answered when it names this machine', async () => {
  const reply = await send('POST', '/blocks/0/approve');
  assert.equal(reply.status, 200);
  assert.deepEqual(calls, [['approveRelease', 0]]);
});
