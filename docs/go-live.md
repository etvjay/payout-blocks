# Go-live path

The prototype runs on testnet, with test CCD and a placeholder identity. This list covers what must change before real money moves.

## Must change before go-live

1. **Owner approval signed in the owner's wallet.** The demo app holds the owner's key, so the app signs approvals today. In production the owner's account signs `approve_release` in a wallet, and the app only prepares the transaction.
2. **Real identity.** Owners and payees need identities from a live identity provider. The testnet route (provider 0, placeholder expiry, no checks) cannot back real money.
3. **Mainnet settings.** Chain `ccd:9dd9ca4d19e9393877d2c44b70f89acb`, CIS-8004 `<10082,0>`, CIS-8 `<10081,0>`. The badge check accepts only `testnet` today (`app/src/badge.ts`), so mainnet needs a deliberate setting, not an edit to the rule.
4. **Verifiable contract build.** The testnet module is not a verifiable build. A verifiable build runs in Docker (image `concordium/verifiable-sc-wasm32v1:1`), so CCDExplorer can link the source. That step has not been run.
5. **Key management.** Move the owner, payee, judge, and release keys out of the repository and out of keystore files. Use a hardware or cloud key store. The release account only sends release and settle, which the contract already allows for anyone.
6. **Verifier key.** The server signs badge attestations with the verifier seed in `app/keys/verifier.seed`. Before go-live, move that key into a separate attestation service or a hardware key store. The contract accepts an attestation only when this key signed it.
7. **State growth.** Every block sits in one contract state entry. Each call costs more as blocks are added. Judge A's registration cost 8.03 CCD on an empty state, and judge B's cost 18.09 CCD with four blocks in the state. The view call returns the whole state, so the node's return-value limit (not measured) may cap the number of blocks. Before mainnet, closed blocks need pruning or each block needs its own storage. That change needs a new deploy.
8. **Stale state bytes.** After the pause ended, the raw state entry kept 8 stale bytes. concordium-std 11.0.0 `commit_state` never shrinks an entry. The app reads state through the view call, which returns exactly the state. A quick search found no upstream fix, and the latest concordium-std source was not checked.
9. **Judge re-registration.** The contract accepts a registration for a revoked judge and makes it active again. The app refuses it (`app/src/server.ts`), so a revoked judge stays out. The owner must decide whether re-registration stays closed before go-live.
10. **Receipts cache.** The SQLite file must survive restarts, so back it up. A new cache starts at the chain tip and does not rebuild older history. On v2 testnet a full rebuild from the contract's creation took about 14 minutes for 2,696 blocks. Keep the cache, or add a proper indexer before the chain grows.
11. **Legal review.** The contract holds funds between approval and payout. Check the payment and escrow rules for each market, data protection for payee data and receipts, and the badge programme's terms for using the badge in a payout flow and for the "verified" wording in the registry card.
12. **Agent card.** Host the card at a stable address. Any change to the card changes its hash, so the card must be pinned on chain again (`app/scripts/pin-agent-card.ts`) before the badge is valid again.

## Payee onboarding

A payee needs a Concordium account, and the account needs an identity, before it can receive CCD. That is a sign-up step for freelancers. Test it with real payees before making it the default. PLT (stablecoin) payouts could remove the CCD barrier, but they are not built.

## Operations

