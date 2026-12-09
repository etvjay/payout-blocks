import { db } from '../db.ts';

/**
 * The record of a final block: its receipts row and the judgment behind its outcome. It holds no brief text, no delivery
 * file, no raw model output, and no judge state.
 */
export type RecordBody = {
  blockId: number;
  payee: string;
  amountMicroCcd: string;
  status: string;
  path: string;
  decisionId: string | null;
  appealDecisionId: string | null;
  deliveryHash: string | null;
  briefHash: string | null;
  transactionHash: string;
  judgment: { modelId: string | null; promptVersion: string | null; temperature: number | null; evidenceHash: string | null } | null;
};

type ReceiptRow = {
  block_id: number;
  payee: string;
  amount_micro_ccd: string;
  status: string;
  path: string;
  decision_id: string | null;
  appeal_decision_id: string | null;
  delivery_hash: string | null;
  brief_hash: string | null;
  transaction_hash: string;
};

type JudgmentRow = {
  model_id: string | null;
  prompt_version: string | null;
  temperature: number | null;
  evidence_hash: string | null;
};

/** The record of a block that has a receipts row, or undefined for any other block. */
export function recordFor(blockId: number): RecordBody | undefined {
  const row = db()
    .prepare(
      `SELECT block_id, payee, amount_micro_ccd, status, path, decision_id, appeal_decision_id, delivery_hash, brief_hash,
              transaction_hash
       FROM receipts WHERE block_id = ?`,
    )
    .get(blockId) as ReceiptRow | undefined;
  if (!row) return undefined;
  return {
    blockId: row.block_id,
    payee: row.payee,
    amountMicroCcd: row.amount_micro_ccd,
    status: row.status,
    path: row.path,
    decisionId: row.decision_id,
    appealDecisionId: row.appeal_decision_id,
    deliveryHash: row.delivery_hash,
    briefHash: row.brief_hash,
    transactionHash: row.transaction_hash,
    judgment: judgmentFor(blockId, row.appeal_decision_id ?? row.decision_id),
  };
}

/** The judgment for the ruling that decided the block: the appeal's when there was one, otherwise the first ruling's. */
function judgmentFor(blockId: number, decisionId: string | null): RecordBody['judgment'] {
  if (decisionId === null) return null;
  const row = db()
    .prepare('SELECT model_id, prompt_version, temperature, evidence_hash FROM judgments WHERE block_id = ? AND decision_id = ?')
    .get(blockId, decisionId) as JudgmentRow | undefined;
  if (!row) return null;
  return { modelId: row.model_id, promptVersion: row.prompt_version, temperature: row.temperature, evidenceHash: row.evidence_hash };
}
