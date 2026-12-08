// Judge steps for the live testnet run. They run in their own process, which holds only the judge keys (judgeA and
// judgeB). Run from app/:
//   npx tsx scripts/adjudicate-live.ts judge          judge every Delivered block that needs a ruling
//   npx tsx scripts/adjudicate-live.ts judge-one <id>    judge one block; it must get Accepted (open-window test)
//   npx tsx scripts/adjudicate-live.ts stale <id>     submit a decision with a wrong delivery hash (expect Denied StaleBinding)
//   npx tsx scripts/adjudicate-live.ts replay <id>    submit a decision that reuses the block's earlier decision id (expect Denied Replay)
// The judge's model is advisory: a fake that answers from a marker in the brief. It stands in until JUDGE_MODEL names a live model, which waits for the owner to confirm paid billing.
import { randomBytes } from 'node:crypto';
import type { Block, CallOutcome } from '../src/chain.ts';
import * as chain from '../src/chain.ts';
import { loadDeployRecord, POLICY_VERSION } from '../src/config.ts';
import { db } from '../src/db.ts';
import type { DecisionFields } from '../src/encoding.ts';
import { createJudgeSpend } from '../src/judge-spend.ts';
import { judgeOnce, type JudgeDeps } from '../src/judge.ts';
import type { Model } from '../src/model.ts';
import { briefText, deliveryFile } from '../src/uploads.ts';

const ANSWERS: Array<[marker: string, answer: string]> = [
  ['[judge: accept]', '{"satisfied": true, "verdict": "delivered", "confidence": "high"}'],
  ['[judge: reject]', '{"satisfied": false, "verdict": "not_delivered", "confidence": "high"}'],
  ['[judge: unclear]', '{"satisfied": false, "verdict": "unclear", "confidence": "low"}'],
];

const advisoryModel: Model = {
  id: 'advisory-fake-model',
  temperature: null, // a fake takes no temperature
  complete: async (prompt: string) => {
    const hit = ANSWERS.find(([marker]) => prompt.includes(marker));
    if (hit === undefined) throw new Error('the brief has no judge marker');
    return hit[1];
  },
};

/** The advisory fake costs nothing, so its calls never reach a cap. */
const FREE_PRICE = { input: 0, output: 0, maxOutputTokens: 0 };

function judgeDeps(): JudgeDeps {
  const record = loadDeployRecord();
  return {
    readState: chain.readState,
    chainTip: chain.chainTip,
    submitDecision: chain.submitDecision,
    outcomeOf: chain.outcomeOf,
    readEvents: chain.readEvents,
    briefText,
    deliveryFile,
    model: advisoryModel,
    spend: createJudgeSpend({ modelId: advisoryModel.id, price: FREE_PRICE, capUsd: 0 }),
    now: () => new Date(),
    judges: [
      { name: 'judgeA', address: record.judgeA },
      { name: 'judgeB', address: record.judgeB },
    ],
    log: (line) => console.log(line),
  };
}

function decisionFor(block: Block, decisionId: string, deliveryHash: string): DecisionFields {
  return {
    block: block.id,
    decisionId,
    deliveryHash,
    briefHash: block.briefHash,
    policyVersion: POLICY_VERSION,
    satisfied: true,
    verdict: 'Delivered',
    confidence: 'High',
    evidenceHash: randomBytes(32).toString('hex'),
    expiry: new Date(Date.now() + 30 * 60_000),
  };
}

function describe(outcome: CallOutcome): string {
  if (!outcome.ok) return `Denied ${outcome.reason}${outcome.block === null ? '' : ` on block ${outcome.block}`}`;
  return outcome.events.map((event) => event.name).join(', ');
}

async function settle(name: string, txHash: string): Promise<void> {
  console.log(`${name}: ${txHash} -> ${describe(await chain.outcomeOf(txHash))}`);
}

async function main(): Promise<void> {
  const [command, arg] = process.argv.slice(2);
  chain.useProcessRoles(['judgeA', 'judgeB']);
  if (command === 'judge') {
    const results = await judgeOnce(judgeDeps());
    console.log(`judge pass done: ${results.length} block(s) with a result`);
    return;
  }
  if (command === 'judge-one') {
    const only = Number(arg);
    if (!Number.isSafeInteger(only)) throw new Error('the block id must be a whole number');
    const results = await judgeOnce({
      ...judgeDeps(),
      readState: async () => {
        const state = await chain.readState();
        return { blocks: state.blocks.filter((block) => block.id === only), adjudicators: state.adjudicators };
      },
    });
    const result = results[0];
    if (results.length !== 1 || result?.outcome !== 'Accepted') {
      const why = result ? `${result.state}${result.reason ? `, ${result.reason}` : ''}` : 'not Delivered without a ruling';
      throw new Error(`block ${only} did not get an Accepted decision (${why})`);
    }
    console.log(`judge pass done for block ${only}: Accepted`);
    return;
  }
  const id = Number(arg);
  if (command !== 'stale' && command !== 'replay') throw new Error('usage: adjudicate-live.ts judge | judge-one <id> | stale <id> | replay <id>');
  if (!Number.isSafeInteger(id)) throw new Error('the block id must be a whole number');
  const block = await chain.readBlock(id);
  if (block.status !== 'Delivered' || block.deliveryHash === null) throw new Error(`block ${id} is ${block.status}, not Delivered`);
  if (command === 'stale') {
    const wrongHash = randomBytes(32).toString('hex');
    await settle('stale decision', await chain.submitDecision(decisionFor(block, randomBytes(32).toString('hex'), wrongHash), 'judgeA'));
    return;
  }
  const row = db()
    .prepare('SELECT decision_id FROM judgments WHERE block_id = ? ORDER BY updated_at DESC LIMIT 1')
    .get(id) as { decision_id: string | null } | undefined;
  if (!row?.decision_id) throw new Error(`block ${id} has no earlier decision id in the judgments table`);
  await settle('replayed decision', await chain.submitDecision(decisionFor(block, row.decision_id, block.deliveryHash), 'judgeA'));
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(`adjudicate failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  },
);
