// Pins the agent card's SHA-256 on the CIS-8004 registry, so the Verified by Concordium badge can become valid.
// Usage: npx tsx scripts/pin-agent-card.ts <agent_uri> [--send]
// Without --send it checks the hosted card and the registry's call, prints the result, and sends nothing.
// With --send it sends one setAgentURI transaction from the payee account, which owns the badge.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as sdk from '@concordium/web-sdk';
import { accountOf, grpcClient, loadKeystore } from '../src/config.ts';

const REGISTRY = 'https://agent-registry-mcp.concordium.com';
const BADGE = 'JyP9VsLzkvyGx1Ti9UY4V';
const TOKEN_ID = 1385n;
const CIS8004 = { index: 12802n, subindex: 0n };
const CALL_ENERGY = 60_000;
const CARD = new URL('../../deploy/agent-card.json', import.meta.url);

const args = process.argv.slice(2);
const send = args.includes('--send');
const agentUri = args.find((arg) => !arg.startsWith('--'));
if (!agentUri) throw new Error('usage: npx tsx scripts/pin-agent-card.ts <agent_uri> [--send]');
new URL(agentUri); // throws if the argument is not a URL

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** setAgentURI as CIS-8004 reads it: token id (tag 8, 8 bytes LE), Some(uri) (tag 1, u32 length, bytes), Some(hash) (tag 1, 32 bytes). */
function expectedParameter(uri: string, hashHex: string): string {
  const uriBytes = Buffer.from(uri, 'utf8');
  const tokenId = Buffer.alloc(8);
  tokenId.writeBigUInt64LE(TOKEN_ID);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(uriBytes.length);
  return Buffer.concat([
    Buffer.from([8]), tokenId,
    Buffer.from([1]), length, uriBytes,
    Buffer.from([1]), Buffer.from(hashHex, 'hex'),
  ]).toString('hex');
}

const localHash = sha256(readFileSync(CARD));
// In v3 the badge owner is the worker, which the keystore keeps as the payee account.
const agent = accountOf(loadKeystore(), 'payee');

// 1. The bytes served at agent_uri must hash to the local card.
const served = await fetch(agentUri);
if (!served.ok) throw new Error(`agent_uri answered HTTP ${served.status}`);
const servedHash = sha256(new Uint8Array(await served.arrayBuffer()));
if (servedHash !== localHash) {
  throw new Error(`served bytes hash to ${servedHash}, but deploy/agent-card.json hashes to ${localHash}`);
}

// 2. The badge's owner on chain must be the account that signs.
const badge = await (await fetch(`${REGISTRY}/v1/check-badge/${BADGE}?network=testnet`)).json();
if (badge.on_chain?.owner_account !== agent.address) {
  throw new Error(`the badge owner is ${badge.on_chain?.owner_account}, not ${agent.address}`);
}

// 3. The registry's call must be the call we expect, byte for byte.
const callUrl = new URL(`${REGISTRY}/v1/build-set-agent-uri/${BADGE}`);
callUrl.search = new URLSearchParams({
  network: 'testnet',
  metadata_hash_hex: localHash,
  agent_uri: agentUri,
  sender: agent.address,
}).toString();
const call = await (await fetch(callUrl)).json();
const parameter = expectedParameter(agentUri, localHash);
const matches =
  call.receive_name === 'CIS-8004.setAgentURI' &&
  call.contract_address?.index === Number(CIS8004.index) &&
  call.contract_address?.subindex === Number(CIS8004.subindex) &&
  call.sender === agent.address &&
  call.parameter_hex === parameter;
if (!matches) {
  throw new Error(`the registry's call differs from the expected call: ${JSON.stringify(call).slice(0, 400)}`);
}
console.log(JSON.stringify({ checks: 'passed', agentUri, metadataHash: localHash, sender: agent.address, receiveName: call.receive_name }));

if (!send) {
  console.log('dry run: nothing sent. Run again with --send to pin the hash on testnet.');
  process.exit(0);
}

// 4. One transaction from the agent account. The agent pays its own fee.
const client = grpcClient();
const sender = sdk.AccountAddress.fromBase58(agent.address);
const { nonce } = await client.getNextAccountNonce(sender);
const transaction = sdk.Transaction.updateContract(
  {
    amount: sdk.CcdAmount.zero(),
    address: sdk.ContractAddress.create(CIS8004.index, CIS8004.subindex),
    receiveName: sdk.ReceiveName.fromString(call.receive_name),
    message: sdk.Parameter.fromBuffer(new Uint8Array(Buffer.from(parameter, 'hex')).buffer),
  },
  sdk.Energy.create(CALL_ENERGY),
)
  .addMetadata({ sender, nonce, expiry: sdk.TransactionExpiry.fromDate(new Date(Date.now() + 15 * 60_000)) })
  .build();
const hash = await client.sendTransaction(sdk.Transaction.finalize(await sdk.Transaction.sign(transaction, agent.signer)));
const { summary } = await client.waitForTransactionFinalization(hash, 300_000);
if (!sdk.isKnown(summary)) throw new Error('the transaction has an outcome this SDK does not know');
if (sdk.isRejectTransaction(summary)) throw new Error(`the registry refused the call: ${String(summary.rejectReason?.tag)}`);
console.log(JSON.stringify({ transaction: sdk.TransactionHash.toHexString(hash), outcome: 'finalized' }));

// 5. Ask the registry again. Its index can lag behind finalization, so retry for up to two minutes.
let last: any;
for (let attempt = 0; attempt < 12; attempt += 1) {
  last = await (await fetch(`${REGISTRY}/v1/check-badge/${BADGE}?network=testnet`)).json();
  if (last.badge_valid === true) break;
  await new Promise((resolve) => setTimeout(resolve, 10_000));
}
console.log(JSON.stringify({ badgeValid: last.badge_valid, issues: last.issues }));
