// Frozen v2 script, kept as the record of its run. It is not typechecked, and it does not run against the v3 code.
// The v2 live run on Concordium testnet, in phases. Run them in this order. Between prepare and after-judge, run the
// adjudicator steps in scripts/adjudicate-live.ts, which hold their own key:
//   npx tsx scripts/adjudicate-live.ts judge
//   npx tsx scripts/adjudicate-live.ts stale <id of block U>
//   npx tsx scripts/adjudicate-live.ts replay <id of block U>
// Phases: setup (verifier key, approval release, daily cap and pause refusals), prepare (four blocks delivered),
// after-judge (automatic release with its refusals, a cancel, a revocation), window-open (block W created and delivered),
// window-revoke (revocation inside W's open window, refusals, a hold, re-registration), report (receipts CSV, checks).
// The open-window case: window-open, then adjudicate-live.ts judge-one <id of block W>, then window-revoke.
// The server signs badge attestations with VERIFIER_SEED_HEX. The run spends test CCD. From app/, with the seed read from
// its file and never printed:
//   export VERIFIER_SEED_HEX="$(cat keys/verifier.seed)"; npx tsx scripts/e2e-testnet.ts setup
// State goes to app/data/e2e-v2-run.json (git-ignored). Delete that file to start a new run.
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import * as sdk from '@concordium/web-sdk';
import { verifierPublicKey } from '../../src/attestation.ts';
import { checkBadge } from '../../src/badge.ts';
import * as chain from '../../src/chain.ts';
import { formatCcd, parseCcd, type Block, type CallOutcome, type ContractEventData } from '../../src/chain.ts';
import { VERIFIER_SEED_HEX, accountOf, grpcClient, loadDeployRecord, loadKeystore } from '../../src/config.ts';
import { db } from '../../src/db.ts';
import { receiptsCsv, syncReceipts } from '../../src/receipts.ts';
import { createApp } from '../../src/server.ts';

const BADGE_ID = 'JyP9VsLzkvyGx1Ti9UY4V'; // the agent badge named in deploy/agent-card.json
const STATE_FILE = fileURLToPath(new URL('../../data/e2e-v2-run.json', import.meta.url));
const CSV_FILE = fileURLToPath(new URL('../../../docs/e2e-receipts.csv', import.meta.url));
const EXPLORER = 'https://ccdexplorer.io/testnet/transaction/';
const DAY_MS = 86_400_000;
const WINDOW_SLACK_MS = 20_000;
const REVOKE_MARGIN_MS = 20_000;
const PHASES = ['setup', 'prepare', 'after-judge', 'window-open', 'window-revoke', 'report'];

type Check = { name: string; expected: string; got: string; pass: boolean };
type Tx = { phase: string; name: string; hash: string; result: string };
type Run = { ownerStartMicroCcd: string | null; blocks: Record<string, number>; txs: Tx[]; checks: Check[] };
type Api = { base: string; post: (path: string, body: Record<string, unknown>) => Promise<{ status: number; json: Record<string, unknown> }> };
type Base = { run: Run; phase: string; owner: string; payee: string; adjudicator: string; client: ReturnType<typeof grpcClient> };
type Ctx = Base & { api: Api };
type Released = Extract<ContractEventData, { name: 'Released' }>;

const stamp = (): string => new Date().toISOString().slice(11, 19);

function loadRun(): Run {
  if (!existsSync(STATE_FILE)) return { ownerStartMicroCcd: null, blocks: {}, txs: [], checks: [] };
  return JSON.parse(readFileSync(STATE_FILE, 'utf8')) as Run;
}

function saveRun(run: Run): void {
  writeFileSync(STATE_FILE, `${JSON.stringify(run, null, 2)}\n`, { mode: 0o600 });
}

function check(ctx: Base, name: string, expected: string, got: string, pass: boolean): void {
  ctx.run.checks.push({ name, expected, got, pass });
  console.log(`${stamp()} ${pass ? 'PASS' : 'FAIL'} ${name}: expected ${expected}, got ${got}`);
}

function describe(outcome: CallOutcome): string {
  if (!outcome.ok) return `Denied ${outcome.reason}${outcome.block === null ? '' : ` on block ${outcome.block}`}`;
  return outcome.events.map((event) => event.name).join(', ');
}

