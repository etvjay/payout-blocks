# x402 judge-fee spike (Task 18)

Result: one x402 fee was paid and finalized on Concordium testnet, in CCD. EURQ was not tested. The spike code is throwaway and sits outside the escrow payout path.

## Result

- Transaction: [60ea97b4d61894ac93b36e3cc4e3085fd30decb770e4d065587af78429f67cb0](https://ccdexplorer.io/testnet/transaction/60ea97b4d61894ac93b36e3cc4e3085fd30decb770e4d065587af78429f67cb0), finalized on 23 Nov 2026.
- Payer: owner account `44Rt6Ck5ZtvHdDdjY3sH5kz2FbkxYrCWPmhaBMXY1pf9yrbegE`. Balance change: -0.100000 CCD. The owner paid no transaction fee.
- Payee: judge account A `3nECVr1DQDue9LMkuCpPPa7UdU332u5EyXS78g8VdRaRkC5Eyp`. Balance change: +0.100000 CCD.
- Sponsor (fee payer): release account `35edpyAXu6hAAA9fnHfenqbUnTbBE8YJGUWjQPgXxN44KP6WtP`. Balance change: -5.173011 CCD, which paid for the transaction's energy.

## Flow

1. The resource server answers the first request with HTTP 402. The `PAYMENT-REQUIRED` header holds the requirements: scheme `exact`, network `ccd:4221332d34e1694168c2a0c0b3fd0f27`, amount `100000` (micro CCD), asset `CCD`, the payee, a 120 second timeout, and `extra.feePayer`, the sponsor.
2. The client builds a V1 sponsored transfer, signs it as the owner, and sends it in the `PAYMENT-SIGNATURE` header.
3. The server runs the facilitator's `verify`, which checks the payload against the chain. Then it runs `settle`: the facilitator adds the sponsor signature, submits the transaction, and waits for finalization.
4. The server answers 200 with its stub body and a `PAYMENT-RESPONSE` header.

The receipt shape, decoded from `PAYMENT-RESPONSE`:

```json
{"success":true,"network":"ccd:4221332d34e1694168c2a0c0b3fd0f27","transaction":"60ea97b4d61894ac93b36e3cc4e3085fd30decb770e4d065587af78429f67cb0","payer":"44Rt6Ck5ZtvHdDdjY3sH5kz2FbkxYrCWPmhaBMXY1pf9yrbegE"}
```

A node check after settlement reports status `finalized`, sender owner, recipient judge A, amount `100000`, asset `CCD`.

The dry run (verify only, nothing submitted) returned `isValid: true` and the owner as payer. No balance changed.

## Cost

The sponsor paid 5.173011 CCD for a 0.1 CCD fee, about 52 times the fee. Testnet energy was expensive on 23 Nov. The v3 deploy measured about 8,333 micro CCD per energy unit (see [module-size-v3.md](module-size-v3.md)). Mainnet cost is not measured. At this price a 0.1 CCD judge fee does not cover its own transaction cost on testnet. Measure mainnet cost before the fee is priced, and set the fee above it.

## Not tested

- EURQ. The token exists on testnet, with 6 decimals. Neither the owner nor judge account A holds EURQ, and test EURQ needs an issuer distribution, which has not been requested. The facilitator's PLT path is not exercised.
- A real judge. The resource returns a stub, and no model is called.
- Failure paths. Expired or altered payloads, wrong amounts, and finalization timeouts were not run. Only the success path ran.
- Public serving. The server listened on 127.0.0.1 for the two requests.

## Decisions

- The owner pays a first judgment's fee and judge account A is paid, as the design says. Facilitator rule 9 requires the sponsor to differ from both, so the release account sponsored the transaction.
- CCD at 0.1 CCD, the fallback. The 0.1 CCD amount is a spike value. The product fee is not set.
- Code: `app/spike-x402/` (`lib.mjs`, `plan.mjs`, `spike.mjs`), labelled throwaway. Packages: `@x402/concordium` 2.32.0, `@x402/core` 2.32.0, `@concordium/web-sdk` 12.0.3.
- Logs: `.superpowers/sdd/2026-11-22-payout-blocks-v3/logs/task18-plan-readonly.log`, `task18-dry-run.log`, `task18-send.log`.

## Next

- Price the judge fee after a mainnet energy estimate.
- EURQ: if the owner supplies test EURQ on the owner account, the spike can run again with a token price.
- Whether to keep the spike code is the owner's call. Keeping it is a new request.
