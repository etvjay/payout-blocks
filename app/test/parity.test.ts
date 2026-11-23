import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { decodeEvent, decodeState, type Block, type ContractEventData, type ContractState } from '../src/chain.ts';
import {
  encodeAccount,
  encodeAcceptParams,
  encodeAmount,
  encodeAttestation,
  encodeBool,
  encodeCreateBlockParams,
  encodeInitParams,
  encodeSubmitDecisionParams,
  encodeSubmitDeliveryParams,
  encodeU64,
  type AttestationInput,
} from '../src/encoding.ts';

// The contract's fixtures are the cross-language check. The app must read the bytes the Rust tests write,
// and write the bytes the Rust tests read.
const FIXTURES = new URL('../../contract/tests/fixtures/', import.meta.url);

type Fields = Record<string, any>;

function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8')) as T;
}

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

/**
 * The verifier public key. The fixtures show it masked, so the test takes the key from the attestation vectors,
 * which the Rust tests sign with.
 */
const VERIFIER_KEY = (
  JSON.parse(readFileSync(new URL('../../contract/tests/vectors/v3-attestation.json', import.meta.url), 'utf8')) as {
    public_key: string;
  }
).public_key;

/** A block in the JSON shape of state-v3.json. Times are milliseconds and amounts micro CCD. */
function blockShape(block: Block) {
  return {
    id: block.id,
    payee: block.payee,
    amount: Number(block.amountMicroCcd),
    due: block.due.getTime(),
    status: block.status,
    brief_hash: block.briefHash,
    delivery_hash: block.deliveryHash,
    delivered_at: block.deliveredAt?.getTime() ?? null,
    decision_deadline: block.decisionDeadline?.getTime() ?? null,
    window_ms: block.windowMs,
    decision_ms: block.decisionMs,
    ruling: block.ruling && {
      adjudicator: block.ruling.adjudicator,
      decision_id: block.ruling.decisionId,
      outcome: block.ruling.outcome,
      window_end: block.ruling.windowEnd.getTime(),
    },
    appeal: block.appeal && {
      adjudicator: block.appeal.adjudicator,
      by_payee: block.appeal.byPayee,
      deadline: block.appeal.deadline.getTime(),
      decision_id: block.appeal.decisionId,
      outcome: block.appeal.outcome,
    },
  };
}

/** The state in the JSON shape of state-v3.json, without the verifier key, which the fixture masks. */
function stateShape(state: ContractState) {
  return {
    admin: state.admin,
    policy_version: state.policyVersion,
    paused_until: state.pausedUntil?.getTime() ?? null,
    per_block_max: Number(state.perBlockMaxMicroCcd),
    daily_cap: Number(state.dailyCapMicroCcd),
    adjudicators: state.adjudicators.map((entry) => ({ account: entry.address, active: entry.active })),
    next_id: state.nextId,
    reserved: Number(state.reservedMicroCcd),
    ledger: state.ledger.map((entry) => ({ at: entry.at.getTime(), amount: Number(entry.amountMicroCcd) })),
    replay_ids: state.replayIds,
    blocks: state.blocks.map(blockShape),
  };
}

/** The fields of each event in the JSON shape of events-v3.json. */
const EVENT_FIELDS: Record<ContractEventData['name'], (e: any) => Fields> = {
  Deposited: (e) => ({ amount: Number(e.amountMicroCcd) }),
  BlockCreated: (e) => ({
    id: e.id,
    payee: e.payee,
    amount: Number(e.amountMicroCcd),
    due: e.due.getTime(),
    window_ms: e.windowMs,
    decision_ms: e.decisionMs,
  }),
  BlockAccepted: (e) => ({ id: e.id }),
  DeliverySubmitted: (e) => ({ id: e.id, hash: e.deliveryHash, decision_deadline: e.decisionDeadline.getTime() }),
  ReleaseApproved: (e) => ({ id: e.id }),
  Released: (e) => ({
    id: e.id,
    payee: e.payee,
    amount: Number(e.amountMicroCcd),
    delivery_hash: e.deliveryHash,
    path: e.path,
    decision_id: e.decisionId,
  }),
  Refunded: (e) => ({ id: e.id, amount: Number(e.amountMicroCcd), reason: e.reason }),
  Split: (e) => ({
    id: e.id,
    worker_amount: Number(e.workerMicroCcd),
    owner_amount: Number(e.ownerMicroCcd),
    reason: e.reason,
  }),
  PausedChanged: (e) => ({ paused: e.paused, until: e.until?.getTime() ?? null }),
  Withdrawn: (e) => ({ amount: Number(e.amountMicroCcd) }),
  Denied: (e) => ({ block: e.block, reason: e.reason }),
  DecisionRecorded: (e) => ({
    block: e.block,
    role: e.role,
    decision_id: e.decisionId,
    outcome: e.outcome,
    evidence_hash: e.evidenceHash,
  }),
  WindowOpened: (e) => ({ block: e.block, window_end: e.windowEnd.getTime() }),
  AppealOpened: (e) => ({ block: e.block, by_payee: e.byPayee, deadline: e.deadline.getTime() }),
  AdjudicatorRegistered: (e) => ({ adjudicator: e.adjudicator }),
  AdjudicatorRevoked: (e) => ({ adjudicator: e.adjudicator }),
};

