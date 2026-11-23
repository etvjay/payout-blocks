import { readFileSync } from 'node:fs';
import * as sdk from '@concordium/web-sdk';

// Read-only status check for the spike: account balances and the spike contract balance. Sends no transaction.
const client = new sdk.ConcordiumGRPCWebClient('https://grpc.testnet.concordium.com', 20000);
const ks = JSON.parse(readFileSync(new URL('./keys/identity.keystore.json', import.meta.url), 'utf8'));
const micro = (x: any): string => (typeof x === 'bigint' ? x : (x?.microCcdAmount ?? x)).toString();
for (const role of ['owner', 'agent', 'payee']) {
  const info: any = await client.getAccountInfo(sdk.AccountAddress.fromBase58(ks.accounts[role].address));
  console.log(role, ks.accounts[role].address, 'balance_micro_ccd', micro(info.accountAmount));
}
const contract: any = await client.getInstanceInfo(sdk.ContractAddress.create(13107n, 0n));
console.log('contract 13107,0 balance_micro_ccd', micro(contract.amount));
