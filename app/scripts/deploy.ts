// Deploys payout_blocks v3 to testnet. It initialises the contract with the owner as admin, the per-block maximum, the
// daily cap, and the verifier key derived from VERIFIER_SEED_HEX. It records the result in DEPLOY_FILE
// (deploy/testnet-v3.json). Testnet only. Run from app/, with the seed read from its file and never printed:
//   export VERIFIER_SEED_HEX="$(cat keys/verifier.seed)"; npx tsx scripts/deploy.ts   deploy and record (refuses when the record exists)
//   npx tsx scripts/deploy.ts --check                                                 read the deployed contract back and compare it with the record
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import * as sdk from '@concordium/web-sdk';
import { verifierPublicKey } from '../src/attestation.ts';
import { readStateFrom, type ContractState } from '../src/chain.ts';
import { stateProblems } from '../src/deploy-check.ts';
import {
  CHAIN_ID,
  CONTRACT_NAME,
  DAILY_CAP_MICRO_CCD,
  DEPLOY_FILE,
  MODULE_FILE,
  PER_BLOCK_MAX_MICRO_CCD,
  POLICY_VERSION,
  VERIFIER_SEED_HEX,
  accountOf,
  grpcClient,
  loadDeployRecord,
  loadKeystore,
  type DeployRecord,
} from '../src/config.ts';
import { encodeInitParams } from '../src/encoding.ts';

type Built = Parameters<typeof sdk.Transaction.sign>[0];
type Signer = Parameters<typeof sdk.Transaction.sign>[1];

const log = (...args: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...args);
const client = grpcClient();

