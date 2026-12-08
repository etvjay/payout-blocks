// The 72-hour pause test on testnet for payout blocks v3. The owner pauses the contract once. The pause ends by itself
// 72 hours after the call, and this script never ends it early. While the pause is in force, the script sends one owner
// create and checks that the contract refuses it with Paused. Testnet only. Run from app/:
//   npx tsx scripts/pause-v3.ts --plan    reads the chain and prints the plan; sends nothing
//   npx tsx scripts/pause-v3.ts --pause   sends the pause and the refused create, then checks both
//   npx tsx scripts/pause-v3.ts --check   reads the chain and prints the pause state; sends nothing
import { createHash } from 'node:crypto';
import {
  accountBalance,
  createBlock,
  formatCcd,
  outcomeOf,
  readState,
  setPaused,
  useProcessRoles,
  type CallOutcome,
  type ContractEventData,
  type ContractState,
} from '../src/chain.ts';
import { loadDeployRecord } from '../src/config.ts';
import { PAUSE_MS, pauseEndOk, pausePlanProblems, pauseStatus } from '../src/pause.ts';
import { CALL_BOUNDS_MICRO_CCD, OWNER_FEE_CAP_MICRO_CCD, assertWithinCap, ownerFeesSpent } from '../src/spend.ts';

// The refused create's terms. They are valid, so the contract's pause check is the one that refuses it.
const REFUSED_CCD = '1';
const WINDOW_SECONDS = 60;
const DECISION_SECONDS = 3_600;

type Result = CallOutcome & { txHash: string };

const log = (...args: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...args);
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const expect = (condition: boolean, message: string): void => {
  if (!condition) throw new Error(message);
};
const calls: Array<{ step: string; txHash: string; outcome: string }> = [];
// The owner's account, from the deploy record. The spend guard counts the owner's fees from its balance.
let ownerAddress = '';

/** The owner's fees since the v3 setup, in micro CCD. */
async function ownerFees(): Promise<bigint> {
  return ownerFeesSpent(await accountBalance(ownerAddress));
}

/** Sends one owner call, waits for it to finalize, and logs what it did. `reserveMicro` is the most this call and any call after it can cost. */
async function step(name: string, send: () => Promise<string>, reserveMicro: bigint): Promise<Result> {
  assertWithinCap(await ownerFees(), reserveMicro, name);
  const txHash = await send();
  const outcome = await outcomeOf(txHash);
  const summary = outcome.ok
    ? outcome.events.map((event) => event.name).join(', ')
    : `Denied ${outcome.reason}${outcome.block === null ? '' : ` on block ${outcome.block}`}`;
  log(`${name}: ${txHash} -> ${summary}`);
  log(`owner fees so far: ${formatCcd(await ownerFees())} CCD`);
  calls.push({ step: name, txHash, outcome: summary });
  return { ...outcome, txHash };
}

/** The first event with this name. The call must have been accepted, not denied. */
function eventOf<N extends ContractEventData['name']>(result: Result, name: N): Extract<ContractEventData, { name: N }> {
  if (!result.ok) throw new Error(`expected ${name}, but the call was denied: ${result.reason}`);
  const event = result.events.find((candidate) => candidate.name === name);
  if (!event) throw new Error(`expected ${name} in ${result.txHash}`);
  return event as Extract<ContractEventData, { name: N }>;
}

/** The call must have been refused by policy, with this reason on this block. */
function deniedWith(result: Result, reason: string, block: number | null): void {
  if (result.ok) throw new Error(`expected Denied ${reason}, but the call was accepted`);
  expect(
    result.reason === reason && result.block === block,
    `expected Denied ${reason} on ${block ?? 'no block'}, got ${result.reason} on ${result.block ?? 'no block'}`,
  );
}

/** Reads the chain and checks that a pause can be planned: none in force, and the owner's fees plus its bounds fit the cap. Sends nothing. */
async function plan(): Promise<{ record: ReturnType<typeof loadDeployRecord>; state: ContractState }> {
  useProcessRoles(['owner']);
  const record = loadDeployRecord();
  ownerAddress = record.admin;
  const state = await readState();
  const problems = pausePlanProblems(state.pausedUntil, new Date());
  expect(problems.length === 0, `the pause cannot be planned:\n  ${problems.join('\n  ')}`);
  const fees = await ownerFees();
  const reserve = CALL_BOUNDS_MICRO_CCD.setPaused + CALL_BOUNDS_MICRO_CCD.create;
  assertWithinCap(fees, reserve, 'the pause');
  const judged = state.ledger.reduce((sum, entry) => sum + entry.amountMicroCcd, 0n);
  log(`chain: next block id ${state.nextId}; judged ledger ${formatCcd(judged)} CCD; reserved ${formatCcd(state.reservedMicroCcd)} CCD; not paused`);
  log(`owner fees since the v3 setup: ${formatCcd(fees)} CCD; cap ${formatCcd(OWNER_FEE_CAP_MICRO_CCD)} CCD`);
  log(`plan: set_paused(true), which ends the pause ${PAUSE_MS / 3_600_000} hours after the call (bound ${formatCcd(CALL_BOUNDS_MICRO_CCD.setPaused)} CCD)`);
  log(`plan: one owner create of ${REFUSED_CCD} CCD, which the contract should refuse with Paused (bound ${formatCcd(CALL_BOUNDS_MICRO_CCD.create)} CCD)`);
  log('plan: no set_paused(false); the pause ends by itself');
  log(`plan: if every call used its bound, the fees would reach ${formatCcd(fees + reserve)} CCD of the ${formatCcd(OWNER_FEE_CAP_MICRO_CCD)} CCD cap`);
  return { record, state };
}

