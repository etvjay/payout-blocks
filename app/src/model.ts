import { readFileSync } from 'node:fs';
import { ANTHROPIC_KEY_FILE, JUDGE_MODEL } from './config.ts';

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
 * The judge models Gate 3 approved. gemini-4-hydrogen is pinned as a stable model ID, on the paid tier. Nothing is sent until
 * JUDGE_MODEL names it, and the owner confirms paid billing first.
 */
export const APPROVED_MODELS = ['gemini-4-hydrogen'] as const;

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
        throw new Error(`the Anthropic API answered ${response.status}${type ? ` (${type})` : ''}`);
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
        throw new Error(`the Gemini API answered ${response.status}${status ? ` (${status})` : ''}`);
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

/** The provider for a model ID: Gemini for gemini-* IDs, Claude for claude-* IDs. An unapproved ID is refused before any key is read. */
export function modelForId(
  id: string,
  env: Record<string, string | undefined> = process.env,
  options: { fetch?: typeof fetch; onUsage?: (usage: GeminiUsage) => void } = {},
): Model {
  refuseUnapproved(id, APPROVED_MODELS);
  if (id.startsWith('gemini-')) return geminiModel(id, { apiKey: geminiKey(env), fetch: options.fetch, onUsage: options.onUsage });
  if (id.startsWith('claude-')) return providerModel(id, { apiKey: anthropicKey(env), fetch: options.fetch });
  throw new Error(`no provider serves the judge model ${id}`);
}

/** The judge's model, named by JUDGE_MODEL. With none configured the judge does not start, and judgments stay advisory. */
export function modelFromConfig(): Model {
  if (JUDGE_MODEL === '') throw new Error('no judge model is configured, so judgments stay advisory');
  return modelForId(JUDGE_MODEL);
}
