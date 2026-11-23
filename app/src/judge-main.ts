import * as chain from './chain.ts';
import { loadDeployRecord } from './config.ts';
import { judgeOnce, type JudgeDeps } from './judge.ts';
import { modelFromConfig } from './model.ts';
import { briefText, deliveryFile } from './uploads.ts';

// The judge process. It records one decision per ruling on chain, and it is the only process that loads the judge keys
// (judgeA and judgeB). The owner and payee server does not import this file. Run it with `npm run judge`. With no model
// configured it does nothing, and judgments stay advisory.

const EVERY_MS = 30_000;

function main(): void {
  let model: ReturnType<typeof modelFromConfig>;
  try {
    model = modelFromConfig();
  } catch (error) {
    console.log(`judge: not started. ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  chain.useProcessRoles(['judgeA', 'judgeB']);
  const record = loadDeployRecord();
  const deps: JudgeDeps = {
    readState: chain.readState,
    chainTip: chain.chainTip,
    submitDecision: chain.submitDecision,
    outcomeOf: chain.outcomeOf,
    readEvents: chain.readEvents,
    briefText,
    deliveryFile,
    model,
    now: () => new Date(),
    judges: [
      { name: 'judgeA', address: record.judgeA },
      { name: 'judgeB', address: record.judgeB },
    ],
    log: (line) => console.log(line),
  };
  let busy = false;
  const tick = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      await judgeOnce(deps);
    } catch (error) {
      console.error(`judge: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      busy = false;
    }
  };
  console.log(`judge: running with model ${model.id}, every ${EVERY_MS / 1000} seconds`);
  void tick();
  setInterval(() => void tick(), EVERY_MS);
}

main();