- Fees on testnet, v3: a deposit cost 7.14 CCD, a block creation 9.95 to 25.90 CCD, an approval 12.05 CCD, a release 14.96 to 32.23 CCD, and a judge registration 8.03 to 18.09 CCD. On 8 Dec 2026 a judge's decision cost 29.03 CCD, paid by the judge account. The v3 deploy cost 759.50 CCD for an 82,721-byte module, and its init cost 9.52 CCD. Mainnet fees are not measured. Budget for the cost growth in item 7.
- x402: the judge-fee spike's sponsor paid 5.17 CCD of energy for a 0.1 CCD fee on testnet. A judge fee must be priced above its measured transaction cost, so measure mainnet first.
- Logs: the release, sync, and retention loops log to the console, and the judge runs as its own process. Alert on failed releases, on a judge that does not answer, and on the sync falling behind the chain tip. On 8 Dec 2026 a receipts constraint error repeated on every sync tick after one release, and the CSV stopped, so alert on repeated `sync:` errors too.
- Reminders: overdue blocks are flagged on the owner page. Outbound reminders are not built.
- Pause: the owner account can pause the contract for up to 72 hours per call. The pause ends by itself. Creates, releases, and settlements are refused while paused.
- Backups: the receipts cache and the receipts CSV.

## Not in this version

- Purchase orders, invoice matching, and accounting exports.
- PLT (EURQ) payouts. Euro escrow waits for Protocol Level Locks.
- x402 payments on the payout path. The judge-fee spike ran once on testnet (see [docs/x402-spike.md](x402-spike.md)). The app does not charge the fee yet.

## v3 testnet build (23 Nov 2026)

- Contract: payout_blocks v3, `contract/concordium-out/module.wasm.v3`, SHA-256 `75b3acc81ad75f114ea54afd7680a8a7b5559b60fcf5375c80d401de336236e2`, 82,721 bytes. It was built with `cargo concordium build` without `--verifiable`, so item 4 applies.
- Deployed as `<13128,0>` (`deploy/testnet-v3.json`). The per-block maximum (10 CCD) and the daily cap (20 CCD per rolling 24 hours) are fixed at deploy.
- The badge check requires the payee account to own the badge. Before 23 Nov 2026 the app checked validity only. The smoke run's badge is owned by its payee, so its results stand.
- Judges: two adjudicator accounts, both held by the judge process and both run by the owner on testnet. Their rulings are not independent (see the trust limits in the [v3 design](superpowers/specs/2026-11-22-payout-blocks-v3-design.md)).
- Judge model: DeepSeek V4.1 Flash on Nebius (`deepseek-ai/DeepSeek-V4.1-Flash-1017-fast`), approved for the testnet on 8 Dec 2026. Block 4's live judgment took 1,293 ms and cost 0.001631 USD at list price. Before that, one synthetic judgment ran through Gemini on 23 Nov 2026 (`gemini-4-hydrogen`, 54 seconds, close to the 60-second timeout). One call does not measure the latency tail, so measure more calls before the live runs rely on the timeout.
- Testnet windows and decision times run from 60 seconds to 7 days. The defaults are 48 hours for the window and 72 hours for the decision.
- Owner-paid testnet fees through 23 Nov 2026 were about 991 CCD of the 1,200 CCD approved. That covers the deploy, setup, smoke run, judge B registration, and the x402 spike. On 23 Nov 2026 the owner raised the cap to 1,400 CCD for the pause test and the judged runs (`OWNER_FEE_CAP_MICRO_CCD` in `app/src/spend.ts`).
- Owner-paid testnet fees through 8 Dec 2026, after block D's release: 1,116.495970 CCD of the 1,400 CCD cap.
- Owner-paid testnet fees through 8 Dec 2026, after block 5: 1,209.938659 CCD of the 1,400 CCD cap, so 190.061341 CCD is left. Block 5 added 29.964607 CCD (create), 28.987854 CCD (approve), and 34.490228 CCD (sponsored release). Check: 1,116.495970 + 29.964607 + 28.987854 + 34.490228 = 1,209.938659.

## v2 testnet build (22 Nov 2026, kept for the record)

- Contract `<13116,0>`, module `contract/concordium-out/module.wasm.v2` (SHA-256 `a8f30d115f6ee658397adc447fce85facb9cc9b09c785fe6204da1bdb389b16b`), not a verifiable build.
- It had a 60-second review window, an owner hold, an owner cancel after delivery, and an owner-set auto-release. v3 removes those controls.
- The v1 contract `<13109,0>` still holds its stranded balance.
