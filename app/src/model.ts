import { existsSync, readFileSync, statSync } from 'node:fs';
import { ANTHROPIC_KEY_FILE, JUDGE_MODEL, NEBIUS_KEY_FILE } from './config.ts';

// The model the judge asks. Its answer must be the expected JSON, or the judge records Undetermined.
export type Model = {
  /** The pinned model ID. Each judgment records it. */
  id: string;
  /** The temperature sent with each call, or null when the model takes none. Each judgment records it. */
  temperature: number | null;
  /** Answers the prompt. Rejects when the model fails or does not answer within timeoutMs. */
  complete: (prompt: string, timeoutMs: number) => Promise<string>;
};

/**
 * An HTTP error status from a model API. The status tells the judge whether the provider refused the call, which bills nothing,
 * or failed it in a way that may have been billed.
 */
export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** The Nebius model for the judge (owner decision, approach B, 28 Nov 2026). Nothing is sent until JUDGE_MODEL names it. */
export const NEBIUS_MODEL_ID = 'deepseek-ai/DeepSeek-V4.1-Flash-1017-fast';

/**
 * The judge models Gate 3 approved. gemini-4-hydrogen is pinned as a stable model ID, on the paid tier. Nothing is sent until
 * JUDGE_MODEL names it, and the owner confirms paid billing first. NEBIUS_MODEL_ID joined the list on 28 Nov 2026.
 */
export const APPROVED_MODELS = ['gemini-4-hydrogen', NEBIUS_MODEL_ID] as const;

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
/** Room for the answer, which is one short JSON object. */
const MAX_REPLY_TOKENS = 1024;
const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
/**
 * Gemini's output limit covers its thinking as well as the answer, and a small limit cuts the answer short. This ceiling
 * leaves room for the thinking. An answer cut short is an error, so no judgment is built from a partial reply.
 */
const GEMINI_MAX_OUTPUT_TOKENS = 16_384;
export const NEBIUS_BASE_URL = 'https://api.tokenfactory.eu-south1.nebius.com/v1';
/** Nebius counts the thinking in the output limit as well, so this ceiling leaves room for it, as with Gemini. */
export const NEBIUS_MAX_OUTPUT_TOKENS = 16_384;

/** A model's list price in USD per 1M tokens, and the output ceiling it is sent with. Thinking is billed as output. */
export type ModelPrice = { input: number; output: number; maxOutputTokens: number };
/**
 * The prices the judge's spend cap counts with. gemini-4-hydrogen uses the rates in judge-synthetic.ts. Nebius uses the rates
 * run 4 used (design, 28 Nov 2026). A model with no price does not start.
 */
const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  'gemini-4-hydrogen': { input: 1.5, output: 7.5, maxOutputTokens: GEMINI_MAX_OUTPUT_TOKENS },
  [NEBIUS_MODEL_ID]: { input: 0.6, output: 2.4, maxOutputTokens: NEBIUS_MAX_OUTPUT_TOKENS },
};

/** The list price for a model ID, or undefined when no price is set for it. */
export function priceFor(id: string): ModelPrice | undefined {
  return Object.hasOwn(MODEL_PRICES, id) ? MODEL_PRICES[id] : undefined;
}