async function settle(ctx: Base, name: string, txHash: string): Promise<CallOutcome> {
  const outcome = await chain.outcomeOf(txHash);
  ctx.run.txs.push({ phase: ctx.phase, name, hash: txHash, result: describe(outcome) });
  console.log(`${stamp()} ${name}: ${txHash} -> ${describe(outcome)} ${EXPLORER}${txHash}`);
  return outcome;
}

function mustOk(outcome: CallOutcome, what: string): CallOutcome {
  if (!outcome.ok) throw new Error(`${what} was denied: ${describe(outcome)}`);
  return outcome;
}

async function routeCall(ctx: Ctx, name: string, path: string, body: Record<string, unknown>): Promise<CallOutcome> {
  const res = await ctx.api.post(path, body);
  if (res.status !== 200) throw new Error(`${name}: HTTP ${res.status} ${JSON.stringify(res.json)}`);
  return mustOk(await settle(ctx, name, String(res.json.txHash)), name);
}

async function agentRelease(ctx: Base, name: string, id: number): Promise<CallOutcome> {
  return settle(ctx, `agent releases ${name}`, await chain.release(id));
}

function releasedOf(outcome: CallOutcome): Released | undefined {
  if (!outcome.ok) return undefined;
  return outcome.events.find((event): event is Released => event.name === 'Released');
}

function windowEndOf(block: Block): Date | null {
  return block.judgment?.kind === 'Accepted' ? block.judgment.windowEnd : null;
}

async function waitUntil(at: Date): Promise<void> {
  const ms = at.getTime() + WINDOW_SLACK_MS - Date.now();
  if (ms > 0) {
    console.log(`${stamp()} waiting ${Math.ceil(ms / 1000)} s for the window to end`);
    await new Promise((resolve) => setTimeout(resolve, ms));
  }
}

async function balanceOf(ctx: Base, address: string): Promise<bigint> {
  const info = await chain.withRetry(() => ctx.client.getAccountInfo(sdk.AccountAddress.fromBase58(address)));
  return info.accountAmount.microCcdAmount;
}

function idOf(run: Run, key: string): number {
  const id = run.blocks[key];
  if (id === undefined) throw new Error(`no block ${key} in the run state; run the earlier phases first`);
  return id;
}

async function withApi<T>(fn: (api: Api) => Promise<T>): Promise<T> {
  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api: Api = {
    base,
    post: async (path, body) => {
      const res = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    },
  };
  try {
    return await fn(api);
  } finally {
    server.close();
  }
}

async function newAcceptedBlock(ctx: Ctx, key: string, amountCcd: string, briefText: string): Promise<number> {
  const id = (await chain.readState()).nextId;
  const created = await ctx.api.post('/blocks', {
    payee: ctx.payee,
    amountCcd,
    dueIso: new Date(Date.now() + DAY_MS).toISOString(),
    briefText,
  });
  if (created.status !== 201) throw new Error(`block ${key}: not created, HTTP ${created.status} ${JSON.stringify(created.json)}`);
  mustOk(await settle(ctx, `owner creates block ${key} (${amountCcd} CCD)`, String(created.json.txHash)), `block ${key}`);
  ctx.run.blocks[key] = id;
  const block = await chain.readBlock(id);
  check(ctx, `block ${key} is Created for the payee`, 'Created', block.status, block.status === 'Created' && block.payee === ctx.payee);
  const accepted = await ctx.api.post(`/blocks/${id}/accept`, { agentId: BADGE_ID });
  if (accepted.status !== 200) throw new Error(`block ${key}: accept HTTP ${accepted.status} ${JSON.stringify(accepted.json)}`);
  mustOk(await settle(ctx, `payee accepts block ${key} with the badge`, String(accepted.json.txHash)), `block ${key} accept`);
  return id;
}

