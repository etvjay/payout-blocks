// Smoke run of payout blocks v3 on testnet. It deposits, pays one judged block and one approved block, and pays a third
// judged block. Then it shows that the daily cap refuses a second judged payout in the same 24 hours, and that a pause
// refuses a new block. Each step checks the events it should log and stops at the first mismatch. Testnet only. Run from
// app/, after the v3 contract is deployed and deploy/testnet-v3.json exists, with the verifier seed read from its file and
// never printed:
//   export VERIFIER_SEED_HEX="$(cat keys/verifier.seed)"; npx tsx scripts/smoke-v3.ts
// The first run stopped at the spend guard before block D. A resume continues from that state. With --plan it only reads
// the chain and prints what the resume would send:
//   export VERIFIER_SEED_HEX="$(cat keys/verifier.seed)"; npx tsx scripts/smoke-v3.ts --resume --plan
//   export VERIFIER_SEED_HEX="$(cat keys/verifier.seed)"; npx tsx scripts/smoke-v3.ts --resume
// After the run, --check reads the chain and checks the state it left. It sends nothing:
//   npx tsx scripts/smoke-v3.ts --check
import { createHash, randomBytes } from 'node:crypto';
import { acceptanceAttestation, verifierPublicKey } from '../src/attestation.ts';
import { boundToPayee, checkBadge } from '../src/badge.ts';
import {
  acceptBlock,
  accountBalance,
  approveRelease,
  createBlock,
  deposit,
  formatCcd,
  outcomeOf,
  readBlock,
  readState,
  registerAdjudicator,
  release,
  setPaused,
  submitDecision,
  submitDelivery,
  useProcessRoles,
  type CallOutcome,
  type ContractEventData,
} from '../src/chain.ts';
import { POLICY_VERSION, VERIFIER_SEED_HEX, accountOf, loadDeployRecord, loadKeystore } from '../src/config.ts';
import type { DecisionFields } from '../src/encoding.ts';
import { resumeProblems, toResumeView } from '../src/resume.ts';
import { CALL_BOUNDS_MICRO_CCD, OWNER_FEE_CAP_MICRO_CCD, assertWithinCap, ownerFeesSpent } from '../src/spend.ts';

// The worker's badge. The accept step checks it on the registry first, as the server does.
const BADGE_ID = 'JyP9VsLzkvyGx1Ti9UY4V';
// The testnet minimum review window, so each judged block can be released about a minute after its ruling.
const WINDOW_SECONDS = 60;
const DECISION_SECONDS = 3_600;
const DEPOSIT_CCD = '50';

type DeployRecord = ReturnType<typeof loadDeployRecord>;
type Result = CallOutcome & { txHash: string };
type Ctx = {
  payee: string;
  verifierKey: string;
  contractIndex: bigint;
  contractSubindex: bigint;
  due: Date;
};

const log = (...args: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...args);
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const expect = (condition: boolean, message: string): void => {
  if (!condition) throw new Error(message);
};
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const calls: Array<{ step: string; txHash: string; outcome: string }> = [];
// The owner's account. The spend guard counts the owner's fees from its balance.
let ownerAddress = '';

/** The owner's fees since the v3 setup, in micro CCD. */
async function ownerFees(): Promise<bigint> {
  return ownerFeesSpent(await accountBalance(ownerAddress));
}

/**
 * Sends one call, waits for it to finalize, and logs what it did. An owner call passes `reserveMicro`: the most that call
 * and any call that must follow it can cost. The step stops before it sends when the fees plus that reserve would go over the cap.
 */
