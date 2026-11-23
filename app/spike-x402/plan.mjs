// THROWAWAY x402 spike (Task 18). Read only: prints balances and token checks. Sends nothing.
import { CONCORDIUM_TESTNET_CAIP2, toConcordiumFacilitatorSigner } from '@x402/concordium';
import { GRPC, loadRoles, microToCcd } from './lib.mjs';

let exitCode = 0;
try {
  const { addr, keyOf } = loadRoles();
  const signer = toConcordiumFacilitatorSigner(addr('release'), keyOf('release'), { ...GRPC, useTls: true, network: CONCORDIUM_TESTNET_CAIP2 });
  console.log(`network ${CONCORDIUM_TESTNET_CAIP2}, grpc ${GRPC.host}:${GRPC.port}`);
  console.log(`sponsor signer address matches keystore release: ${signer.getAddress() === addr('release')}`);
  for (const role of ['owner', 'payee', 'judgeA', 'judgeB', 'release']) {
    const info = await signer.getAccountInfo(addr(role));
    console.log(`${role} ${addr(role)} ${microToCcd(info.accountAmount.microCcdAmount)}`);
  }
  for (const token of ['EURQ']) {
    try {
      console.log(`${token} decimals ${await signer.getTokenDecimals(token)}`);
    } catch (err) {
      console.log(`${token} not found on testnet: ${err?.message ?? err}`);
      continue;
    }
    for (const role of ['owner', 'judgeA']) {
      try {
        console.log(`${token} balance ${role}: ${(await signer.getTokenBalance(addr(role), token)) ?? 'none'}`);
      } catch (err) {
        console.log(`${token} balance ${role} check failed: ${err?.message ?? err}`);
      }
    }
  }
} catch (err) {
  console.error(`plan failed: ${err?.message ?? err}`);
  exitCode = 1;
} finally {
  process.exit(exitCode);
}