/** Sends the pause, checks it on the chain, sends one owner create that must be refused, and checks the refusal. The pause is not ended here. */
async function pauseAndRefuse(): Promise<void> {
  const { record, state } = await plan();
  const sentAt = new Date();
  const pauseCall = await step(
    'owner pauses the contract for 72 hours',
    () => setPaused(true),
    CALL_BOUNDS_MICRO_CCD.setPaused + CALL_BOUNDS_MICRO_CCD.create,
  );
  const pausedEvent = eventOf(pauseCall, 'PausedChanged');
  const until = pausedEvent.until;
  if (!pausedEvent.paused || until === null) throw new Error('the pause is not recorded with an end time');
  expect(pauseEndOk(until, sentAt), `the pause ends at ${until.toISOString()}, not 72 hours after ${sentAt.toISOString()}`);
  const during = await readState();
  expect(
    during.pausedUntil?.getTime() === until.getTime(),
    `the chain shows the pause end as ${during.pausedUntil?.toISOString() ?? 'none'}, not ${until.toISOString()}`,
  );
  expect(pauseStatus(during.pausedUntil, new Date()).paused, 'the chain does not show the pause in force');
  log(`pause recorded: in force until ${until.toISOString()}`);

  const refused = await step(
    `owner creates a ${REFUSED_CCD} CCD block while paused (expect Denied Paused)`,
    () =>
      createBlock({
        payee: record.payee,
        amountCcd: REFUSED_CCD,
        due: new Date(Date.now() + 24 * 3_600_000),
        briefHash: sha256('Pause test brief: refused while the contract is paused.'),
        windowSeconds: WINDOW_SECONDS,
        decisionSeconds: DECISION_SECONDS,
      }),
    CALL_BOUNDS_MICRO_CCD.create,
  );
  deniedWith(refused, 'Paused', null);

  const after = await readState();
  expect(after.nextId === state.nextId, `the next block id moved from ${state.nextId} to ${after.nextId}`);
  expect(after.reservedMicroCcd === state.reservedMicroCcd, 'the reserve changed during the refused create');
  expect(after.pausedUntil?.getTime() === until.getTime(), 'the pause end changed during the refused create');
  log(`refused create: Denied Paused; next block id still ${after.nextId}; reserve unchanged`);
  log(`summary: pause ${pauseCall.txHash} until ${until.toISOString()}; refused create ${refused.txHash}`);
  log(`owner fees now: ${formatCcd(await ownerFees())} CCD`);
  log('the pause is not ended by this script; it ends by itself at the time above');
  console.log(JSON.stringify(calls, null, 2));
}

/** Reads the pause state and sends nothing. */
async function check(): Promise<void> {
  useProcessRoles([]);
  const record = loadDeployRecord();
  ownerAddress = record.admin;
  const state = await readState();
  const status = pauseStatus(state.pausedUntil, new Date());
  if (status.paused && state.pausedUntil !== null) {
    log(`paused until ${state.pausedUntil.toISOString()}; ${Math.ceil(status.remainingMs / 60_000)} minutes left`);
  } else if (state.pausedUntil !== null) {
    log(`not paused; the last pause ended at ${state.pausedUntil.toISOString()}`);
  } else {
    log('not paused; no pause has been set');
  }
  log(`chain: next block id ${state.nextId}; reserved ${formatCcd(state.reservedMicroCcd)} CCD`);
  log(`owner fees since the v3 setup: ${formatCcd(await ownerFees())} CCD`);
}

const modes = ['--plan', '--pause', '--check'].filter((flag) => process.argv.includes(flag));
if (modes.length !== 1) {
  console.error('use exactly one of --plan, --pause, or --check');
  process.exit(1);
}
const mode = modes[0];
const job =
  mode === '--plan'
    ? plan().then(() => log('plan only: nothing sent'))
    : mode === '--pause'
      ? pauseAndRefuse()
      : check();
job.catch((error: unknown) => {
  console.error(`pause ${mode} failed:`, error instanceof Error ? error.message : error);
  process.exit(1);
});
