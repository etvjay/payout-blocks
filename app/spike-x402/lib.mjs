// THROWAWAY x402 spike helpers (Task 18). Testnet only. Reads the keystore; never prints keys.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as sdk from '@concordium/web-sdk';

export const KEYSTORE = fileURLToPath(new URL('../keys/testnet.keystore.json', import.meta.url));
export const GRPC = { host: 'grpc.testnet.concordium.com', port: 20000 };

export function loadRoles() {
  const ks = JSON.parse(readFileSync(KEYSTORE, 'utf8'));
  const wallet = sdk.ConcordiumHdWallet.fromHex(ks.seedHex, 'Testnet');
  const entry = (role) => {
    const found = ks.accounts?.[role];
    if (!found) throw new Error(`keystore has no ${role} account`);
    return found;
  };
  return {
    addr: (role) => entry(role).address,
    keyOf: (role) => wallet.getAccountSigningKey(0, 0, entry(role).credNumber).toString('hex'),
  };
}

export const microToCcd = (micro) => `${(Number(micro) / 1e6).toFixed(6)} CCD`;
