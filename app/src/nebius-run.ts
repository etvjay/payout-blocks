// Helpers for run 4, five synthetic judgments through the Nebius judge model. The cost math and the stop rules are pure.
// runSeries calls only the model it is given, so the tests run without the network. No key is read in this file.
import { createHash } from 'node:crypto';
import { JUDGE_PROMPT_VERSION, JUDGE_TIMEOUT_MS, POLICY_VERSION } from './config.ts';
import { buildPrompt, evidenceHash } from './judge.ts';
import { type GeminiUsage, type Model, NEBIUS_MAX_OUTPUT_TOKENS } from './model.ts';

/** DeepSeek V4.1 Flash on Nebius, eu-south1, USD per 1M tokens (public catalog, read 28 Nov 2026). Thinking is billed as output. */
export const NEBIUS_PRICE_USD_PER_MILLION = { input: 0.6, output: 2.4 } as const;
/** Run 4 makes exactly this many calls, one at a time. */
export const RUN_CALLS = 5;
/** The spend cap for the run in USD. Before the run starts, the worst case for all its calls must fit under it. */
export const RUN_CAP_USD = 0.25;
/** A call that takes this many milliseconds or more stops the series after it is recorded. The judge timeout is 60,000 ms. */
export const RUN_STOP_MS = 45_000;

/** The made-up content of the Gemini synthetic runs (judge-synthetic.ts), so the run 4 numbers compare with them. */
export const SYNTHETIC_BRIEF = 'Write a three-line poem about the sea.';
export const SYNTHETIC_DELIVERY = [
  'The sea rolls in with silver light,',
  'and gulls wheel over waves so bright,',
  'then slip away into the night.',
].join('\n');

/** One call of the run. A failed call has ok false and its error. costUsd is the worst case when the reply gave no usage. */
export type CallRecord = {
  index: number;
  elapsedMs: number;
  ok: boolean;
  error?: string;
  raw?: string;
  usage?: GeminiUsage;
  parsed: boolean;
  outcome: string;
  costUsd: number;
  costSource: 'usage' | 'worst-case';
};

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * The most one call can cost: the whole prompt as input and the full output allowance. A token is at least one byte, so the
 * prompt's bytes count at least its tokens. The chat template's own tokens are not counted; the margin under the cap covers them.
 */
export function worstCaseUsd(promptBytes: number): number {
  const { input, output } = NEBIUS_PRICE_USD_PER_MILLION;
  return (promptBytes * input + NEBIUS_MAX_OUTPUT_TOKENS * output) / 1_000_000;
}

/** The worst case for the whole run, with every call at its worst case. */
export function planWorstCaseUsd(promptBytes: number): number {
  return RUN_CALLS * worstCaseUsd(promptBytes);
}

/** True when the whole run, at worst, fits under the cap. The runner refuses to start when it does not. */
export function planAllowed(promptBytes: number, capUsd: number = RUN_CAP_USD): boolean {
  return planWorstCaseUsd(promptBytes) <= capUsd;
}

/** What one reply cost at list price. Thinking tokens are billed as output. */
export function callCostUsd(usage: GeminiUsage): number {
  const { input, output } = NEBIUS_PRICE_USD_PER_MILLION;
  return (usage.promptTokens * input + (usage.answerTokens + usage.thoughtTokens) * output) / 1_000_000;
}

/** The next call is allowed only while the money spent so far, plus its worst case, stays within the cap. */
export function nextCallAllowed(spentUsd: number, worstNextUsd: number, capUsd: number = RUN_CAP_USD): boolean {
  return spentUsd + worstNextUsd <= capUsd;
}

/** One console line for a call: its time, its answer, its tokens, and its cost. */
export function callLine(call: CallRecord): string {
  const answer = call.ok ? `answered, parsed ${call.parsed}, outcome ${call.outcome}` : `error: ${call.error}`;
  const tokens = call.usage
    ? `tokens prompt ${call.usage.promptTokens}, answer ${call.usage.answerTokens}, thinking ${call.usage.thoughtTokens}`
    : 'tokens not reported';
  return `call ${call.index}: ${call.elapsedMs} ms, ${answer}, ${tokens}, cost ${call.costUsd.toFixed(6)} USD (${call.costSource})`;
}

