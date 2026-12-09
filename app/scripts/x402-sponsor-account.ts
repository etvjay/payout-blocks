// Creates the x402 sponsor account (credential 5 of the testnet seed) and funds it from the payee account. Testnet only.
// Dry run by default: it derives the address, reads the chain, and prints the plan. Nothing is sent.
//   npx tsx scripts/x402-sponsor-account.ts           plan only
//   npx tsx scripts/x402-sponsor-account.ts --apply   creates the account if it is not on chain, then funds it from the payee.
//                                                     Run only with the owner's yes, after the plan has been shown.
// The keystore is not changed: the sponsor is not a v3 role. A re-run skips the creation when the account exists and
// funds it up to the target only.
import * as sdk from '@concordium/web-sdk';
import { ROLES, type Keystore, accountOf, grpcClient, loadKeystore } from '../src/config.ts';
import { isNotFound } from '../src/x402/chain-status.ts';
import { accountHoldsKey, publicKeyHexOf } from './x402-sponsor-key.ts';

/** The sponsor is credential 5 of the seed. Credentials 0 to 4 are the v3 accounts. */
export const SPONSOR_CREDENTIAL = 5;
/** The owner approved 20 CCD from the payee account for the sponsor. */
export const SPONSOR_TARGET_MICRO_CCD = 20_000_000n;
/** The payee keeps at least this much after the funding, so its own transactions still run. */
export const PAYEE_RESERVE_MICRO_CCD = 10_000_000n;
/** Allowance for the fee the payee pays on the transfer. The spike measured 5.17 CCD for a comparable transfer. */
export const FEE_ALLOWANCE_MICRO_CCD = 10_000_000n;

const WALLET_PROXY = 'https://wallet-proxy.testnet.concordium.com';

export type SponsorPlanInput = {
  /** Whether the sponsor address is already on chain. */
  onChain: boolean;
  /** The sponsor's balance in micro CCD. Not read when the account is not on chain. */
  sponsorMicroCcd: bigint;
  payeeMicroCcd: bigint;
  sponsorAddress: string;
  roleAddresses: readonly string[];
};

export type SponsorPlan = { createAccount: boolean; fundMicroCcd: bigint };

/**
 * What the run does: create the account when it is not on chain, then top it up to the target. Refuses a sponsor that is a v3
 * role account, and refuses funding that would leave the payee below its reserve after the fee allowance.
 */
export function planSponsorFunding(input: SponsorPlanInput): SponsorPlan {
  if (input.roleAddresses.includes(input.sponsorAddress)) {
    throw new Error(`${input.sponsorAddress} is a v3 role account; the sponsor must be a new account`);
  }
  const held = input.onChain ? input.sponsorMicroCcd : 0n;
  const fundMicroCcd = held >= SPONSOR_TARGET_MICRO_CCD ? 0n : SPONSOR_TARGET_MICRO_CCD - held;
  if (fundMicroCcd > 0n && input.payeeMicroCcd < fundMicroCcd + FEE_ALLOWANCE_MICRO_CCD + PAYEE_RESERVE_MICRO_CCD) {
    throw new Error('the payee cannot fund the sponsor and keep its 10 CCD reserve after the fee allowance');
  }
  return { createAccount: !input.onChain, fundMicroCcd };
}

/** The reason the sponsor may not be funded, or null when the account holds credential 5's key where the facilitator signs. */
export function sponsorKeyError(info: sdk.AccountInfo, seedHex: string, address: string): string | null {
  if (accountHoldsKey(info, publicKeyHexOf(seedHex, SPONSOR_CREDENTIAL))) return null;
  return `account ${address} does not hold credential ${SPONSOR_CREDENTIAL}'s key at on-chain credential 0; nothing was funded`;
}

type KeystoreWithIdentity = Keystore & { identityObject?: { v: number; value: unknown } };
type Payee = ReturnType<typeof accountOf>;
type Credential = Awaited<ReturnType<typeof sponsorCredential>>;

const log = (...args: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...args);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const hex = (hash: sdk.TransactionHash.Type) => sdk.TransactionHash.toHexString(hash);
const ccd = (micro: bigint) => `${micro / 1_000_000n}.${String(micro % 1_000_000n).padStart(6, '0')} CCD`;

/** The balance in micro CCD, or null when the node has never seen the address. */
async function balanceOf(client: sdk.ConcordiumGRPCWebClient, address: string): Promise<bigint | null> {
  try {
    const info = await client.getAccountInfo(sdk.AccountAddress.fromBase58(address));
    return BigInt(info.accountAmount.microCcdAmount);
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/** Builds credential 5 of the keystore's identity without sending it. The address is worked out here, before anything is sent. */
async function sponsorCredential(client: sdk.ConcordiumGRPCWebClient, ks: KeystoreWithIdentity) {
  if (!ks.identityObject) throw new Error('the keystore has no identity object');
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
      credNumber: SPONSOR_CREDENTIAL,
      seedAsHex: ks.seedHex,
      net: 'Testnet',
      identityIndex: 0,
    },
    expiry,
  );
  const unsigned = cdt.unsignedCdi as { values?: { credId?: string }; credId?: string };
  const address = sdk.getAccountAddress(unsigned.values?.credId ?? unsigned.credId ?? '').toString();
  return { cdt, expiry, address };
}

/** Waits for finalization, retrying a wait that times out. Returns the outcome the node reports. */
async function finalize(client: sdk.ConcordiumGRPCWebClient, hash: sdk.TransactionHash.Type): Promise<sdk.Upward<sdk.BlockItemSummary>> {
  for (let attempt = 0; attempt < 25; attempt++) {
    const result = await client.waitForTransactionFinalization(hash, 15_000).catch(() => null);
    if (result) return result.summary;
  }
  throw new Error(`transaction ${hex(hash)} did not finalize in time`);
}

