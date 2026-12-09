import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { db, useDatabase } from '../src/db.ts';
import { recordFor } from '../src/x402/record-content.ts';

type Values = Record<string, string | number | null>;

function insertRow(table: string, row: Values): void {
  const columns = Object.keys(row);
  db()
    .prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
    .run(...Object.values(row));
}

function addReceipt(over: Values = {}): void {
  insertRow('receipts', {
    block_id: 4,
    payee: 'payee-test',
    amount_micro_ccd: '2000000',
    status: 'Released',
    path: 'accept',
    decision_id: 'dec-1',
    appeal_decision_id: null,
    delivery_hash: 'delivery-hash',
    brief_hash: 'brief-hash',
    transaction_hash: 'tx-release',
    ...over,
  });
}

function addJudgment(over: Values = {}): void {
  insertRow('judgments', {
    block_id: 4,
    role: 'judgeA',
    delivery_hash: 'delivery-hash',
    policy_version: 3,
    state: 'decided',
    attempts: 1,
    decision_id: 'dec-1',
    evidence_hash: 'evidence-hash',
    model_id: 'model-test',
    prompt_version: 'judge-v3.0',
    temperature: 0,
    raw_output: 'RAW-SECRET',
    from_height: 1,
    updated_at: '2026-12-09T08:00:00Z',
    ...over,
  });
}

beforeEach(() => useDatabase(':memory:'));

test('no receipts row gives undefined', () => {
  assert.equal(recordFor(4), undefined);
});

test('the body has exactly the listed fields', () => {
  addReceipt();
  addJudgment();
  assert.deepEqual(recordFor(4), {
    blockId: 4,
    payee: 'payee-test',
    amountMicroCcd: '2000000',
    status: 'Released',
    path: 'accept',
    decisionId: 'dec-1',
    appealDecisionId: null,
    deliveryHash: 'delivery-hash',
    briefHash: 'brief-hash',
    transactionHash: 'tx-release',
    judgment: { modelId: 'model-test', promptVersion: 'judge-v3.0', temperature: 0, evidenceHash: 'evidence-hash' },
  });
});

test('a judgment with another decision id gives judgment null', () => {
  addReceipt();
  addJudgment({ decision_id: 'dec-9' });
  assert.equal(recordFor(4)?.judgment, null);
});

test('an appeal ruling is shown when the block was appealed', () => {
  addReceipt({ appeal_decision_id: 'dec-2' });
  addJudgment({ role: 'judgeA', decision_id: 'dec-1', model_id: 'first-model' });
  addJudgment({ role: 'judgeB', decision_id: 'dec-2', model_id: 'appeal-model' });
  assert.equal(recordFor(4)?.judgment?.modelId, 'appeal-model');
});

test('an appealed block shows no first-ruling judgment when the appeal judgment is missing', () => {
  addReceipt({ appeal_decision_id: 'dec-2' });
  addJudgment({ decision_id: 'dec-1', model_id: 'first-model' });
  assert.equal(recordFor(4)?.judgment, null);
});

test('brief text and raw model output never appear in the body', () => {
  insertRow('briefs', { sha256: 'brief-hash', text: 'BRIEF-SECRET', created_at: '2026-12-09T08:00:00Z', closed_at: null });
  addReceipt();
  addJudgment();
  const record = recordFor(4);
  assert.ok(record, 'the record must exist for this check to mean anything');
  const body = JSON.stringify(record);
  assert.ok(!body.includes('BRIEF-SECRET'));
  assert.ok(!body.includes('RAW-SECRET'));
});
