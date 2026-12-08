// Run 4: five synthetic judgments through the Nebius judge model. The brief and the delivery are made up, the same content as the
// Gemini runs, and nothing is written to the chain. Without --send the script prints the plan and makes no call:
//   npx tsx scripts/nebius-synthetic.ts
// With --send it makes the calls one at a time. Each call is printed and saved to the log as soon as it completes, so a stop part
// way through still leaves a record. The key comes from NEBIUS_API_KEY or from the key file named by NEBIUS_KEY_FILE. The key is
// never printed:
//   NEBIUS_KEY_FILE=/home/ubuntu/payout-blocks/app/keys/nebius.key npx tsx scripts/nebius-synthetic.ts --send --log-dir=<dir>
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JUDGE_PROMPT_VERSION, JUDGE_TIMEOUT_MS, NEBIUS_KEY_FILE, POLICY_VERSION } from '../src/config.ts';
import { outcomeFor, parseJudgment } from '../src/judge.ts';
import { type GeminiUsage, modelForId, NEBIUS_BASE_URL, NEBIUS_MAX_OUTPUT_TOKENS, NEBIUS_MODEL_ID } from '../src/model.ts';
import {
  callLine,
  type CallRecord,
  NEBIUS_PRICE_USD_PER_MILLION,
  planAllowed,
  planWorstCaseUsd,
  RUN_CALLS,
  RUN_CAP_USD,
  RUN_STOP_MS,
  runSeries,
  syntheticEvidence,
  syntheticPrompt,
  worstCaseUsd,
} from '../src/nebius-run.ts';

const DEFAULT_LOG_DIR = fileURLToPath(new URL('../../.superpowers/sdd/2026-11-28-nebius-run-4/logs', import.meta.url));
const LOG_FLAG = '--log-dir=';

/** Accepts --send and --log-dir=<path>. Any other argument is refused, so a typo cannot start a run. */
function parseArgs(argv: string[]): { send: boolean; logDir: string } {
  let send = false;
  let logDir = DEFAULT_LOG_DIR;
  for (const arg of argv) {
    if (arg === '--send') send = true;
    else if (arg.startsWith(LOG_FLAG) && arg.length > LOG_FLAG.length) logDir = arg.slice(LOG_FLAG.length);
    else throw new Error(`unknown argument ${arg}; the script takes --send and --log-dir=<path> only`);
  }
  return { send, logDir };
}

/** Says where the key is and whether it is usable, without reading its contents. */
function keyStatus(): string {
  if ((process.env.NEBIUS_API_KEY ?? '').trim() !== '') return 'set in NEBIUS_API_KEY (value not shown)';
  if (!existsSync(NEBIUS_KEY_FILE)) return `missing: no file at ${NEBIUS_KEY_FILE}`;
  const mode = statSync(NEBIUS_KEY_FILE).mode & 0o777;
  const modeText = mode.toString(8);
  if ((mode & 0o077) !== 0) return `file ${NEBIUS_KEY_FILE}, mode ${modeText}: readable by other users, so a send is refused`;
  return `file ${NEBIUS_KEY_FILE}, mode ${modeText}`;
}

function printPlan(promptBytes: number, logDir: string): void {
  const { input, output } = NEBIUS_PRICE_USD_PER_MILLION;
  console.log(`model ${NEBIUS_MODEL_ID} at ${new URL(NEBIUS_BASE_URL).host}`);
  console.log(`prompt ${JUDGE_PROMPT_VERSION}: ${promptBytes} bytes; max_tokens ${NEBIUS_MAX_OUTPUT_TOKENS}; no temperature`);
  console.log(`price ${input} input and ${output} output USD per 1M tokens (list price, public catalog)`);
  console.log(
    `${RUN_CALLS} calls, one at a time; worst case ${worstCaseUsd(promptBytes).toFixed(6)} USD per call, ${planWorstCaseUsd(promptBytes).toFixed(6)} USD for the run`,
  );
  console.log(`cap ${RUN_CAP_USD} USD; timeout ${JUDGE_TIMEOUT_MS} ms; the series stops after a call of ${RUN_STOP_MS} ms or more`);
  console.log(`key: ${keyStatus()}`);
  console.log(`log directory: ${logDir}`);
}

async function main(): Promise<number> {
  const { send, logDir } = parseArgs(process.argv.slice(2));
  const prompt = syntheticPrompt();
  const promptBytes = Buffer.byteLength(prompt, 'utf8');
  printPlan(promptBytes, logDir);
  if (!planAllowed(promptBytes)) {
    console.error(
      `refused: the worst case for ${RUN_CALLS} calls is ${planWorstCaseUsd(promptBytes).toFixed(6)} USD, above the ${RUN_CAP_USD} USD cap. Nothing was sent.`,
    );
    return 1;
  }
  if (!send) {
    console.log('No call was made. Add --send to run.');
    return 0;
  }

  const usages: GeminiUsage[] = [];
  // Reads the key. A missing or unsafe key file stops here, before any call.
  const model = modelForId(NEBIUS_MODEL_ID, process.env, { onUsage: (usage) => usages.push(usage) });
  const startedAt = new Date();
  mkdirSync(logDir, { recursive: true });
  const logFile = join(logDir, `nebius-run-4-${startedAt.toISOString().replace(/[:.]/g, '-')}.json`);
  const evidence = syntheticEvidence(NEBIUS_MODEL_ID);
  const records: Array<CallRecord & { evidenceHash: string }> = [];
  // Rewrites the whole log after each call, so a stop part way through still leaves every finished call on disk.
  const save = (spentUsd: number, stopReason: string | null): void => {
    const log = {
      startedAt: startedAt.toISOString(),
      model: NEBIUS_MODEL_ID,
      endpointHost: new URL(NEBIUS_BASE_URL).host,
      promptVersion: JUDGE_PROMPT_VERSION,
      policyVersion: POLICY_VERSION,
      promptBytes,
      capUsd: RUN_CAP_USD,
      timeoutMs: JUDGE_TIMEOUT_MS,
      stopMs: RUN_STOP_MS,
      evidenceHash: evidence,
      // The same content with the Gemini model ID, for comparison with the Gemini ledger.
      evidenceHashWithGeminiId: syntheticEvidence('gemini-4-hydrogen'),
      calls: records,
      spentUsd,
      stopReason,
    };
    writeFileSync(logFile, `${JSON.stringify(log, null, 2)}\n`, { mode: 0o600 });
  };
  console.log(`sending ${RUN_CALLS} calls at ${startedAt.toISOString()}; log: ${logFile}`);
  const result = await runSeries({
    model,
    prompt,
    parse: (raw) => {
      const judgment = parseJudgment(raw);
      return { parsed: judgment !== null, outcome: String(outcomeFor(judgment)) };
    },
    takeUsage: () => usages.splice(0).at(-1),
    clock: () => Date.now(),
    onRecord: (call) => {
      records.push({ ...call, evidenceHash: evidence });
      console.log(callLine(call));
      save(records.reduce((sum, record) => sum + record.costUsd, 0), null);
    },
  });
  save(result.spentUsd, result.stopReason);
  console.log(`spent ${result.spentUsd.toFixed(6)} USD at list price, cap ${RUN_CAP_USD} USD`);
  console.log(`stop reason: ${result.stopReason ?? 'none; all calls ran'}`);
  console.log(`log written: ${logFile}`);
  return result.stopReason === null && result.records.length === RUN_CALLS ? 0 : 1;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error(`run 4 stopped: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
