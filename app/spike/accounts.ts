import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import * as sdk from '@concordium/web-sdk';

// Testnet only. Creates owner (credential 0), agent (1), payee (2) and adjudicator (3) accounts from the one
// testnet identity, then funds each from the testnet drop until it holds the target amount.
const GRPC = 'https://grpc.testnet.concordium.com';
const WALLET_PROXY = 'https://wallet-proxy.testnet.concordium.com';
const KEY_FILE = new URL('./keys/identity.keystore.json', import.meta.url);
const TARGET_MICRO_CCD = 100_000_000n; // 100 CCD per account

type Keystore = {
  seedHex: string;
  createdAt: string;
  identityObject?: { v: number; value: unknown };
  accounts?: Record<string, { credNumber: number; address: string; credTx: string }>;
};
type ProviderEntry = { ipInfo: sdk.IpInfo; metadata: { issuanceStart: string } };

const ROLES = ['owner', 'agent', 'payee', 'adjudicator'] as const;
const log = (...a: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const save = (ks: Keystore) => writeFileSync(KEY_FILE, JSON.stringify(ks, null, 2), { mode: 0o600 });

async function waitFinal(client: sdk.ConcordiumGRPCWebClient, hash: sdk.TransactionHash.Type): Promise<string> {
  for (let i = 0; i < 25; i++) {
    const s = await client.waitForTransactionFinalization(hash, 15000).catch(() => null);
    if (s) return 'finalized';
  }
  throw new Error('transaction not finalized in time');
}

async function main(): Promise<void> {
  if (!existsSync(KEY_FILE)) throw new Error('run identity.ts first');
  const ks: Keystore = JSON.parse(readFileSync(KEY_FILE, 'utf8'));
  if (!ks.identityObject) throw new Error('identity missing in keystore');
  ks.accounts ??= {};
  const client = new sdk.ConcordiumGRPCWebClient(GRPC, 20000);
  const wallet = sdk.ConcordiumHdWallet.fromHex(ks.seedHex, 'Testnet');
  const providers = (await (await fetch(`${WALLET_PROXY}/v1/ip_info`)).json()) as ProviderEntry[];
  const p0 = providers.find((p) => p.ipInfo.ipIdentity === 0);
  if (!p0) throw new Error('testnet identity provider 0 not listed');
  const globalContext = await client.getCryptographicParameters();
  const ars: sdk.ArInfo[] = [];
  for await (const ar of client.getAnonymityRevokers()) ars.push(ar);
  const arsInfos = Object.fromEntries(ars.map((ar) => [String(ar.arIdentity), ar]));

  for (const [credNumber, role] of ROLES.entries()) {
    if (ks.accounts[role]) { log(role, 'exists:', ks.accounts[role].address); continue; }
    const expiry = sdk.TransactionExpiry.fromDate(new Date(Date.now() + 60 * 60 * 1000));
    const cdt = sdk.createCredentialPayload({
      ipInfo: p0.ipInfo,
      globalContext,
      arsInfos,
      idObject: ks.identityObject.value as sdk.IdentityObjectV1,
      revealedAttributes: [],
      credNumber,
      seedAsHex: ks.seedHex,
      net: 'Testnet',
      identityIndex: 0,
    }, expiry);
    const signingKey = wallet.getAccountSigningKey(0, 0, credNumber).toString('hex');
    const sig = await sdk.signCredentialTransaction(cdt, signingKey);
    const payload = sdk.serializeCredentialDeploymentPayload([sig], cdt);
    const txHash = await client.sendCredentialDeploymentTransaction(payload, expiry);
    const outcome = await waitFinal(client, txHash);
    const credId = (cdt.unsignedCdi as { values?: { credId?: string }; credId?: string }).values?.credId
      ?? (cdt.unsignedCdi as { credId?: string }).credId ?? '';
    const address = sdk.getAccountAddress(credId).toString();
    await client.getAccountInfo(sdk.AccountAddress.fromBase58(address)); // throws if the account is not on chain
    ks.accounts[role] = { credNumber, address, credTx: sdk.TransactionHash.toHexString(txHash) };
    save(ks);
    log(role, 'account created:', address, 'outcome:', outcome);
  }

  for (const role of ROLES) {
    const acc = ks.accounts[role];
    let info = await client.getAccountInfo(sdk.AccountAddress.fromBase58(acc.address));
    let micro = BigInt(info.accountAmount.microCcdAmount);
    for (let i = 0; i < 10 && micro < TARGET_MICRO_CCD; i++) {
      const r = await fetch(`${WALLET_PROXY}/v0/testnetGTUDrop/${acc.address}`, { method: 'PUT', signal: AbortSignal.timeout(20000) });
      const j = (await r.json().catch(() => ({}))) as { submissionId?: string };
      if (!j.submissionId) { log(role, 'drop refused, HTTP', r.status); break; }
      await waitFinal(client, sdk.TransactionHash.fromHexString(j.submissionId)).catch(() => null);
      info = await client.getAccountInfo(sdk.AccountAddress.fromBase58(acc.address));
      micro = BigInt(info.accountAmount.microCcdAmount);
    }
    log(role, 'balance (micro CCD):', String(micro));
  }
  log('done; seed and identity stay in keys/identity.keystore.json');
}

main().catch((e) => { console.error('accounts step failed:', e instanceof Error ? e.message : e); process.exit(1); });
