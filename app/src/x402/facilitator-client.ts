import type { PaymentPayload, PaymentRequirements, SettleResponse, VerifyResponse } from '@x402/core/types';

/** The facilitator did not answer with JSON: a refused connection, a timeout, an error status, or a reply that is not JSON. */
export class FacilitatorUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FacilitatorUnavailable';
  }
}

export type FacilitatorClient = {
  supported(): Promise<{ network: string; feePayer: string }>;
  verify(payload: PaymentPayload, requirements: PaymentRequirements): Promise<VerifyResponse>;
  settle(payload: PaymentPayload, requirements: PaymentRequirements): Promise<SettleResponse>;
};

/**
 * Calls the facilitator at baseUrl. supported and verify wait verifyMs, and settle waits settleMs. Every failure to get a
 * JSON answer throws FacilitatorUnavailable, so the caller can tell "the facilitator did not answer" from "it refused".
 */
export function createFacilitatorClient(baseUrl: string, timeouts: { verifyMs: number; settleMs: number }): FacilitatorClient {
  const root = baseUrl.replace(/\/$/, '');

  async function call<T>(method: 'GET' | 'POST', path: string, body: unknown, timeoutMs: number): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${root}${path}`, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new FacilitatorUnavailable(`facilitator ${method} ${path} did not answer: ${String(error)}`);
    }
    if (!response.ok) throw new FacilitatorUnavailable(`facilitator ${method} ${path} answered ${response.status}`);
    try {
      return (await response.json()) as T;
    } catch {
      throw new FacilitatorUnavailable(`facilitator ${method} ${path} did not answer with JSON`);
    }
  }

  return {
    supported: async () => {
      const reply = await call<{ kinds?: Array<{ network?: unknown; extra?: { feePayer?: unknown } } | null> } | null>(
        'GET',
        '/supported',
        undefined,
        timeouts.verifyMs,
      );
      const kinds = reply && Array.isArray(reply.kinds) ? reply.kinds : [];
      for (const kind of kinds) {
        const feePayer = kind?.extra?.feePayer;
        if (typeof kind?.network === 'string' && typeof feePayer === 'string') {
          return { network: kind.network, feePayer };
        }
      }
      throw new FacilitatorUnavailable('facilitator GET /supported names no fee payer');
    },
    verify: (paymentPayload, paymentRequirements) =>
      call<VerifyResponse>('POST', '/verify', { paymentPayload, paymentRequirements }, timeouts.verifyMs),
    settle: (paymentPayload, paymentRequirements) =>
      call<SettleResponse>('POST', '/settle', { paymentPayload, paymentRequirements }, timeouts.settleMs),
  };
}
