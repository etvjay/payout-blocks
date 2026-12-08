import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type ApiError, anthropicKey, geminiKey, geminiModel, modelForId, providerModel } from '../src/model.ts';

const KEY = 'sk-ant-test-only-key';
const GEMINI_KEY = 'gemini-test-only-key';
const PROMPT = 'Check this delivery against its brief.';
const GOOD = '{"satisfied":true,"verdict":"delivered","confidence":"high"}';
const ANTHROPIC_MODEL = 'claude-haiku-5-5';
const GEMINI_MODEL = 'gemini-4-hydrogen';
const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent';

type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

/** A fetch that records each request and answers with the given status and JSON body. */
function server(status: number, body: unknown) {
  const sent: Sent[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({
      url: String(url),
      headers: init?.headers as Record<string, string>,
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { sent, fetchImpl };
}

/** The Anthropic provider with its model approved for one test. The app approves Gemini only. */
const anthropic = (fetchImpl: typeof fetch) =>
  providerModel(ANTHROPIC_MODEL, { apiKey: KEY, fetch: fetchImpl, approved: [ANTHROPIC_MODEL] });

test('the_request_names_the_approved_model_and_sends_no_temperature', async () => {
  const { sent, fetchImpl } = server(200, { content: [{ type: 'text', text: GOOD }] });
  const model = anthropic(fetchImpl);
  assert.equal(model.id, ANTHROPIC_MODEL);
  assert.equal(model.temperature, null);
  await model.complete(PROMPT, 5_000);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(sent[0].headers['x-api-key'], KEY);
  assert.equal(sent[0].headers['anthropic-version'], '2023-06-01');
  assert.equal(sent[0].body.model, ANTHROPIC_MODEL);
  assert.deepEqual(sent[0].body.messages, [{ role: 'user', content: PROMPT }]);
  assert.deepEqual(sent[0].body.thinking, { type: 'disabled' });
  assert.equal('temperature' in sent[0].body, false);
});

test('the_answer_is_the_text_of_the_reply', async () => {
  const { fetchImpl } = server(200, {
    content: [
      { type: 'text', text: '{"satisfied":true,' },
      { type: 'text', text: '"verdict":"delivered","confidence":"high"}' },
    ],
  });
  assert.equal(await anthropic(fetchImpl).complete(PROMPT, 5_000), GOOD);
});

test('a_refused_call_names_the_status_and_error_type_only', async () => {
  const { fetchImpl } = server(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
  await assert.rejects(anthropic(fetchImpl).complete(PROMPT, 5_000), (error: Error) => {
    assert.match(error.message, /401/);
    assert.equal((error as ApiError).status, 401);
    assert.match(error.message, /authentication_error/);
    assert.doesNotMatch(error.message, /sk-ant/);
    assert.doesNotMatch(error.message, /Check this delivery/);
    return true;
  });
});

test('an_empty_reply_is_an_error', async () => {
  const { fetchImpl } = server(200, { content: [{ type: 'thinking', thinking: 'no answer' }] });
  await assert.rejects(anthropic(fetchImpl).complete(PROMPT, 5_000), /no text/);
});

test('a_call_past_its_timeout_rejects', async () => {
  const fetchImpl = ((_url: string | URL | Request, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener('abort', () => reject(signal.reason));
    })) as typeof fetch;
  await assert.rejects(anthropic(fetchImpl).complete(PROMPT, 20));
});

test('a_model_that_is_not_approved_is_refused', () => {
  assert.throws(() => providerModel('claude-sonnet-5-5', { apiKey: KEY }), /not approved/);
  assert.throws(() => providerModel(ANTHROPIC_MODEL, { apiKey: KEY }), /not approved/);
});

test('the_anthropic_key_comes_from_the_environment_or_the_key_file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pb-key-'));
  try {
    const file = join(dir, 'anthropic.key');
    writeFileSync(file, `${KEY}\n`);
    assert.equal(anthropicKey({ ANTHROPIC_API_KEY: ' from-env ' }, file), 'from-env');
    assert.equal(anthropicKey({}, file), KEY);
    assert.throws(() => anthropicKey({}, join(dir, 'missing.key')), /ANTHROPIC_API_KEY/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the_gemini_request_names_the_pinned_model_and_asks_for_json', async () => {
  const { sent, fetchImpl } = server(200, { candidates: [{ content: { parts: [{ text: GOOD }] }, finishReason: 'STOP' }] });
  const model = geminiModel(GEMINI_MODEL, { apiKey: GEMINI_KEY, fetch: fetchImpl });
  assert.equal(model.id, GEMINI_MODEL);
  assert.equal(model.temperature, null);
  await model.complete(PROMPT, 5_000);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, GEMINI_URL);
  assert.equal(sent[0].headers['x-goog-api-key'], GEMINI_KEY);
  assert.equal(sent[0].url.includes(GEMINI_KEY), false);
  assert.deepEqual(sent[0].body.contents, [{ role: 'user', parts: [{ text: PROMPT }] }]);
  const config = sent[0].body.generationConfig as Record<string, unknown>;
  assert.equal(config.responseMimeType, 'application/json');
  assert.equal('temperature' in config, false);
});

test('the_gemini_answer_is_the_text_of_the_parts_without_thoughts', async () => {
  const { fetchImpl } = server(200, {
    candidates: [
      {
        content: {
          parts: [
            { text: 'thinking aloud', thought: true },
            { text: '{"satisfied":true,' },
            { text: '"verdict":"delivered","confidence":"high"}' },
          ],
        },
        finishReason: 'STOP',
      },
    ],
  });
  assert.equal(await geminiModel(GEMINI_MODEL, { apiKey: GEMINI_KEY, fetch: fetchImpl }).complete(PROMPT, 5_000), GOOD);
});

test('a_refused_gemini_call_names_the_status_and_error_status_only', async () => {
  const { fetchImpl } = server(400, {
    error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.' },
  });
  await assert.rejects(geminiModel(GEMINI_MODEL, { apiKey: GEMINI_KEY, fetch: fetchImpl }).complete(PROMPT, 5_000), (error: Error) => {
    assert.match(error.message, /400/);
    assert.equal((error as ApiError).status, 400);
    assert.match(error.message, /INVALID_ARGUMENT/);
    assert.doesNotMatch(error.message, /gemini-test-only/);
    assert.doesNotMatch(error.message, /Check this delivery/);
    return true;
  });
});

test('a_gemini_answer_cut_short_is_an_error', async () => {
  const { fetchImpl } = server(200, { candidates: [{ content: { parts: [{ text: '{"satisfied":tr' }] }, finishReason: 'MAX_TOKENS' }] });
  await assert.rejects(geminiModel(GEMINI_MODEL, { apiKey: GEMINI_KEY, fetch: fetchImpl }).complete(PROMPT, 5_000), /MAX_TOKENS/);
});

test('a_gemini_reply_with_no_candidate_names_the_block_reason', async () => {
  const { fetchImpl } = server(200, { promptFeedback: { blockReason: 'SAFETY' } });
  await assert.rejects(geminiModel(GEMINI_MODEL, { apiKey: GEMINI_KEY, fetch: fetchImpl }).complete(PROMPT, 5_000), /no candidate \(blocked: SAFETY\)/);
});

test('a_gemini_reply_with_only_thoughts_is_an_error', async () => {
  const { fetchImpl } = server(200, { candidates: [{ content: { parts: [{ text: 'hidden', thought: true }] }, finishReason: 'STOP' }] });
  await assert.rejects(geminiModel(GEMINI_MODEL, { apiKey: GEMINI_KEY, fetch: fetchImpl }).complete(PROMPT, 5_000), /no text/);
});

test('a_gemini_model_that_is_not_approved_is_refused', () => {
  assert.throws(() => geminiModel('gemini-3.6-flash', { apiKey: GEMINI_KEY }), /not approved/);
});

test('the_gemini_key_comes_from_the_environment_only', () => {
  assert.equal(geminiKey({ GEMINI_API_KEY: ' from-env ' }), 'from-env');
  assert.throws(() => geminiKey({}), /GEMINI_API_KEY/);
});

test('the_model_id_picks_the_provider_and_the_approval_still_applies', async () => {
  const { sent, fetchImpl } = server(200, { candidates: [{ content: { parts: [{ text: GOOD }] }, finishReason: 'STOP' }] });
  const model = modelForId(GEMINI_MODEL, { GEMINI_API_KEY: GEMINI_KEY }, { fetch: fetchImpl });
  assert.equal(model.id, GEMINI_MODEL);
  await model.complete(PROMPT, 5_000);
  assert.equal(sent[0].url, GEMINI_URL);
  assert.throws(() => modelForId(ANTHROPIC_MODEL, { ANTHROPIC_API_KEY: KEY }), /not approved/);
});

test('the_usage_of_each_reply_goes_to_the_caller', async () => {
  const { fetchImpl } = server(200, {
    candidates: [{ content: { parts: [{ text: GOOD }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 40, thoughtsTokenCount: 800, totalTokenCount: 960 },
  });
  const usage: unknown[] = [];
  await geminiModel(GEMINI_MODEL, { apiKey: GEMINI_KEY, fetch: fetchImpl, onUsage: (u) => usage.push(u) }).complete(PROMPT, 5_000);
  assert.deepEqual(usage, [{ promptTokens: 120, answerTokens: 40, thoughtTokens: 800 }]);
});

test('the_model_id_passes_the_usage_callback_through', async () => {
  const { fetchImpl } = server(200, {
    candidates: [{ content: { parts: [{ text: GOOD }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 40, thoughtsTokenCount: 800, totalTokenCount: 960 },
  });
  const usage: unknown[] = [];
  await modelForId(GEMINI_MODEL, { GEMINI_API_KEY: GEMINI_KEY }, { fetch: fetchImpl, onUsage: (u) => usage.push(u) }).complete(PROMPT, 5_000);
  assert.equal(usage.length, 1);
});
