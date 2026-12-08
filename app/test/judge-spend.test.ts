import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { db, useDatabase } from '../src/db.ts';
import {
  type CallEntry,
  callCostUsd,
  createJudgeSpend,
  judgeSpendFromConfig,
  SPEND_WINDOW_MS,
  worstCaseCallUsd,
} from '../src/judge-spend.ts';
import { APPROVED_MODELS, type ModelPrice, NEBIUS_MAX_OUTPUT_TOKENS, NEBIUS_MODEL_ID, priceFor } from '../src/model.ts';
import { NEBIUS_PRICE_USD_PER_MILLION } from '../src/nebius-run.ts';

const NOW = new Date('2026-12-08T10:00:00.000Z');
const HOUR = 3_600_000;
const DELIVERY_HASH = 'ab'.repeat(32);
/** 10,000 answer tokens and a 100-byte prompt: 0.02406 USD at list price. */
const BIG_USAGE = { promptTokens: 100, answerTokens: 10_000, thoughtTokens: 0 };

function nebiusPrice(): ModelPrice {
  const price = priceFor(NEBIUS_MODEL_ID);
  if (price === undefined) throw new Error('no price for the Nebius model');
  return price;
}

function spendWithCap(capUsd: number) {
  return createJudgeSpend({ modelId: NEBIUS_MODEL_ID, price: nebiusPrice(), capUsd });
}

function entry(overrides: Partial<CallEntry> = {}): CallEntry {
  return {
    at: NOW,
    blockId: 0,
    role: 'First',
    deliveryHash: DELIVERY_HASH,
    latencyMs: 900,
    outcome: 'answered',
    promptBytes: 100,
    usage: undefined,
    ...overrides,
  };
}

function callRows(): Array<Record<string, unknown>> {
  return db().prepare('SELECT * FROM judge_calls ORDER BY id').all() as Array<Record<string, unknown>>;
}

beforeEach(() => useDatabase(':memory:'));

test('every_approved_model_has_a_price', () => {
  for (const id of APPROVED_MODELS) assert.ok(priceFor(id), `no price for ${id}`);
});

test('the_run_4_price_is_the_judges_price', () => {
  assert.deepEqual(NEBIUS_PRICE_USD_PER_MILLION, { input: nebiusPrice().input, output: nebiusPrice().output });
});

test('a_paid_judge_does_not_start_without_a_spend_cap', () => {
  assert.throws(() => judgeSpendFromConfig(NEBIUS_MODEL_ID, ''), /JUDGE_SPEND_CAP_USD is not set/);
  for (const text of ['0', '-1', 'ten', '1e3', 'Infinity']) {
    assert.throws(() => judgeSpendFromConfig(NEBIUS_MODEL_ID, text), /must be a positive amount in USD/, text);
  }
});

test('the_judge_refuses_no_model_and_a_model_without_a_price', () => {
  assert.throws(() => judgeSpendFromConfig('', '1.00'), /no judge model is configured/);
  assert.throws(() => judgeSpendFromConfig('some-other-model', '1.00'), /no price is set for some-other-model/);
  assert.equal(judgeSpendFromConfig(NEBIUS_MODEL_ID, '1.50').capUsd, 1.5);
});

test('a_call_costs_its_tokens_at_list_price_with_thinking_billed_as_output', () => {
  const usage = { promptTokens: 1_000, answerTokens: 100, thoughtTokens: 50 };
  assert.equal(callCostUsd(nebiusPrice(), usage), (1_000 * 0.6 + 150 * 2.4) / 1_000_000);
});

test('the_worst_case_is_the_whole_prompt_at_input_price_plus_the_full_output_allowance', () => {
  assert.equal(worstCaseCallUsd(nebiusPrice(), 500), (500 * 0.6 + NEBIUS_MAX_OUTPUT_TOKENS * 2.4) / 1_000_000);
});

test('a_call_is_allowed_only_while_its_worst_case_keeps_the_day_within_the_cap', () => {
  const spend = spendWithCap(0.05);
  assert.equal(spend.allows(100, NOW), true);
  spend.record(entry({ usage: BIG_USAGE }));
  assert.equal(spend.allows(100, NOW), false);
});

test('a_call_whose_worst_case_lands_exactly_on_the_cap_is_allowed', () => {
  const worst = worstCaseCallUsd(nebiusPrice(), 100);
  assert.equal(spendWithCap(worst).allows(100, NOW), true);
  assert.equal(spendWithCap(worst * 0.999).allows(100, NOW), false);
});

