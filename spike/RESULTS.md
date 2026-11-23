# Task 1: testnet spike results

Network: Concordium testnet, chain `ccd:4221332d34e1694168c2a0c0b3fd0f27`. Testnet CCD only. Client: `@concordium/web-sdk` 12.0.3 over `grpc.testnet.concordium.com:20000`. Runs: 21 Nov 2026, about 14:50 to 15:30 UTC.

## Summary

| Check | Result | Evidence |
| --- | --- | --- |
| Step 1: one identity holds three accounts | PASS | Accounts with credential numbers 0, 1, 2 under one identity |
| Step 2: accounts funded | PASS | 20,000 CCD each; balances reconcile to fees (below) |
| Step 3: agent registered | PASS | Tx `e661bf6f92e30cdcfc88b1b5354f0b3e96c220036c6e8326a5a2cbca8215809d`, token 1385 |
| Step 3: badge valid | FAIL (not issued) | `badge_valid: false`; no agent card pinned on chain |
| Step 4: deploy and init | PASS | Deploy tx `31c70f8c0bd7b2738aa1b9c26804ae02a3d9905658480e76fd857033abe233c0`, contract index 13107 |
| Gate A: contract pays a payee; non-admin refused | PASS | Non-admin tx `4611d088…` rejected; admin tx `e198afad…` moved 10 CCD |
| Gate B: sponsored contract call | PASS | Tx `1d557a55…`; agent balance unchanged; owner paid the fee |

## Accounts and identity (steps 1 and 2)

One identity holds all three accounts. The accounts come from one seed with credential numbers 0 (owner), 1 (agent) and 2 (payee). The identity comes from provider 0 on the testnet route the user approved. Its expiry is a placeholder (2030-12), and no real identity checks were made. Any demo must say so.

| Role | Address | Credential number |
| --- | --- | --- |
| owner | `44Rt6Ck5ZtvHdDdjY3sH5kz2FbkxYrCWPmhaBMXY1pf9yrbegE` | 0 |
| agent | `4MMcTyrPBboJ8r6jPg1uzZNZce5z7guj1xa1QdFuoweSwXUEa2` | 1 |
| payee | `3Zjf3XEanV48Bfj4qdEhsVd3tU9aSJmUY423CsRymPiEoEs8mm` | 2 |

Each account received 20,000 CCD from the wallet proxy's testnet drop endpoint. That endpoint is third-party code, not a documented Concordium faucet.

Balances read by `app/spike/status.ts` (21 Nov 2026, about 15:25 UTC):

| Account | Balance (CCD) |
| --- | --- |
| owner | 19,482.353269 |
| agent | 19,978.188444 |
| payee | 20,010.000000 |
| contract 13107,0 | 90.000000 |

Fees read by `app/spike/fees.ts` (CCD, paid by the sender):

| Transaction | Paid by | Fee (CCD) |
| --- | --- | --- |
| Deploy of plain cargo wasm (rejected, ModuleNotWF) | owner | 240.906501 |
| Deploy of cargo concordium build output | owner | 152.656804 |
| Init | owner | 6.630970 |
| Deposit 100 CCD | owner | 4.375156 |
| Pay by non-admin (rejected) | agent | 4.680213 |
| Pay 10 CCD by admin | owner | 7.626418 |
| Sponsored deposit (agent sends, owner sponsors) | owner | 5.450882 |
| Register agent | agent | 17.131343 |

The balances reconcile exactly. Owner: 20,000 minus 417.646731 in fees minus the 100 CCD deposit. Agent: 20,000 minus 17.131343 and 4.680213. Payee: 20,000 plus the 10 CCD payment. Contract: 100 deposited minus 10 paid. On testnet, one contract call costs about 4.7 to 7.6 CCD in fees. Mainnet fees were not measured.

## Registry and badge (step 3)

- Method `CIS-8004.register` on `<12802,0>`, sent by the agent account, with no card and no metadata. Outcome: success. Token id 1385. Badge `JyP9VsLzkvyGx1Ti9UY4V`.
- Public check `GET /v1/check-badge/JyP9VsLzkvyGx1Ti9UY4V?network=testnet` returned `badge_valid: false`. The on-chain checks pass (agent found, status Active). The one issue: "no agent_uri set on chain — the agent has no card to check".
- Result: FAIL (not issued). The plan allows this step to stop here. A valid badge needs an agent card served at a public https URL, with its SHA-256 pinned on chain by `setAgentURI`. Publishing a card is an outside action that waits for the user's approval.

## Contract (step 4, Gate A)

- Module `spike/contract/target/concordium/wasm32v1-none/release/payout_spike.wasm`, built with `cargo concordium build` (cargo-concordium 5.0.0). 17,134 bytes, SHA-256 `f54b2fa419078f59839187de92c63061b9bd60b32f0ba38b9c6ecb249d793c2c`, module reference `5460b3182879921b653f3238b53859812a25af6e233dc43b8c8bf6ffba448f4b`.
- Deploy: PASS, tx `31c70f8c0bd7b2738aa1b9c26804ae02a3d9905658480e76fd857033abe233c0`.
- Earlier deploy of the plain cargo wasm: FAIL, rejected as `ModuleNotWF`, tx `31489c807aa04b722b9d119f3fc4a76c41c9f903b7ef3d7e8ef593cebad1d3cc`.
- Init: PASS, tx `154f1b6630cd958c37d11f61259cae4564b197faa33908dd56812a00b62a091e`, contract index 13107, subindex 0.
- Deposit of 100 CCD: PASS, tx `fdd207b0fc6195a82ce335190a756a5286555f36248ff534bdab2d46a04ee079`.
- `pay` by the agent (non-admin): refused as intended, reject reason -2 (the spike's Unauthorized error), tx `4611d088cf03524df428a486a54fa8f321a6db19639a01824fcf29840efcf46a`. Payee balance change 0.
- `pay` of 10 CCD by the admin: PASS, tx `e198afad0ff7e1e0ab96ba9aa405b2f6b4d70b712c40323e27e3eb1c0502adbb`. Payee balance change +10,000,000 µCCD.

Gate A: PASS.

## Sponsored call (step 5, Gate B)

- The agent sent a zero-amount `deposit` update to the contract. The owner sponsored the fee. Tx `1d557a55a35fbf57bc3059c8936a36b066f91800e8b75caff0ddfa00eaad229f`: success.
- Agent balance change 0 µCCD. Owner balance change -5,450,882 µCCD.

Gate B: PASS.

## Open items

- Badge: needs the user's approval to publish an agent card. Then `setAgentURI` and a fresh badge check. Until then the badge is not valid.
- Git commit: blocked, because `git config user.name` and `user.email` are unset. Files stay in the working tree.
- Demo identity: test route with no real identity checks.

Scripts: `app/spike/gates.ts` (Gates A and B), `app/spike/register-agent.ts` (registration and badge check), `app/spike/status.ts` and `app/spike/fees.ts` (read-only). Raw output: `spike/gates-results.json`, `spike/gates-run.log`, `spike/registry-results.json`.
