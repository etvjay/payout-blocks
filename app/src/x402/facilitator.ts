import { readFileSync, statSync } from 'node:fs';
import express, { type Express, type Request, type Response } from 'express';
import type { Network, PaymentPayload, PaymentRequirements, SettleResponse, VerifyResponse } from '@x402/core/types';
import { CHAIN_ID } from '../config.ts';

/** The part of the library's facilitator scheme this server uses. ExactConcordiumScheme has all three methods. */
export type FacilitatorScheme = {
  getExtra(network: Network): Record<string, unknown> | undefined;
  verify(payload: PaymentPayload, requirements: PaymentRequirements): Promise<VerifyResponse>;
  settle(payload: PaymentPayload, requirements: PaymentRequirements): Promise<SettleResponse>;
};

export type SponsorKey = { address: string; signingKeyHex: string };

/** Refuses every network but the testnet. The facilitator signs for no other network. */
export function assertTestnet(network: string): void {
  if (network !== CHAIN_ID) throw new Error(`x402 facilitator refuses network ${network}: testnet only`);
}

/**
 * Reads the sponsor key file. The file must be mode 0600 and hold an address and a 64-character hex signing key. Every error
 * names the file and the problem, and never the file's contents.
 */
export function loadSponsorKey(file: string): SponsorKey {
  const mode = statSync(file).mode & 0o777;
  if (mode !== 0o600) throw new Error(`sponsor key file ${file} must have mode 0600, found ${mode.toString(8)}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    // The parser's own message can quote the file, so it is not passed on.
    throw new Error(`sponsor key file ${file} is not valid JSON`);
  }
  if (!isObject(parsed)) throw new Error(`sponsor key file ${file} is not a JSON object`);
  const { address, signingKeyHex } = parsed;
  if (typeof address !== 'string' || address === '') throw new Error(`sponsor key file ${file} has no address field`);
  if (typeof signingKeyHex !== 'string') throw new Error(`sponsor key file ${file} has no signingKeyHex field`);
  if (!/^[0-9a-fA-F]{64}$/.test(signingKeyHex)) {
    throw new Error(`sponsor key file ${file}: signingKeyHex must be 64 hex characters`);
  }
  return { address, signingKeyHex };
}

/**
 * The facilitator's HTTP app. GET /supported names the sponsor. POST /verify and POST /settle call the scheme. It refuses to
 * build when the scheme would sign for a sponsor other than the one the key file names.
 */
export function createFacilitator(scheme: FacilitatorScheme, network: Network, feePayer: string): Express {
  const extra = scheme.getExtra(network);
  if (extra?.feePayer !== feePayer) {
    throw new Error('x402 facilitator: the scheme signs for a sponsor other than the key file');
  }
  const app = express();
  app.use(express.json());
  app.get('/supported', (_req, res) => {
    res.json({ kinds: [{ x402Version: 2, scheme: 'exact', network, extra }] });
  });
  app.post('/verify', answer('verify', (payload, requirements) => scheme.verify(payload, requirements)));
  app.post('/settle', answer('settle', (payload, requirements) => scheme.settle(payload, requirements)));
  return app;
}

type SchemeCall = (payload: PaymentPayload, requirements: PaymentRequirements) => Promise<unknown>;

/**
 * One scheme call as a route. A missing field answers 400 before the scheme runs. Any result the scheme returns answers 200,
 * valid or not. A thrown error answers 500 with no detail, because a signing failure can carry key material in its message.
 */
function answer(name: 'verify' | 'settle', call: SchemeCall) {
  return async (req: Request, res: Response): Promise<void> => {
    const body: unknown = req.body;
    const fields: Record<string, unknown> = isObject(body) ? body : {};
    const { paymentPayload, paymentRequirements } = fields;
    if (!isObject(paymentPayload) || !isObject(paymentRequirements)) {
      res.status(400).json({ error: `${name} needs paymentPayload and paymentRequirements` });
      return;
    }
    try {
      res.json(await call(paymentPayload as PaymentPayload, paymentRequirements as PaymentRequirements));
    } catch (error) {
      // Only the error's type is logged, for the same reason.
      console.error(`x402 facilitator ${name} failed: ${error instanceof Error ? error.name : 'non-error value'}`);
      res.status(500).json({ error: `${name} failed` });
    }
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