test('the_cap_counts_only_the_last_24_hours', () => {
  assert.equal(SPEND_WINDOW_MS, 24 * HOUR);
  const spend = spendWithCap(0.05);
  spend.record(entry({ at: new Date(NOW.getTime() - 25 * HOUR), usage: BIG_USAGE }));
  assert.equal(spend.allows(100, NOW), true);
});

test('a_call_with_no_usage_is_recorded_at_its_worst_case', () => {
  const spend = spendWithCap(1);
  const recorded = spend.record(entry({ outcome: 'no-answer', promptBytes: 100 }));
  assert.deepEqual(recorded, { costUsd: worstCaseCallUsd(nebiusPrice(), 100), costSource: 'worst-case' });
  const [row] = callRows();
  assert.equal(row.cost_source, 'worst-case');
  assert.equal(row.cost_usd, worstCaseCallUsd(nebiusPrice(), 100));
  assert.equal(row.outcome, 'no-answer');
  assert.equal(row.prompt_tokens, null);
});

test('a_call_the_provider_refused_with_a_4xx_status_costs_nothing', () => {
  const spend = spendWithCap(1);
  for (const status of [400, 401, 403, 404, 429, 499]) {
    assert.deepEqual(spend.record(entry({ outcome: 'no-answer', status })), { costUsd: 0, costSource: 'refused' }, `status ${status}`);
  }
  assert.deepEqual(
    callRows().map((row) => row.cost_usd),
    [0, 0, 0, 0, 0, 0],
  );
});

test('refused_calls_do_not_use_up_the_cap', () => {
  const spend = spendWithCap(worstCaseCallUsd(nebiusPrice(), 100));
  spend.record(entry({ outcome: 'no-answer', status: 429 }));
  spend.record(entry({ outcome: 'no-answer', status: 400 }));
  assert.equal(spend.allows(100, NOW), true);
});

test('a_call_that_failed_with_a_5xx_status_counts_at_its_worst_case', () => {
  const spend = spendWithCap(1);
  for (const status of [500, 503]) {
    const recorded = spend.record(entry({ outcome: 'no-answer', promptBytes: 100, status }));
    assert.deepEqual(recorded, { costUsd: (100 * 0.6 + 16_384 * 2.4) / 1_000_000, costSource: 'worst-case' }, `status ${status}`);
  }
});

test('a_refused_call_that_reports_usage_costs_what_its_usage_says', () => {
  const spend = spendWithCap(1);
  const usage = { promptTokens: 100, answerTokens: 10, thoughtTokens: 0 };
  assert.deepEqual(spend.record(entry({ outcome: 'no-answer', status: 429, usage })), {
    costUsd: (100 * 0.6 + 10 * 2.4) / 1_000_000,
    costSource: 'usage',
  });
});
test('a_call_with_usage_stores_its_block_role_tokens_and_cost', () => {
  const spend = spendWithCap(1);
  spend.record(entry({ usage: { promptTokens: 171, answerTokens: 23, thoughtTokens: 40 } }));
  const [row] = callRows();
  assert.equal(row.block_id, 0);
  assert.equal(row.role, 'First');
  assert.equal(row.model_id, NEBIUS_MODEL_ID);
  assert.equal(row.latency_ms, 900);
  assert.equal(row.prompt_tokens, 171);
  assert.equal(row.answer_tokens, 23);
  assert.equal(row.thought_tokens, 40);
  assert.equal(row.cost_source, 'usage');
  assert.equal(row.cost_usd, (171 * 0.6 + 63 * 2.4) / 1_000_000);
});

test('the_spend_survives_a_restart_because_it_is_kept_in_the_database', () => {
  spendWithCap(0.05).record(entry({ usage: BIG_USAGE }));
  const restarted = spendWithCap(0.05);
  assert.equal(restarted.allows(100, NOW), false);
});

test('the_usage_a_model_reports_is_taken_once', () => {
  const spend = spendWithCap(1);
  spend.onUsage({ promptTokens: 1, answerTokens: 2, thoughtTokens: 3 });
  assert.deepEqual(spend.takeUsage(), { promptTokens: 1, answerTokens: 2, thoughtTokens: 3 });
  assert.equal(spend.takeUsage(), undefined);
});