async function step(name: string, send: () => Promise<string>, reserveMicro: bigint | null = null): Promise<Result> {
  if (reserveMicro !== null) assertWithinCap(await ownerFees(), reserveMicro, name);
  const txHash = await send();
  const outcome = await outcomeOf(txHash);
  const summary = outcome.ok
    ? outcome.events.map((event) => event.name).join(', ')
    : `Denied ${outcome.reason}${outcome.block === null ? '' : ` on block ${outcome.block}`}`;
  log(`${name}: ${txHash} -> ${summary}`);
  if (reserveMicro !== null) log(`owner fees so far: ${formatCcd(await ownerFees())} CCD`);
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

/** Waits until a block's review window has closed, with a margin for the gap between chain time and this clock. */
async function waitForWindow(id: number): Promise<void> {
  const { ruling } = await readBlock(id);
  if (ruling === null) throw new Error(`block ${id} has no ruling`);
  const wait = ruling.windowEnd.getTime() - Date.now() + 20_000;
  if (wait > 0) {
    log(`block ${id}: waiting ${Math.ceil(wait / 1000)} s for the review window to close`);
    await sleep(wait);
  }
}

/** Creates a block that pays `amountCcd` to the payee, and returns its id. */
async function create(ctx: Ctx, label: string, amountCcd: string, briefHash: string): Promise<number> {
  const created = eventOf(
    await step(
      `owner creates ${label} (${amountCcd} CCD)`,
      () =>
        createBlock({
          payee: ctx.payee,
          amountCcd,
          due: ctx.due,
          briefHash,
          windowSeconds: WINDOW_SECONDS,
          decisionSeconds: DECISION_SECONDS,
        }),
      CALL_BOUNDS_MICRO_CCD.create,
    ),
    'BlockCreated',
  );
  expect(created.payee === ctx.payee, `${label} names ${created.payee}, not the payee`);
  return created.id;
}

/** The payee accepts a block with a fresh badge attestation from the verifier. The badge must be valid on the registry. */
async function accept(ctx: Ctx, id: number, label: string): Promise<void> {
  const badge = boundToPayee(await checkBadge(BADGE_ID), ctx.payee);
  expect(badge.valid, `badge ${BADGE_ID} is not valid: ${badge.reason ?? 'no reason given'}`);
  const attestation = acceptanceAttestation({
    seedHex: VERIFIER_SEED_HEX,
    verifierKey: ctx.verifierKey,
    contractIndex: ctx.contractIndex,
    contractSubindex: ctx.contractSubindex,
    blockId: id,
    payee: ctx.payee,
    badgeId: BADGE_ID,
    now: new Date(),
  });
  eventOf(await step(`payee accepts ${label}`, () => acceptBlock(id, attestation)), 'BlockAccepted');
}

/** The payee submits the hash of the delivered work. */
async function deliver(id: number, label: string, deliveryHash: string): Promise<void> {
  const delivered = eventOf(
    await step(`payee submits the delivery for ${label}`, () => submitDelivery(id, deliveryHash)),
    'DeliverySubmitted',
  );
  expect(delivered.deliveryHash === deliveryHash, `${label}: the delivery hash differs`);
}

/** Judge A rules Accepted on a delivered block. The ruling opens the review window. */
async function judgeAccepts(id: number, label: string, deliveryHash: string, briefHash: string): Promise<void> {
  const fields: DecisionFields = {
    block: id,
    decisionId: randomBytes(32).toString('hex'),
    deliveryHash,
    briefHash,
    policyVersion: POLICY_VERSION,
    satisfied: true,
    verdict: 'Delivered',
    confidence: 'High',
    evidenceHash: sha256(`smoke evidence for ${label}`),
    expiry: new Date(Date.now() + 30 * 60_000),
  };
  const decided = eventOf(await step(`judge A rules on ${label}`, () => submitDecision(fields, 'judgeA')), 'DecisionRecorded');
  expect(
    decided.outcome === 'Accepted' && decided.role === 'First',
    `${label}: the ruling is ${decided.outcome} ${decided.role}, expected Accepted First`,
  );
}

/** Checks the deploy record and the keystore, and loads the roles this process signs for. */
function setUp(): { record: DeployRecord; payee: string } {
  expect(VERIFIER_SEED_HEX !== '', 'VERIFIER_SEED_HEX is not set; export it from keys/verifier.seed first');
  const record = loadDeployRecord();
  expect(
    verifierPublicKey(VERIFIER_SEED_HEX) === record.verifierKeyPublic,
    'the verifier seed does not match the deployed verifier key',
  );
  const keystore = loadKeystore();
  const payee = accountOf(keystore, 'payee').address;
  expect(payee === record.payee, 'the payee account differs from the deploy record');
  ownerAddress = accountOf(keystore, 'owner').address;
  expect(ownerAddress === record.admin, 'the owner account differs from the deploy record admin');
  expect(accountOf(keystore, 'judgeA').address === record.judgeA, 'the judge A account differs from the deploy record');
  // This process signs for the owner, the payee, judge A, and the release account. Judge B is not needed here.
  useProcessRoles(['owner', 'payee', 'judgeA', 'release']);
  return { record, payee };
}

function contextFor(record: DeployRecord, payee: string): Ctx {
  return {
    payee,
    verifierKey: record.verifierKeyPublic,
    contractIndex: BigInt(record.contractIndex),
    contractSubindex: BigInt(record.contractSubindex),
    due: new Date(Date.now() + 24 * 3_600_000),
  };
}

/** The first run on a fresh contract: the deposit, judge A, blocks A to C, then the rest of the run. */
async function run(): Promise<void> {
  const { record, payee } = setUp();
  const before = await readState();
  expect(before.nextId === 0, `the contract already has ${before.nextId} block(s); the smoke run needs a fresh contract`);
  expect(before.adjudicators.length === 0, 'an adjudicator is already registered');
  expect(before.pausedUntil === null, 'the contract is paused before the run starts');

  const ctx = contextFor(record, payee);
  eventOf(
    await step(`owner deposits ${DEPOSIT_CCD} CCD`, () => deposit(DEPOSIT_CCD), CALL_BOUNDS_MICRO_CCD.deposit),
    'Deposited',
  );
  const registered = eventOf(
    await step('owner registers judge A', () => registerAdjudicator(record.judgeA), CALL_BOUNDS_MICRO_CCD.registerJudge),
    'AdjudicatorRegistered',
  );
  expect(registered.adjudicator === record.judgeA, 'the registered judge differs from judge A');

  // Block A: judged, 5 CCD. Judged payouts are capped at 10 CCD per block and 20 CCD per rolling 24 hours.
  const briefA = sha256('Smoke brief A: a judged block of 5 CCD.');
  const deliveryA = sha256('Smoke delivery A: the work the payee hands in.');
  const idA = await create(ctx, 'block A', '5', briefA);
  expect(idA === 0, `block A id is ${idA}, expected 0`);
  await accept(ctx, idA, 'block A');
  await deliver(idA, 'block A', deliveryA);
  await judgeAccepts(idA, 'block A', deliveryA, briefA);
  await waitForWindow(idA);
  const releasedA = eventOf(
    await step('release sends block A', () => release(idA), CALL_BOUNDS_MICRO_CCD.release),
    'Released',
  );
  expect(
    releasedA.path === 'Judgment' && releasedA.amountMicroCcd === 5_000_000n,
    `block A was released by ${releasedA.path}, not a 5 CCD judgment`,
  );

  // Block B: approved by the owner before any ruling, 10 CCD. Approvals are not capped.
  const briefB = sha256('Smoke brief B: an approved block of 10 CCD.');
  const idB = await create(ctx, 'block B', '10', briefB);
  expect(idB === 1, `block B id is ${idB}, expected 1`);
  await accept(ctx, idB, 'block B');
  await deliver(idB, 'block B', sha256('Smoke delivery B: the second piece of work.'));
  eventOf(await step('owner approves block B', () => approveRelease(idB), CALL_BOUNDS_MICRO_CCD.approve), 'ReleaseApproved');
  const releasedB = eventOf(
    await step('release sends block B', () => release(idB), CALL_BOUNDS_MICRO_CCD.release),
    'Released',
  );
  expect(
    releasedB.path === 'Approval' && releasedB.amountMicroCcd === 10_000_000n,
    `block B was released by ${releasedB.path}, not a 10 CCD approval`,
  );

  // Block C: judged, 10 CCD. The judged total is 15 CCD, inside the 20 CCD daily cap.
  const briefC = sha256('Smoke brief C: a judged block of 10 CCD, inside the cap.');
  const deliveryC = sha256('Smoke delivery C: the third piece of work.');
  const idC = await create(ctx, 'block C', '10', briefC);
  expect(idC === 2, `block C id is ${idC}, expected 2`);
  await accept(ctx, idC, 'block C');
  await deliver(idC, 'block C', deliveryC);
  await judgeAccepts(idC, 'block C', deliveryC, briefC);
  await waitForWindow(idC);
  const releasedC = eventOf(
    await step('release sends block C', () => release(idC), CALL_BOUNDS_MICRO_CCD.release),
    'Released',
  );
  expect(
    releasedC.path === 'Judgment' && releasedC.amountMicroCcd === 10_000_000n,
    `block C was released by ${releasedC.path}, not a 10 CCD judgment`,
  );

  await finishRun(record, payee);
  await reportRun();
}

/** Block D, the daily cap's refusal, a pause that refuses a new block, the end of the pause, and the final state. */
async function finishRun(record: DeployRecord, payee: string): Promise<void> {
  const ctx = contextFor(record, payee);

  // Block D: judged, 10 CCD. The judged total would reach 25 CCD, so the daily cap refuses the release.
  const briefD = sha256('Smoke brief D: a judged block of 10 CCD, over the cap.');
  const deliveryD = sha256('Smoke delivery D: the fourth piece of work.');
  const idD = await create(ctx, 'block D', '10', briefD);
  expect(idD === 3, `block D id is ${idD}, expected 3`);
  await accept(ctx, idD, 'block D');
  await deliver(idD, 'block D', deliveryD);
  await judgeAccepts(idD, 'block D', deliveryD, briefD);
  await waitForWindow(idD);
  deniedWith(
    await step('release block D (expect DailyCap)', () => release(idD), CALL_BOUNDS_MICRO_CCD.release),
    'DailyCap',
    idD,
  );

  // A pause refuses a new block. The admin ends the pause at once. The pause's reserve covers the pause, the refused
  // create, and the resume.
  const paused = eventOf(
    await step(
      'admin pauses the contract',
      () => setPaused(true),
      2n * CALL_BOUNDS_MICRO_CCD.setPaused + CALL_BOUNDS_MICRO_CCD.create,
    ),
    'PausedChanged',
  );
  expect(paused.paused && paused.until !== null, 'the pause is not recorded with an end time');
  try {
    deniedWith(
      await step(
        'owner creates block E while paused (expect Paused)',
        () =>
          createBlock({
            payee,
            amountCcd: '10',
            due: ctx.due,
            briefHash: sha256('Smoke brief E: refused while paused.'),
            windowSeconds: WINDOW_SECONDS,
            decisionSeconds: DECISION_SECONDS,
          }),
        CALL_BOUNDS_MICRO_CCD.create,
      ),
      'Paused',
      null,
    );
  } finally {
    // The pause ends even when the refusal check fails, so a stop here cannot leave the contract paused.
    const resumed = eventOf(
      await step('admin ends the pause', () => setPaused(false), CALL_BOUNDS_MICRO_CCD.setPaused),
      'PausedChanged',
    );
    expect(!resumed.paused, 'the pause did not end');
  }

  await checkState({ a: 0, b: 1, c: 2, d: 3 });
}

/** Continues the run from the state the first run left. With `plan`, it reads the chain, prints the plan, and sends nothing. */
async function resume(plan: boolean): Promise<void> {
  const { record, payee } = setUp();
  const problems = resumeProblems(toResumeView(await readState()), record.judgeA);
  const fees = await ownerFees();
  log(`owner fees since the v3 setup: ${formatCcd(fees)} CCD; cap ${formatCcd(OWNER_FEE_CAP_MICRO_CCD)} CCD`);
  expect(problems.length === 0, `the chain is not in the state the first run left:\n  ${problems.join('\n  ')}`);
  log('chain: blocks A, B, and C released; 15 CCD judged; nothing reserved; not paused; judge A the only active judge');
  // The resume's owner calls: block D's create and release, the pause and its resume, and the refused create.
  const b = CALL_BOUNDS_MICRO_CCD;
  const worst = b.create + b.release + b.setPaused + b.setPaused + b.create;
  log('plan: block D, its release (expect DailyCap), a pause, a refused create, the resume, and the final state');
  log(`plan: if every call used its bound, the fees would reach ${formatCcd(fees + worst)} CCD of the ${formatCcd(OWNER_FEE_CAP_MICRO_CCD)} CCD cap`);
  if (plan) {
    log('plan only: nothing sent');
    return;
  }
  await finishRun(record, payee);
  await reportRun();
}

/** Prints the calls this process sent, the owner's fees, and the pass line. */
async function reportRun(): Promise<void> {
  console.log(JSON.stringify(calls, null, 2));
  log(`owner fees since the v3 setup: ${formatCcd(await ownerFees())} CCD`);
  log('smoke run passed');
}

/** The contract after the run: A, B, and C released, D delivered and held by the cap, 15 CCD judged, 10 CCD reserved. */
async function checkState(ids: { a: number; b: number; c: number; d: number }): Promise<void> {
  const after = await readState();
  const statusOf = (id: number) => after.blocks.find((block) => block.id === id)?.status;
  expect(statusOf(ids.a) === 'Released', `block A is ${statusOf(ids.a)}, expected Released`);
  expect(statusOf(ids.b) === 'Released', `block B is ${statusOf(ids.b)}, expected Released`);
  expect(statusOf(ids.c) === 'Released', `block C is ${statusOf(ids.c)}, expected Released`);
  expect(statusOf(ids.d) === 'Delivered', `block D is ${statusOf(ids.d)}, expected Delivered`);
  // The refused create took no id, so the next id is 4.
  expect(after.nextId === 4, `the next block id is ${after.nextId}, expected 4`);
  // Only judged payouts enter the ledger, so it holds A and C.
  const judged = after.ledger.reduce((sum, entry) => sum + entry.amountMicroCcd, 0n);
  expect(judged === 15_000_000n, `the ledger holds ${judged} micro CCD, expected 15 CCD`);
  expect(after.reservedMicroCcd === 10_000_000n, `reserved is ${after.reservedMicroCcd} micro CCD, expected 10 CCD for block D`);
  // Resuming clears the pause time on chain.
  expect(after.pausedUntil === null, 'the contract still has a pause time after the resume');
  log('state: A, B, and C released; D delivered and held by the cap; ledger 15 CCD; reserved 10 CCD');
}

/** Checks the state the run left. It reads the chain and sends nothing. */
async function checkRun(): Promise<void> {
  await checkState({ a: 0, b: 1, c: 2, d: 3 });
  log('chain check passed: the state matches the end of the run');
}

const resumeMode = process.argv.includes('--resume');
const planOnly = process.argv.includes('--plan');
const checkOnly = process.argv.includes('--check');
if (planOnly && !resumeMode) {
  console.error('--plan goes with --resume');
  process.exit(1);
}
if (checkOnly && (resumeMode || planOnly)) {
  console.error('--check goes alone');
  process.exit(1);
}
const job = checkOnly ? checkRun() : resumeMode ? resume(planOnly) : run();
job.catch((error: unknown) => {
  console.error(`${checkOnly ? 'chain check' : 'smoke run'} failed:`, error instanceof Error ? error.message : error);
  process.exit(1);
});
