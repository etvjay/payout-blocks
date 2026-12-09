import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import type { PaymentPayload, PaymentRequirements, SettleResponse } from '@x402/core/types';

export type PaidAnswer = { status: number; body: unknown; paymentResponse?: SettleResponse };

export type PayOptions = {
  url: string;
  createPayload: (requirements: PaymentRequirements) => Promise<{ x402Version: number; payload: unknown }>;
};

/**
 * Reads a record that may ask for payment. A first answer other than 402 comes back as it was. A 402 names the requirements
 * in PAYMENT-REQUIRED; the payer signs the first of them and sends the payload in PAYMENT-SIGNATURE on a second GET, which
 * answers with the record and PAYMENT-RESPONSE.
 */
export async function payForRecord({ url, createPayload }: PayOptions): Promise<PaidAnswer> {
  const first = await fetch(url);
  if (first.status !== 402) return { status: first.status, body: await bodyOf(first) };
  const header = first.headers.get('PAYMENT-REQUIRED');
  if (header === null) throw new Error('the 402 has no PAYMENT-REQUIRED header');
  const required = decodePaymentRequiredHeader(header);
  const [accepted] = required.accepts ?? [];
  if (accepted === undefined) throw new Error('the 402 names no accepted payment');
  const { x402Version, payload } = await createPayload(accepted);
  const envelope = { x402Version, resource: required.resource, accepted, payload } as PaymentPayload;
  const second = await fetch(url, { headers: { 'PAYMENT-SIGNATURE': encodePaymentSignatureHeader(envelope) } });
  const answer: PaidAnswer = { status: second.status, body: await bodyOf(second) };
  const receipt = second.headers.get('PAYMENT-RESPONSE');
  return receipt === null ? answer : { ...answer, paymentResponse: decodePaymentResponseHeader(receipt) };
}

async function bodyOf(response: Response): Promise<unknown> {
  const text = await response.text();
  return (response.headers.get('content-type') ?? '').includes('application/json') ? JSON.parse(text) : text;
}
