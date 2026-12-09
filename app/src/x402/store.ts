import { db } from '../db.ts';

/**
 * One row per paid read payment, keyed by the paying account and the nonce of its transfer. A payment moves from settling
 * to submitted to final, or to failed from settling or submitted. Nothing moves out of final or failed, so a payment in
 * either state gets the same answer every time it is presented.
 */
export type PaymentState = 'settling' | 'submitted' | 'final' | 'failed';

export type Payment = {
  key: string;
  blockId: number;
  sender: string;
  nonce: string;
  amountMicroCcd: string;
  expiresAt: number;
  state: PaymentState;
  txHash: string | null;
  reason: string | null;
};

type Row = {
  key: string;
  block_id: number;
  sender: string;
  nonce: string;
  amount_micro_ccd: string;
  expires_at: number;
  state: PaymentState;
  tx_hash: string | null;
  reason: string | null;
};

/** The key that names one payment: the paying account and the nonce of its transfer. */
export function paymentKey(sender: string, nonce: string): string {
  return `${sender}:${nonce}`;
}

/** Records a new payment as settling. Throws when the key is already stored. */
export function insertSettling(p: Omit<Payment, 'state' | 'txHash' | 'reason'>): void {
  if (p.key !== paymentKey(p.sender, p.nonce)) throw new Error(`payment key ${p.key} does not match its sender and nonce`);
  const now = new Date().toISOString();
  db()
    .prepare(
      `INSERT INTO x402_payments (key, block_id, sender, nonce, amount_micro_ccd, expires_at, state, tx_hash, reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'settling', NULL, NULL, ?, ?)`,
    )
    .run(p.key, p.blockId, p.sender, p.nonce, p.amountMicroCcd, p.expiresAt, now, now);
}

/** Moves a settling payment to submitted, with the hash of its transfer. */
export function markSubmitted(key: string, txHash: string): void {
  move(key, ['settling'], 'submitted', { txHash });
}

/** Moves a submitted payment to final. */
export function markFinal(key: string): void {
  move(key, ['submitted'], 'final', {});
}

/** Moves a settling or submitted payment to failed. A submitted payment keeps its transfer hash. */
export function markFailed(key: string, reason: string): void {
  move(key, ['settling', 'submitted'], 'failed', { reason });
}

export function findPayment(key: string): Payment | undefined {
  const row = db().prepare('SELECT * FROM x402_payments WHERE key = ?').get(key) as Row | undefined;
  if (!row) return undefined;
  return {
    key: row.key,
    blockId: row.block_id,
    sender: row.sender,
    nonce: row.nonce,
    amountMicroCcd: row.amount_micro_ccd,
    expiresAt: row.expires_at,
    state: row.state,
    txHash: row.tx_hash,
    reason: row.reason,
  };
}

/** Changes a payment only when it is in one of the `from` states. Any other move throws, so no change is silent. */
function move(key: string, from: PaymentState[], to: PaymentState, change: { txHash?: string; reason?: string }): void {
  const marks = from.map(() => '?').join(', ');
  const result = db()
    .prepare(
      `UPDATE x402_payments SET state = ?, tx_hash = COALESCE(?, tx_hash), reason = COALESCE(?, reason), updated_at = ?
       WHERE key = ? AND state IN (${marks})`,
    )
    .run(to, change.txHash ?? null, change.reason ?? null, new Date().toISOString(), key, ...from);
  if (Number(result.changes) !== 1) throw new Error(`payment ${key} cannot move to ${to}`);
}