async function deliver(ctx: Ctx, key: string, id: number, text: string): Promise<void> {
  const bytes = Buffer.from(text, 'utf8');
  const sha = createHash('sha256').update(bytes).digest('hex');
  const res = await fetch(`${ctx.api.base}/blocks/${id}/delivery-file`, {
    method: 'POST',
    headers: { 'content-type': 'text/markdown', 'x-delivery-sha256': sha },
    body: bytes,
  });
  const json = (await res.json()) as Record<string, unknown>;
  if (res.status !== 201) throw new Error(`block ${key}: delivery HTTP ${res.status} ${JSON.stringify(json)}`);
  mustOk(await settle(ctx, `payee delivers block ${key}`, String(json.txHash)), `block ${key} delivery`);
  const block = await chain.readBlock(id);
  check(
    ctx,
    `block ${key} is Delivered with the file's hash`,
    'Delivered, same hash',
    `${block.status}, ${block.deliveryHash === sha ? 'same hash' : 'other hash'}`,
    block.status === 'Delivered' && block.deliveryHash === sha,
  );
}

async function setup(ctx: Ctx): Promise<void> {
  if (ctx.run.blocks.H !== undefined) throw new Error('setup has already created block H; delete app/data/e2e-v2-run.json to start over');
  ctx.run.checks = [];
  const deploy = loadDeployRecord();
  check(ctx, 'contract is the v2 deployment', '<13116,0>', `<${deploy.contractIndex},${deploy.contractSubindex}>`, deploy.contractIndex === 13116 && deploy.contractSubindex === 0);
  const badge = await checkBadge(BADGE_ID);
  check(ctx, 'agent badge is valid on testnet', 'valid', badge.valid ? 'valid' : `not valid (${badge.reason ?? 'no reason'})`, badge.valid);
  if (!badge.valid) throw new Error('the agent badge is not valid, so nothing was sent');
  const start = await chain.readState();
  check(ctx, 'contract is not paused', 'not paused', start.paused ? 'paused' : 'not paused', !start.paused);
  if (start.paused) throw new Error('the contract is paused, so the run cannot release anything');
  if (ctx.run.ownerStartMicroCcd === null) ctx.run.ownerStartMicroCcd = (await balanceOf(ctx, ctx.owner)).toString();
  if (VERIFIER_SEED_HEX === '') throw new Error('VERIFIER_SEED_HEX is not set; export it from keys/verifier.seed first');
  const verifierKey = verifierPublicKey(VERIFIER_SEED_HEX);
  if (start.verifierKey === null) {
    mustOk(await settle(ctx, 'owner sets the verifier key', await chain.setVerifierKey(verifierKey)), 'set verifier key');
  }
  const keyed = await chain.readState();
  check(ctx, 'verifier key is the public key of the server seed', verifierKey, String(keyed.verifierKey), keyed.verifierKey === verifierKey);
  if (keyed.verifierKey !== verifierKey) throw new Error('the contract holds a different verifier key, so accepts would fail');

  await withApi(async (api) => {
    const c: Ctx = { ...ctx, api };
    const id = await newAcceptedBlock(c, 'H', '2', `Approval path brief: one line about the builder docs. Run ${Date.now()}.`);
    await deliver(c, 'H', id, `Approval path delivery: one line about the builder docs. Run ${Date.now()}.`);
    await routeCall(c, 'owner approves block H', `/blocks/${id}/approve`, {});
    const before = await balanceOf(c, c.payee);
    const released = await agentRelease(c, 'H', id);
    const after = await balanceOf(c, c.payee);
    const event = releasedOf(released);
    check(c, 'approved block H is released by approval', 'Released, path Approval', event ? `Released, path ${event.path}` : describe(released), event?.path === 'Approval');
    check(c, 'payee receives the block amount', '+2.000000 CCD', `+${formatCcd(after - before)} CCD`, after - before === parseCcd('2'));

    const block1 = await chain.readBlock(1);
    check(c, 'block 1 from the smoke run is still Approved (10 CCD)', 'Approved, 10 CCD', `${block1.status}, ${formatCcd(block1.amountMicroCcd)} CCD`, block1.status === 'Approved' && block1.amountMicroCcd === parseCcd('10'));
    const capped = await agentRelease(c, 'block 1 (10 CCD, over the daily cap)', 1);
    check(c, 'agent release over the daily cap is refused', 'Denied DailyCap on block 1', describe(capped), !capped.ok && capped.reason === 'DailyCap');

    await routeCall(c, 'owner pauses the contract', '/paused', { paused: true });
    const paused = await agentRelease(c, 'block 1 while paused', 1);
    check(c, 'agent release while paused is refused', 'Denied Paused on block 1', describe(paused), !paused.ok && paused.reason === 'Paused');
    await routeCall(c, 'owner resumes the contract', '/paused', { paused: false });
    const resumed = await chain.readState();
    check(c, 'contract is resumed', 'not paused', resumed.paused ? 'paused' : 'not paused', !resumed.paused);
  });
}

