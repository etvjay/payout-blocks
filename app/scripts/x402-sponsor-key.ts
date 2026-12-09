// Writes the sponsor key file that the x402 facilitator reads. The sponsor is credential 5 of the testnet seed in the keystore.
// One read-only chain call checks that the account exists and lists that credential's key. Run it only with the owner's yes:
// a successful run creates the key file.
import * as sdk from '@concordium/web-sdk';
import { existsSync, writeFileSync } from 'node:fs';
import { grpcClient, loadKeystore, X402_SPONSOR_KEY_FILE } from '../src/config.ts';
import { isNotFound } from '../src/x402/chain-status.ts';
import type { SponsorKey } from '../src/x402/facilitator.ts';

/** The sponsor account is credential 5. Credentials 0 to 4 are the v3 accounts. */
const SPONSOR_CREDENTIAL = 5;

/** The HD wallet of a keystore seed. The seed must be 128 hex characters. The SDK's own error prints the seed, so it is checked here first. */
function walletOf(seedHex: string): sdk.ConcordiumHdWallet {
  if (!/^[0-9a-fA-F]{128}$/.test(seedHex)) throw new Error('the keystore seed must be 128 hex characters');
  return sdk.ConcordiumHdWallet.fromHex(seedHex, 'Testnet');
}

/** The signing key of one credential of the seed, with the account address it signs for. */
export function buildSponsorKeyFile(seedHex: string, credNumber: number, address: string): SponsorKey {
  return { address, signingKeyHex: walletOf(seedHex).getAccountSigningKey(0, 0, credNumber).toString('hex') };
}

/** The public key of one credential of the seed, as the chain stores it. */
export function publicKeyHexOf(seedHex: string, credNumber: number): string {
  return walletOf(seedHex).getAccountPublicKey(0, 0, credNumber).toString('hex');
}

/**
 * True when the account's credential at on-chain index 0 lists the public key at key index 0. Every real account keeps its
 * credential at index 0 whatever its HD credential number, and the facilitator signs with credential 0, key 0.
 */
export function accountHoldsKey(info: sdk.AccountInfo, publicKeyHex: string): boolean {
  const credential = info.accountCredentials[0];
  if (credential === undefined || credential.value.type !== 'normal') return false;
  const key = credential.value.contents.credentialPublicKeys.keys[0];
  return key?.verifyKey.toLowerCase() === publicKeyHex.toLowerCase();
}

/** Writes the file with mode 0600 and refuses an existing file, so a key file is never replaced silently. */
export function writeSponsorKeyFile(file: string, content: SponsorKey): void {
  if (existsSync(file)) throw new Error(`sponsor key file ${file} already exists; refusing to overwrite`);
  const body = { address: content.address, signingKeyHex: content.signingKeyHex };
  writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
}

async function main(): Promise<void> {
  const address = process.argv[2];
  if (address === undefined) {
    console.error('usage: tsx scripts/x402-sponsor-key.ts <address>');
    process.exitCode = 1;
    return;
  }
  const account = sdk.AccountAddress.fromBase58(address);
  const seedHex = loadKeystore().seedHex;
  let info: sdk.AccountInfo;
  try {
    info = await grpcClient().getAccountInfo(account);
  } catch (error) {
    if (isNotFound(error)) throw new Error(`account ${address} does not exist on testnet`);
    throw error;
  }
  if (!accountHoldsKey(info, publicKeyHexOf(seedHex, SPONSOR_CREDENTIAL))) {
    throw new Error(`account ${address} does not hold credential ${SPONSOR_CREDENTIAL}'s key from this keystore at on-chain credential 0; nothing written`);
  }
  writeSponsorKeyFile(X402_SPONSOR_KEY_FILE, buildSponsorKeyFile(seedHex, SPONSOR_CREDENTIAL, address));
  console.log(`wrote sponsor key file ${X402_SPONSOR_KEY_FILE} for account ${address}`);
}

if (import.meta.main) {
  main()
    .then(() => process.exit(process.exitCode ?? 0))
    .catch((error: unknown) => {
      console.error(`x402-sponsor-key failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    });
}
