import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as sdk from '@concordium/web-sdk';
import { readBlock, readEvents, readState } from '../src/chain.ts';
import { grpcClient, loadDeployRecord } from '../src/config.ts';

// Checks against the live testnet contract named in deploy/testnet-v3.json. Read-only: no transaction is sent.
// Run by hand with `npm run test:live`; plain `npm test` skips these checks.
const skip = process.env.LIVE_CHECKS === '1' ? false : 'run by hand with npm run test:live';
const WINDOW_BLOCKS = 300n; // about 10 minutes of testnet blocks at 2 seconds each

test('the testnet state matches the deploy record', { skip }, async (t) => {
  const record = loadDeployRecord();
  const state = await readState();
  assert.equal(state.admin, record.admin, 'the admin is the owner account');
  assert.equal(state.policyVersion, record.policyVersion, 'the policy version is the deployed one');
  assert.equal(state.blocks.length, state.nextId, 'every block the contract created is in its state');
  t.diagnostic(
    `admin ${state.admin}, payee ${record.payee}, paused until ${state.pausedUntil?.toISOString() ?? 'none'}, ` +
      `next id ${state.nextId}, blocks ${state.blocks.length}, reserved ${state.reservedMicroCcd} micro CCD`,
  );
});

test('readBlock refuses an id the contract has not created', { skip }, async () => {
  const { nextId } = await readState();
  await assert.rejects(() => readBlock(nextId), new RegExp(`no block ${nextId}$`));
});

test('readEvents reads the contract events in the last 300 finalized blocks', { skip }, async (t) => {
  const record = loadDeployRecord();
  const client = grpcClient();
  const { blockHash } = await client.waitForTransactionFinalization(sdk.TransactionHash.fromHexString(record.initTx), 60_000);
  const initHeight = (await client.getBlockInfo(blockHash)).blockHeight;
  const from = (await client.getConsensusStatus()).lastFinalizedBlockHeight - WINDOW_BLOCKS;
  const events = await readEvents(from);
  const tip = (await client.getConsensusStatus()).lastFinalizedBlockHeight;
  let previous = from;
  for (const event of events) {
    assert.ok(event.blockHeight >= previous, 'events come in chain order');
    assert.ok(event.blockHeight <= tip, 'no event is above the last finalized block');
    assert.match(event.transactionHash, /^[0-9a-f]{64}$/);
    previous = event.blockHeight;
  }
  const byName: Record<string, number> = {};
  for (const event of events) byName[event.name] = (byName[event.name] ?? 0) + 1;
  t.diagnostic(
    `contract initialised at block ${initHeight}; scanned blocks ${from}..${tip}: ${events.length} events ${JSON.stringify(byName)}`,
  );
});
