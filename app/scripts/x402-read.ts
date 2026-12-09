// Pays for one record from the record server and prints the answer. The payee account pays the price, and the fee payer
// sponsors the transfer. Each run sends one transfer on testnet, so run it only with the owner's yes.
import * as sdk from '@concordium/web-sdk';
import { ExactConcordiumScheme } from '@x402/concordium/exact/client';
import { accountOf, GRPC_PORT, GRPC_URL, loadKeystore } from '../src/config.ts';
import { payForRecord } from '../src/x402/client.ts';

const EXPLORER = 'https://ccdexplorer.io/testnet/transaction/';

async function main(): Promise<void> {
  const blockId = process.argv[2];
  if (blockId === undefined || !/^\d+$/.test(blockId)) {
    console.error('usage: npm run x402-read -- <blockId>');
    process.exitCode = 1;
    return;
  }
  const base = process.env.RECORD_SERVER_URL ?? 'http://127.0.0.1:3000';
  const payee = accountOf(loadKeystore(), 'payee');
  // The library reads grpcUrl as host:port, so the scheme is dropped from GRPC_URL.
  const scheme = new ExactConcordiumScheme(
    { accountAddress: sdk.AccountAddress.fromBase58(payee.address), signer: payee.signer },
    { grpcUrl: `${new URL(GRPC_URL).hostname}:${GRPC_PORT}`, useTls: true },
  );
  const answer = await payForRecord({
    url: `${base}/api/v1/records/${blockId}`,
    createPayload: (accepted) => scheme.createPaymentPayload(2, accepted),
  });
  console.log(`status ${answer.status}`);
  console.log(JSON.stringify(answer.body, null, 2));
  const hash = answer.paymentResponse?.transaction;
  if (hash !== undefined) console.log(`payment transaction ${hash}\n${EXPLORER}${hash}`);
}

main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((error: unknown) => {
    console.error(`x402-read failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
