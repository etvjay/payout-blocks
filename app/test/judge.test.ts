import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Block, CallOutcome, ContractState, DenyReason, ReceiptEvent } from '../src/chain.ts';
import { JUDGE_DECISION_MINUTES, JUDGE_MAX_ATTEMPTS, JUDGE_SCAN_HEIGHTS, JUDGE_UPLOAD_GRACE_MS, POLICY_VERSION } from '../src/config.ts';
import { db, useDatabase } from '../src/db.ts';
import { createJudgeSpend, type JudgeSpend, worstCaseCallUsd } from '../src/judge-spend.ts';
import { buildPrompt, evidenceHash, judgeOnce, outcomeFor, parseJudgment, type JudgeDeps, type JudgeName } from '../src/judge.ts';
import { fakeModel, type GeminiUsage, type Model, NEBIUS_MODEL_ID, nebiusModel, priceFor } from '../src/model.ts';
import { sha256Hex } from '../src/uploads.ts';

type Submitted = { fields: Parameters<JudgeDeps['submitDecision']>[0]; judge: JudgeName };
type Role = 'First' | 'Appeal';

const PAYEE = '3Zjf3XEanV48Bfj4qdEhsVd3tU9aSJmUY423CsRymPiEoEs8mm';
const JUDGE_A = '3nECVr1DQDue9LMkuCpPPa7UdU332u5EyXS78g8VdRaRkC5Eyp';
// A test-only name for judgeB. The judge compares addresses as text, so no chain account is needed here.
const JUDGE_B = 'judge-b-test-address';
const JUDGES: JudgeDeps['judges'] = [
  { name: 'judgeA', address: JUDGE_A },
  { name: 'judgeB', address: JUDGE_B },
];
const BRIEF = 'Write the pilot summary for the owner, in 300 words.';
const DELIVERY = 'Pilot summary: the pilot ran for six weeks and met its goals.\n';
const BRIEF_HASH = sha256Hex(BRIEF);
const DELIVERY_HASH = sha256Hex(DELIVERY);
const NOW = new Date('2026-12-01T10:00:00.000Z');
const HOUR = 3_600_000;
/** The rule in the plan: no ruling is sent within 60 s of the deadline it needs. */
const CUTOFF_MS = 60_000;
const GOOD = JSON.stringify({ satisfied: true, verdict: 'delivered', confidence: 'high' });
const BAD = JSON.stringify({ satisfied: false, verdict: 'not_delivered', confidence: 'high' });
const DELIVERY_FILE = { contentType: 'text/markdown', bytes: new TextEncoder().encode(DELIVERY) };

beforeEach(() => useDatabase(':memory:'));

function delivered(id: number): Block {
  return {
    id,
    payee: PAYEE,
    amountMicroCcd: 5_000_000n,
    due: new Date('2026-12-08T00:00:00.000Z'),
    status: 'Delivered',
    briefHash: BRIEF_HASH,
    deliveryHash: DELIVERY_HASH,
    deliveredAt: NOW,
    decisionDeadline: new Date(NOW.getTime() + 72 * HOUR),
    windowMs: 48 * HOUR,
    decisionMs: 72 * HOUR,
    ruling: null,
    appeal: null,
  };
}

/** A block with a first ruling, and optionally an open appeal that ends at `appealDeadline`. */
function ruled(outcome: 'Accepted' | 'Rejected', appealDeadline: Date | null): Block {
  const block = delivered(0);
  block.ruling = { decisionId: 'ff'.repeat(32), adjudicator: JUDGE_A, outcome, windowEnd: new Date(NOW.getTime() + 48 * HOUR) };
  block.appeal =
    appealDeadline === null
      ? null
      : { byPayee: outcome === 'Rejected', deadline: appealDeadline, decisionId: null, outcome: null, adjudicator: null };
  return block;
}

/** A chain in memory. Its rule follows the v3 contract: a first ruling, or an appeal ruling while one is open. */
function world() {
  return {
    clock: { now: NOW },
    tip: 100n,
    blocks: [delivered(0)] as Block[],
    adjudicators: [
      { address: JUDGE_A, active: true },
      { address: JUDGE_B, active: true },
    ],
    events: [] as ReceiptEvent[],
    outcomes: new Map<string, CallOutcome>(),
    submitted: [] as Submitted[],
    nextTx: 0,
    deny: null as DenyReason | null,
  };
}
type World = ReturnType<typeof world>;

/** The contract's rule for a decision: match on satisfied, verdict and confidence. */
function contractOutcome(f: Submitted['fields']): 'Accepted' | 'Rejected' | 'Undetermined' {
  if (f.satisfied && f.verdict === 'Delivered' && f.confidence === 'High') return 'Accepted';
  if (!f.satisfied && f.verdict === 'NotDelivered' && f.confidence === 'High') return 'Rejected';
  return 'Undetermined';
}

