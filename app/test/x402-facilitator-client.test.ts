import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { PaymentPayload, PaymentRequirements } from '@x402/core/types';
import { createFacilitatorClient, FacilitatorUnavailable } from '../src/x402/facilitator-client.ts';

type Handler = (req: IncomingMessage, body: string, res: ServerResponse) => void;

/** A local HTTP stub on loopback. Returns its base URL and a close function that also drops open connections. */
async function stub(handler: Handler) {
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      body += chunk;
    });
    req.on('end', () => handler(req, body, res));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return { url: `http://127.0.0.1:${port}`, close };
}

function reply(res: ServerResponse, status: number, body: string, type = 'application/json'): void {
  res.writeHead(status, { 'content-type': type });
  res.end(body);
}

const payload = { marker: 'payload' } as unknown as PaymentPayload;
const requirements = { marker: 'requirements' } as unknown as PaymentRequirements;
const TIMEOUTS = { verifyMs: 2_000, settleMs: 2_000 };

test('supported reads the fee payer', async () => {
  const s = await stub((req, _body, res) => {
    if (req.method === 'GET' && req.url === '/supported') {
      reply(res, 200, JSON.stringify({ kinds: [{ x402Version: 2, scheme: 'exact', network: 'ccd:test', extra: { feePayer: 'sponsor-test' } }] }));
    } else {
      reply(res, 404, '{}');
    }
  });
  try {
    const client = createFacilitatorClient(s.url, TIMEOUTS);
    assert.deepEqual(await client.supported(), { network: 'ccd:test', feePayer: 'sponsor-test' });
  } finally {
    await s.close();
  }
});

test('supported without a fee payer throws FacilitatorUnavailable', async () => {
  const s = await stub((req, _body, res) => {
    if (req.method === 'GET' && req.url === '/supported') {
      reply(res, 200, JSON.stringify({ kinds: [{ x402Version: 2, scheme: 'exact', network: 'ccd:test' }] }));
    } else {
      reply(res, 404, '{}');
    }
  });
  try {
    const client = createFacilitatorClient(s.url, TIMEOUTS);
    await assert.rejects(client.supported(), FacilitatorUnavailable);
  } finally {
    await s.close();
  }
});

test('verify and settle forward the bodies', async () => {
  const seen: Record<string, unknown> = {};
  const s = await stub((req, body, res) => {
    if (req.method !== 'POST') {
      reply(res, 404, '{}');
      return;
    }
    seen[req.url ?? ''] = JSON.parse(body);
    if (req.url === '/verify') reply(res, 200, JSON.stringify({ isValid: true }));
    else reply(res, 200, JSON.stringify({ success: true, transaction: 'tx-test' }));
  });
  try {
    const client = createFacilitatorClient(s.url, TIMEOUTS);
    assert.deepEqual(await client.verify(payload, requirements), { isValid: true });
    assert.deepEqual(await client.settle(payload, requirements), { success: true, transaction: 'tx-test' });
    assert.deepEqual(seen['/verify'], { paymentPayload: payload, paymentRequirements: requirements });
    assert.deepEqual(seen['/settle'], { paymentPayload: payload, paymentRequirements: requirements });
  } finally {
    await s.close();
  }
});

test('a slow reply throws FacilitatorUnavailable', async () => {
  const s = await stub(() => {
    // Never answers, so the client's own timeout is what ends the call.
  });
  try {
    const client = createFacilitatorClient(s.url, { verifyMs: 50, settleMs: 50 });
    await assert.rejects(client.verify(payload, requirements), FacilitatorUnavailable);
  } finally {
    await s.close();
  }
});

test('a non-JSON reply throws FacilitatorUnavailable', async () => {
  const s = await stub((_req, _body, res) => reply(res, 200, 'not json', 'text/plain'));
  try {
    const client = createFacilitatorClient(s.url, TIMEOUTS);
    await assert.rejects(client.verify(payload, requirements), FacilitatorUnavailable);
  } finally {
    await s.close();
  }
});

test('a non-2xx reply throws FacilitatorUnavailable', async () => {
  const s = await stub((_req, _body, res) => reply(res, 500, '{"error":"boom"}'));
  try {
    const client = createFacilitatorClient(s.url, TIMEOUTS);
    await assert.rejects(client.settle(payload, requirements), FacilitatorUnavailable);
  } finally {
    await s.close();
  }
});

test('a refused connection throws FacilitatorUnavailable', async () => {
  const s = await stub(() => {
    // Closed below, before the client calls, so nothing listens on the port.
  });
  await s.close();
  const client = createFacilitatorClient(s.url, TIMEOUTS);
  await assert.rejects(client.verify(payload, requirements), FacilitatorUnavailable);
});