/** Throws when the node refused the transaction. */
function assertAccepted(summary: sdk.Upward<sdk.BlockItemSummary>, hash: sdk.TransactionHash.Type): void {
  if (!sdk.isKnown(summary)) throw new Error(`transaction ${hex(hash)} has an outcome this SDK does not know`);
  if (sdk.isRejectTransaction(summary)) {
    throw new Error(`transaction ${hex(hash)} was refused: ${summary.rejectReason?.tag ?? 'no reason given'}`);
  }
}

/** A new account can take a moment to show, so this retries before it reports the account missing. */
async function waitOnChain(client: sdk.ConcordiumGRPCWebClient, address: string): Promise<boolean> {
  for (let attempt = 0; attempt < 6; attempt++) {
    if ((await balanceOf(client, address)) !== null) return true;
    await sleep(5_000);
  }
  return false;
}

/** Sends credential 5 and waits until the account is on chain. */
async function createSponsor(client: sdk.ConcordiumGRPCWebClient, ks: KeystoreWithIdentity, credential: Credential): Promise<void> {
  const wallet = sdk.ConcordiumHdWallet.fromHex(ks.seedHex, 'Testnet');
  const signingKey = wallet.getAccountSigningKey(0, 0, SPONSOR_CREDENTIAL).toString('hex');
  const signature = await sdk.signCredentialTransaction(credential.cdt, signingKey);
  const payload = sdk.serializeCredentialDeploymentPayload([signature], credential.cdt);
  const hash = await client.sendCredentialDeploymentTransaction(payload, credential.expiry);
  log('credential deployment sent:', hex(hash));
  assertAccepted(await finalize(client, hash), hash);
  if (!(await waitOnChain(client, credential.address))) {
    throw new Error(`account ${credential.address} is not on chain after ${hex(hash)}; check that transaction before running again`);
  }
  log('sponsor account created:', credential.address);
}

/** Sends the funding from the payee account to the sponsor and waits for finalization. */
async function fundSponsor(client: sdk.ConcordiumGRPCWebClient, payee: Payee, sponsorAddress: string, microCcd: bigint): Promise<void> {
  const sender = sdk.AccountAddress.fromBase58(payee.address);
  const { nonce } = await client.getNextAccountNonce(sender);
  const transaction = sdk.Transaction.transfer({
    toAddress: sdk.AccountAddress.fromBase58(sponsorAddress),
    amount: sdk.CcdAmount.fromMicroCcd(microCcd),
  })
    .addMetadata({ sender, nonce, expiry: sdk.TransactionExpiry.fromDate(new Date(Date.now() + 10 * 60 * 1000)) })
    .build();
  const signed = await sdk.Transaction.sign(transaction, payee.signer);
  const hash = await client.sendTransaction(sdk.Transaction.finalize(signed));
  log('funding sent:', ccd(microCcd), 'from the payee, transaction', hex(hash));
  assertAccepted(await finalize(client, hash), hash);
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const ks: KeystoreWithIdentity = loadKeystore();
  if (!/^[0-9a-fA-F]{128}$/.test(ks.seedHex)) throw new Error('the keystore seed must be 128 hex characters');
  const client = grpcClient();
  const payee = accountOf(ks, 'payee');
  const credential = await sponsorCredential(client, ks);
  const sponsorBefore = await balanceOf(client, credential.address);
  const payeeBefore = await balanceOf(client, payee.address);
  if (payeeBefore === null) throw new Error('the payee account is not on chain');
  const roleAddresses = ROLES.map((role) => ks.accounts[role]?.address).filter((address): address is string => address !== undefined);
  const plan = planSponsorFunding({
    onChain: sponsorBefore !== null,
    sponsorMicroCcd: sponsorBefore ?? 0n,
    payeeMicroCcd: payeeBefore,
    sponsorAddress: credential.address,
    roleAddresses,
  });
  log(`sponsor: credential ${SPONSOR_CREDENTIAL}, ${credential.address}, ${sponsorBefore === null ? 'not on chain' : `holds ${ccd(sponsorBefore)}`}`);
  log(`payee: ${payee.address}, holds ${ccd(payeeBefore)}`);
  log(`plan: ${plan.createAccount ? 'create the account' : 'account already on chain'}; ${plan.fundMicroCcd > 0n ? `fund ${ccd(plan.fundMicroCcd)} from the payee` : 'no funding needed'}`);
  if (!apply) {
    log('plan only: nothing was sent. Run with --apply only after the owner yes.');
    return;
  }
  if (plan.createAccount) {
    await createSponsor(client, ks, credential);
    log('payee after creation:', ccd((await balanceOf(client, payee.address)) ?? 0n));
  }
  if (plan.fundMicroCcd > 0n) {
    const problem = sponsorKeyError(await client.getAccountInfo(sdk.AccountAddress.fromBase58(credential.address)), ks.seedHex, credential.address);
    if (problem) throw new Error(problem);
    await fundSponsor(client, payee, credential.address, plan.fundMicroCcd);
  }
  const sponsorAfter = await balanceOf(client, credential.address);
  const payeeAfter = await balanceOf(client, payee.address);
  if (sponsorAfter === null || sponsorAfter < SPONSOR_TARGET_MICRO_CCD) {
    throw new Error(`sponsor holds ${sponsorAfter === null ? 'no account' : ccd(sponsorAfter)}, below the target; check the transactions before running again`);
  }
  log(`done: sponsor holds ${ccd(sponsorAfter)}; payee holds ${ccd(payeeAfter ?? 0n)}`);
}

if (import.meta.main) {
  main()
    .then(() => process.exit(0))
    .catch((error: unknown) => {
      console.error(`x402-sponsor-account failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    });
}
