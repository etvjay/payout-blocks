import * as sdk from '@concordium/web-sdk';
import { grpcClient } from '../config.ts';

/**
 * What testnet says about one transfer. `final` carries the parties and the amount when the transaction is a transfer.
 * The other states carry none.
 */
export type TransferState = {
  state: 'final' | 'failed' | 'pending' | 'unknown';
  sender?: string;
  recipient?: string;
  amountMicroCcd?: string;
  asset?: string;
};

type PlainSummary = {
  transactionType?: unknown;
  sender?: unknown;
  transfer?: { to?: unknown; amount?: unknown } | null;
};

type PlainStatus = {
  status?: unknown;
  outcome?: { summary?: PlainSummary | null } | null;
};

const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/**
 * Maps a block item status, in the plain JSON form that transferStatus produces, to a transfer state. Pure, so the tests
 * run it on captured testnet responses. A finalized item is failed when the node finalized it as a failed transaction, and
 * final otherwise. Every other item is pending, because the node knows it. Unknown comes only from a hash the node has never
 * seen (NOT_FOUND, in transferStatus).
 */
export function statusOf(raw: unknown): TransferState {
  const item = raw as PlainStatus | null;
  if (typeof item !== 'object' || item === null) return { state: 'unknown' };
  if (item.status !== 'finalized') return { state: 'pending' };
  const summary = item.outcome?.summary;
  // A finalized item is on chain even when this SDK cannot read its outcome. Pending keeps the payment submitted. An unknown
  // read would fail the payment once its expiry passed, and the payer would pay again for a transfer that landed.
  if (typeof summary !== 'object' || summary === null) return { state: 'pending' };
  if (summary.transactionType === 'failed') return { state: 'failed' };
  if (summary.transactionType === 'transfer' && summary.transfer) {
    return {
      state: 'final',
      sender: text(summary.sender),
      recipient: text(summary.transfer.to),
      amountMicroCcd: text(summary.transfer.amount),
      asset: 'CCD',
    };
  }
  return { state: 'final' };
}

/** True when the node answers that it has never seen the hash. Any other error is a failure to read, not an unknown hash. */
export function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'NOT_FOUND';
}

/** Plain JSON for the SDK's values: bigints as strings and byte arrays as hex. Address and amount objects use their toJSON. */
function plain(_key: string, value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Uint8Array) return Buffer.from(value).toString('hex');
  return value;
}

let client: sdk.ConcordiumGRPCWebClient | undefined;

/**
 * The state of one transfer on testnet, read by its hash. A hash the node has never seen is unknown. Any other failure
 * propagates, so a network error never reads as a transfer that did not happen.
 */
export async function transferStatus(hash: string): Promise<TransferState> {
  client ??= grpcClient();
  try {
    const raw = await client.getBlockItemStatus(sdk.TransactionHash.fromHexString(hash));
    return statusOf(JSON.parse(JSON.stringify(raw, plain)));
  } catch (error) {
    if (isNotFound(error)) return { state: 'unknown' };
    throw error;
  }
}