function fakeSubmit(w: World) {
  return async (fields: Submitted['fields'], judge: JudgeName): Promise<string> => {
    w.submitted.push({ fields, judge });
    w.tip += 1n;
    const transactionHash = `tx${String(++w.nextTx).padStart(4, '0')}`;
    if (w.deny !== null) {
      w.outcomes.set(transactionHash, { ok: false, reason: w.deny, block: fields.block });
      return transactionHash;
    }
    const block = w.blocks.find((b) => b.id === fields.block);
    if (!block) throw new Error(`the fake chain has no block ${fields.block}`);
    const role: Role = block.ruling === null ? 'First' : 'Appeal';
    const outcome = contractOutcome(fields);
    const adjudicator = judge === 'judgeA' ? JUDGE_A : JUDGE_B;
    if (role === 'First' && outcome !== 'Undetermined') {
      block.ruling = { decisionId: fields.decisionId, adjudicator, outcome, windowEnd: new Date(w.clock.now.getTime() + 48 * HOUR) };
    }
    if (role === 'Appeal') {
      if (block.appeal === null || block.appeal.outcome !== null) {
        w.outcomes.set(transactionHash, { ok: false, reason: 'AlreadyDecided', block: fields.block });
        return transactionHash;
      }
      if (outcome !== 'Undetermined') {
        block.appeal = { ...block.appeal, decisionId: fields.decisionId, outcome, adjudicator };
      }
    }
    const event: ReceiptEvent = {
      name: 'DecisionRecorded',
      block: fields.block,
      role,
      decisionId: fields.decisionId,
      outcome,
      evidenceHash: fields.evidenceHash,
      blockHeight: w.tip,
      blockTime: w.clock.now,
      transactionHash,
    };
    w.events.push(event);
    w.outcomes.set(transactionHash, { ok: true, events: [event] });
    return transactionHash;
  };
}

function depsFor(w: World, model: Model, overrides: Partial<JudgeDeps> = {}): JudgeDeps {
  return {
    readState: async () => ({ blocks: w.blocks, adjudicators: w.adjudicators }) as Pick<ContractState, 'blocks' | 'adjudicators'>,
    chainTip: async () => w.tip,
    submitDecision: fakeSubmit(w),
    outcomeOf: async (transactionHash) => {
      const outcome = w.outcomes.get(transactionHash);
      if (!outcome) throw new Error(`no outcome for ${transactionHash}`);
      return outcome;
    },
    readEvents: async (from, to) => w.events.filter((e) => e.blockHeight >= from && e.blockHeight <= to),
    briefText: (sha) => (sha === BRIEF_HASH ? BRIEF : null),
    deliveryFile: (sha) => (sha === DELIVERY_HASH ? DELIVERY_FILE : null),
    model,
    now: () => w.clock.now,
    judges: JUDGES,
    log: () => {},
    spend: spendFor(),
    ...overrides,
  };
}

function nebiusPrice() {
  const price = priceFor(NEBIUS_MODEL_ID);
  if (price === undefined) throw new Error('no Nebius price');
  return price;
}

/** A spend guard for the fake model, priced at the Nebius list price. Its cap is 1,000 USD unless a test sets one. */
function spendFor(capUsd = 1_000): JudgeSpend {
  return createJudgeSpend({ modelId: 'fake-model', price: nebiusPrice(), capUsd });
}

/** A fake model that reports the usage of each call to the spend guard, as the Nebius and Gemini adapters do. */
function reportingModel(spend: JudgeSpend, answers: Array<string | Error>, usage: GeminiUsage): ReturnType<typeof fakeModel> {
  const inner = fakeModel(answers);
  return {
    ...inner,
    complete: async (prompt: string, timeoutMs: number) => {
      spend.onUsage(usage);
      return inner.complete(prompt, timeoutMs);
    },
  };
}

function row(blockId = 0, role: Role = 'First'): Record<string, unknown> {
  return db().prepare('SELECT * FROM judgments WHERE block_id = ? AND role = ?').get(blockId, role) as Record<string, unknown>;
}

function insertPending(role: Role, decisionId: string, fromHeight: bigint, attempts = 1): void {
  db()
    .prepare(
      `INSERT INTO judgments (block_id, role, delivery_hash, policy_version, state, attempts, decision_id, evidence_hash, model_id, prompt_version, temperature, raw_output, from_height, updated_at)
       VALUES (?, ?, ?, ?, 'pending', ?, ?, NULL, 'fake-model', 'judge-v3.0', 0, '', ?, ?)`,
    )
    .run(0, role, DELIVERY_HASH, POLICY_VERSION, attempts, decisionId, Number(fromHeight), NOW.toISOString());
}

test('parser_maps_bad_output_to_undetermined', async () => {
  assert.deepEqual(parseJudgment(GOOD), { satisfied: true, verdict: 'delivered', confidence: 'high' });
  const bad = [
    JSON.stringify({ satisfied: true, verdict: 'delivered', confidence: 'high', note: 'extra key' }),
    JSON.stringify({ satisfied: 'Yes', verdict: 'delivered', confidence: 'high' }),
    `Sure, here is my answer: ${GOOD}`,
    '',
    'the delivery looks fine to me',
  ];
  for (const raw of bad) assert.equal(parseJudgment(raw), null, raw);
  for (const raw of bad) {
    useDatabase(':memory:'); // each answer starts with no stored attempts
    const w = world();
    const results = await judgeOnce(depsFor(w, fakeModel([raw])));
    assert.equal(results[0].state, 'undetermined', raw);
    assert.equal(results[0].outcome, 'Undetermined', raw);
    assert.equal(w.submitted[0].fields.satisfied, false, raw);
    assert.equal(w.submitted[0].fields.verdict, 'Unclear', raw);
    assert.equal(w.submitted[0].fields.confidence, 'Low', raw);
    assert.equal(w.blocks[0].ruling, null, raw);
  }
});

