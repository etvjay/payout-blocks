import type { DecisionRole } from './chain.ts';
import { JUDGE_MODEL, JUDGE_SPEND_CAP_USD } from './config.ts';
import { db } from './db.ts';
import { type GeminiUsage, type ModelPrice, priceFor } from './model.ts';

// The judge's spend on model calls. Each call is recorded in judge_calls with its tokens, cost, and latency. The cap counts
// those rows over the last 24 hours, and the database keeps them, so a restart does not reset the count. A call is made
// only when its worst case keeps the spend within the cap. The worst case leaves out a chat template's few extra input tokens.

/** The window the cap counts over. The contract's daily cap also counts 24 hours. */
export const SPEND_WINDOW_MS = 24 * 60 * 60 * 1000;

/** One model call as the judge saw it. Usage is what the model reported for it, or undefined when the reply gave none. */
export type CallEntry = {
  at: Date;
  blockId: number;
  role: DecisionRole;
  deliveryHash: string;
  latencyMs: number;
  outcome: 'answered' | 'no-answer';
  promptBytes: number;
  usage: GeminiUsage | undefined;
  /** The HTTP status a failed call was answered with. Undefined for an answer, or a failure with no status such as a timeout. */
  status?: number;
};

/** What one call cost, and where the figure came from. A refused call costs nothing. */
export type CallCost = { costUsd: number; costSource: 'usage' | 'refused' | 'worst-case' };

export type JudgeSpend = {
  /** The most the judge may spend in any 24 hours, in USD at list price. */
  capUsd: number;
  /** The model's onUsage callback. The model reports each call's usage through it. */
  onUsage: (usage: GeminiUsage) => void;
  /** Takes the usage the last call reported. Undefined when the reply gave none. */
  takeUsage: () => GeminiUsage | undefined;
  /** True when the spend in the last 24 hours, plus the worst case for one more call, stays within the cap. */
  allows: (promptBytes: number, now: Date) => boolean;
  /**
   * Records one call and returns its cost. A reply with usage costs what its usage says. A call the provider refused with a 4xx
   * status costs nothing. Any other call with no usage counts at its worst case.
   */
  record: (entry: CallEntry) => CallCost;
};

/** A spend guard for one model at its list price, under a cap in USD. */
export function createJudgeSpend(options: { modelId: string; price: ModelPrice; capUsd: number }): JudgeSpend {
  const { modelId, price, capUsd } = options;
  let reported: GeminiUsage | undefined;
  return {
    capUsd,
    onUsage: (usage) => {
      reported = usage;
    },
    takeUsage: () => {
      const usage = reported;
      reported = undefined;
      return usage;
    },
    allows: (promptBytes, now) => {
      const since = new Date(now.getTime() - SPEND_WINDOW_MS).toISOString();
      const row = db().prepare('SELECT COALESCE(SUM(cost_usd), 0) AS spent FROM judge_calls WHERE at >= ?').get(since) as
        | { spent: number }
        | undefined;
      return (row?.spent ?? 0) + worstCaseCallUsd(price, promptBytes) <= capUsd;
    },
    record: (entry) => {
      const { costUsd, costSource } = callCost(price, entry);
      db()
        .prepare(
          `INSERT INTO judge_calls (at, block_id, role, delivery_hash, model_id, outcome, latency_ms, prompt_bytes,
             prompt_tokens, answer_tokens, thought_tokens, cost_usd, cost_source)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          entry.at.toISOString(),
          entry.blockId,
          entry.role,
          entry.deliveryHash,
          modelId,
          entry.outcome,
          entry.latencyMs,
          entry.promptBytes,
          entry.usage?.promptTokens ?? null,
          entry.usage?.answerTokens ?? null,
          entry.usage?.thoughtTokens ?? null,
          costUsd,
          costSource,
        );
      return { costUsd, costSource };
    },
  };
}

/**
 * The judge's spend guard, from config. It refuses to start when no model is set, the model has no price, or the cap is
 * missing or not a positive amount. Nothing is sent before it passes.
 */
export function judgeSpendFromConfig(modelId: string = JUDGE_MODEL, capText: string = JUDGE_SPEND_CAP_USD): JudgeSpend {
  if (modelId === '') throw new Error('no judge model is configured, so judgments stay advisory');
  const price = priceFor(modelId);
  if (price === undefined) throw new Error(`no price is set for ${modelId}, so the judge does not start`);
  return createJudgeSpend({ modelId, price, capUsd: parseCapUsd(capText) });
}

/** The cap as a number of USD. Empty means no cap is set. Anything but a positive decimal amount is refused. */
export function parseCapUsd(text: string): number {
  const trimmed = text.trim();
  if (trimmed === '') {
    throw new Error('JUDGE_SPEND_CAP_USD is not set. Set it to the most the judge may spend in any 24 hours, in USD, for example 1.00.');
  }
  const value = Number(trimmed);
  if (!/^\d+(\.\d+)?$/.test(trimmed) || !(value > 0)) {
    throw new Error('JUDGE_SPEND_CAP_USD must be a positive amount in USD, for example 1.00.');
  }
  return value;
}

/** A reply's cost at list price. Thinking tokens are billed as output. */
export function callCostUsd(price: ModelPrice, usage: GeminiUsage): number {
  return (usage.promptTokens * price.input + (usage.answerTokens + usage.thoughtTokens) * price.output) / 1_000_000;
}

/**
 * The most one call can cost: its whole prompt at input price, plus the full output allowance. Each token covers at least
 * one byte, so the prompt's bytes count at least its own input tokens. A chat template can add a few more, which this leaves out.
 */
export function worstCaseCallUsd(price: ModelPrice, promptBytes: number): number {
  return (promptBytes * price.input + price.maxOutputTokens * price.output) / 1_000_000;
}

/**
 * What one call cost. A reply with usage costs what its usage says, since the provider billed it. A 4xx status means the
 * provider refused the call, 429 included, so it billed nothing. Any other call with no usage counts at its worst case.
 */
function callCost(price: ModelPrice, entry: Pick<CallEntry, 'promptBytes' | 'usage' | 'status'>): CallCost {
  if (entry.usage !== undefined) return { costUsd: callCostUsd(price, entry.usage), costSource: 'usage' };
  if (entry.status !== undefined && entry.status >= 400 && entry.status < 500) return { costUsd: 0, costSource: 'refused' };
  return { costUsd: worstCaseCallUsd(price, entry.promptBytes), costSource: 'worst-case' };
}

/** The line the judge logs for a call. It names the block, role, model, outcome, latency, tokens, and cost, never any text. */
export function callLine(modelId: string, entry: CallEntry, cost: CallCost): string {
  const tokens = entry.usage
    ? `tokens prompt ${entry.usage.promptTokens}, answer ${entry.usage.answerTokens}, thinking ${entry.usage.thoughtTokens}`
    : 'tokens not reported';
  return `judge call: block ${entry.blockId} ${entry.role}, model ${modelId}, ${entry.outcome}, ${entry.latencyMs} ms, ${tokens}, cost ${cost.costUsd.toFixed(6)} USD (${cost.costSource})`;
}