async function prepare(ctx: Ctx): Promise<void> {
  idOf(ctx.run, 'H');
  await withApi(async (api) => {
    const c: Ctx = { ...ctx, api };
    const specs = [
      { key: 'J', amount: '2', marker: 'accept', note: 'judgment path, released after the window' },
      { key: 'U', amount: '1', marker: 'unclear', note: 'undetermined judgment, stays Delivered' },
      { key: 'R', amount: '1', marker: 'reject', note: 'rejected judgment, the owner cancels' },
      { key: 'A2', amount: '2', marker: 'accept', note: 'accepted judgment, adjudicator revoked before release' },
    ];
    for (const spec of specs) {
      const runAt = Date.now();
      const id = await newAcceptedBlock(c, spec.key, spec.amount, `[judge: ${spec.marker}] Brief ${spec.key}: ${spec.note}. Run ${runAt}.`);
      await deliver(c, spec.key, id, `Delivery ${spec.key}: one line about the builder docs. Run ${runAt}.`);
    }
  });
}

async function afterJudge(ctx: Ctx): Promise<void> {
  const J = idOf(ctx.run, 'J');
  const U = idOf(ctx.run, 'U');
  const R = idOf(ctx.run, 'R');
  const A2 = idOf(ctx.run, 'A2');
  const judgedJ = await chain.readBlock(J);
  check(ctx, 'block J is judged Accepted and opens a window', 'Accepted', judgedJ.judgment?.kind ?? 'no judgment', judgedJ.judgment?.kind === 'Accepted');
  const blockU = await chain.readBlock(U);
  const rowU = db().prepare('SELECT state FROM judgments WHERE block_id = ?').get(U) as { state: string } | undefined;
  check(
    ctx,
    'block U stays Delivered with no chain judgment, and its judgment row is undetermined',
    'Delivered, none, undetermined',
    `${blockU.status}, ${blockU.judgment?.kind ?? 'none'}, ${rowU?.state ?? 'no row'}`,
    blockU.status === 'Delivered' && blockU.judgment === null && rowU?.state === 'undetermined',
  );
  const judgedR = await chain.readBlock(R);
  check(ctx, 'block R is judged Rejected', 'Rejected', judgedR.judgment?.kind ?? 'none', judgedR.judgment?.kind === 'Rejected');
  const judgedA2 = await chain.readBlock(A2);
  check(ctx, 'block A2 is judged Accepted', 'Accepted', judgedA2.judgment?.kind ?? 'none', judgedA2.judgment?.kind === 'Accepted');

  await withApi(async (api) => {
    const c: Ctx = { ...ctx, api };
    await routeCall(c, 'owner turns automatic release off', '/auto-release', { on: false });
    const off = await agentRelease(c, 'J while automatic release is off', J);
    check(c, 'agent release with automatic release off is refused', 'Denied AutoReleaseOff on block J', describe(off), !off.ok && off.reason === 'AutoReleaseOff');
    await routeCall(c, 'owner turns automatic release on', '/auto-release', { on: true });

    await routeCall(c, 'owner holds block J', `/blocks/${J}/hold`, { held: true });
    const held = await agentRelease(c, 'J while held', J);
    check(c, 'agent release of a held block is refused', 'Denied Held on block J', describe(held), !held.ok && held.reason === 'Held');
    await routeCall(c, 'owner clears the hold on block J', `/blocks/${J}/hold`, { held: false });

    const windowEnd = windowEndOf(await chain.readBlock(J));
    if (windowEnd === null) throw new Error('block J has no open window');
    await waitUntil(windowEnd);
    const before = await balanceOf(c, c.payee);
    const out = await agentRelease(c, 'J after the window (automatic)', J);
    const after = await balanceOf(c, c.payee);
    const event = releasedOf(out);
    const decisionId = judgedJ.judgment?.decisionId ?? 'none';
    check(
      c,
      'automatic release pays block J by the judgment path',
      'Released, path Judgment, the judgment decision id',
      event ? `Released, path ${event.path}, decision id ${event.decisionId === decisionId ? 'matches' : 'differs'}` : describe(out),
      event?.path === 'Judgment' && event.decisionId === decisionId,
    );
    check(c, 'payee receives the judged block amount', '+2.000000 CCD', `+${formatCcd(after - before)} CCD`, after - before === parseCcd('2'));

    await routeCall(c, 'owner cancels rejected block R', `/blocks/${R}/cancel`, {});
    const cancelled = await chain.readBlock(R);
    check(c, 'block R is Cancelled', 'Cancelled', cancelled.status, cancelled.status === 'Cancelled');

    await routeCall(c, 'owner revokes the adjudicator', `/adjudicators/${c.adjudicator}/revoke`, {});
    const revokedState = await chain.readState();
    const revokedFlag = revokedState.adjudicators.find((a) => a.address === c.adjudicator)?.active;
    check(c, 'adjudicator is inactive after the revocation', 'inactive', revokedFlag === false ? 'inactive' : String(revokedFlag), revokedFlag === false);
    const a2End = windowEndOf(await chain.readBlock(A2));
    if (a2End === null) throw new Error('block A2 has no open window');
    await waitUntil(a2End);
    const revoked = await agentRelease(c, 'A2 after its adjudicator is revoked', A2);
    check(c, 'release after the revocation is refused', 'Denied AdjudicatorRevoked on block A2', describe(revoked), !revoked.ok && revoked.reason === 'AdjudicatorRevoked');
    const a2Now = await chain.readBlock(A2);
    check(c, 'block A2 stays Delivered after the refusal', 'Delivered', a2Now.status, a2Now.status === 'Delivered');

    await routeCall(c, 'owner registers the adjudicator again', '/adjudicators', { address: c.adjudicator });
    const again = (await chain.readState()).adjudicators.find((a) => a.address === c.adjudicator)?.active;
    check(c, 'adjudicator is active again', 'active', again === true ? 'active' : String(again), again === true);
  });
}