test('outcome_mapping_matches_the_contract', () => {
  assert.equal(outcomeFor({ satisfied: true, verdict: 'delivered', confidence: 'high' }), 'Accepted');
  assert.equal(outcomeFor({ satisfied: false, verdict: 'not_delivered', confidence: 'high' }), 'Rejected');
  assert.equal(outcomeFor({ satisfied: true, verdict: 'delivered', confidence: 'low' }), 'Undetermined');
  assert.equal(outcomeFor({ satisfied: false, verdict: 'not_delivered', confidence: 'low' }), 'Undetermined');
  assert.equal(outcomeFor({ satisfied: true, verdict: 'unclear', confidence: 'high' }), 'Undetermined');
  assert.equal(outcomeFor({ satisfied: false, verdict: 'delivered', confidence: 'high' }), 'Undetermined');
  assert.equal(outcomeFor(null), 'Undetermined');
});

test('no_answer_sends_nothing_and_stays_pending', async () => {
  const w = world();
  const results = await judgeOnce(depsFor(w, fakeModel([new Error('the model timed out after 60000 ms')])));
  assert.equal(results[0].state, 'pending');
  assert.match(results[0].reason ?? '', /^the model did not answer/);
  assert.equal(w.submitted.length, 0);
  assert.equal(row().attempts, 1);
  assert.equal(row().state, 'pending');
  assert.equal(row().decision_id, null);
});

test('no_answer_is_retried_on_the_next_pass', async () => {
  const w = world();
  const model = fakeModel([new Error('the model timed out after 60000 ms'), GOOD]);
  const deps = depsFor(w, model);
  await judgeOnce(deps);
  const results = await judgeOnce(deps);
  assert.equal(results[0].outcome, 'Accepted');
  assert.equal(w.submitted.length, 1);
  assert.equal(w.submitted[0].fields.verdict, 'Delivered');
  assert.equal(row().attempts, 2);
});

test('three_no_answers_end_in_one_final_undetermined', async () => {
  const w = world();
  const outage = () => new Error('the Gemini API answered 503 (UNAVAILABLE)');
  const model = fakeModel([outage(), outage(), outage(), outage()]);
  const deps = depsFor(w, model);
  for (let run = 0; run < 5; run++) await judgeOnce(deps);
  assert.equal(model.calls.length, JUDGE_MAX_ATTEMPTS);
  assert.equal(w.submitted.length, 1);
  assert.equal(w.submitted[0].fields.satisfied, false);
  assert.equal(w.submitted[0].fields.verdict, 'Unclear');
  assert.equal(w.submitted[0].fields.confidence, 'Low');
  assert.equal(row().state, 'undetermined');
  assert.equal(row().attempts, JUDGE_MAX_ATTEMPTS);
});

test('no_answer_after_the_cutoff_sends_nothing_and_is_refused', async () => {
  const w = world();
  const deadline = new Date(NOW.getTime() + 10 * 60_000);
  w.blocks[0].decisionDeadline = deadline;
  let calls = 0;
  const model: Model = {
    id: 'fake-model',
    temperature: null,
    complete: async () => {
      calls++;
      if (calls === 3) w.clock.now = new Date(deadline.getTime() - CUTOFF_MS + 1_000); // the third call runs past the cutoff
      throw new Error('the model timed out after 60000 ms');
    },
  };
  const deps = depsFor(w, model);
  await judgeOnce(deps);
  await judgeOnce(deps);
  const results = await judgeOnce(deps);
  assert.equal(results[0].state, 'refused');
  assert.equal(results[0].reason, 'the model did not answer: the model timed out after 60000 ms; the cutoff has passed, so nothing was sent');
  assert.equal(w.submitted.length, 0);
  assert.equal(row().state, 'refused');
  assert.equal(row().attempts, JUDGE_MAX_ATTEMPTS);
});

test('an_answer_that_does_not_parse_is_still_sent_as_undetermined', async () => {
  const w = world();
  const results = await judgeOnce(depsFor(w, fakeModel(['not json'])));
  assert.equal(results[0].outcome, 'Undetermined');
  assert.equal(w.submitted.length, 1);
  assert.equal(w.submitted[0].fields.verdict, 'Unclear');
  assert.equal(row().attempts, 1);
});

test('the_model_error_reaches_the_pending_reason', async () => {
  const w = world();
  const results = await judgeOnce(depsFor(w, fakeModel([new Error('the Gemini API answered 429 (RESOURCE_EXHAUSTED)')])));
  assert.equal(results[0].state, 'pending');
  assert.equal(results[0].reason, 'the model did not answer: the Gemini API answered 429 (RESOURCE_EXHAUSTED)');
});