const toAttestation = (f: Fields): AttestationInput => ({
  badgeId: f.badge_id,
  expiry: new Date(f.expiry),
  signature: f.signature,
});

/** One encoder per parameter type, fed the field values that params-v3.json records for it. */
const ENCODERS: Record<string, (f: Fields) => Uint8Array> = {
  InitParams: (f) =>
    encodeInitParams({
      admin: f.admin,
      policyVersion: f.policy_version,
      perBlockMaxMicroCcd: BigInt(f.per_block_max),
      dailyCapMicroCcd: BigInt(f.daily_cap),
      verifierKey: VERIFIER_KEY,
    }),
  CreateBlockParams: (f) =>
    encodeCreateBlockParams({
      payee: f.payee,
      amountMicroCcd: BigInt(f.amount),
      due: new Date(f.due),
      briefHash: f.brief_hash,
      windowMs: f.window_ms,
      decisionMs: f.decision_ms,
    }),
  AcceptParams: (f) => encodeAcceptParams(f.id, f.attestation === null ? null : toAttestation(f.attestation)),
  Attestation: (f) => encodeAttestation(toAttestation(f)),
  SubmitDeliveryParams: (f) => encodeSubmitDeliveryParams(f.id, f.hash),
  SubmitDecisionParams: (f) =>
    encodeSubmitDecisionParams({
      block: f.block,
      decisionId: f.decision_id,
      deliveryHash: f.delivery_hash,
      briefHash: f.brief_hash,
      policyVersion: f.policy_version,
      satisfied: f.satisfied,
      verdict: f.verdict,
      confidence: f.confidence,
      evidenceHash: f.evidence_hash,
      expiry: new Date(f.expiry),
    }),
  u64: (f) => encodeU64(BigInt(f.value)),
  bool: (f) => encodeBool(f.value),
  Amount: (f) => encodeAmount(BigInt(f.value)),
  AccountAddress: (f) => encodeAccount(f.value),
};

test('decodeState reads the v3 state fixture as the fixture describes it', () => {
  const bytes = Buffer.from(readFileSync(new URL('state-v3.hex', FIXTURES), 'utf8').trim(), 'hex');
  const state = decodeState(bytes);
  const { verifier_key: masked, ...expected } = fixture<Fields>('state-v3.json');
  assert.equal(typeof masked, 'string', 'the fixture has a verifier key field');
  assert.deepEqual(stateShape(state), expected);
  assert.equal(state.verifierKey, VERIFIER_KEY, 'the state holds the verifier key the vectors sign with');
});

test('decodeEvent reads every event in the v3 event fixture as the fixture does', () => {
  const { entries } = fixture<{ entries: Array<{ hex: string; event: { name: string; tag: number; fields: Fields } }> }>(
    'events-v3.json',
  );
  assert.equal(new Set(entries.map((entry) => entry.event.tag)).size, 16, 'all 16 event tags are present');
  for (const { hex: bytes, event } of entries) {
    const decoded = decodeEvent(Buffer.from(bytes, 'hex'));
    assert.equal(decoded.name, event.name, bytes);
    assert.deepEqual(EVENT_FIELDS[decoded.name](decoded), event.fields, event.name);
  }
});

test('each encoder writes the bytes that params-v3.json records', () => {
  const { entries } = fixture<{ entries: Array<{ hex: string; type: string; fields: Fields }> }>('params-v3.json');
  assert.deepEqual(
    Object.keys(ENCODERS).sort(),
    [...new Set(entries.map((entry) => entry.type))].sort(),
    'every parameter type in the fixture has an encoder',
  );
  for (const { hex: expected, type, fields } of entries) {
    assert.equal(hex(ENCODERS[type](fields)), expected, type);
  }
});
