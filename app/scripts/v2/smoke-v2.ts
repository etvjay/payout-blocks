// Frozen v2 script, kept as the record of its run. It is not typechecked, and it does not run against the v3 code.
// Smoke run of payout blocks v2 on testnet: deposit, set the rules, one approved release, and one release the envelope
// refuses. Each step checks the events it should log and stops at the first mismatch. Testnet only. Run from app/:
//   npx tsx scripts/smoke-v2.ts                     run every step on a fresh contract
//   npx tsx scripts/smoke-v2.ts --verify <txHash>   read only: check the state after a run, and the denied release's events
import { createHash } from 'node:crypto';
import {
  acceptBlock,
  approveRelease,
  createBlock,
  deposit,
  outcomeOf,
  readState,
  registerAdjudicator,
  release,
  setAutoRelease,
  setEnvelope,
  setWindow,
  submitDelivery,
  type CallOutcome,
  type ContractEventData,
} from '../../src/chain.ts';
import { accountOf, loadKeystore } from '../../src/config.ts';

type Result = CallOutcome & { txHash: string };

const log = (...args: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...args);
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const expect = (condition: boolean, message: string): void => {
  if (!condition) throw new Error(message);
};
const calls: Array<{ step: string; txHash: string; outcome: string }> = [];

/** Sends one call, waits for it to finalize, and logs what it did. */
async function step(name: string, send: () => Promise<string>): Promise<Result> {
  const txHash = await send();
  const outcome = await outcomeOf(txHash);
  const summary = outcome.ok
    ? outcome.events.map((event) => event.name).join(', ')
    : `Denied ${outcome.reason}${outcome.block === null ? '' : ` on block ${outcome.block}`}`;
  log(`${name}: ${txHash} -> ${summary}`);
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

/** The contract state after the run: block A released, block B approved and still reserved, one ledger entry. */
async function checkState(idA: number, idB: number): Promise<void> {
  const after = await readState();
  const blockA = after.blocks.find((block) => block.id === idA);
  const blockB = after.blocks.find((block) => block.id === idB);
  expect(blockA?.status === 'Released', `block A is ${blockA?.status}, expected Released`);
  expect(blockB?.status === 'Approved', `block B is ${blockB?.status}, expected Approved`);
  expect(after.reservedMicroCcd === 10_000_000n, `reserved is ${after.reservedMicroCcd} micro CCD, expected 10 CCD`);
  expect(after.ledger.length === 1 && after.ledger[0].amountMicroCcd === 5_000_000n, 'ledger does not hold the one 5 CCD release');
  expect(after.envelope?.perBlockMicroCcd === 10_000_000n && after.envelope?.dailyMicroCcd === 12_000_000n, 'envelope differs');
  expect(!after.paused && after.autoRelease && after.windowMs === 60_000, 'settings differ');
  log('state:', `block A ${blockA?.status}, block B ${blockB?.status}, reserved 10 CCD, ledger 1 entry (5 CCD)`);
}

async function verify(deniedTx: string | undefined): Promise<void> {
  if (deniedTx === undefined || !/^[0-9a-f]{64}$/.test(deniedTx)) throw new Error('usage: --verify <64-hex hash of the denied release>');
  const denied = await outcomeOf(deniedTx);
  expect(!denied.ok && denied.reason === 'DailyCap' && denied.block === 1, `the denied release is ${denied.ok ? 'accepted' : `${denied.reason} on block ${denied.block}`}`);
  log(`denied release ${deniedTx}: DailyCap on block 1`);
  await checkState(0, 1);
  log('verify passed');
}

async function run(): Promise<void> {
  const keystore = loadKeystore();
  const payee = accountOf(keystore, 'payee').address;
  const adjudicator = accountOf(keystore, 'adjudicator').address;
  const before = await readState();
  expect(before.nextId === 0, `the contract already has ${before.nextId} block(s); the smoke run needs a fresh contract`);
  expect(before.adjudicators.length === 0, 'an adjudicator is already registered');

  eventOf(await step('deposit 200 CCD', () => deposit('200')), 'Deposited');
  eventOf(await step('set envelope 10 CCD per block, 12 CCD daily', () => setEnvelope({ perBlockCcd: '10', dailyCcd: '12' })), 'EnvelopeSet');
  const reg = eventOf(await step('register adjudicator', () => registerAdjudicator(adjudicator)), 'AdjudicatorRegistered');
  expect(reg.adjudicator === adjudicator, 'registered adjudicator differs');
  expect(eventOf(await step('set window 60 s', () => setWindow(60)), 'WindowSet').windowMs === 60_000, 'window differs');
  expect(eventOf(await step('turn automatic release on', () => setAutoRelease(true)), 'AutoReleaseSet').on, 'auto release not on');

  const due = new Date(Date.now() + 24 * 3_600_000);
  const briefA = sha256('Smoke brief A: a short written summary of the test work.');
  const deliveryA = sha256('Smoke delivery A: the work the payee hands in.');
  const idA = eventOf(await step('create block A (5 CCD)', () => createBlock({ payee, amountCcd: '5', due, briefHash: briefA })), 'BlockCreated').id;
  expect(idA === 0, `block A id is ${idA}, expected 0`);
  eventOf(await step('payee accepts block A', () => acceptBlock(idA)), 'BlockAccepted');
  const deliveredA = eventOf(await step('payee submits delivery for block A', () => submitDelivery(idA, deliveryA)), 'DeliverySubmitted');
  expect(deliveredA.deliveryHash === deliveryA, 'delivery hash differs');
  eventOf(await step('owner approves block A', () => approveRelease(idA)), 'ReleaseApproved');
  const releasedA = eventOf(await step('agent releases block A', () => release(idA)), 'Released');
  expect(releasedA.path === 'Approval', `release path is ${releasedA.path}, expected Approval`);
  expect(releasedA.amountMicroCcd === 5_000_000n && releasedA.payee === payee, 'release is not the approved 5 CCD payment');

  const briefB = sha256('Smoke brief B: a second short written summary.');
  const deliveryB = sha256('Smoke delivery B: the second piece of work.');
  const idB = eventOf(await step('create block B (10 CCD)', () => createBlock({ payee, amountCcd: '10', due, briefHash: briefB })), 'BlockCreated').id;
  expect(idB === 1, `block B id is ${idB}, expected 1`);
  eventOf(await step('payee accepts block B', () => acceptBlock(idB)), 'BlockAccepted');
  eventOf(await step('payee submits delivery for block B', () => submitDelivery(idB, deliveryB)), 'DeliverySubmitted');
  eventOf(await step('owner approves block B', () => approveRelease(idB)), 'ReleaseApproved');
  const deniedB = await step('agent releases block B (expect DailyCap)', () => release(idB));
  expect(!deniedB.ok && deniedB.reason === 'DailyCap' && deniedB.block === idB, 'expected Denied DailyCap on block B');

  await checkState(idA, idB);
  console.log(JSON.stringify(calls, null, 2));
  log('smoke run passed');
}

const verifyAt = process.argv.indexOf('--verify');
(verifyAt === -1 ? run() : verify(process.argv[verifyAt + 1])).catch((error: unknown) => {
  console.error('smoke run failed:', error instanceof Error ? error.message : error);
  process.exit(1);
});