test('low_confidence_is_recorded_undetermined_and_judged_again', async () => {
  const w = world();
  const low = JSON.stringify({ satisfied: true, verdict: 'delivered', confidence: 'low' });
  const model = fakeModel([low, GOOD]);
  const deps = depsFor(w, model);
  const first = await judgeOnce(deps);
  assert.equal(first[0].outcome, 'Undetermined');
  assert.equal(w.blocks[0].ruling === null, true, 'an undetermined first ruling leaves the block without a ruling');
  const second = await judgeOnce(deps);
  assert.equal(second[0].outcome, 'Accepted');
  assert.equal(w.blocks[0].ruling?.outcome, 'Accepted');
  assert.equal(model.calls.length, 2);
});

test('two_runs_make_one_model_call', async () => {
  const w = world();
  const model = fakeModel([GOOD]);
  const deps = depsFor(w, model);
  const first = await judgeOnce(deps);
  assert.equal(first[0].state, 'recorded');
  assert.equal(first[0].outcome, 'Accepted');
  // A stale read of the chain shows the block without its ruling. The stored row still stops a second call.
  w.blocks[0].ruling = null;
  await judgeOnce(deps);
  assert.equal(model.calls.length, 1);
  assert.equal(w.submitted.length, 1);
});

test('undetermined_retried_three_times', async () => {
  const w = world();
  const model = fakeModel(['no', 'no', 'no', 'no', 'no']);
  const deps = depsFor(w, model);
  for (let run = 0; run < 5; run++) await judgeOnce(deps);
  assert.equal(JUDGE_MAX_ATTEMPTS, 3);
  assert.equal(model.calls.length, JUDGE_MAX_ATTEMPTS);
  assert.equal(w.submitted.length, JUDGE_MAX_ATTEMPTS);
  assert.equal(row().attempts, JUDGE_MAX_ATTEMPTS);
  assert.equal(row().state, 'undetermined');
});

test('undetermined_appeal_is_retried_three_times_then_stays_open', async () => {
  const w = world();
  w.blocks[0] = ruled('Accepted', new Date(NOW.getTime() + 72 * HOUR));
  const model = fakeModel(['no', 'no', 'no', 'no']);
  const deps = depsFor(w, model);
  for (let run = 0; run < 4; run++) await judgeOnce(deps);
  assert.equal(model.calls.length, JUDGE_MAX_ATTEMPTS);
  assert.equal(w.submitted.length, JUDGE_MAX_ATTEMPTS);
  assert.equal(new Set(w.submitted.map((s) => s.fields.decisionId)).size, JUDGE_MAX_ATTEMPTS, 'each try uses a fresh decision id');
  assert.equal(row(0, 'Appeal').state, 'undetermined');
  assert.equal(row(0, 'Appeal').attempts, JUDGE_MAX_ATTEMPTS);
  assert.equal(w.blocks[0].appeal?.outcome, null, 'an undetermined appeal ruling leaves the appeal open');
});

test('non_text_upload_makes_no_model_call', async () => {
  const cases: Array<{ name: string; file: { contentType: string; bytes: Uint8Array }; hash?: string }> = [
    { name: 'a PDF', file: { contentType: 'application/pdf', bytes: DELIVERY_FILE.bytes } },
    { name: 'text labelled text/plain but not UTF-8', file: { contentType: 'text/plain', bytes: new Uint8Array([0xff, 0xfe, 0x00]) }, hash: sha256Hex(new Uint8Array([0xff, 0xfe, 0x00])) },
  ];
  for (const c of cases) {
    useDatabase(':memory:'); // each case starts with no stored attempts
    const w = world();
    if (c.hash) w.blocks[0].deliveryHash = c.hash;
    const model = fakeModel([GOOD], 0);
    const results = await judgeOnce(depsFor(w, model, { deliveryFile: (sha) => (sha === (c.hash ?? DELIVERY_HASH) ? c.file : null) }));
    assert.equal(model.calls.length, 0, c.name);
    assert.equal(results[0].outcome, 'Rejected', c.name);
    assert.equal(results[0].reason, 'the delivery is not plain text or Markdown in UTF-8', c.name);
    assert.equal(w.submitted[0].fields.satisfied, false, c.name);
    assert.equal(w.submitted[0].fields.verdict, 'NotDelivered', c.name);
    assert.equal(w.submitted[0].fields.confidence, 'High', c.name);
    assert.equal(w.blocks[0].ruling?.outcome, 'Rejected', c.name);
    assert.equal(row().temperature, null, c.name); // no model call, so no temperature was sent
  }
});