/**
 * Runs the calls one at a time. Before each call, its worst case is checked against the cap. A failed call ends the series
 * after it is recorded, and so does a call at or over stopMs. A reply that is not a judgment is recorded, and the series goes on.
 * A call with no usage in its reply counts at its worst case.
 */
export async function runSeries(options: {
  model: Model;
  prompt: string;
  parse: (raw: string) => { parsed: boolean; outcome: string };
  takeUsage: () => GeminiUsage | undefined;
  clock: () => number;
  calls?: number;
  capUsd?: number;
  stopMs?: number;
  timeoutMs?: number;
  /** Called with each record as soon as its call finishes, so a stop part way through still leaves a record. */
  onRecord?: (record: CallRecord) => void;
}): Promise<{ records: CallRecord[]; spentUsd: number; stopReason: string | null }> {
  const calls = options.calls ?? RUN_CALLS;
  const capUsd = options.capUsd ?? RUN_CAP_USD;
  const stopMs = options.stopMs ?? RUN_STOP_MS;
  const timeoutMs = options.timeoutMs ?? JUDGE_TIMEOUT_MS;
  const promptBytes = Buffer.byteLength(options.prompt, 'utf8');
  const records: CallRecord[] = [];
  let spentUsd = 0;
  for (let index = 1; index <= calls; index++) {
    const worstNextUsd = worstCaseUsd(promptBytes);
    if (!nextCallAllowed(spentUsd, worstNextUsd, capUsd)) {
      return { records, spentUsd, stopReason: `the cap: call ${index} could take the run over ${capUsd} USD` };
    }
    const started = options.clock();
    let record: CallRecord;
    try {
      const raw = await options.model.complete(options.prompt, timeoutMs);
      const elapsedMs = options.clock() - started;
      const usage = options.takeUsage();
      const judged = options.parse(raw);
      record = {
        index,
        elapsedMs,
        ok: true,
        raw,
        usage,
        parsed: judged.parsed,
        outcome: judged.outcome,
        costUsd: usage ? callCostUsd(usage) : worstNextUsd,
        costSource: usage ? 'usage' : 'worst-case',
      };
    } catch (error) {
      const elapsedMs = options.clock() - started;
      const usage = options.takeUsage();
      record = {
        index,
        elapsedMs,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        usage,
        parsed: false,
        outcome: 'none',
        costUsd: usage ? callCostUsd(usage) : worstNextUsd,
        costSource: usage ? 'usage' : 'worst-case',
      };
    }
    records.push(record);
    spentUsd += record.costUsd;
    options.onRecord?.(record);
    if (!record.ok) return { records, spentUsd, stopReason: `call ${index} failed: ${record.error}` };
    if (record.elapsedMs >= stopMs) {
      return { records, spentUsd, stopReason: `call ${index} took ${record.elapsedMs} ms, at or over ${stopMs} ms` };
    }
  }
  return { records, spentUsd, stopReason: null };
}

/** The judge's prompt for the synthetic brief and delivery. */
export function syntheticPrompt(): string {
  return buildPrompt(SYNTHETIC_BRIEF, SYNTHETIC_DELIVERY);
}

/** The evidence hash the judge records for the synthetic content with this model ID. For gemini-4-hydrogen it matches the ledger. */
export function syntheticEvidence(modelId: string): string {
  return evidenceHash({
    brief: SYNTHETIC_BRIEF,
    briefHash: sha256(SYNTHETIC_BRIEF),
    delivery: SYNTHETIC_DELIVERY,
    deliveryHash: sha256(SYNTHETIC_DELIVERY),
    modelId,
    policyVersion: POLICY_VERSION,
    promptVersion: JUDGE_PROMPT_VERSION,
  });
}
