// Registers judge B on the v3 testnet contract as the owner. An appeal goes to judge B, so the appeal runs need it
// registered. Testnet only. Plan only by default: it reads the deploy record and the chain and sends nothing. Run from app/:
//   npx tsx scripts/register-judge.ts           plan only
//   npx tsx scripts/register-judge.ts --apply   sends the owner's registration call
import { accountBalance, formatCcd, outcomeOf, readState, registerAdjudicator, useProcessRoles } from '../src/chain.ts';
import { accountOf, loadDeployRecord, loadKeystore } from '../src/config.ts';
import { assertWithinCap, CALL_BOUNDS_MICRO_CCD, ownerFeesSpent } from '../src/spend.ts';

const log = (...args: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...args);
const expect = (condition: boolean, message: string): void => {
  if (!condition) throw new Error(message);
};

async function run(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const record = loadDeployRecord();
  const keystore = loadKeystore();
  const owner = accountOf(keystore, 'owner').address;
  const judgeB = accountOf(keystore, 'judgeB').address;
  expect(owner === record.admin, 'the owner account differs from the deploy record admin');
  expect(judgeB === record.judgeB, 'the judge B account differs from the deploy record');
  expect(
    new Set([owner, record.payee, record.judgeA, judgeB, record.release]).size === 5,
    'the five roles are not five different accounts',
  );

  const before = await readState();
  log(
    `judges on chain: ${before.adjudicators.map((a) => `${a.address} ${a.active ? 'active' : 'revoked'}`).join(', ') || 'none'}`,
  );
  if (before.adjudicators.some((a) => a.address === judgeB && a.active)) {
    log('judge B is already registered and active; nothing to send');
    return;
  }
  const fees = ownerFeesSpent(await accountBalance(owner));
  log(`owner fees since the v3 setup: ${formatCcd(fees)} CCD`);
  assertWithinCap(fees, CALL_BOUNDS_MICRO_CCD.registerJudge, 'the judge B registration');
  if (!apply) {
    log(`plan: register judge B ${judgeB} as the owner; run with --apply to send the call`);
    return;
  }

  useProcessRoles(['owner']);
  const ownerStart = await accountBalance(owner);
  const hash = await registerAdjudicator(judgeB);
  const outcome = await outcomeOf(hash);
  if (!outcome.ok) throw new Error(`the contract refused the registration in ${hash}: ${outcome.reason}`);
  const registered = outcome.events.find((event) => event.name === 'AdjudicatorRegistered');
  expect(
    registered?.name === 'AdjudicatorRegistered' && registered.adjudicator === judgeB,
    `${hash} does not register judge B`,
  );
  const after = await readState();
  expect(after.adjudicators.some((a) => a.address === judgeB && a.active), 'judge B is not active after the call');
  const fee = ownerStart - (await accountBalance(owner));
  log(`judge B registered in ${hash}; the owner paid ${formatCcd(fee)} CCD`);
}

run().catch((error: unknown) => {
  console.error('register judge B failed:', error instanceof Error ? error.message : error);
  process.exit(1);
});