test('unstored_delivery_is_rejected_without_model_call', async () => {
  const w = world();
  w.blocks[0].deliveredAt = new Date(NOW.getTime() - JUDGE_UPLOAD_GRACE_MS); // the upload grace has passed
  const model = fakeModel([GOOD], 0);
  const results = await judgeOnce(depsFor(w, model, { deliveryFile: () => null }));
  assert.equal(model.calls.length, 0);
  assert.equal(results[0].outcome, 'Rejected');
  assert.equal(results[0].reason, 'the delivery file is not stored');
  assert.equal(w.submitted[0].fields.verdict, 'NotDelivered');
  assert.equal(w.submitted[0].fields.confidence, 'High');
  assert.equal(w.blocks[0].ruling?.outcome, 'Rejected');
});

test('a_file_still_uploading_waits_out_the_grace', async () => {
  const w = world();
  const model = fakeModel([GOOD], 0);
  // The file is still missing when the judge first looks, so the judge waits for it.
  w.clock.now = new Date(NOW.getTime() + 20_000);
  assert.deepEqual(await judgeOnce(depsFor(w, model, { deliveryFile: () => null })), []);
  assert.equal(w.submitted.length, 0);
  assert.equal(model.calls.length, 0);
  // The file arrives inside the grace, and the judge rules on its content.
  const results = await judgeOnce(depsFor(w, model));
  assert.equal(results[0].outcome, 'Accepted');
  assert.equal(model.calls.length, 1);
});

test('empty_delivery_is_rejected_without_model_call', async () => {
  const empty = new Uint8Array(0);
  const emptyHash = sha256Hex(empty);
  const emptyFile = { contentType: 'text/plain', bytes: empty };
  const w = world();
  w.blocks[0].deliveryHash = emptyHash;
  const model = fakeModel([GOOD], 0);
  const results = await judgeOnce(depsFor(w, model, { deliveryFile: (sha) => (sha === emptyHash ? emptyFile : null) }));
  assert.equal(model.calls.length, 0);
  assert.equal(results[0].outcome, 'Rejected');
  assert.equal(results[0].reason, 'the delivery is empty');
  assert.equal(w.blocks[0].ruling?.outcome, 'Rejected');
});

test('hash_mismatch_stays_undetermined', async () => {
  const w = world();
  const model = fakeModel([GOOD], 0);
  const other = { contentType: 'text/markdown', bytes: new TextEncoder().encode('other text') };
  const results = await judgeOnce(depsFor(w, model, { deliveryFile: (sha) => (sha === DELIVERY_HASH ? other : null) }));
  assert.equal(model.calls.length, 0);
  assert.equal(results[0].outcome, 'Undetermined');
  assert.equal(w.submitted[0].fields.verdict, 'Unclear');
  assert.equal(w.blocks[0].ruling, null);
});

test('missing_brief_stays_undetermined', async () => {
  const w = world();
  const model = fakeModel([GOOD], 0);
  const results = await judgeOnce(depsFor(w, model, { briefText: () => null }));
  assert.equal(model.calls.length, 0);
  assert.equal(results[0].outcome, 'Undetermined');
  assert.equal(w.submitted[0].fields.verdict, 'Unclear');
  assert.equal(w.blocks[0].ruling, null);
});

test('restart_with_recorded_event_makes_no_resubmission', async () => {
  const w = world();
  w.tip = 101n; // the chain has moved past the block that holds the event
  const decisionId = 'aa'.repeat(32);
  insertPending('First', decisionId, 100n);
  w.events.push({
    name: 'DecisionRecorded',
    block: 0,
    role: 'First',
    decisionId,
    outcome: 'Accepted',
    evidenceHash: 'cc'.repeat(32),
    blockHeight: 101n,
    blockTime: NOW,
    transactionHash: 'tx-before-restart',
  });
  const model = fakeModel([]);
  const results = await judgeOnce(depsFor(w, model));
  assert.equal(results[0].state, 'recorded');
  assert.equal(results[0].outcome, 'Accepted');
  assert.equal(w.submitted.length, 0);
  assert.equal(model.calls.length, 0);
});

test('restart_without_an_event_resubmits_under_a_new_id', async () => {
  const w = world();
  const oldId = 'bb'.repeat(32);
  insertPending('First', oldId, 100n);
  const model = fakeModel([GOOD]);
  const results = await judgeOnce(depsFor(w, model));
  assert.equal(results[0].state, 'recorded');
  assert.equal(w.submitted.length, 1);
  assert.notEqual(w.submitted[0].fields.decisionId, oldId);
  assert.equal(row().attempts, 2);
});

test('a_pending_decision_is_looked_for_only_in_the_heights_not_yet_read', async () => {
  const w = world();
  w.tip = 110n;
  insertPending('First', 'cc'.repeat(32), 100n);
  const reads: Array<[bigint, bigint]> = [];
  // The spend cap is already spent, so no call is made and the decision stays pending.
  const deps = depsFor(w, fakeModel([GOOD]), {
    spend: spendFor(0.000001),
    readEvents: async (from, to) => {
      reads.push([from, to]);
      return [];
    },
  });
  await judgeOnce(deps);
  w.tip = 120n;
  await judgeOnce(deps);
  assert.deepEqual(reads, [
    [100n, 110n],
    [111n, 120n],
  ]);
  assert.equal(row().from_height, 121);
});

