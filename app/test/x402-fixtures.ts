import { AccountAddress, buildBasicAccountSigner, CcdAmount, SequenceNumber, TransactionExpiry } from '@concordium/web-sdk';
import { Transaction } from '@concordium/web-sdk/transactions';
import type { PaymentPayload, PaymentRequirements } from '@x402/core/types';

export type SignedPaymentInput = {
  senderKeyHex: string;
  sender: string;
  payTo: string;
  amountMicroCcd: string;
  sponsor: string;
  nonce: bigint;
  expiry: number;
};

/**
 * Builds the sponsored CCD transfer the way the library's client does: transfer, metadata, sponsor, sign as sender, and
 * serialize. It makes no gRPC call, so the nonce and expiry come from the caller.
 */
export async function signedPayment(input: SignedPaymentInput): Promise<{ signedTransaction: unknown }> {
  const signable = Transaction.transfer({
    toAddress: AccountAddress.fromBase58(input.payTo),
    amount: CcdAmount.fromMicroCcd(BigInt(input.amountMicroCcd)),
  })
    .addMetadata({
      sender: AccountAddress.fromBase58(input.sender),
      nonce: SequenceNumber.create(input.nonce),
      expiry: TransactionExpiry.fromEpochSeconds(input.expiry),
    })
    .addSponsor(AccountAddress.fromBase58(input.sponsor))
    .build();
  const signed = await Transaction.sign(signable, buildBasicAccountSigner(input.senderKeyHex));
  return { signedTransaction: toJsonSafe(Transaction.toJSON(signed)) };
}

/** A PaymentPayload for the given requirements, carrying the payload the client would send. */
export function paymentPayload(requirements: PaymentRequirements, payload: { signedTransaction: unknown }): PaymentPayload {
  return { x402Version: 2, accepted: requirements, payload } as PaymentPayload;
}

/** The library's own conversion: a bigint becomes a number when it is a safe integer, and a string otherwise. */
function toJsonSafe(value: unknown): unknown {
  if (typeof value === 'bigint') {
    const safe = value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER);
    return safe ? Number(value) : value.toString();
  }
  if (Array.isArray(value)) return value.map(toJsonSafe);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, toJsonSafe(inner)]));
  }
  return value;
}
