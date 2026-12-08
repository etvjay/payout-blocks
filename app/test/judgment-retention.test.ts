import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { db, useDatabase } from '../src/db.ts';
import { markClosed, purgeExpired, sha256Hex, storeDelivery, useUploadDir } from '../src/uploads.ts';

// A model's answer can quote the brief or the delivery, so it is client material too. It goes with them 30 days after
// the block closes. The judgment row keeps its hashes.

const DAY_MS = 86_400_000;
const CLOSED_AT = new Date('2026-11-01T00:00:00.000Z');
const DELIVERED = Buffer.from('Delivery text that the model quoted.');
const DELIVERY = sha256Hex(DELIVERED);
const OPEN = Buffer.from('Delivery of a block that is still open.');
const OPEN_DELIVERY = sha256Hex(OPEN);
const ANSWER = 'The delivery says: Delivery text that the model quoted.';

const uploadDir = mkdtempSync(join(tmpdir(), 'pb-retention-'));

before(() => {
  useDatabase(':memory:');
  useUploadDir(uploadDir);
});

after(() => {
  rmSync(uploadDir, { recursive: true, force: true });
});

function judge(blockId: number, deliveryHash: string): void {
  db()
    .prepare(
      `INSERT INTO judgments (block_id, role, delivery_hash, policy_version, state, attempts, decision_id, evidence_hash, model_id, prompt_version, temperature, raw_output, from_height, updated_at)
       VALUES (?, 'First', ?, 3, 'recorded', 1, ?, ?, 'model-x', 'judge-v3.0', 0, ?, NULL, ?)`,
    )
    .run(blockId, deliveryHash, `decision-${blockId}`, `evidence-${blockId}`, ANSWER, CLOSED_AT.toISOString());
}

function rawAnswer(blockId: number): string | null {
  const row = db().prepare('SELECT raw_output FROM judgments WHERE block_id = ?').get(blockId) as { raw_output: string | null };
  return row.raw_output;
}

test('purge clears the raw answer of a judgment 30 days after its block closes, and keeps the judgment row', () => {
  storeDelivery({ sha256: DELIVERY, bytes: DELIVERED, contentType: 'text/plain', now: CLOSED_AT });
  judge(1, DELIVERY);
  markClosed(null, DELIVERY, CLOSED_AT);
  purgeExpired(new Date(CLOSED_AT.getTime() + 29 * DAY_MS));
  assert.equal(rawAnswer(1), ANSWER, 'the answer is kept inside the 30 days');
  purgeExpired(new Date(CLOSED_AT.getTime() + 31 * DAY_MS));
  assert.equal(rawAnswer(1), null, 'the answer is cleared after the 30 days');
  const row = db().prepare('SELECT state, decision_id, evidence_hash FROM judgments WHERE block_id = 1').get() as {
    state: string;
    decision_id: string;
    evidence_hash: string;
  };
  assert.equal(row.state, 'recorded');
  assert.equal(row.decision_id, 'decision-1');
  assert.equal(row.evidence_hash, 'evidence-1');
});

test('purge keeps the raw answer of a judgment whose block is still open', () => {
  storeDelivery({ sha256: OPEN_DELIVERY, bytes: OPEN, contentType: 'text/plain', now: CLOSED_AT });
  judge(2, OPEN_DELIVERY);
  purgeExpired(new Date(CLOSED_AT.getTime() + 31 * DAY_MS));
  assert.equal(rawAnswer(2), ANSWER);
});