test('a_long_gap_is_read_a_few_heights_at_a_time_and_nothing_is_sent_until_it_is_read', async () => {
  const w = world();
  const cap = BigInt(JUDGE_SCAN_HEIGHTS);
  w.tip = 100n + 2n * cap + 5n;
  insertPending('First', 'dd'.repeat(32), 100n);
  const reads: Array<[bigint, bigint]> = [];
  const model = fakeModel([GOOD]);
  const deps = depsFor(w, model, {
    readEvents: async (from, to) => {
      reads.push([from, to]);
      return [];
    },
  });
  await judgeOnce(deps);
  await judgeOnce(deps);
  assert.deepEqual(reads, [
    [100n, 100n + cap - 1n],
    [100n + cap, 100n + 2n * cap - 1n],
  ]);
  assert.equal(w.submitted.length, 0, 'no ruling is sent while heights remain unread');
  const tip = w.tip;
  await judgeOnce(deps);
  assert.deepEqual(reads[2], [100n + 2n * cap, tip]);
  assert.equal(w.submitted.length, 1);
});

test('a_decision_that_landed_late_in_a_long_gap_is_recorded_without_resubmission', async () => {
  const w = world();
  const decisionId = 'ee'.repeat(32);
  w.tip = 300n;
  insertPending('First', decisionId, 100n);
  w.events.push({
    name: 'DecisionRecorded',
    block: 0,
    role: 'First',
    decisionId,
    outcome: 'Accepted',
    evidenceHash: 'cc'.repeat(32),
    blockHeight: 250n,
    blockTime: NOW,
    transactionHash: 'tx-landed-late',
  });
  const model = fakeModel([]);
  const deps = depsFor(w, model);
  for (let pass = 0; pass < 3; pass++) await judgeOnce(deps); // with 60 heights a pass, the decision at 250 is read by the third
  assert.equal(row().state, 'recorded');
  assert.equal(w.submitted.length, 0);
  assert.equal(model.calls.length, 0);
});

test('a_pending_decision_is_closed_at_its_deadline_and_not_read_again', async () => {
  const w = world();
  const deadline = new Date(NOW.getTime() + 10 * 60_000);
  w.blocks[0].decisionDeadline = deadline;
  insertPending('First', 'ab'.repeat(32), 100n);
  const reads: Array<[bigint, bigint]> = [];
  const deps = depsFor(w, fakeModel([GOOD]), {
    readEvents: async (from, to) => {
      reads.push([from, to]);
      return [];
    },
  });
  w.clock.now = new Date(deadline.getTime() + 1_000); // the pass runs after the deadline
  const results = await judgeOnce(deps);
  assert.equal(results[0].state, 'undetermined');
  assert.equal(results[0].reason, 'no decision landed before the deadline');
  assert.equal(row().state, 'undetermined');
  const readsBefore = reads.length;
  assert.deepEqual(await judgeOnce(deps), []);
  assert.equal(reads.length, readsBefore, 'a closed decision is not read again');
  assert.equal(w.submitted.length, 0);
});

test('submitted_decision_carries_the_binding_and_expiry', async () => {
  const w = world();
  await judgeOnce(depsFor(w, fakeModel([GOOD])));
  const f = w.submitted[0].fields;
  assert.equal(w.submitted[0].judge, 'judgeA');
  assert.equal(f.block, 0);
  assert.equal(f.deliveryHash, DELIVERY_HASH);
  assert.equal(f.briefHash, BRIEF_HASH);
  assert.equal(f.policyVersion, POLICY_VERSION);
  assert.equal(f.expiry.getTime(), NOW.getTime() + JUDGE_DECISION_MINUTES * 60_000);
  assert.match(f.decisionId, /^[0-9a-f]{64}$/);
  assert.match(f.evidenceHash, /^[0-9a-f]{64}$/);
});

test('a_refused_decision_is_not_retried', async () => {
  const w = world();
  w.deny = 'NotDelivered';
  const model = fakeModel([GOOD, GOOD]);
  const deps = depsFor(w, model);
  const first = await judgeOnce(deps);
  assert.equal(first[0].state, 'refused');
  assert.equal(first[0].reason, 'NotDelivered');
  const second = await judgeOnce(deps);
  assert.deepEqual(second, []);
  assert.equal(w.submitted.length, 1);
  assert.equal(model.calls.length, 1);
});

test('the_judgment_records_the_temperature_the_model_was_sent', async () => {
  for (const temperature of [null, 0]) {
    useDatabase(':memory:'); // each run starts with no stored attempts
    const w = world();
    await judgeOnce(depsFor(w, fakeModel([GOOD], temperature)));
    assert.equal(row().temperature, temperature);
  }
});

test('evidence_hash_ignores_key_order', () => {
  assert.equal(
    evidenceHash({ a: 1, b: { c: 2, d: [3, { e: 4, f: 5 }] } }),
    evidenceHash({ b: { d: [3, { f: 5, e: 4 }], c: 2 }, a: 1 }),
  );
  assert.notEqual(evidenceHash({ a: 1 }), evidenceHash({ a: 2 }));
});