async function windowOpen(ctx: Base): Promise<void> {
  if (ctx.run.blocks.W !== undefined) throw new Error('window-open has already created block W; delete app/data/e2e-v2-run.json to start over');
  if (VERIFIER_SEED_HEX === '') throw new Error('VERIFIER_SEED_HEX is not set; export it from keys/verifier.seed first');
  const state = await chain.readState();
  check(
    ctx,
    'contract is not paused and automatic release is on',
    'not paused, automatic release on',
    `${state.paused ? 'paused' : 'not paused'}, ${state.autoRelease ? 'automatic release on' : 'automatic release off'}`,
    !state.paused && state.autoRelease,
  );
  if (state.paused || !state.autoRelease) throw new Error('the window test needs an unpaused contract with automatic release on');
  const active = state.adjudicators.find((a) => a.address === ctx.adjudicator)?.active;
  check(ctx, 'adjudicator is active before the window test', 'active', active === true ? 'active' : String(active), active === true);
  if (active !== true) throw new Error('the adjudicator is not active, so its decision would be refused');
  await withApi(async (api) => {
    const c: Ctx = { ...ctx, api };
    const id = await newAcceptedBlock(c, 'W', '1', `[judge: accept] Brief W: the adjudicator is revoked during this window. Run ${Date.now()}.`);
    await deliver(c, 'W', id, `Delivery W: one line about the builder docs. Run ${Date.now()}.`);
    console.log(`block W is id ${id}. Next, the adjudicator decides it in its own process: npx tsx scripts/adjudicate-live.ts judge-one ${id}`);
  });
}

