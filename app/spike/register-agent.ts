import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import * as sdk from '@concordium/web-sdk';

// Task 1 step 3: register the test agent in the testnet CIS-8004 registry, then run the public badge check.
// No agent card is pinned here: hosting a card at a public URL needs the user's approval. Testnet only.
const GRPC = 'https://grpc.testnet.concordium.com';
const MCP = 'https://agent-registry-mcp.concordium.com';
const KEY_FILE = new URL('./keys/identity.keystore.json', import.meta.url);
const OUT_FILE = new URL('../../spike/registry-results.json', import.meta.url);
const REGISTRY = sdk.ContractAddress.create(12802n, 0n);

type Keystore = { seedHex: string; accounts: Record<string, { credNumber: number; address: string }> };
const ks: Keystore = JSON.parse(readFileSync(KEY_FILE, 'utf8'));
const out: Record<string, any> = existsSync(OUT_FILE) ? JSON.parse(readFileSync(OUT_FILE, 'utf8')) : {};
const save = () => writeFileSync(OUT_FILE, JSON.stringify(out, null, 2));

const client = new sdk.ConcordiumGRPCWebClient(GRPC, 20000);
const wallet = sdk.ConcordiumHdWallet.fromHex(ks.seedHex, 'Testnet');
const agent = ks.accounts.agent;
const agentAddr = sdk.AccountAddress.fromBase58(agent.address);
const signer = sdk.buildBasicAccountSigner(wallet.getAccountSigningKey(0, 0, agent.credNumber).toString('hex'));
const toJson = (v: unknown): any =>
  JSON.parse(
    JSON.stringify(v, (_k, x) =>
      typeof x === 'bigint' ? x.toString() : x instanceof Uint8Array ? Buffer.from(x).toString('hex') : x,
    ),
  );

if (!out.register) {
  const info: any = await client.getInstanceInfo(REGISTRY);
  // The SDK returns ReceiveName objects; String() gives the CIS-8004.<name> form.
  const names = (info.methods ?? []).map((m: unknown) => String(m));
  const receiveName = names.find((m: string) => m === 'CIS-8004.register');
  if (!receiveName) throw new Error(`no register method in: ${names.join(', ')}`);
  // RegisterParam with no agent_uri, no metadata_hash, no external_reference and no initial metadata:
  // three absent options (0x00 each) and a 4-byte count of zero.
  const built = sdk.Transaction.updateContract(
    {
      amount: sdk.CcdAmount.zero(),
      address: REGISTRY,
      receiveName: sdk.ReceiveName.fromString(receiveName),
      message: sdk.Parameter.fromBuffer(new Uint8Array(7).buffer),
    },
    sdk.Energy.create(60000),
  )
    .addMetadata({
      sender: agentAddr,
      nonce: (await client.getNextAccountNonce(agentAddr)).nonce,
      expiry: sdk.TransactionExpiry.fromDate(new Date(Date.now() + 15 * 60_000)),
    })
    .build();
  const hash = await client.sendTransaction(sdk.Transaction.finalize(await sdk.Transaction.sign(built, signer)));
  let summary: any;
  for (let i = 0; i < 30 && !summary; i++) {
    summary = await client.waitForTransactionFinalization(hash, 15000).catch(() => undefined);
  }
  if (!summary) throw new Error('register not finalized');
  const s = toJson(summary).summary;
  out.register = {
    method: receiveName,
    hash: sdk.TransactionHash.toHexString(hash),
    outcome: s?.transactionType === 'failed' ? 'reject' : 'success',
    rejectReason: s?.rejectReason ?? null,
    events: s?.events ?? [],
  };
  save();
  console.log('register', out.register.outcome, out.register.hash);
}

// Public badge check for the account, then for each badge the account owns.
const acct = await fetch(`${MCP}/v1/check-badge/${agent.address}?network=testnet`).then((r) => r.json());
out.accountBadges = acct;
save();
console.log('account badges response:', JSON.stringify(acct).slice(0, 1200));
const badges = [...new Set([...JSON.stringify(acct).matchAll(/"((?:[1-9A-HJ-NP-Za-km-z]){15,30})"/g)].map((m) => m[1]))];
out.badgeChecks = {};
for (const b of badges) {
  const check = await fetch(`${MCP}/v1/check-badge/${b}?network=testnet`).then((r) => r.json());
  out.badgeChecks[b] = check;
  console.log('badge check', b, JSON.stringify(check).slice(0, 1200));
}
save();