test('no_ruling_after_decision_deadline_minus_60s', async () => {
  // Exactly 60 s before the deadline is already too late: no model call and no submission.
  let w = world();
  w.blocks[0].decisionDeadline = new Date(NOW.getTime() + CUTOFF_MS);
  let model = fakeModel([GOOD]);
  assert.deepEqual(await judgeOnce(depsFor(w, model)), []);
  assert.equal(model.calls.length, 0);
  assert.equal(w.submitted.length, 0);

  // One second more than that, and the ruling goes in.
  useDatabase(':memory:');
  w = world();
  w.blocks[0].decisionDeadline = new Date(NOW.getTime() + CUTOFF_MS + 1_000);
  model = fakeModel([GOOD]);
  const results = await judgeOnce(depsFor(w, model));
  assert.equal(results[0].state, 'recorded');
  assert.equal(w.submitted.length, 1);
});

test('an_answer_that_comes_after_the_cutoff_is_kept_but_not_sent', async () => {
  const w = world();
  w.blocks[0].decisionDeadline = new Date(NOW.getTime() + 2 * CUTOFF_MS);
  const slow: Model = {
    id: 'slow-model',
    temperature: null,
    complete: async () => {
      w.clock.now = new Date(NOW.getTime() + CUTOFF_MS + 1_000); // the answer arrives after the cutoff
      return GOOD;
    },
  };
  const results = await judgeOnce(depsFor(w, slow));
  assert.equal(results[0].state, 'refused');
  assert.equal(w.submitted.length, 0);
  assert.equal(row().state, 'refused');
  assert.equal(row().raw_output, GOOD);
});

test('first_ruling_uses_the_first_active_judge', async () => {
  const w = world();
  w.adjudicators[0].active = false; // judgeA is revoked
  await judgeOnce(depsFor(w, fakeModel([GOOD])));
  assert.equal(w.submitted[0].judge, 'judgeB');
});

test('payee_is_never_the_judge', async () => {
  const w = world();
  w.adjudicators.push({ address: PAYEE, active: true });
  await judgeOnce(depsFor(w, fakeModel([GOOD]), { judges: [{ name: 'judgeA', address: PAYEE }, { name: 'judgeB', address: JUDGE_B }] }));
  assert.equal(w.submitted[0].judge, 'judgeB');
});

test('approved_block_gets_no_ruling', async () => {
  const w = world();
  w.blocks[0].status = 'Approved';
  const model = fakeModel([GOOD]);
  assert.deepEqual(await judgeOnce(depsFor(w, model)), []);
  assert.equal(model.calls.length, 0);
});

test('appeal_uses_other_judge', async () => {
  const w = world();
  w.blocks[0] = ruled('Accepted', new Date(NOW.getTime() + 72 * HOUR));
  const results = await judgeOnce(depsFor(w, fakeModel([BAD])));
  assert.equal(results[0].role, 'Appeal');
  assert.equal(results[0].outcome, 'Rejected');
  assert.equal(w.submitted[0].judge, 'judgeB');
  assert.equal(w.blocks[0].appeal?.outcome, 'Rejected');
  assert.equal(w.blocks[0].appeal?.adjudicator, JUDGE_B);
});

test('appeal_prompt_excludes_first_ruling', async () => {
  const first = world();
  const firstModel = fakeModel([BAD]);
  await judgeOnce(depsFor(first, firstModel)); // a first ruling on the same brief and delivery
  const w = world();
  w.blocks[0] = ruled('Accepted', new Date(NOW.getTime() + 72 * HOUR));
  const model = fakeModel([BAD]);
  await judgeOnce(depsFor(w, model));
  assert.equal(model.calls.length, 1);
  assert.equal(model.calls[0], firstModel.calls[0], 'the appeal sees the same brief and delivery in the same prompt');
  assert.ok(!model.calls[0].includes('ff'.repeat(32)), 'the first decision id is not in the prompt');
  assert.ok(!model.calls[0].includes(JUDGE_A), 'the first judge is not named in the prompt');
});

test('appeal_no_ruling_after_its_deadline_minus_60s', async () => {
  const w = world();
  w.blocks[0] = ruled('Accepted', new Date(NOW.getTime() + CUTOFF_MS));
  const model = fakeModel([BAD]);
  assert.deepEqual(await judgeOnce(depsFor(w, model)), []);
  assert.equal(model.calls.length, 0);
  assert.equal(w.submitted.length, 0);
});

test('appeal_waits_when_no_other_judge_is_active', async () => {
  const w = world();
  w.blocks[0] = ruled('Accepted', new Date(NOW.getTime() + 72 * HOUR));
  w.adjudicators[1].active = false; // judgeB is revoked, so only the first judge is left
  const model = fakeModel([BAD]);
  assert.deepEqual(await judgeOnce(depsFor(w, model)), []);
  assert.equal(model.calls.length, 0);
  assert.equal(w.submitted.length, 0);
});

test('ruled_block_without_an_appeal_gets_no_ruling', async () => {
  const w = world();
  w.blocks[0] = ruled('Accepted', null);
  const model = fakeModel([BAD]);
  assert.deepEqual(await judgeOnce(depsFor(w, model)), []);
  assert.equal(model.calls.length, 0);
});