/** The value stored under `key` anywhere in a JSON-like tree. */
function findKey(node: unknown, key: string): unknown {
  if (node && typeof node === 'object') {
    if (key in node) return (node as Record<string, unknown>)[key];
    for (const value of Object.values(node)) {
      const found = findKey(value, key);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** The first 64-character hex string in a subtree. Only used inside a known key such as moduleDeployed. */
function firstHex64(node: unknown): string | undefined {
  if (typeof node === 'string') return /^[0-9a-f]{64}$/.test(node) ? node : undefined;
  if (node && typeof node === 'object') {
    for (const value of Object.values(node)) {
      const found = firstHex64(value);
      if (found) return found;
    }
  }
  return undefined;
}

async function meta(sender: string) {
  const address = sdk.AccountAddress.fromBase58(sender);
  return {
    sender: address,
    nonce: (await client.getNextAccountNonce(address)).nonce,
    expiry: sdk.TransactionExpiry.fromDate(new Date(Date.now() + 15 * 60_000)),
  };
}

/** Signs and sends a transaction, waits for finalisation, and returns the summary as plain JSON. */
async function submit(built: Built, signer: Signer) {
  const signed = await sdk.Transaction.sign(built, signer);
  const hash = await client.sendTransaction(sdk.Transaction.finalize(signed));
  let summary: Awaited<ReturnType<typeof client.waitForTransactionFinalization>> | undefined;
  for (let i = 0; i < 30 && !summary; i++) {
    summary = await client.waitForTransactionFinalization(hash, 15000).catch(() => undefined);
  }
  if (!summary) throw new Error(`not finalized: ${sdk.TransactionHash.toHexString(hash)}`);
  const json = JSON.parse(
    JSON.stringify(summary, (_key, value) =>
      typeof value === 'bigint' ? value.toString() : value instanceof Uint8Array ? Buffer.from(value).toString('hex') : value,
    ),
  );
  return { hash: sdk.TransactionHash.toHexString(hash), failed: json.summary?.transactionType === 'failed', json };
}

async function deploy(): Promise<void> {
  if (existsSync(DEPLOY_FILE)) {
    throw new Error(`${DEPLOY_FILE} already exists. The contract is deployed; delete the file only to redeploy.`);
  }
  if (VERIFIER_SEED_HEX === '') throw new Error('VERIFIER_SEED_HEX is not set; export it from keys/verifier.seed first');
  const ks = loadKeystore();
  const owner = accountOf(ks, 'owner');
  const payee = accountOf(ks, 'payee');
  const judgeA = accountOf(ks, 'judgeA');
  const judgeB = accountOf(ks, 'judgeB');
  const release = accountOf(ks, 'release');
  // The contract refuses a payee that is the admin or a judge, so the five roles must be five accounts.
  const distinct = new Set([owner, payee, judgeA, judgeB, release].map((account) => account.address));
  if (distinct.size !== 5) throw new Error('the owner, payee, judgeA, judgeB, and release keystore accounts must all differ');
  const verifierKey = verifierPublicKey(VERIFIER_SEED_HEX);

  const source = new Uint8Array(readFileSync(MODULE_FILE));
  const versioned = source[0] === 0 && source[1] === 0 && source[2] === 0 && source[3] === 1;
  const moduleSha256 = createHash('sha256').update(source).digest('hex');
  log(`module ${source.length} bytes, sha256 ${moduleSha256}, versioned ${versioned}`);

  const deployed = await submit(
    sdk.Transaction.deployModule(versioned ? { source } : { source, version: 1 }).addMetadata(await meta(owner.address)).build(),
    owner.signer,
  );
  const moduleRef = firstHex64(findKey(deployed.json, 'moduleDeployed'));
  if (deployed.failed || !moduleRef) {
    throw new Error(`module deploy failed: ${JSON.stringify(deployed.json.summary ?? deployed.json)}`);
  }
  log(`module deployed ${moduleRef} in ${deployed.hash}`);

  const initParams = encodeInitParams({
    admin: owner.address,
    policyVersion: POLICY_VERSION,
    perBlockMaxMicroCcd: PER_BLOCK_MAX_MICRO_CCD,
    dailyCapMicroCcd: DAILY_CAP_MICRO_CCD,
    verifierKey,
  });
  const initialized = await submit(
    sdk.Transaction.initContract(
      {
        amount: sdk.CcdAmount.zero(),
        moduleRef: sdk.ModuleReference.fromHexString(moduleRef),
        initName: sdk.ContractName.fromString(CONTRACT_NAME),
        param: sdk.Parameter.fromBuffer(new Uint8Array(initParams).buffer),
      },
      sdk.Energy.create(60000),
    )
      .addMetadata(await meta(owner.address))
      .build(),
    owner.signer,
  );
  const init = findKey(initialized.json, 'contractInitialized') as
    | { address: { index: number | string; subindex: number | string } }
    | undefined;
  if (initialized.failed || !init) {
    throw new Error(`init failed: ${JSON.stringify(initialized.json.summary ?? initialized.json)}`);
  }
  const contractIndex = Number(init.address.index);
  const contractSubindex = Number(init.address.subindex);
  const record: DeployRecord = {
    network: 'testnet',
    chainId: CHAIN_ID,
    moduleRef,
    moduleSha256,
    contractIndex,
    contractSubindex,
    contractAddress: `<${contractIndex},${contractSubindex}>`,
    admin: owner.address,
    payee: payee.address,
    judgeA: judgeA.address,
    judgeB: judgeB.address,
    release: release.address,
    policyVersion: POLICY_VERSION,
    perBlockMaxMicroCcd: Number(PER_BLOCK_MAX_MICRO_CCD),
    dailyCapMicroCcd: Number(DAILY_CAP_MICRO_CCD),
    verifierKeyPublic: verifierKey,
    deployTx: deployed.hash,
    initTx: initialized.hash,
  };
  writeFileSync(DEPLOY_FILE, `${JSON.stringify(record, null, 2)}\n`);
  log(`contract initialised ${record.contractAddress} in ${initialized.hash}; wrote ${DEPLOY_FILE}`);

  const problems = await verify(record);
  if (problems.length > 0) throw new Error(`post-deploy check failed: ${problems.join('; ')}`);
}

/** Reads the deployed contract back and returns every mismatch with the record. */
async function verify(record: DeployRecord): Promise<string[]> {
  const contract = sdk.ContractAddress.create(BigInt(record.contractIndex), BigInt(record.contractSubindex));
  const info = await client.getInstanceInfo(contract);
  const problems: string[] = [];
  const sourceModule = sdk.ModuleReference.toHexString(info.sourceModule);
  if (sourceModule !== record.moduleRef) problems.push(`source module ${sourceModule} differs from the record`);
  const owner = sdk.AccountAddress.toBase58(info.owner);
  if (owner !== record.admin) problems.push(`instance owner ${owner} is not the admin account`);

  let state: ContractState;
  try {
    state = await readStateFrom(client, contract);
  } catch (error) {
    problems.push(`state does not read as v3: ${error instanceof Error ? error.message : String(error)}`);
    return problems;
  }
  log(`on chain: name ${info.name}, source ${sourceModule}, owner ${owner}`);
  log(
    `state: policy ${state.policyVersion}, paused until ${state.pausedUntil?.toISOString() ?? 'none'}, ` +
      `per block ${state.perBlockMaxMicroCcd} micro CCD, daily cap ${state.dailyCapMicroCcd} micro CCD, ` +
      `judges ${state.adjudicators.length}, blocks ${state.blocks.length}, next id ${state.nextId}`,
  );
  // Before the first block, the judges must be the two in the record. After that, the owner may have paused the contract
  // or changed its judges, so only the settings fixed at deploy are checked.
  problems.push(...stateProblems(state, record, { fresh: state.nextId === 0 }));
  return problems;
}

async function main(): Promise<void> {
  if (process.argv.includes('--check')) {
    const record = loadDeployRecord();
    const problems = await verify(record);
    if (problems.length > 0) {
      console.error('check failed:', problems.join('; '));
      process.exit(1);
    }
    log(`check passed: the chain matches ${DEPLOY_FILE}`);
    return;
  }
  await deploy();
}

main().catch((error: unknown) => {
  console.error('deploy step failed:', error instanceof Error ? error.message : error);
  process.exit(1);
});
