// One synthetic judgment through the judge's own prompt, model routing, and parser. The brief and the delivery are made
// up, so no client content leaves the machine, and nothing is written to the chain. Run from app/ with JUDGE_MODEL set for
// that run only. The --plan flag prints the plan and sends nothing:
//   JUDGE_MODEL=gemini-4-hydrogen npx tsx scripts/judge-synthetic.ts --plan
//   JUDGE_MODEL=gemini-4-hydrogen npx tsx scripts/judge-synthetic.ts
import { createHash } from 'node:crypto';
import { JUDGE_MODEL, JUDGE_PROMPT_VERSION, JUDGE_TIMEOUT_MS, POLICY_VERSION } from '../src/config.ts';
import { buildPrompt, evidenceHash, outcomeFor, parseJudgment } from '../src/judge.ts';
import { type GeminiUsage, modelForId } from '../src/model.ts';

// Gemini 4 Hydrogen, paid tier, USD per 1M tokens (Google pricing page, read 23 Nov 2026). Thinking is billed as output.
const INPUT_USD_PER_MILLION = 1.5;
const OUTPUT_USD_PER_MILLION = 7.5;

const BRIEF = 'Write a three-line poem about the sea.';
const DELIVERY = ['The sea rolls in with silver light,', 'and gulls wheel over waves so bright,', 'then slip away into the night.'].join('\n');

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

async function main(): Promise<void> {
  if (JUDGE_MODEL === '') throw new Error('JUDGE_MODEL is empty. Set it for this run only, for example JUDGE_MODEL=gemini-4-hydrogen.');
  const usages: GeminiUsage[] = [];
  const model = modelForId(JUDGE_MODEL, process.env, { onUsage: (usage) => usages.push(usage) });
  const prompt = buildPrompt(BRIEF, DELIVERY);
  if (process.argv.includes('--plan')) {
    console.log(`plan only: model ${model.id}, prompt ${JUDGE_PROMPT_VERSION}, ${prompt.length} characters, timeout ${JUDGE_TIMEOUT_MS} ms, nothing sent`);
    return;
  }
  const started = Date.now();
  const raw = await model.complete(prompt, JUDGE_TIMEOUT_MS);
  const elapsedMs = Date.now() - started;
  const parsed = parseJudgment(raw);
  const usage = usages.at(-1);
  console.log(`model ${model.id}, temperature ${model.temperature ?? 'none'}, prompt ${JUDGE_PROMPT_VERSION}, ${elapsedMs} ms`);
  if (usage) {
    const cost = (usage.promptTokens * INPUT_USD_PER_MILLION + (usage.answerTokens + usage.thoughtTokens) * OUTPUT_USD_PER_MILLION) / 1_000_000;
    console.log(`tokens: prompt ${usage.promptTokens}, answer ${usage.answerTokens}, thinking ${usage.thoughtTokens}; list-price cost ${cost.toFixed(6)} USD`);
  } else {
    console.log('tokens: no usage in the reply');
  }
  console.log(`raw answer: ${raw}`);
  console.log(`parsed: ${parsed ? JSON.stringify(parsed) : 'null (not a judgment)'}`);
  console.log(`outcome the judge would record: ${outcomeFor(parsed)}`);
  const evidence = evidenceHash({
    brief: BRIEF,
    briefHash: sha256(BRIEF),
    delivery: DELIVERY,
    deliveryHash: sha256(DELIVERY),
    modelId: model.id,
    policyVersion: POLICY_VERSION,
    promptVersion: JUDGE_PROMPT_VERSION,
  });
  console.log(`evidence hash: ${evidence}`);
  console.log('no chain call was made');
}

main().catch((error: unknown) => {
  console.error(`synthetic judgment failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
