// One-time setup of the five v3 role accounts on testnet. Run from app/.
//   npx tsx scripts/setup-roles.ts           plan only: reads the keystore and balances, sends nothing
//   npx tsx scripts/setup-roles.ts --apply   creates the release account (credential 4), rewrites the keystore's accounts to
//                                            the five roles, and funds release from the testnet drop. The old file is backed up.
// A re-run skips the creation when the release account exists, and only funds it. Judge B reuses the spare account at
// credential 2. The seed and the identity do not change. Testnet only.
import { chmodSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import * as sdk from '@concordium/web-sdk';
import { KEYSTORE_FILE, grpcClient, loadKeystore } from '../src/config.ts';
import { checkPlan, checkRoles, type Entry, RELEASE_CREDENTIAL, ROLE_PLAN, rolesFromPlan } from '../src/role-plan.ts';

const WALLET_PROXY = 'https://wallet-proxy.testnet.concordium.com';
const TARGET_MICRO_CCD = 100_000_000n;

type KeystoreFile = {
  seedHex: string;
  createdAt: string;
  identityObject: { v: number; value: unknown };
  accounts: Record<string, Entry>;
};

const apply = process.argv.includes('--apply');
const client = grpcClient();
const log = (...args: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...args);

async function micro(address: string): Promise<bigint> {
  const info = await client.getAccountInfo(sdk.AccountAddress.fromBase58(address));
  return BigInt(info.accountAmount.microCcdAmount);
}

async function waitFinal(hash: sdk.TransactionHash.Type): Promise<void> {
  for (let i = 0; i < 25; i++) {
    if (await client.waitForTransactionFinalization(hash, 15000).catch(() => null)) return;
  }
  throw new Error(`transaction ${sdk.TransactionHash.toHexString(hash)} not finalized in time`);
}

/** True once the account is on chain. A new account can take a moment to show, so this retries. */
async function onChain(address: string): Promise<boolean> {
  for (let i = 0; i < 6; i++) {
    if (await client.getAccountInfo(sdk.AccountAddress.fromBase58(address)).catch(() => undefined)) return true;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  return false;
}

const save = (file: string, ks: KeystoreFile) => writeFileSync(file, JSON.stringify(ks, null, 2), { mode: 0o600 });

/** Creates credential 4 on chain. Returns the keystore with the five roles, saved before anything is funded. */
async function createRelease(file: string, ks: KeystoreFile): Promise<KeystoreFile> {
  const backup = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  copyFileSync(file, backup);
  chmodSync(backup, 0o600);
  log('keystore backed up to', backup);

  const wallet = sdk.ConcordiumHdWallet.fromHex(ks.seedHex, 'Testnet');
  const providers = (await (await fetch(`${WALLET_PROXY}/v1/ip_info`)).json()) as Array<{ ipInfo: sdk.IpInfo }>;
  const provider = providers.find((p) => p.ipInfo.ipIdentity === 0);
  if (!provider) throw new Error('testnet identity provider 0 is not listed');
  const globalContext = await client.getCryptographicParameters();
  const ars: sdk.ArInfo[] = [];
  for await (const ar of client.getAnonymityRevokers()) ars.push(ar);
  const arsInfos = Object.fromEntries(ars.map((ar) => [String(ar.arIdentity), ar]));
  const expiry = sdk.TransactionExpiry.fromDate(new Date(Date.now() + 60 * 60 * 1000));
  const cdt = sdk.createCredentialPayload(
    {
      ipInfo: provider.ipInfo,
      globalContext,
      arsInfos,
      idObject: ks.identityObject.value as sdk.IdentityObjectV1,
      revealedAttributes: [],
      credNumber: RELEASE_CREDENTIAL,
      seedAsHex: ks.seedHex,
      net: 'Testnet',
      identityIndex: 0,
    },
    expiry,
  );
  // The address is worked out before anything is sent. A missing credential id stops the run here, with nothing on chain.
  const unsigned = cdt.unsignedCdi as { values?: { credId?: string }; credId?: string };
  const address = sdk.getAccountAddress(unsigned.values?.credId ?? unsigned.credId ?? '').toString();
  const signingKey = wallet.getAccountSigningKey(0, 0, RELEASE_CREDENTIAL).toString('hex');
  const sig = await sdk.signCredentialTransaction(cdt, signingKey);
  const txHash = await client.sendCredentialDeploymentTransaction(sdk.serializeCredentialDeploymentPayload([sig], cdt), expiry);
  const txHex = sdk.TransactionHash.toHexString(txHash);
  log('release credential sent, transaction', txHex, 'account', address);
  await waitFinal(txHash);
  if (!(await onChain(address))) {
    throw new Error(`account ${address} is not on chain after transaction ${txHex}; check that transaction before running again`);
  }
  log('release account created');

  const next: KeystoreFile = {
    ...ks,
    accounts: rolesFromPlan(ks.accounts, { credNumber: RELEASE_CREDENTIAL, address, credTx: txHex }),
  };
  save(file, next);
  log('keystore rewritten with the five roles');
  return next;
}

/** Asks the testnet drop for CCD until the account holds the target. Returns the balance. */
async function fund(address: string): Promise<bigint> {
  let balance = await micro(address);
  for (let i = 0; i < 10 && balance < TARGET_MICRO_CCD; i++) {
    const response = await fetch(`${WALLET_PROXY}/v0/testnetGTUDrop/${address}`, {
      method: 'PUT',
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await response.json().catch(() => ({}))) as { submissionId?: string };
    if (!body.submissionId) {
      log('drop refused, HTTP', response.status);
      break;
    }
    await waitFinal(sdk.TransactionHash.fromHexString(body.submissionId)).catch(() => null);
    balance = await micro(address);
    log('release balance (micro CCD):', balance.toString());
  }
  return balance;
}

async function main(): Promise<void> {
  const file = KEYSTORE_FILE;
  let ks = JSON.parse(readFileSync(file, 'utf8')) as KeystoreFile;
  checkPlan(ks);
  for (const row of ROLE_PLAN) {
    const address = row.address ?? ks.accounts[row.role]?.address;
    if (!address) log(row.role, `credential ${row.credNumber}, new account (created by --apply)`);
    else log(row.role, `credential ${row.credNumber}, ${address}, ${await micro(address)} micro CCD`);
  }
  if (!apply) {
    log('plan only. Run with --apply to create the release account and rewrite the keystore.');
    return;
  }

  if (ks.accounts.release) {
    log('the keystore already has a release account; funding it only');
  } else {
    ks = await createRelease(file, ks);
  }
  checkRoles(ks.accounts);
  const balance = await fund(ks.accounts.release.address);
  checkRoles(loadKeystore(file).accounts);
  if (balance < TARGET_MICRO_CCD) {
    throw new Error(`release holds ${balance} micro CCD, below the ${TARGET_MICRO_CCD} target; fund it and run again`);
  }
  log('keystore check: five distinct role accounts match the plan; release holds', balance.toString(), 'micro CCD');
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error('setup failed:', error instanceof Error ? error.message : error);
    process.exit(1);
  });