/** A model that gives its answers in order, for tests. An Error answer is thrown instead. */
export function fakeModel(answers: Array<string | Error>, temperature: number | null = null): Model & { calls: string[] } {
  const calls: string[] = [];
  return {
    id: 'fake-model',
    temperature,
    calls,
    complete: async (prompt: string) => {
      calls.push(prompt);
      const next = answers.shift();
      if (next === undefined) throw new Error('the fake model has no answer left');
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

/** Refuses a model that is not on the approved list. Nothing is sent for it. */
function refuseUnapproved(id: string, approved: readonly string[]): void {
  if (!approved.includes(id)) throw new Error(`the judge model ${id} is not approved (Gate 3 approves ${approved.join(', ')})`);
}

/**
 * Claude through Anthropic's Messages API. claude-haiku-5-5 takes no temperature (its docs say to omit it), so none is
 * sent and the model's own sampling applies. Extended thinking is off, so the reply is the JSON object alone. The approved
 * list defaults to APPROVED_MODELS; the tests pass their own to reach this path.
 */
export function providerModel(id: string, options: { apiKey: string; fetch?: typeof fetch; approved?: readonly string[] }): Model {
  refuseUnapproved(id, options.approved ?? APPROVED_MODELS);
  const send = options.fetch ?? fetch;
  return {
    id,
    temperature: null,
    complete: async (prompt: string, timeoutMs: number) => {
      const response = await send(ANTHROPIC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': options.apiKey, 'anthropic-version': ANTHROPIC_VERSION },
        body: JSON.stringify({
          model: id,
          max_tokens: MAX_REPLY_TOKENS,
          thinking: { type: 'disabled' },
          messages: [{ role: 'user', content: prompt }],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      // Only the status and the error type reach the error, never the key or the prompt.
      const reply = (await response.json().catch(() => null)) as AnthropicReply | null;
      if (!response.ok) {
        const type = reply?.error?.type;
        throw new ApiError(`the Anthropic API answered ${response.status}${type ? ` (${type})` : ''}`, response.status);
      }
      const text = (reply?.content ?? [])
        .map((block) => (block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
        .join('');
      if (text === '') throw new Error('the Anthropic API answered with no text');
      return text;
    },
  };
}

type AnthropicReply = { content?: Array<{ type: string; text?: string }>; error?: { type?: string } };

/**
 * Gemini through the generateContent method of the Gemini API. The answer is asked as JSON, and no temperature is sent
 * (Gemini 3.6 and later ignore it). The key goes in a header, never in the URL.
 */
export function geminiModel(id: string, options: { apiKey: string; fetch?: typeof fetch; onUsage?: (usage: GeminiUsage) => void }): Model {
  refuseUnapproved(id, APPROVED_MODELS);
  const send = options.fetch ?? fetch;
  const url = `${GEMINI_BASE_URL}/${id}:generateContent`;
  return {
    id,
    temperature: null,
    complete: async (prompt: string, timeoutMs: number) => {
      const response = await send(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': options.apiKey },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json', maxOutputTokens: GEMINI_MAX_OUTPUT_TOKENS },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      // Only the status and the error status reach the error, never the key or the prompt.
      const reply = (await response.json().catch(() => null)) as GeminiReply | null;
      if (reply?.usageMetadata !== undefined) {
        const usage = reply.usageMetadata;
        options.onUsage?.({
          promptTokens: usage.promptTokenCount ?? 0,
          answerTokens: usage.candidatesTokenCount ?? 0,
          thoughtTokens: usage.thoughtsTokenCount ?? 0,
        });
      }
      if (!response.ok) {
        const status = reply?.error?.status;
        throw new ApiError(`the Gemini API answered ${response.status}${status ? ` (${status})` : ''}`, response.status);
      }
      const candidate = reply?.candidates?.[0];
      if (candidate === undefined) {
        const blocked = reply?.promptFeedback?.blockReason;
        throw new Error(`the Gemini API gave no candidate${blocked ? ` (blocked: ${blocked})` : ''}`);
      }
      if (candidate.finishReason !== undefined && candidate.finishReason !== 'STOP') {
        throw new Error(`the Gemini API stopped the answer early (${candidate.finishReason})`);
      }
      // Thought parts are the model's reasoning, not its answer, so they are left out.
      const text = (candidate.content?.parts ?? [])
        .map((part) => (part.thought !== true && typeof part.text === 'string' ? part.text : ''))
        .join('');
      if (text === '') throw new Error('the Gemini API answered with no text');
      return text;
    },
  };
}

/**
 * DeepSeek on Nebius through its OpenAI-compatible chat completions API. The key goes in the Authorization header, never in the
 * URL. No temperature is sent. The answer is the message content, and a reply that did not stop on its own is an error, so no
 * judgment is built from a partial answer.
 */
export function nebiusModel(id: string, options: { apiKey: string; fetch?: typeof fetch; onUsage?: (usage: GeminiUsage) => void }): Model {
  refuseUnapproved(id, APPROVED_MODELS);
  const send = options.fetch ?? fetch;
  const url = `${NEBIUS_BASE_URL}/chat/completions`;
  return {
    id,
    temperature: null,
    complete: async (prompt: string, timeoutMs: number) => {
      const response = await send(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${options.apiKey}` },
        body: JSON.stringify({ model: id, messages: [{ role: 'user', content: prompt }], max_tokens: NEBIUS_MAX_OUTPUT_TOKENS }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      // Only the status and a plain error type reach the error, never the key, the prompt, or free text from the provider.
      const reply = (await response.json().catch(() => null)) as NebiusReply | null;
      // A reply that does not carry both token counts is not reported as usage, so the caller counts it at its worst case.
      const usage = reply?.usage;
      if (typeof usage?.prompt_tokens === 'number' && typeof usage?.completion_tokens === 'number') {
        const thoughtTokens = usage.completion_tokens_details?.reasoning_tokens ?? 0;
        options.onUsage?.({
          promptTokens: usage.prompt_tokens,
          answerTokens: Math.max(0, usage.completion_tokens - thoughtTokens),
          thoughtTokens,
        });
      }
      if (!response.ok) {
        const type = plainToken(reply?.error?.type) ?? plainToken(reply?.error?.code);
        throw new ApiError(`the Nebius API answered ${response.status}${type === undefined ? '' : ` (${type})`}`, response.status);
      }
      const choice = reply?.choices?.[0];
      if (choice === undefined) throw new Error('the Nebius API gave no choice');
      if (choice.finish_reason !== 'stop') {
        throw new Error(`the Nebius API stopped the answer early (${plainToken(choice.finish_reason) ?? 'no reason given'})`);
      }
      const text = choice.message?.content;
      if (typeof text !== 'string' || text.trim() === '') throw new Error('the Nebius API answered with no text');
      return text;
    },
  };
}

type NebiusReply = {
  choices?: Array<{ message?: { content?: string | null }; finish_reason?: string | null }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } };
  error?: { type?: string; code?: string | number };
};

/** A provider's error type, code, or finish reason is echoed only when it is one plain token, so free text never reaches a log. */
function plainToken(value: unknown): string | undefined {
  const text = typeof value === 'number' ? String(value) : value;
  return typeof text === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(text) ? text : undefined;
}

/** What one Gemini reply cost, in tokens. Thinking tokens are billed as output. */
export type GeminiUsage = { promptTokens: number; answerTokens: number; thoughtTokens: number };

type GeminiReply = {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> }; finishReason?: string }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  error?: { status?: string };
};

/** The Anthropic key: ANTHROPIC_API_KEY from the environment, else the git-ignored key file. It is never printed. */
export function anthropicKey(env: Record<string, string | undefined> = process.env, keyFile: string = ANTHROPIC_KEY_FILE): string {
  const fromEnv = env.ANTHROPIC_API_KEY?.trim() ?? '';
  if (fromEnv !== '') return fromEnv;
  let fromFile = '';
  try {
    fromFile = readFileSync(keyFile, 'utf8').trim();
  } catch {
    // No key file. The error below names where the key goes.
  }
  if (fromFile !== '') return fromFile;
  throw new Error(`no Anthropic key: set ANTHROPIC_API_KEY or write the key to ${keyFile}`);
}

/** The Gemini key: GEMINI_API_KEY from the environment. It is never printed. */
export function geminiKey(env: Record<string, string | undefined> = process.env): string {
  const key = env.GEMINI_API_KEY?.trim() ?? '';
  if (key === '') throw new Error('no Gemini key: set GEMINI_API_KEY');
  return key;
}

/**
 * The Nebius key: NEBIUS_API_KEY from the environment, else the key file. A key file that other users can read is refused.
 * The key is never printed.
 */
export function nebiusKey(env: Record<string, string | undefined> = process.env, keyFile: string = NEBIUS_KEY_FILE): string {
  const fromEnv = env.NEBIUS_API_KEY?.trim() ?? '';
  if (fromEnv !== '') return fromEnv;
  if (existsSync(keyFile)) {
    if ((statSync(keyFile).mode & 0o077) !== 0) {
      throw new Error(`the Nebius key file ${keyFile} is readable by other users; set its mode to 600`);
    }
    const fromFile = readFileSync(keyFile, 'utf8').trim();
    if (fromFile !== '') return fromFile;
  }
  throw new Error(`no Nebius key: set NEBIUS_API_KEY or write the key to ${keyFile}`);
}

/**
 * The provider for a model ID: Gemini for gemini-* IDs, Claude for claude-* IDs, and Nebius for NEBIUS_MODEL_ID. An unapproved
 * ID is refused before any key is read.
 */
export function modelForId(
  id: string,
  env: Record<string, string | undefined> = process.env,
  options: { fetch?: typeof fetch; onUsage?: (usage: GeminiUsage) => void } = {},
): Model {
  refuseUnapproved(id, APPROVED_MODELS);
  if (id.startsWith('gemini-')) return geminiModel(id, { apiKey: geminiKey(env), fetch: options.fetch, onUsage: options.onUsage });
  if (id.startsWith('claude-')) return providerModel(id, { apiKey: anthropicKey(env), fetch: options.fetch });
  if (id === NEBIUS_MODEL_ID) return nebiusModel(id, { apiKey: nebiusKey(env), fetch: options.fetch, onUsage: options.onUsage });
  throw new Error(`no provider serves the judge model ${id}`);
}

/** The judge's model, named by JUDGE_MODEL. With none configured the judge does not start, and judgments stay advisory. */
export function modelFromConfig(options: { onUsage?: (usage: GeminiUsage) => void } = {}): Model {
  if (JUDGE_MODEL === '') throw new Error('no judge model is configured, so judgments stay advisory');
  return modelForId(JUDGE_MODEL, process.env, options);
}
