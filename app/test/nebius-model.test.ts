import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type ApiError, modelForId, NEBIUS_MAX_OUTPUT_TOKENS, NEBIUS_MODEL_ID, nebiusKey, nebiusModel } from '../src/model.ts';

const NEBIUS_KEY = 'nb-test-only-key';
const PROMPT = 'Check this delivery against its brief.';
const GOOD = '{"satisfied":true,"verdict":"delivered","confidence":"high"}';
const NEBIUS_URL = 'https://api.tokenfactory.eu-south1.nebius.com/v1/chat/completions';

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

/** A Nebius chat completions reply with one choice. */
const reply = (content: unknown, finishReason = 'stop', usage?: unknown) => ({
  choices: [{ message: { role: 'assistant', content }, finish_reason: finishReason }],
  ...(usage === undefined ? {} : { usage }),
});

test('the_nebius_key_comes_from_the_environment_or_a_private_key_file', () => {
  assert.equal(nebiusKey({ NEBIUS_API_KEY: ' nb-env-key ' }, '/nonexistent/nebius.key'), 'nb-env-key');
  const dir = mkdtempSync(join(tmpdir(), 'nebius-key-'));
  try {
    const keyFile = join(dir, 'nebius.key');
    const missing = join(dir, 'missing.key');
    writeFileSync(keyFile, `${NEBIUS_KEY}\n`, { mode: 0o600 });
    assert.equal(nebiusKey({}, keyFile), NEBIUS_KEY);
    chmodSync(keyFile, 0o644);
    assert.throws(() => nebiusKey({}, keyFile), (error: Error) => {
      assert.match(error.message, /readable by other users/);
      assert.ok(error.message.includes(keyFile));
      assert.equal(error.message.includes(NEBIUS_KEY), false);
      return true;
    });
    assert.throws(() => nebiusKey({}, missing), (error: Error) => {
      assert.match(error.message, /NEBIUS_API_KEY/);
      assert.ok(error.message.includes(missing));
      return true;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the_nebius_request_names_the_model_and_sends_no_temperature', async () => {
  const { sent, fetchImpl } = server(200, reply(GOOD));
  const model = nebiusModel(NEBIUS_MODEL_ID, { apiKey: NEBIUS_KEY, fetch: fetchImpl });
  assert.equal(model.id, NEBIUS_MODEL_ID);
  assert.equal(model.temperature, null);
  await model.complete(PROMPT, 5_000);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, NEBIUS_URL);
  assert.equal(sent[0].headers.authorization, `Bearer ${NEBIUS_KEY}`);
  assert.equal(sent[0].body.model, NEBIUS_MODEL_ID);
  assert.deepEqual(sent[0].body.messages, [{ role: 'user', content: PROMPT }]);
  assert.equal(sent[0].body.max_tokens, 16_384);
  assert.equal(NEBIUS_MAX_OUTPUT_TOKENS, 16_384);
  assert.equal('temperature' in sent[0].body, false);
});

test('the_nebius_answer_is_the_message_content_and_its_usage_goes_to_the_caller', async () => {
  const { fetchImpl } = server(
    200,
    reply(GOOD, 'stop', { prompt_tokens: 100, completion_tokens: 30, completion_tokens_details: { reasoning_tokens: 10 } }),
  );
  const usages: unknown[] = [];
  const model = nebiusModel(NEBIUS_MODEL_ID, { apiKey: NEBIUS_KEY, fetch: fetchImpl, onUsage: (usage) => usages.push(usage) });
  assert.equal(await model.complete(PROMPT, 5_000), GOOD);
  assert.deepEqual(usages, [{ promptTokens: 100, answerTokens: 20, thoughtTokens: 10 }]);
});

test('a_refused_nebius_call_names_the_status_and_error_type_only', async () => {
  const { fetchImpl } = server(429, { error: { type: 'rate_limit_error', message: `quota for ${NEBIUS_KEY} used up` } });
  const model = nebiusModel(NEBIUS_MODEL_ID, { apiKey: NEBIUS_KEY, fetch: fetchImpl });
  await assert.rejects(model.complete(PROMPT, 5_000), (error: Error) => {
    assert.match(error.message, /429/);
    assert.equal((error as ApiError).status, 429);
    assert.match(error.message, /rate_limit_error/);
    assert.equal(error.message.includes(NEBIUS_KEY), false);
    assert.equal(error.message.includes('quota'), false);
    return true;
  });
});

test('an_empty_nebius_reply_is_an_error', async () => {
  const { fetchImpl } = server(200, reply(''));
  await assert.rejects(nebiusModel(NEBIUS_MODEL_ID, { apiKey: NEBIUS_KEY, fetch: fetchImpl }).complete(PROMPT, 5_000), /no text/);
});

test('a_nebius_answer_cut_at_the_token_limit_is_an_error', async () => {
  const { fetchImpl } = server(200, reply('{"satisfied":tr', 'length'));
  await assert.rejects(
    nebiusModel(NEBIUS_MODEL_ID, { apiKey: NEBIUS_KEY, fetch: fetchImpl }).complete(PROMPT, 5_000),
    /stopped the answer early \(length\)/,
  );
});

test('a_provider_error_type_or_finish_reason_that_is_free_text_is_not_echoed', async () => {
  const refused = server(500, { error: { type: `the prompt said: ${PROMPT}` } });
  const refusedModel = nebiusModel(NEBIUS_MODEL_ID, { apiKey: NEBIUS_KEY, fetch: refused.fetchImpl });
  await assert.rejects(refusedModel.complete(PROMPT, 5_000), (error: Error) => {
    assert.equal(error.message, 'the Nebius API answered 500');
    return true;
  });
  const cut = server(200, reply(GOOD, 'stopped by the operator at the limit'));
  const cutModel = nebiusModel(NEBIUS_MODEL_ID, { apiKey: NEBIUS_KEY, fetch: cut.fetchImpl });
  await assert.rejects(cutModel.complete(PROMPT, 5_000), (error: Error) => {
    assert.equal(error.message, 'the Nebius API stopped the answer early (no reason given)');
    return true;
  });
});

test('a_nebius_model_outside_the_approved_list_is_refused', () => {
  const { fetchImpl } = server(200, reply(GOOD));
  assert.throws(() => nebiusModel('deepseek-ai/DeepSeek-V4.1-Flash', { apiKey: NEBIUS_KEY, fetch: fetchImpl }), /not approved/);
});

test('the_nebius_model_id_routes_to_nebius_with_the_key_from_the_environment', async () => {
  const { sent, fetchImpl } = server(200, reply(GOOD));
  const model = modelForId(NEBIUS_MODEL_ID, { NEBIUS_API_KEY: NEBIUS_KEY }, { fetch: fetchImpl });
  assert.equal(model.id, NEBIUS_MODEL_ID);
  assert.equal(await model.complete(PROMPT, 5_000), GOOD);
  assert.equal(sent[0].url, NEBIUS_URL);
});

test('another_deepseek_id_is_refused_before_any_key_is_read', () => {
  assert.throws(() => modelForId('deepseek-ai/DeepSeek-V4.1-Flash', {}), /not approved/);
});

test('a_nebius_reply_without_both_token_counts_is_not_reported_as_usage', async () => {
  const { fetchImpl } = server(200, reply(GOOD, 'stop', { prompt_tokens: 100 }));
  const usages: unknown[] = [];
  const model = nebiusModel(NEBIUS_MODEL_ID, { apiKey: NEBIUS_KEY, fetch: fetchImpl, onUsage: (usage) => usages.push(usage) });
  assert.equal(await model.complete(PROMPT, 5_000), GOOD);
  assert.deepEqual(usages, []);
});

test('a_nebius_call_that_passes_its_timeout_is_aborted', async () => {
  const fetchImpl = ((_url: string | URL | Request, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('the request was aborted')));
    })) as typeof fetch;
  const model = nebiusModel(NEBIUS_MODEL_ID, { apiKey: NEBIUS_KEY, fetch: fetchImpl });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('no abort within 2 s')), 2_000);
  });
  try {
    await assert.rejects(Promise.race([model.complete(PROMPT, 20), deadline]), /aborted/);
  } finally {
    clearTimeout(timer);
  }
});
