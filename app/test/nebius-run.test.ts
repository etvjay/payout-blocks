import assert from 'node:assert/strict';
import { test } from 'node:test';
import { outcomeFor, parseJudgment } from '../src/judge.ts';
import { type GeminiUsage, type Model, NEBIUS_MODEL_ID, nebiusModel } from '../src/model.ts';
import {
  callCostUsd,
  callLine,
  NEBIUS_PRICE_USD_PER_MILLION,
  nextCallAllowed,
  planAllowed,
  planWorstCaseUsd,
  RUN_CALLS,
  RUN_CAP_USD,
  RUN_STOP_MS,
  runSeries,
  SYNTHETIC_BRIEF,
  SYNTHETIC_DELIVERY,
  syntheticEvidence,
  syntheticPrompt,
  worstCaseUsd,
} from '../src/nebius-run.ts';

const near = (actual: number, expected: number): boolean => Math.abs(actual - expected) < 1e-12;
const GOOD = '{"satisfied":true,"verdict":"delivered","confidence":"high"}';
const parseGood = (raw: string) => ({ parsed: raw === GOOD, outcome: raw === GOOD ? 'Accepted' : 'Undetermined' });

/** A model that answers in order. An Error entry is thrown. Call n advances the fake clock by delaysMs[n - 1]. */
function scripted(answers: Array<string | Error>, delaysMs: number[] = []) {
  const clock = { now: 0 };
  let calls = 0;
  const model: Model = {
    id: 'scripted-model',
    temperature: null,
    complete: async () => {
      const index = calls++;
      clock.now += delaysMs[index] ?? 0;
      const answer = answers[index] ?? GOOD;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return { model, clock };
}

test('the_worst_case_of_one_call_is_the_full_output_allowance_plus_the_prompt', () => {
  assert.ok(near(worstCaseUsd(0), 0.0393216));
  assert.ok(near(worstCaseUsd(1_000), (1_000 * 0.6 + 16_384 * 2.4) / 1_000_000));
  assert.deepEqual(NEBIUS_PRICE_USD_PER_MILLION, { input: 0.6, output: 2.4 });
});

test('the_run_is_refused_when_its_five_worst_case_calls_exceed_the_cap', () => {
  assert.equal(RUN_CALLS, 5);
  assert.equal(RUN_CAP_USD, 0.25);
  assert.ok(near(planWorstCaseUsd(0), 5 * 0.0393216));
  assert.equal(planAllowed(2_000), true);
  assert.equal(planAllowed(1_000_000), false);
});

test('a_call_costs_its_input_tokens_at_the_input_price_and_its_answer_and_thinking_at_the_output_price', () => {
  assert.ok(near(callCostUsd({ promptTokens: 1_000, answerTokens: 100, thoughtTokens: 50 }), 0.00096));
});

test('the_next_call_is_allowed_only_while_its_worst_case_fits_under_the_cap', () => {
  assert.equal(nextCallAllowed(0.24, 0.0393, 0.25), false);
  assert.equal(nextCallAllowed(0.2, 0.0393, 0.25), true);
  assert.equal(nextCallAllowed(0, 0.25, 0.25), true);
});

test('a_five_call_series_records_every_call_and_sums_their_cost', async () => {
  const usages: GeminiUsage[] = Array.from({ length: 5 }, () => ({ promptTokens: 1_000, answerTokens: 100, thoughtTokens: 50 }));
  const { model } = scripted([]);
  const result = await runSeries({ model, prompt: syntheticPrompt(), parse: parseGood, takeUsage: () => usages.shift(), clock: () => 0 });
  assert.equal(result.records.length, 5);
  assert.equal(result.stopReason, null);
  assert.ok(result.records.every((record) => record.ok && record.parsed && record.costSource === 'usage'));
  assert.ok(near(result.spentUsd, 5 * 0.00096));
});

test('a_failed_call_stops_the_series_and_the_stop_reason_names_the_call', async () => {
  const { model } = scripted([GOOD, new Error('the Nebius API answered 429 (rate_limit_error)'), GOOD]);
  const result = await runSeries({ model, prompt: 'short prompt', parse: parseGood, takeUsage: () => undefined, clock: () => 0 });
  assert.equal(result.records.length, 2);
  assert.equal(result.records[1].ok, false);
  assert.match(result.stopReason ?? '', /call 2/);
  assert.equal(result.records[0].costSource, 'worst-case');
});

test('a_call_of_45_seconds_or_more_stops_the_series_after_it_is_recorded', async () => {
  const usage = (): GeminiUsage => ({ promptTokens: 10, answerTokens: 10, thoughtTokens: 0 });
  const slow = scripted([], [0, 0, RUN_STOP_MS]);
  const stopped = await runSeries({ model: slow.model, prompt: 'p', parse: parseGood, takeUsage: usage, clock: () => slow.clock.now });
  assert.equal(stopped.records.length, 3);
  assert.match(stopped.stopReason ?? '', /call 3/);
  const justUnder = scripted([], [0, 0, RUN_STOP_MS - 1]);
  const kept = await runSeries({ model: justUnder.model, prompt: 'p', parse: parseGood, takeUsage: usage, clock: () => justUnder.clock.now });
  assert.equal(kept.records.length, 5);
  assert.equal(kept.stopReason, null);
});

test('the_series_stops_before_a_call_that_could_take_the_run_over_the_cap', async () => {
  const usages: GeminiUsage[] = [{ promptTokens: 0, answerTokens: 10_000, thoughtTokens: 0 }];
  const { model } = scripted([]);
  const result = await runSeries({ model, prompt: 'p', parse: parseGood, takeUsage: () => usages.shift(), clock: () => 0, capUsd: 0.05 });
  assert.equal(result.records.length, 1);
  assert.match(result.stopReason ?? '', /cap/);
  assert.ok(near(result.spentUsd, 0.024));
});

test('a_reply_that_is_not_a_judgment_is_recorded_and_the_series_goes_on', async () => {
  const usages: GeminiUsage[] = Array.from({ length: 5 }, () => ({ promptTokens: 10, answerTokens: 10, thoughtTokens: 0 }));
  const { model } = scripted(['Sure. Here is my answer: {"satisfied": true}']);
  const result = await runSeries({ model, prompt: 'p', parse: parseGood, takeUsage: () => usages.shift(), clock: () => 0 });
  assert.equal(result.records.length, 5);
  assert.equal(result.records[0].ok, true);
  assert.equal(result.records[0].parsed, false);
  assert.equal(result.stopReason, null);
});

test('the_synthetic_content_hashes_to_the_same_evidence_as_the_gemini_runs_in_the_ledger', () => {
  assert.equal(SYNTHETIC_BRIEF, 'Write a three-line poem about the sea.');
  assert.equal(SYNTHETIC_DELIVERY.split('\n').length, 3);
  assert.equal(syntheticEvidence('gemini-4-hydrogen'), 'aa3e97a43d6fd238f8b6227ac18b8154f403d2f3d4116301449dc19fa8a59007');
});

test('the_series_takes_each_nebius_calls_usage_from_the_adapter', async () => {
  const usages: GeminiUsage[] = [];
  const fetchImpl = (async () =>
    new Response(
      JSON.stringify({
        choices: [{ message: { role: 'assistant', content: GOOD }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1_000, completion_tokens: 150, completion_tokens_details: { reasoning_tokens: 50 } },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )) as typeof fetch;
  const model = nebiusModel(NEBIUS_MODEL_ID, { apiKey: 'nb-test-only-key', fetch: fetchImpl, onUsage: (usage) => usages.push(usage) });
  const result = await runSeries({ model, prompt: syntheticPrompt(), parse: parseGood, takeUsage: () => usages.shift(), clock: () => 0, calls: 2 });
  assert.equal(result.records.length, 2);
  assert.equal(result.records[0].costSource, 'usage');
  assert.ok(near(result.records[0].costUsd, 0.00096));
  assert.equal(result.records[0].raw, GOOD);
});

test('a_reply_with_prose_around_the_judgment_is_not_parsed_and_the_series_goes_on', async () => {
  const usages: GeminiUsage[] = Array.from({ length: 5 }, () => ({ promptTokens: 10, answerTokens: 10, thoughtTokens: 0 }));
  const { model } = scripted([`Here is my judgment: ${GOOD}`]);
  const parseReal = (raw: string) => {
    const judgment = parseJudgment(raw);
    return { parsed: judgment !== null, outcome: String(outcomeFor(judgment)) };
  };
  const result = await runSeries({ model, prompt: 'p', parse: parseReal, takeUsage: () => usages.shift(), clock: () => 0 });
  assert.equal(result.records.length, 5);
  assert.equal(result.records[0].ok, true);
  assert.equal(result.records[0].parsed, false);
  assert.equal(result.records[1].parsed, true);
  assert.equal(result.stopReason, null);
});

test('each_call_is_reported_as_it_completes', async () => {
  const usages: GeminiUsage[] = Array.from({ length: 3 }, () => ({ promptTokens: 10, answerTokens: 10, thoughtTokens: 0 }));
  const { model } = scripted([]);
  const seen: number[] = [];
  const result = await runSeries({
    model,
    prompt: 'p',
    parse: parseGood,
    takeUsage: () => usages.shift(),
    clock: () => 0,
    calls: 3,
    onRecord: (record) => seen.push(record.index),
  });
  assert.deepEqual(seen, [1, 2, 3]);
  assert.equal(result.records.length, 3);
});

test('each_record_carries_the_usage_its_reply_reported', async () => {
  const usages: GeminiUsage[] = [{ promptTokens: 1_000, answerTokens: 100, thoughtTokens: 50 }];
  const { model } = scripted([GOOD]);
  const result = await runSeries({ model, prompt: 'p', parse: parseGood, takeUsage: () => usages.shift(), clock: () => 0, calls: 1 });
  assert.deepEqual(result.records[0].usage, { promptTokens: 1_000, answerTokens: 100, thoughtTokens: 50 });
});

test('the_console_line_names_the_time_answer_tokens_and_cost_of_a_call', () => {
  const answered = callLine({
    index: 2,
    elapsedMs: 1_234,
    ok: true,
    parsed: true,
    outcome: 'Accepted',
    usage: { promptTokens: 1_000, answerTokens: 100, thoughtTokens: 50 },
    costUsd: 0.00096,
    costSource: 'usage',
  });
  assert.equal(
    answered,
    'call 2: 1234 ms, answered, parsed true, outcome Accepted, tokens prompt 1000, answer 100, thinking 50, cost 0.000960 USD (usage)',
  );
  const failed = callLine({
    index: 3,
    elapsedMs: 5,
    ok: false,
    error: 'the Nebius API answered 429 (rate_limit_error)',
    parsed: false,
    outcome: 'none',
    costUsd: 0.0393216,
    costSource: 'worst-case',
  });
  assert.equal(failed, 'call 3: 5 ms, error: the Nebius API answered 429 (rate_limit_error), tokens not reported, cost 0.039322 USD (worst-case)');
});

