// THROWAWAY x402 spike (Task 18). Testnet only. Not part of the app.
// --dry-run: builds and sender-signs one payment, runs the facilitator's checks, sends nothing.
// --send:    pays one fee for one judgment: checks, sponsors, submits, waits for finalization.
import { createServer } from 'node:http';
import * as sdk from '@concordium/web-sdk';
import { CONCORDIUM_TESTNET_CAIP2, getExplorerTxUrl, toConcordiumFacilitatorSigner } from '@x402/concordium';
import { ExactConcordiumScheme as ClientScheme } from '@x402/concordium/exact/client';
import { ExactConcordiumScheme as FacilitatorScheme } from '@x402/concordium/exact/facilitator';
import { ExactConcordiumScheme as ServerScheme } from '@x402/concordium/exact/server';
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
  encodePaymentSignatureHeader,
} from '@x402/core/http';
import { GRPC, loadRoles, microToCcd } from './lib.mjs';

const MODE = process.argv.includes('--send') ? 'send' : process.argv.includes('--dry-run') ? 'dry-run' : '';
if (!MODE) throw new Error('usage: node spike.mjs --dry-run | --send');

const NETWORK = CONCORDIUM_TESTNET_CAIP2;
const AMOUNT = '100000'; // 0.1 CCD in microCCD
const { addr, keyOf } = loadRoles();
const payer = addr('owner'); // the owner pays the fee for a first judgment
const payTo = addr('judgeA'); // the judge account is paid
const sponsor = addr('release'); // the facilitator's account pays the transaction energy
if (new Set([payer, payTo, sponsor]).size !== 3) throw new Error('payer, payTo and sponsor must all differ');

const sponsorSigner = toConcordiumFacilitatorSigner(sponsor, keyOf('release'), { ...GRPC, useTls: true, network: NETWORK });
const facilitator = new FacilitatorScheme({
  signer: sponsorSigner,
  requireFinalization: true,
  finalizationTimeoutMs: 120_000,
  maxExpiryOffsetSeconds: 600,
});
const server = new ServerScheme();
const client = new ClientScheme(
  { accountAddress: sdk.AccountAddress.fromBase58(payer), signer: sdk.buildBasicAccountSigner(keyOf('owner')) },
  { grpcUrl: `${GRPC.host}:${GRPC.port}`, useTls: true },
);

const price = await server.parsePrice({ amount: AMOUNT, asset: 'CCD' }, NETWORK);
const requirements = await server.enhancePaymentRequirements(
  { scheme: 'exact', network: NETWORK, amount: price.amount, asset: price.asset, payTo, maxTimeoutSeconds: 120, extra: price.extra ?? {} },
  { x402Version: 2, scheme: 'exact', network: NETWORK, extra: facilitator.getExtra(NETWORK) },
  [],
);

const balances = async () => ({
  payer: (await sponsorSigner.getAccountInfo(payer)).accountAmount.microCcdAmount,
  payTo: (await sponsorSigner.getAccountInfo(payTo)).accountAmount.microCcdAmount,
  sponsor: (await sponsorSigner.getAccountInfo(sponsor)).accountAmount.microCcdAmount,
});

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};

// A stub resource: the judge fee unlocks one stub judgment. No model is called.
const httpServer = createServer(async (req, res) => {
  try {
    const signature = req.headers['payment-signature'];
    const url = `http://127.0.0.1:${httpServer.address().port}${req.url}`;
    if (!signature) {
      const required = {
        x402Version: 2,
        error: 'Payment required',
        resource: { url, description: 'Spike: one judgment fee (stub judgment)', mimeType: 'application/json' },
        accepts: [requirements],
      };
      return json(res, 402, required, { 'PAYMENT-REQUIRED': encodePaymentRequiredHeader(required) });
    }
    const paymentPayload = decodePaymentSignatureHeader(signature);
    const verified = await facilitator.verify(paymentPayload, requirements);
    if (!verified.isValid) return json(res, 402, { error: verified.invalidReason ?? 'verify failed', verify: verified });
    if (MODE === 'dry-run') return json(res, 200, { dryRun: true, verify: verified });
    const settled = await facilitator.settle(paymentPayload, requirements);
    if (!settled.success) return json(res, 402, { error: settled.errorReason ?? 'settle failed' });
    return json(res, 200, { judgment: 'SPIKE STUB: no model ruling', txHash: settled.transaction }, { 'PAYMENT-RESPONSE': encodePaymentResponseHeader(settled) });
  } catch (err) {
    return json(res, 500, { error: String(err?.message ?? err) });
  }
});

let exitCode = 0;
try {
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${httpServer.address().port}/judge/spike-1`;
  const before = await balances();
  const first = await fetch(url);
  if (first.status !== 402) throw new Error(`expected 402 before payment, got ${first.status}`);
  const required = decodePaymentRequiredHeader(first.headers.get('PAYMENT-REQUIRED'));
  const accepted = required.accepts[0];
  const { x402Version, payload } = await client.createPaymentPayload(2, accepted);
  const paymentPayload = { x402Version, resource: required.resource, accepted, payload };
  const second = await fetch(url, { headers: { 'PAYMENT-SIGNATURE': encodePaymentSignatureHeader(paymentPayload) } });
  const body = await second.json();
  const receiptHeader = second.headers.get('PAYMENT-RESPONSE');
  console.log(JSON.stringify({ mode: MODE, requirements, status: second.status, body, receipt: receiptHeader ? decodePaymentResponseHeader(receiptHeader) : null }, null, 2));
  if (MODE === 'send' && second.status === 200) {
    const info = await sponsorSigner.waitForFinalization(body.txHash, 120_000);
    console.log(`finalization: ${info.status}, sender ${info.sender}, recipient ${info.recipient}, amount ${info.amount}, asset ${info.asset}`);
    console.log(`explorer: ${getExplorerTxUrl(NETWORK, body.txHash)}`);
  }
  const after = await balances();
  for (const name of Object.keys(before)) console.log(`${name} change: ${microToCcd(after[name] - before[name])}`);
} catch (err) {
  console.error(`spike failed: ${err?.message ?? err}`);
  exitCode = 1;
} finally {
  httpServer.close();
  process.exit(exitCode);
}
