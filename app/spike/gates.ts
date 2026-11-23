import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import * as sdk from '@concordium/web-sdk';

// Task 1 spike, Gates A and B. Testnet only. Throwaway probe; results go to spike/gates-results.json.
const GRPC = 'https://grpc.testnet.concordium.com';
const KEY_FILE = new URL('./keys/identity.keystore.json', import.meta.url);
const WASM_FILE = new URL('../../spike/contract/target/concordium/wasm32v1-none/release/payout_spike.wasm', import.meta.url);
const OUT_FILE = new URL('../../spike/gates-results.json', import.meta.url);
const DEPOSIT_MICRO = 100_000_000n; // 100 CCD
const PAY_MICRO = 10_000_000n; // 10 CCD

type Role = 'owner' | 'agent' | 'payee';
type Keystore = { seedHex: string; accounts: Record<Role, { credNumber: number; address: string }> };

const ks: Keystore = JSON.parse(readFileSync(KEY_FILE, 'utf8'));
const out: Record<string, any> = existsSync(OUT_FILE) ? JSON.parse(readFileSync(OUT_FILE, 'utf8')) : {};
const save = () => writeFileSync(OUT_FILE, JSON.stringify(out, null, 2));
const log = (...a: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

const client = new sdk.ConcordiumGRPCWebClient(GRPC, 20000);
const wallet = sdk.ConcordiumHdWallet.fromHex(ks.seedHex, 'Testnet');
const addr = (r: Role) => sdk.AccountAddress.fromBase58(ks.accounts[r].address);
const signer = (r: Role) =>
  sdk.buildBasicAccountSigner(wallet.getAccountSigningKey(0, 0, ks.accounts[r].credNumber).toString('hex'));
const expiry = () => sdk.TransactionExpiry.fromDate(new Date(Date.now() + 15 * 60_000));
const toJson = (v: unknown): any =>
  JSON.parse(
    JSON.stringify(v, (_k, x) =>
      typeof x === 'bigint' ? x.toString() : x instanceof Uint8Array ? Buffer.from(x).toString('hex') : x,
    ),
  );

async function balance(r: Role): Promise<bigint> {
  const info = await client.getAccountInfo(addr(r));
  return BigInt(info.accountAmount.microCcdAmount);
}
async function contractBalance(c: any): Promise<bigint> {
  const info: any = await client.getInstanceInfo(c);
  return BigInt(info.amount.microCcdAmount ?? info.amount);
}
async function finalize(hash: sdk.TransactionHash.Type) {
  for (let i = 0; i < 30; i++) {
    const s = await client.waitForTransactionFinalization(hash, 15000).catch(() => undefined);
    if (s) return s;
  }
  throw new Error(`not finalized: ${sdk.TransactionHash.toHexString(hash)}`);
}
function findKey(node: any, key: string): any {
  if (node && typeof node === 'object') {
    if (key in node) return node[key];
    for (const v of Object.values(node)) {
      const f = findKey(v, key);
      if (f !== undefined) return f;
    }
  }
  return undefined;
}
function hexRef(v: any): string | undefined {
  if (typeof v === 'string') return /^[0-9a-f]{64}$/.test(v) ? v : undefined;
  if (v && typeof v === 'object') {
    if (typeof v.buffer === 'string' && /^[0-9a-f]{64}$/.test(v.buffer)) return v.buffer;
    for (const x of Object.values(v)) {
      const h = hexRef(x);
      if (h) return h;
    }
  }
  return undefined;
}
async function meta(sender: Role) {
  return { sender: addr(sender), nonce: (await client.getNextAccountNonce(addr(sender))).nonce, expiry: expiry() };
}
async function submit(sender: Role, built: any, sponsor?: Role) {
  let signed = await sdk.Transaction.sign(built, signer(sender));
  if (sponsor) signed = await sdk.Transaction.sponsor(signed, signer(sponsor));
  const hash = await client.sendTransaction(sdk.Transaction.finalize(signed));
  const summary = toJson(await finalize(hash));
  const s = summary?.summary;
  const outcome = !s ? 'unknown' : s.transactionType === 'failed' ? 'reject' : 'success';
  return { hash: sdk.TransactionHash.toHexString(hash), summary, outcome, rejectReason: s?.rejectReason ?? null };
}
function callParam(to: string, micro: bigint) {
  const bytes = new Uint8Array(40);
  bytes.set(sdk.AccountAddress.toBuffer(sdk.AccountAddress.fromBase58(to)), 0);
  new DataView(bytes.buffer).setBigUint64(32, micro, true);
  return sdk.Parameter.fromBuffer(bytes.buffer);
}

// Step 1: deploy the cargo-concordium module (owner pays the fee).
if (!out.deploy) {
  const source = new Uint8Array(readFileSync(WASM_FILE));
  const versioned = source[0] === 0 && source[1] === 0 && source[2] === 0 && source[3] === 1;
  const built = sdk.Transaction.deployModule(versioned ? { source } : { source, version: 1 })
    .addMetadata(await meta('owner'))
    .build();
  const r = await submit('owner', built);
  out.deploy = {
    hash: r.hash,
    outcome: r.outcome,
    rejectReason: r.rejectReason,
    versioned,
    bytes: source.length,
    wasmSha256: createHash('sha256').update(source).digest('hex'),
    moduleRef: hexRef(findKey(r.summary, 'moduleDeployed')) ?? hexRef(findKey(r.summary, 'moduleRef')),
  };
  save();
  log('deploy', out.deploy.outcome, out.deploy.moduleRef ?? 'no module ref found');
  if (out.deploy.outcome !== 'success' || !out.deploy.moduleRef) {
    throw new Error(`deploy not usable; summary keys: ${Object.keys(r.summary?.summary ?? {}).join(',')}`);
  }
}

// Step 2: init with the owner as admin.
if (!out.init) {
  const built = sdk.Transaction.initContract(
    {
      amount: sdk.CcdAmount.zero(),
      moduleRef: sdk.ModuleReference.fromHexString(out.deploy.moduleRef),
      initName: sdk.ContractName.fromString('payout_spike'),
      param: sdk.Parameter.empty(),
    },
    sdk.Energy.create(30000),
  )
    .addMetadata(await meta('owner'))
    .build();
  const r = await submit('owner', built);
  const ci = findKey(r.summary, 'contractInitialized');
  out.init = {
    hash: r.hash,
    outcome: r.outcome,
    rejectReason: r.rejectReason,
    index: String(ci?.address?.index),
    subindex: String(ci?.address?.subindex ?? '0'),
  };
  save();
  log('init', out.init.outcome, out.init.index, out.init.subindex);
  if (out.init.outcome !== 'success' || !ci) throw new Error('init not usable');
}
const contract = sdk.ContractAddress.create(BigInt(out.init.index), BigInt(out.init.subindex));

// Step 3: deposit 100 CCD from the owner.
if (!out.deposit) {
  const built = sdk.Transaction.updateContract(
    {
      amount: sdk.CcdAmount.fromMicroCcd(DEPOSIT_MICRO),
      address: contract,
      receiveName: sdk.ReceiveName.fromString('payout_spike.deposit'),
      message: sdk.Parameter.empty(),
    },
    sdk.Energy.create(30000),
  )
    .addMetadata(await meta('owner'))
    .build();
  const r = await submit('owner', built);
  out.deposit = {
    hash: r.hash,
    outcome: r.outcome,
    rejectReason: r.rejectReason,
    contractBalanceMicro: (await contractBalance(contract)).toString(),
  };
  save();
  log('deposit', out.deposit.outcome, out.deposit.contractBalanceMicro);
  if (out.deposit.outcome !== 'success') throw new Error('deposit not usable');
}

// Step 4: non-admin (agent) pay attempt. Must be refused and must not move money.
if (!out.nonAdminPay) {
  const payeeBefore = await balance('payee');
  const contractBefore = await contractBalance(contract);
  const built = sdk.Transaction.updateContract(
    {
      amount: sdk.CcdAmount.zero(),
      address: contract,
      receiveName: sdk.ReceiveName.fromString('payout_spike.pay'),
      message: callParam(ks.accounts.payee.address, PAY_MICRO),
    },
    sdk.Energy.create(30000),
  )
    .addMetadata(await meta('agent'))
    .build();
  const r = await submit('agent', built);
  const payeeAfter = await balance('payee');
  out.nonAdminPay = {
    hash: r.hash,
    outcome: r.outcome,
    rejectReason: JSON.stringify(r.rejectReason),
    payeeDeltaMicro: (payeeAfter - payeeBefore).toString(),
    contractDeltaMicro: ((await contractBalance(contract)) - contractBefore).toString(),
  };
  save();
  log('nonAdminPay', out.nonAdminPay.outcome, out.nonAdminPay.payeeDeltaMicro);
}

// Step 5: admin (owner) pay of 10 CCD to the payee. Gate A.
if (!out.adminPay) {
  const payeeBefore = await balance('payee');
  const built = sdk.Transaction.updateContract(
    {
      amount: sdk.CcdAmount.zero(),
      address: contract,
      receiveName: sdk.ReceiveName.fromString('payout_spike.pay'),
      message: callParam(ks.accounts.payee.address, PAY_MICRO),
    },
    sdk.Energy.create(30000),
  )
    .addMetadata(await meta('owner'))
    .build();
  const r = await submit('owner', built);
  const payeeDelta = (await balance('payee')) - payeeBefore;
  out.adminPay = {
    hash: r.hash,
    outcome: r.outcome,
    rejectReason: JSON.stringify(r.rejectReason),
    payeeDeltaMicro: payeeDelta.toString(),
    expectedMicro: PAY_MICRO.toString(),
    pass: r.outcome === 'success' && payeeDelta === PAY_MICRO,
  };
  save();
  log('adminPay', out.adminPay.outcome, out.adminPay.payeeDeltaMicro);
}

// Step 6: sponsored call. The agent is the sender, the owner pays the fee. Gate B.
if (!out.sponsoredCall) {
  const agentBefore = await balance('agent');
  const ownerBefore = await balance('owner');
  const built = sdk.Transaction.updateContract(
    {
      amount: sdk.CcdAmount.zero(),
      address: contract,
      receiveName: sdk.ReceiveName.fromString('payout_spike.deposit'),
      message: sdk.Parameter.empty(),
    },
    sdk.Energy.create(30000),
  )
    .addSponsor(addr('owner'))
    .addMetadata(await meta('agent'))
    .build();
  const r = await submit('agent', built, 'owner');
  const agentDelta = (await balance('agent')) - agentBefore;
  const ownerDelta = (await balance('owner')) - ownerBefore;
  out.sponsoredCall = {
    hash: r.hash,
    outcome: r.outcome,
    rejectReason: JSON.stringify(r.rejectReason),
    summaryKeys: Object.keys(r.summary?.summary ?? {}).join(','),
    agentDeltaMicro: agentDelta.toString(),
    ownerDeltaMicro: ownerDelta.toString(),
    pass: r.outcome === 'success' && agentDelta === 0n && ownerDelta < 0n,
  };
  save();
  log('sponsoredCall', out.sponsoredCall.outcome, out.sponsoredCall.agentDeltaMicro, out.sponsoredCall.ownerDeltaMicro);
}

out.contractBalanceMicro = (await contractBalance(contract)).toString();
out.gateA = out.adminPay?.pass === true && out.nonAdminPay?.outcome === 'reject' && out.nonAdminPay?.payeeDeltaMicro === '0';
out.gateB = out.sponsoredCall?.pass === true;
save();
console.log(
  JSON.stringify(
    {
      deploy: { outcome: out.deploy.outcome, moduleRef: out.deploy.moduleRef, hash: out.deploy.hash },
      init: out.init,
      deposit: out.deposit,
      nonAdminPay: out.nonAdminPay,
      adminPay: out.adminPay,
      sponsoredCall: out.sponsoredCall,
      contractBalanceMicro: out.contractBalanceMicro,
      gateA: out.gateA,
      gateB: out.gateB,
    },
    null,
    2,
  ),
);