test('first_and_appeal_rows_are_kept_apart', async () => {
  const w = world();
  await judgeOnce(depsFor(w, fakeModel([GOOD])));
  assert.equal(row(0, 'First').state, 'recorded');
  w.blocks[0].appeal = { byPayee: false, deadline: new Date(NOW.getTime() + 72 * HOUR), decisionId: null, outcome: null, adjudicator: null };
  const results = await judgeOnce(depsFor(w, fakeModel([BAD])));
  assert.equal(results[0].role, 'Appeal');
  assert.equal(row(0, 'First').state, 'recorded');
  assert.equal(row(0, 'Appeal').state, 'recorded');
  assert.equal((db().prepare('SELECT COUNT(*) AS n FROM judgments WHERE block_id = 0').get() as { n: number }).n, 2);
});

test('a_call_the_spend_cap_refuses_is_not_sent_and_uses_no_attempt', async () => {
  const w = world();
  const model = fakeModel([GOOD]);
  const results = await judgeOnce(depsFor(w, model, { spend: spendFor(0.000001) }));
  assert.equal(model.calls.length, 0);
  assert.equal(w.submitted.length, 0);
  assert.equal(results[0].state, 'pending');
  assert.match(results[0].reason ?? '', /spend cap/);
  assert.equal(row(), undefined);
  assert.equal(db().prepare('SELECT COUNT(*) AS n FROM judge_calls').get()?.n, 0);
});

test('each_model_call_is_recorded_with_its_block_role_usage_and_cost', async () => {
  const w = world();
  const spend = spendFor();
  const logs: string[] = [];
  const model = reportingModel(spend, [GOOD], { promptTokens: 171, answerTokens: 23, thoughtTokens: 40 });
  await judgeOnce(depsFor(w, model, { spend, log: (line) => logs.push(line) }));
  const calls = db().prepare('SELECT * FROM judge_calls').all() as Array<Record<string, unknown>>;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].block_id, 0);
  assert.equal(calls[0].role, 'First');
  assert.equal(calls[0].delivery_hash, DELIVERY_HASH);
  assert.equal(calls[0].outcome, 'answered');
  assert.equal(calls[0].prompt_tokens, 171);
  assert.equal(calls[0].cost_source, 'usage');
  assert.equal(calls[0].cost_usd, (171 * 0.6 + 63 * 2.4) / 1_000_000);
  assert.equal(logs.filter((line) => line.startsWith('judge call: block 0 First, model fake-model, answered')).length, 1);
});

test('a_call_that_fails_is_recorded_as_no_answer_at_its_worst_case', async () => {
  const w = world();
  const model = fakeModel([new Error('the model timed out after 60000 ms')]);
  await judgeOnce(depsFor(w, model, { spend: spendFor() }));
  const calls = db().prepare('SELECT * FROM judge_calls').all() as Array<Record<string, unknown>>;
  const promptBytes = Buffer.byteLength(buildPrompt(BRIEF, DELIVERY), 'utf8');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].outcome, 'no-answer');
  assert.equal(calls[0].cost_source, 'worst-case');
  assert.equal(calls[0].prompt_tokens, null);
  assert.equal(calls[0].prompt_bytes, promptBytes);
  assert.equal(calls[0].cost_usd, worstCaseCallUsd(nebiusPrice(), promptBytes));
});

test('a_call_the_nebius_api_refuses_with_429_is_recorded_at_no_cost', async () => {
  const w = world();
  const spend = spendFor();
  const refusing = (async () =>
    new Response(JSON.stringify({ error: { type: 'rate_limit_error' } }), {
      status: 429,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch;
  const model = nebiusModel(NEBIUS_MODEL_ID, { apiKey: 'nb-test-only-key', fetch: refusing, onUsage: (usage) => spend.onUsage(usage) });
  await judgeOnce(depsFor(w, model, { spend }));
  const calls = db().prepare('SELECT * FROM judge_calls').all() as Array<Record<string, unknown>>;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].outcome, 'no-answer');
  assert.equal(calls[0].cost_source, 'refused');
  assert.equal(calls[0].cost_usd, 0);
});
test('the_spend_cap_holds_across_a_restart', async () => {
  const w = world();
  w.blocks.push(delivered(1));
  const cap = 0.05;
  const first = spendFor(cap);
  const firstModel = reportingModel(first, [GOOD], { promptTokens: 100, answerTokens: 10_000, thoughtTokens: 0 });
  await judgeOnce(depsFor(w, firstModel, { spend: first }));
  assert.equal(w.submitted.length, 1);
  assert.equal(w.blocks[0].ruling?.outcome, 'Accepted');
  assert.equal(w.blocks[1].ruling, null);
  const restarted = spendFor(cap);
  const model = fakeModel([GOOD]);
  const results = await judgeOnce(depsFor(w, model, { spend: restarted }));
  assert.equal(model.calls.length, 0);
  assert.equal(w.submitted.length, 1);
  assert.equal(results.find((result) => result.blockId === 1)?.state, 'pending');
});
