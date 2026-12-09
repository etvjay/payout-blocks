import * as sdk from '@concordium/web-sdk';
import { toConcordiumFacilitatorSigner } from '@x402/concordium';
import { ExactConcordiumScheme } from '@x402/concordium/exact/facilitator';
import {
  CHAIN_ID,
  GRPC_PORT,
  GRPC_URL,
  X402_FACILITATOR_PORT,
  X402_FINALIZATION_WAIT_MS,
  X402_MAX_TIMEOUT_SECONDS,
  X402_SPONSOR_KEY_FILE,
} from './config.ts';
import { assertTestnet, createFacilitator, loadSponsorKey } from './x402/facilitator.ts';

// Only this process holds the sponsor key. It serves loopback only, and it refuses any network but the testnet.
assertTestnet(CHAIN_ID);
const sponsor = loadSponsorKey(X402_SPONSOR_KEY_FILE);
const signer = toConcordiumFacilitatorSigner(sponsor.address, sdk.buildBasicAccountSigner(sponsor.signingKeyHex), {
  host: new URL(GRPC_URL).hostname,
  port: GRPC_PORT,
  useTls: true,
  network: CHAIN_ID,
});
const scheme = new ExactConcordiumScheme({
  signer,
  requireFinalization: true,
  finalizationTimeoutMs: X402_FINALIZATION_WAIT_MS,
  maxExpiryOffsetSeconds: X402_MAX_TIMEOUT_SECONDS,
});
createFacilitator(scheme, CHAIN_ID, sponsor.address).listen(X402_FACILITATOR_PORT, '127.0.0.1', () => {
  console.log(`x402 facilitator on 127.0.0.1:${X402_FACILITATOR_PORT}, sponsor ${sponsor.address}`);
});
