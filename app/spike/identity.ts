import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as sdk from '@concordium/web-sdk';

// Testnet only. Issues one testnet identity from the testnet identity provider (ipIdentity 0)
// through the public wallet-proxy flow. The provider's form asks for no personal details here.
const GRPC = 'https://grpc.testnet.concordium.com';
const WALLET_PROXY = 'https://wallet-proxy.testnet.concordium.com';
const REDIRECT = 'https://wallet.testnet.concordium.com/callback';
const KEY_DIR = new URL('./keys/', import.meta.url);
const KEY_FILE = new URL('./keys/identity.keystore.json', import.meta.url);

type Keystore = { seedHex: string; createdAt: string; identityObject?: unknown };
type ProviderEntry = { ipInfo: sdk.IpInfo; metadata: { issuanceStart: string } };

const log = (...a: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

async function main(): Promise<void> {
  mkdirSync(KEY_DIR, { recursive: true });
  const ks: Keystore = existsSync(KEY_FILE)
    ? JSON.parse(readFileSync(KEY_FILE, 'utf8'))
    : { seedHex: randomBytes(64).toString('hex'), createdAt: new Date().toISOString() };
  if (ks.identityObject) {
    log('identity already issued; keystore kept');
    return;
  }

  const client = new sdk.ConcordiumGRPCWebClient(GRPC, 20000);
  const providers = (await (await fetch(`${WALLET_PROXY}/v1/ip_info`)).json()) as ProviderEntry[];
  const p0 = providers.find((p) => p.ipInfo.ipIdentity === 0);
  if (!p0) throw new Error('testnet identity provider 0 not listed');

  const globalContext = await client.getCryptographicParameters();
  const ars: sdk.ArInfo[] = [];
  for await (const ar of client.getAnonymityRevokers()) ars.push(ar);
  const arsInfos = Object.fromEntries(ars.map((ar) => [String(ar.arIdentity), ar]));

  const idReq = sdk.createIdentityRequest({
    ipInfo: p0.ipInfo,
    globalContext,
    arsInfos,
    arThreshold: ars.length,
    seed: ks.seedHex,
    net: 'Testnet',
    identityIndex: 0,
  });

  // 1. Open the provider's issuance page and follow redirects to the verifier form.
  let url = `${p0.metadata.issuanceStart}?${new URLSearchParams({
    scope: 'identity',
    response_type: 'code',
    redirect_uri: REDIRECT,
    state: JSON.stringify({ idObjectRequest: idReq }),
  })}`;
  let verifierPage: string | null = null;
  for (let hop = 0; hop < 6 && !verifierPage; hop++) {
    const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20000) });
    if (r.status === 200) { verifierPage = url; break; }
    const loc = r.headers.get('location') ?? '';
    if (!loc) break;
    url = loc.startsWith('http') ? loc : new URL(loc, url).toString();
  }
  if (!verifierPage) throw new Error('no verifier page');

  // 2. Submit the form with the provider's own default values, plus a placeholder expiry.
  const page = await (await fetch(verifierPage)).text();
  const fields: Record<string, string> = {};
  for (const m of page.matchAll(/<input[^>]*>/gi)) {
    const name = /name="([^"]+)"/.exec(m[0])?.[1];
    const value = /value="([^"]*)"/.exec(m[0])?.[1] ?? '';
    if (name && !['fail', 'submit', 'expiry'].includes(name)) fields[name] = value;
  }
  fields.expiry = '2030-12';
  const action = /action="([^"]+)"/.exec(page)?.[1];
  if (!action) throw new Error('verifier form has no action');
  const postUrl = new URL(action, verifierPage).toString();
  const post = await fetch(postUrl, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
    signal: AbortSignal.timeout(30000),
  });

  // 3. Find the code_uri the provider redirects to.
  let next = post.headers.get('location');
  let codeUri: string | null = null;
  for (let hop = 0; hop < 6 && !codeUri && next; hop++) {
    const m = decodeURIComponent(next).match(/code_uri=(https?:\/\/[^\s&#]+)/);
    if (m) { codeUri = m[1]; break; }
    const r2 = await fetch(next.startsWith('http') ? next : new URL(next, postUrl), { redirect: 'manual', signal: AbortSignal.timeout(20000) });
    next = r2.headers.get('location');
  }
  if (!codeUri) throw new Error('no code_uri after form POST');

  // 4. Poll until the identity object is issued.
  let identityObject: unknown = null;
  for (let i = 0; i < 60 && !identityObject; i++) {
    const s = await (await fetch(codeUri, { signal: AbortSignal.timeout(15000) })).json().catch(() => ({ status: 'pending' }));
    if (s.status === 'done') identityObject = s.token.identityObject;
    else await new Promise((r) => setTimeout(r, 3000));
  }
  if (!identityObject) throw new Error('identity object not issued in time');

  ks.identityObject = identityObject;
  writeFileSync(KEY_FILE, JSON.stringify(ks, null, 2), { mode: 0o600 });
  log('testnet identity issued and stored in keys/identity.keystore.json (seed not printed)');
}

main().catch((e) => { console.error('identity step failed:', e instanceof Error ? e.message : e); process.exit(1); });