async function windowRevoke(ctx: Base): Promise<void> {
  const W = idOf(ctx.run, 'W');
  const decided = await chain.readBlock(W);
  const windowEnd = windowEndOf(decided);
  if (windowEnd === null || Date.now() >= windowEnd.getTime() - REVOKE_MARGIN_MS) {
    throw new Error(`block W has no window with ${REVOKE_MARGIN_MS / 1000} s left (judgment ${decided.judgment?.kind ?? 'none'}), so nothing was sent`);
  }
  await withApi(async (api) => {
    const c: Ctx = { ...ctx, api };
    await routeCall(c, 'owner revokes the adjudicator inside the open window of block W', `/adjudicators/${c.adjudicator}/revoke`, {});
    check(c, 'the revocation is confirmed before the window of block W ends', `before ${windowEnd.toISOString()}`, `confirmed ${new Date().toISOString()}`, Date.now() < windowEnd.getTime());
    const during = await agentRelease(c, 'agent releases W while its window is open', W);
    const stillOpen = Date.now() < windowEnd.getTime();
    check(
      c,
      'release inside the open window after the revocation is refused',
      'Denied AdjudicatorRevoked on block W, window still open',
      `${describe(during)}, ${stillOpen ? 'window still open' : 'window already closed'}`,
      !during.ok && during.reason === 'AdjudicatorRevoked' && during.block === W && stillOpen,
    );
    await waitUntil(windowEnd);
    const after = await agentRelease(c, 'agent releases W after its window (automatic)', W);
    check(c, 'automatic release after the window is refused', 'Denied AdjudicatorRevoked on block W', describe(after), !after.ok && after.reason === 'AdjudicatorRevoked' && after.block === W);
    const delivered = await chain.readBlock(W);
    check(c, 'block W stays Delivered after the refusals', 'Delivered', delivered.status, delivered.status === 'Delivered');
    await routeCall(c, 'owner holds block W before the adjudicator is registered again', `/blocks/${W}/hold`, { held: true });
    await routeCall(c, 'owner registers the adjudicator again', '/adjudicators', { address: c.adjudicator });
    const again = (await chain.readState()).adjudicators.find((a) => a.address === c.adjudicator)?.active;
    check(c, 'adjudicator is active again', 'active', again === true ? 'active' : String(again), again === true);
    const held = await chain.readBlock(W);
    check(c, 'block W stays Delivered and held after the re-registration', 'Delivered, held', `${held.status}, ${held.held ? 'held' : 'not held'}`, held.status === 'Delivered' && held.held);
  });
}

async function report(ctx: Base): Promise<void> {
  const stored = await syncReceipts();
  writeFileSync(CSV_FILE, receiptsCsv());
  const ownerEnd = await balanceOf(ctx, ctx.owner);
  const ownerStart = BigInt(ctx.run.ownerStartMicroCcd ?? '0');
  console.log(`receipts synced: ${stored} new; CSV written to docs/e2e-receipts.csv`);
  console.log(`owner balance: ${formatCcd(ownerStart)} CCD before, ${formatCcd(ownerEnd)} CCD after, spent ${formatCcd(ownerStart - ownerEnd)} CCD`);
  console.log(`transactions in the run: ${ctx.run.txs.length}`);
  console.log('\n| Check | Expected | Got | Result |\n|---|---|---|---|');
  for (const c of ctx.run.checks) console.log(`| ${c.name} | ${c.expected} | ${c.got} | ${c.pass ? 'pass' : 'FAIL'} |`);
  const passed = ctx.run.checks.filter((c) => c.pass).length;
  console.log(`\n${passed} of ${ctx.run.checks.length} checks passed.`);
}

async function main(): Promise<void> {
  const phase = process.argv[2];
  if (phase === undefined || !PHASES.includes(phase)) throw new Error(`usage: npx tsx scripts/e2e-testnet.ts <${PHASES.join('|')}>`);
  const keystore = loadKeystore();
  const run = loadRun();
  const base: Base = {
    run,
    phase,
    owner: accountOf(keystore, 'owner').address,
    payee: accountOf(keystore, 'payee').address,
    adjudicator: accountOf(keystore, 'adjudicator').address,
    client: grpcClient(),
  };
  try {
    if (phase === 'setup') await withApi((api) => setup({ ...base, api }));
    if (phase === 'prepare') await withApi((api) => prepare({ ...base, api }));
    if (phase === 'after-judge') await withApi((api) => afterJudge({ ...base, api }));
    if (phase === 'window-open') await windowOpen(base);
    if (phase === 'window-revoke') await windowRevoke(base);
    if (phase === 'report') await report(base);
  } finally {
    saveRun(run);
  }
  const failed = run.checks.filter((c) => !c.pass).length;
  if (failed > 0) console.log(`${failed} check(s) failed in this run state.`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error(`e2e stopped: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
