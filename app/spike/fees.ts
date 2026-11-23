import * as sdk from '@concordium/web-sdk';

// Read-only: prints the recorded cost of each spike transaction. Sends no transaction.
const client = new sdk.ConcordiumGRPCWebClient('https://grpc.testnet.concordium.com', 20000);
const txs: Record<string, string> = {
  deployRaw: '31489c807aa04b722b9d119f3fc4a76c41c9f903b7ef3d7e8ef593cebad1d3cc',
  deploy: '31c70f8c0bd7b2738aa1b9c26804ae02a3d9905658480e76fd857033abe233c0',
  init: '154f1b6630cd958c37d11f61259cae4564b197faa33908dd56812a00b62a091e',
  deposit: 'fdd207b0fc6195a82ce335190a756a5286555f36248ff534bdab2d46a04ee079',
  nonAdminPay: '4611d088cf03524df428a486a54fa8f321a6db19639a01824fcf29840efcf46a',
  adminPay: 'e198afad0ff7e1e0ab96ba9aa405b2f6b4d70b712c40323e27e3eb1c0502adbb',
  sponsoredCall: '1d557a55a35fbf57bc3059c8936a36b066f91800e8b75caff0ddfa00eaad229f',
  register: 'e661bf6f92e30cdcfc88b1b5354f0b3e96c220036c6e8326a5a2cbca8215809d',
};
const micro = (x: any): string => (typeof x === 'bigint' ? x : (x?.microCcdAmount ?? x ?? '?')).toString();
for (const [name, h] of Object.entries(txs)) {
  const s: any = await client.waitForTransactionFinalization(sdk.TransactionHash.fromHexString(h), 15000);
  const sum = s.summary ?? {};
  console.log(name, h.slice(0, 8), 'type', sum.transactionType, 'sender', String(sum.sender ?? ''), 'cost_micro_ccd', micro(sum.cost), 'energy', String(sum.energyCost ?? '?'));
}
