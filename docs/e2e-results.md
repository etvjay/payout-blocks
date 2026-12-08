# Testnet end-to-end runs

This file covers the testnet runs, in order: the v1 run on `<13109,0>` (21 Nov 2026), the v2 deployment and smoke run on `<13116,0>` (Gate 2, 22 Nov 2026), and the v2 live run on `<13116,0>` (22 Nov 2026). The v2 live run was the chain result until the v3 deployment. The v3 Gate 1 section records an offline check with no chain writes. The v3 deployment section records contract `<13128,0>`. The v3 Gate 3 section and the block 5 demo run section, at the end, record the 8 Dec 2026 settlements on that contract. Block 5 is the latest chain result.

## v1 run (21 Nov 2026, contract `<13109,0>`)

Run on Concordium testnet on 21 Nov 2026 (UTC), with the v1 version of `app/scripts/e2e-testnet.ts`. The script creates, accepts, delivers, approves and releases blocks through the app's own routes. It also checks four refusals: an early release, a second release, a release while the contract is paused, and an acceptance with a badge that is not valid.

**Result: 11 of 11 checks passed.** The contract is `<13109,0>` (see `deploy/testnet.json`). The agent badge `JyP9VsLzkvyGx1Ti9UY4V` was valid throughout. The owner and payee pages were run on chain separately, see [live-browser-run.md](live-browser-run.md).

### Checks

| Check | Expected | Got | Result |
|---|---|---|---|
| owner funds the contract | 6 CCD deposited | deposit finalized | pass |
| payee accepts with a valid badge and submits the delivery hash | HTTP 200 | HTTP 200 | pass |
| owner approves the block | HTTP 200 | HTTP 200 | pass |
| payee balance rises by the block amount | +2.000000 CCD | +2.000000 CCD | pass |
| block is Released with the delivery hash | Released, same hash | Released, same hash | pass |
| release before approval is refused | WrongStatus | WrongStatus (code -6) | pass |
| block stays Delivered after the refusal | Delivered | Delivered | pass |
| second release is refused | WrongStatus | WrongStatus (code -6) | pass |
| paused contract refuses release | Paused | Paused (code -8) | pass |
| release succeeds after the owner resumes | Released | Released | pass |
| invalid badge blocks acceptance | HTTP 403, block Created | HTTP 403, block Created | pass |

### Transactions

The script records 17 transactions. The three refused releases are not recorded, but they are on chain and use up nonces (see the counts below).

| Step | Sender | Transaction |
|---|---|---|
| Fund the contract, 6 CCD | owner | [7656c2b7](https://ccdexplorer.io/testnet/transaction/7656c2b711a150e623b4104e6e5f5fb1277115e460f8a3498d9be053bd8dffb7) |
| Block 0 (2 CCD) created | owner | [74297d01](https://ccdexplorer.io/testnet/transaction/74297d01456927248828031844c60e48cdc24af7a4851eb2183bbdc0faec8f8f) |
| Block 0 accepted | payee | [0d25f3db](https://ccdexplorer.io/testnet/transaction/0d25f3db90c2434d0cbbe9947ca432c59140519903a4692dc8d3d81259b82b61) |
| Block 0 delivery submitted | payee | [080a8424](https://ccdexplorer.io/testnet/transaction/080a8424043eeb8bd3fb3d5684a9b55504e960700481de31dcf73963ab050359) |
| Block 0 approved | owner | [1a1a6e3a](https://ccdexplorer.io/testnet/transaction/1a1a6e3aa2a229b43588f245f4c61a4e171ba126daf78615ebefdf9320a17a55) |
| Block 0 released, fee paid by owner | agent | [11ce4ed3](https://ccdexplorer.io/testnet/transaction/11ce4ed32e5b3c0d30f63428097c406b5d37eb549a42da6aeede1aa0f93bb9c6) |
| Block 1 (1 CCD) created | owner | [5827b56d](https://ccdexplorer.io/testnet/transaction/5827b56df6eff8a9ac0f087e916af49423ed84788ec816323e4313825b0a4887) |
| Block 1 accepted | payee | [d70db944](https://ccdexplorer.io/testnet/transaction/d70db944091e2fa49ae3028a8bc4b27f591d8ab98a71668e50b97b77dfa5ae8c) |
| Block 1 delivery submitted | payee | [b356be4c](https://ccdexplorer.io/testnet/transaction/b356be4c8ee36afb494311faab5f29a85e6d66b5054423786afbd3056a8202a0) |
| Block 2 (1 CCD) created | owner | [a1d2f618](https://ccdexplorer.io/testnet/transaction/a1d2f61822797c6ae6578cbd3968dfa09b899a6c0dda8b603d6270391448c82e) |
| Block 2 accepted | payee | [94409be4](https://ccdexplorer.io/testnet/transaction/94409be4a89f8978a422e6f390521d8b8f15af911d3930084a13b607a9db9f0f) |
| Block 2 delivery submitted | payee | [47b46e66](https://ccdexplorer.io/testnet/transaction/47b46e666fd1f4f8c54d5c0e6aba7663d27b1cdb3870acc05d8d10456ba23f3c) |
| Block 2 approved | owner | [cac7072c](https://ccdexplorer.io/testnet/transaction/cac7072c89edb1ffb5e3f7787f5d0475799331f8774af281a73614f706938aa5) |
| Contract paused | owner | [4b408eac](https://ccdexplorer.io/testnet/transaction/4b408eac7bb9c20194b0c4a7097e78fec6ce14c985342ef2eee3f4c129cba420) |
| Contract resumed | owner | [487fb81a](https://ccdexplorer.io/testnet/transaction/487fb81a0497856d64a7f3b0ae1085d559d1941c3af2c91f2b35fda453e5b030) |
| Block 2 released, fee paid by owner | agent | [bbdd5b1e](https://ccdexplorer.io/testnet/transaction/bbdd5b1e9fc6f0917044c4913fbd1a330a4e5ce8bd1f33b394d1efee998539dd) |
| Block 3 (1 CCD) created, never accepted | owner | [0d6062a7](https://ccdexplorer.io/testnet/transaction/0d6062a76dc8ba725067b41a903b654c2bc6be92ee738e1e9b052bf42da92db4) |

### Chain state after the run

- Contract balance 3 CCD. Of that, 2 CCD is reserved for blocks 1 and 3. The contract is not paused. The next block id is 4.
- Blocks: 0 Released (2 CCD), 1 Delivered (1 CCD), 2 Released (1 CCD), 3 Created (1 CCD).
- Nonces before and after the run, for owner, agent and payee: 8 to 17, 5 to 10, 1 to 7. That is 20 transactions: 9 from the owner, 5 from the agent (2 released, 3 refused), and 6 from the payee.

### Notes

- The first attempt stopped before any transaction, on a "Bad Gateway" from the chain gateway. The retry change in `app/src/chain.ts` came after that attempt. The second run passed. Its log does not show whether a retry happened.
- The deposit cost 5.595371 CCD in fees, according to CCDExplorer. The other fees were not checked one by one.
- The CCDExplorer link format `https://ccdexplorer.io/testnet/transaction/<hash>` opened the deposit's page with the expected details.
- A badge id that the registry cannot read as a badge id or account address gets HTTP 400. The app reports that as "the registry check failed: HTTP 400". The refusal is right. The message now says the registry does not recognise the id as a badge id (fixed after this run, see docs/live-browser-run.md).
- The badge check does not retry registry errors. A registry fault during accept returns 403, so the request fails closed. Open.

### Receipts

The owner's receipts come from the contract's events. The check used `syncReceipts` and `receiptsCsv` from `app/src/receipts.ts` on a temporary database, so the app's own cache was not changed.

- Events stored: 17, the same as the run: 1 Deposited, 4 BlockCreated, 3 BlockAccepted, 3 DeliverySubmitted, 2 ReleaseApproved, 2 Released, 2 PausedChanged.
- Receipts: 2, one per release. The CSV has block 0 (2.000000 CCD) and block 2 (1.000000 CCD) to the payee. Their delivery hashes and release transactions match the chain state and the table above.
- Catch-up was slow. A sync over the run's blocks hit "Bad Gateway" once, and one attempt ran for 15 minutes without finishing. The cause was not isolated. The app's sync loop logs a failed sync and retries on its next 15-second tick, so the cache catches up over several ticks. Since 8 Dec 2026 a new cache starts at the chain tip, so a fresh cache skips this catch-up.
### Not covered

- Real identity checks. The agent and owner identities are testnet test identities.
- Mainnet behaviour and fees.

## v2 contract on testnet (Gate 2, 22 Nov 2026 UTC)

The v2 contract is `<13116,0>`, recorded in `deploy/testnet-v2.json`. Its module is `contract/concordium-out/module.wasm.v2`, SHA-256 `a8f30d115f6ee658397adc447fce85facb9cc9b09c785fe6204da1bdb389b16b`. The v1 contract `<13109,0>` is unchanged.

**Result: Gate 2 passed.** `npx tsx scripts/deploy.ts --check` passed on the deployed contract. The smoke run (`app/scripts/smoke-v2.ts`) sent the calls below. Each accepted call logged the events it should, and block 1 was refused with `DailyCap`, as designed.

| Step | Sender | Transaction | Result |
|---|---|---|---|
| Deploy module (82,670 bytes) | owner | [594a09e6](https://ccdexplorer.io/testnet/transaction/594a09e62c828d2a1b2130d825923126131edc08fa1002cb6402c8275373fcf4) | module deployed, 705.32 CCD |
| Init contract | owner | [2bd95493](https://ccdexplorer.io/testnet/transaction/2bd95493011dad59d52283501ce590808404c8a7476b42626f687eedceef336c) | `<13116,0>`, 8.63 CCD |
| Deposit 200 CCD | owner | [f463c0be](https://ccdexplorer.io/testnet/transaction/f463c0bef5f3323f0277e0218068a8c7aa200c215e1b0ff95a3e4902259de13b) | Deposited |
| Envelope 10 CCD per block, 12 CCD daily | owner | [b4dd0ab1](https://ccdexplorer.io/testnet/transaction/b4dd0ab1bcc428038b19da157e4c4d85d76ce43097b9d60896e906a758c7e395) | EnvelopeSet |
| Register adjudicator | owner | [0310a52e](https://ccdexplorer.io/testnet/transaction/0310a52e1db94a6c27b6d0dde8c40c48345082ec32b98de59bebfc66d2d8df37) | AdjudicatorRegistered |
| Window 60 s | owner | [cd596f93](https://ccdexplorer.io/testnet/transaction/cd596f939fd00712ca40faae6aa2c4b57c3f545c11dccc7ab41fc778f290d9a4) | WindowSet |
| Automatic release on | owner | [f1d557e4](https://ccdexplorer.io/testnet/transaction/f1d557e477294b9b1398fcae531e23a68ed1984d3ae0f2347c8e8791af4fd631) | AutoReleaseSet |
| Create block 0, 5 CCD | owner | [356788e7](https://ccdexplorer.io/testnet/transaction/356788e7b36ea58e72976207373a34e294cafd1b6d565ef91dd4a84f5a8da01c) | BlockCreated, id 0 |
| Accept block 0 | payee | [8203fe49](https://ccdexplorer.io/testnet/transaction/8203fe495f0bbfb91fba714932998483515041a4eb5bc5a2490699e6cac8759b) | BlockAccepted |
| Delivery for block 0 | payee | [c3e0c325](https://ccdexplorer.io/testnet/transaction/c3e0c325592ff2b0ae4c723e16183b12f5bd81d17a4f47220411279337adf496) | DeliverySubmitted |
| Approve block 0 | owner | [e95993b2](https://ccdexplorer.io/testnet/transaction/e95993b23f12086dcf1453be2dfde846bfc297f5d6dc5bfa8710f1e8843e523f) | ReleaseApproved |
| Release block 0 (fee paid by owner) | agent | [674cd6e1](https://ccdexplorer.io/testnet/transaction/674cd6e17fb6cb8424443fee51669a35b92515759775ec9a50b50973600c8256) | Released, path Approval, 5 CCD |
| Create block 1, 10 CCD | owner | [e60fc3e2](https://ccdexplorer.io/testnet/transaction/e60fc3e2177afc9443693c7773cd1d566b216416225d29b1a207d6611671e31d) | BlockCreated, id 1 |
| Accept block 1 | payee | [54f86c26](https://ccdexplorer.io/testnet/transaction/54f86c261e88d56371b3f0eb171a8d67c4fbc2520b3e77e308b2ce5f058582f9) | BlockAccepted |
| Delivery for block 1 | payee | [d36ddef5](https://ccdexplorer.io/testnet/transaction/d36ddef5e827fe990da9fb50c996b9b1fe259d3489c1300e7cb53f6416f626a2) | DeliverySubmitted |
| Approve block 1 | owner | [73a01b57](https://ccdexplorer.io/testnet/transaction/73a01b5727c376de6c2d126d8a18e8a2ec6d14877fa56ab56d8e364ac05824cc) | ReleaseApproved |
| Release block 1 (fee paid by owner) | agent | [0bb42d1e](https://ccdexplorer.io/testnet/transaction/0bb42d1e651831459953d1c83d805dbd5d279b2555bb2bd48c60c677b062a75b) | Denied DailyCap on block 1 |

After the run, `smoke-v2.ts --verify` read the chain without sending a call. It found block 0 Released, block 1 Approved, 10 CCD reserved, one ledger entry of 5 CCD, an envelope of 10 CCD per block and 12 CCD daily, a 60 s window, automatic release on, and the contract not paused.

### Notes

- The first smoke run stopped at its own last check. That check expected the reason name `DAILY_CAP`, but the contract's reason is `DailyCap`. The chain had refused block 1 correctly. The script was corrected, and its final checks moved to `--verify <txHash>`, which sends nothing.
- Fees: the module deploy cost 705.32 CCD, because the module is 82,670 bytes. The v1 deploy cost about 152 CCD (see [go-live.md](go-live.md)). The 15 calls of the smoke and bootstrap run cost 6.55 to 12.36 CCD each. The owner paid 95.06 CCD for that group, including the two calls it sponsored: a release at 12.36 CCD and a refused release at 10.62 CCD. The payee paid 36.27 CCD. A sponsored call shows 0 CCD on the agent's transaction, because the owner pays its fee.
- The owner account held 18,949.78 CCD before the module deploy and 17,940.78 CCD after the smoke run. The 1,009.00 CCD difference is the 200 CCD deposit and 809.00 CCD of owner-paid fees: the deploy and init (713.94 CCD) and the smoke run (95.06 CCD, including the sponsored calls).
- Mainnet fees are not measured.

## v2 live run (22 Nov 2026 UTC, contract `<13116,0>`)

The live run used the v2 contract through the app's own routes. The `setup`, `prepare`, `after-judge`, `window-open` and `window-revoke` phases ran in `app/scripts/e2e-testnet.ts`. The judge and adjudicator steps ran in `app/scripts/adjudicate-live.ts`. The `report` phase synced the receipts cache and wrote `docs/e2e-receipts.csv`. The browser run on the same contract is in [live-browser-run.md](live-browser-run.md).

**Result: 43 of 43 checks pass.** The browser run passed 11 of 11.

The judgments came from an advisory fake model. When this run happened, Gate 3 had not approved a model provider, so no real model judged any block on testnet. This run shows the contract and release mechanics. It does not show model quality.

### What the run covered

- **Setup.** Contract checks, the verifier key, and block H (2 CCD), created, accepted, delivered, approved and released by approval. Block 1 (10 CCD, from the smoke run) was refused `DailyCap`, then `Paused`.
- **Prepare.** Blocks J (2 CCD), U (1 CCD), R (1 CCD) and A2 (2 CCD). Each was created, accepted and delivered.
- **Adjudicate.** The judge recorded Accepted for J and A2, Rejected for R, and Undetermined for U. A decision with a wrong delivery hash on block U was refused `StaleBinding`. A decision that reused an id on block U was refused `Replay`. The adjudicate script read both refusals back from the chain. They are not among the 43 checks.
- **After the judge.** Release was refused while automatic release was off (`AutoReleaseOff`) and while J was held (`Held`). Clearing the hold made J eligible, and the automatic release paid it by the judgment path after its window. R was cancelled. The adjudicator was revoked, A2's release was refused `AdjudicatorRevoked`, and the adjudicator was registered again.
- **Window case.** Block W (1 CCD) got an Accepted judgment, and its window opened. The adjudicator was revoked 49 seconds before the window closed. An agent release inside the open window, and one after it, were both refused `AdjudicatorRevoked`. W stayed Delivered. The owner held W, and the adjudicator was registered again.

### Checks

| # | Check | Expected | Got | Result |
|---|---|---|---|---|
| 1 | contract is the v2 deployment | <13116,0> | <13116,0> | pass |
| 2 | agent badge is valid on testnet | valid | valid | pass |
| 3 | contract is not paused | not paused | not paused | pass |
| 4 | verifier key is the public key of the server seed | 4e54565d344617134781f917455ba9c159802782045d0b2733be151f0d86983e | 4e54565d344617134781f917455ba9c159802782045d0b2733be151f0d86983e | pass |
| 5 | block H is Created for the payee | Created | Created | pass |
| 6 | block H is Delivered with the file's hash | Delivered, same hash | Delivered, same hash | pass |
| 7 | approved block H is released by approval | Released, path Approval | Released, path Approval | pass |
| 8 | payee receives the block amount | +2.000000 CCD | +2.000000 CCD | pass |
| 9 | block 1 from the smoke run is still Approved (10 CCD) | Approved, 10 CCD | Approved, 10.000000 CCD | pass |
| 10 | agent release over the daily cap is refused | Denied DailyCap on block 1 | Denied DailyCap on block 1 | pass |
| 11 | agent release while paused is refused | Denied Paused on block 1 | Denied Paused on block 1 | pass |
| 12 | contract is resumed | not paused | not paused | pass |
| 13 | block J is Created for the payee | Created | Created | pass |
| 14 | block J is Delivered with the file's hash | Delivered, same hash | Delivered, same hash | pass |
| 15 | block U is Created for the payee | Created | Created | pass |
| 16 | block U is Delivered with the file's hash | Delivered, same hash | Delivered, same hash | pass |
| 17 | block R is Created for the payee | Created | Created | pass |
| 18 | block R is Delivered with the file's hash | Delivered, same hash | Delivered, same hash | pass |
| 19 | block A2 is Created for the payee | Created | Created | pass |
| 20 | block A2 is Delivered with the file's hash | Delivered, same hash | Delivered, same hash | pass |
| 21 | block J is judged Accepted and opens a window | Accepted | Accepted | pass |
| 22 | block U stays Delivered with no chain judgment, and its judgment row is undetermined | Delivered, none, undetermined | Delivered, none, undetermined | pass |
| 23 | block R is judged Rejected | Rejected | Rejected | pass |
| 24 | block A2 is judged Accepted | Accepted | Accepted | pass |
| 25 | agent release with automatic release off is refused | Denied AutoReleaseOff on block J | Denied AutoReleaseOff on block 3 | pass |
| 26 | agent release of a held block is refused | Denied Held on block J | Denied Held on block 3 | pass |
| 27 | automatic release pays block J by the judgment path | Released, path Judgment, the judgment decision id | Released, path Judgment, decision id matches | pass |
| 28 | payee receives the judged block amount | +2.000000 CCD | +2.000000 CCD | pass |
| 29 | block R is Cancelled | Cancelled | Cancelled | pass |
| 30 | adjudicator is inactive after the revocation | inactive | inactive | pass |
| 31 | release after the revocation is refused | Denied AdjudicatorRevoked on block A2 | Denied AdjudicatorRevoked on block 6 | pass |
| 32 | block A2 stays Delivered after the refusal | Delivered | Delivered | pass |
| 33 | adjudicator is active again | active | active | pass |
| 34 | contract is not paused and automatic release is on | not paused, automatic release on | not paused, automatic release on | pass |
| 35 | adjudicator is active before the window test | active | active | pass |
| 36 | block W is Created for the payee | Created | Created | pass |
| 37 | block W is Delivered with the file's hash | Delivered, same hash | Delivered, same hash | pass |
| 38 | the revocation is confirmed before the window of block W ends | before 2026-11-22T11:50:28.623Z | confirmed 2026-11-22T11:49:39.319Z | pass |
| 39 | release inside the open window after the revocation is refused | Denied AdjudicatorRevoked on block W, window still open | Denied AdjudicatorRevoked on block 8, window still open | pass |
| 40 | automatic release after the window is refused | Denied AdjudicatorRevoked on block W | Denied AdjudicatorRevoked on block 8 | pass |
| 41 | block W stays Delivered after the refusals | Delivered | Delivered | pass |
| 42 | adjudicator is active again | active | active | pass |
| 43 | block W stays Delivered and held after the re-registration | Delivered, held | Delivered, held | pass |

### Transactions

Every transaction below is finalized. Refused calls are on chain too, and each one paid a fee.

| Phase | Step | Sent by | Transaction | Result |
|---|---|---|---|---|
| Setup | Sets the verifier key | Owner | [4c549a68](https://ccdexplorer.io/testnet/transaction/4c549a68852298a8690ecb21ad121bbd5ae2b65f6c87c7dd824d261c837b31dc) | VerifierKeySet |
| Setup | Creates block H (2 CCD) | Owner | [3ad201f3](https://ccdexplorer.io/testnet/transaction/3ad201f3da7ab71b2f62b46910a6025baca0fb7d49e502ce3a082308d6a67a05) | BlockCreated |
| Setup | Accepts block H with the badge | Payee | [e4cdcbde](https://ccdexplorer.io/testnet/transaction/e4cdcbde61b94db973f53d6cbeff9ac77007b7e2ed3ba9fba43e59d719976ce4) | BlockAccepted |
| Setup | Delivers block H | Payee | [7daf9fa2](https://ccdexplorer.io/testnet/transaction/7daf9fa2192c5e9238367a67b4f9fc41872e2cae7bde0715f22dae3f6484bb1e) | DeliverySubmitted |
| Setup | Approves block H | Owner | [ee3f1af0](https://ccdexplorer.io/testnet/transaction/ee3f1af0764e012f364193c981dcef2ec6afea9edbb760ff059b63fb4687998f) | ReleaseApproved |
| Setup | Releases H | Agent | [36f4ce12](https://ccdexplorer.io/testnet/transaction/36f4ce12b91ad779535dc5e02b4d83a27a798fa7dfe3688edb0c3db80803d631) | Released |
| Setup | Releases block 1 (10 CCD, over the daily cap) | Agent | [e7afb7df](https://ccdexplorer.io/testnet/transaction/e7afb7df579cd997bc065cc5b25789ee9ac69db916d6224e2a42b30a83a2727a) | Denied DailyCap on block 1 |
| Setup | Pauses the contract | Owner | [5ed16fb9](https://ccdexplorer.io/testnet/transaction/5ed16fb91b80fc66490ce3c9df72fd0cd8cae0533171447ca65413c6be2349a5) | PausedChanged |
| Setup | Releases block 1 while paused | Agent | [2651cfe6](https://ccdexplorer.io/testnet/transaction/2651cfe637184e6ee945e348884cdf512a6530febca56c519b7a7dd19d5fa47d) | Denied Paused on block 1 |
| Setup | Resumes the contract | Owner | [493c9fc1](https://ccdexplorer.io/testnet/transaction/493c9fc1310cd1a8655f8e3f68cbe1a293c2c7b8e918fd6409ddc182d2f419cf) | PausedChanged |
| Prepare | Creates block J (2 CCD) | Owner | [9b63c7be](https://ccdexplorer.io/testnet/transaction/9b63c7be6a481b74c29c69e7d74226564f54ba7edc177355b30bf7e8ceb5f1c5) | BlockCreated |
| Prepare | Accepts block J with the badge | Payee | [0e5ec9a7](https://ccdexplorer.io/testnet/transaction/0e5ec9a7ac1dce01c59099e1aa8938a31e237ebf1457cba898ec35ffdfe0c2ec) | BlockAccepted |
| Prepare | Delivers block J | Payee | [d113a380](https://ccdexplorer.io/testnet/transaction/d113a38048a972782d95e7a180a6747af34daacbe55983868e86b0c55b31a70b) | DeliverySubmitted |
| Prepare | Creates block U (1 CCD) | Owner | [4024ec40](https://ccdexplorer.io/testnet/transaction/4024ec40ad8a41ce7fe6f9bf4936c16afd0458df0d833bf1b997c720889d7c34) | BlockCreated |
| Prepare | Accepts block U with the badge | Payee | [67844324](https://ccdexplorer.io/testnet/transaction/6784432456dbd6d0f9ea1be79c4b0f728d5b7bd84e3773c8128c61798606f9c4) | BlockAccepted |
| Prepare | Delivers block U | Payee | [7787883b](https://ccdexplorer.io/testnet/transaction/7787883b65d71a765f461022f1d6ba4a22a835cfabdb4dce8d6658078786e11e) | DeliverySubmitted |
| Prepare | Creates block R (1 CCD) | Owner | [b4e2609a](https://ccdexplorer.io/testnet/transaction/b4e2609a167a1ddbf4f8598011d292896f771865dd5e059d9dbdb224b6ac9134) | BlockCreated |
| Prepare | Accepts block R with the badge | Payee | [9b20048d](https://ccdexplorer.io/testnet/transaction/9b20048dd66bd51af8d06aabb9f2075a5f768e09e7ea4cd9e70c6c9d68bbfd0b) | BlockAccepted |
| Prepare | Delivers block R | Payee | [1a3d3dfa](https://ccdexplorer.io/testnet/transaction/1a3d3dfaf4ad2f489a9c4ef98d67132e29241014615d42633fe6c1a728d71dd3) | DeliverySubmitted |
| Prepare | Creates block A2 (2 CCD) | Owner | [af76883a](https://ccdexplorer.io/testnet/transaction/af76883a07f114f0c576370a6a00f7e178cadd3e7ae1420ab4d46a50bd5ea4a6) | BlockCreated |
| Prepare | Accepts block A2 with the badge | Payee | [ed126409](https://ccdexplorer.io/testnet/transaction/ed1264092f4511a8b34b71775fda02c43560bedb1d5808783a277986f3f5e81a) | BlockAccepted |
| Prepare | Delivers block A2 | Payee | [20ed1b17](https://ccdexplorer.io/testnet/transaction/20ed1b170df07dcbf7409bc664499c72adb5cd962c6a6b19aee346740f29117a) | DeliverySubmitted |
| Adjudicate | Judge records a decision on block J (3) | Adjudicator | [24d5578d](https://ccdexplorer.io/testnet/transaction/24d5578dacfc2ab7eadf3f8b275f71c464b92923544c9c8c70c310820eed0df3) | Accepted |
| Adjudicate | Judge records a decision on block U (4) | Adjudicator | [3f1c39b4](https://ccdexplorer.io/testnet/transaction/3f1c39b450663a1da820a0a624945600a315faa5029c3daf482c24bd6ea80f63) | Undetermined |
| Adjudicate | Judge records a decision on block R (5) | Adjudicator | [479d5239](https://ccdexplorer.io/testnet/transaction/479d52391445d9ddbabb076d9aa9d9deed9297202a0086f6f4ba72f4db047543) | Rejected |
| Adjudicate | Judge records a decision on block A2 (6) | Adjudicator | [5ae3a1cf](https://ccdexplorer.io/testnet/transaction/5ae3a1cf76d155df66384a361918249f3f9724cf06a52aea2a26dd57fada4f90) | Accepted |
| Adjudicate | Stale decision on block U (wrong delivery hash) | Adjudicator | [ceb34c00](https://ccdexplorer.io/testnet/transaction/ceb34c00b4de30aebd3729af577f1c3146b78ee3fdff3cf47ff259c8b9e66e76) | Denied StaleBinding on block 4 |
| Adjudicate | Replayed decision id on block U | Adjudicator | [3d83c3ad](https://ccdexplorer.io/testnet/transaction/3d83c3ad792ceeab43c648a8681175863aa8a56bdee44da35d26797d8dd5b2f3) | Denied Replay on block 4 |
| After judge | Turns automatic release off | Owner | [63115a7d](https://ccdexplorer.io/testnet/transaction/63115a7d015f56418967a36575e5adc645b3c95df90dde65166521a61b926f82) | AutoReleaseSet |
| After judge | Releases J while automatic release is off | Agent | [f2b00f63](https://ccdexplorer.io/testnet/transaction/f2b00f631dbfd77c572684a0e1b18e8191085c711490a87fb7d86ef6bd825f79) | Denied AutoReleaseOff on block 3 |
| After judge | Turns automatic release on | Owner | [1af28826](https://ccdexplorer.io/testnet/transaction/1af288265759b7537e233eed20b53930080ba822ee3d823cea1b4e27173a9377) | AutoReleaseSet |
| After judge | Holds block J | Owner | [7610c62e](https://ccdexplorer.io/testnet/transaction/7610c62e652290319e6f00bb8633abe4c5cc7047e02e6877213abc5b13a83d84) | Held |
| After judge | Releases J while held | Agent | [2df20646](https://ccdexplorer.io/testnet/transaction/2df20646f3c6b44a28a8178d8597ffbf5409db61663f8fb67c7125805838e041) | Denied Held on block 3 |
| After judge | Clears the hold on block J | Owner | [c81f0889](https://ccdexplorer.io/testnet/transaction/c81f08894e21698c52df5147f4662942479d369565a33d0b1ea58c2c4a9d563a) | Held |
| After judge | Releases J after the window (automatic) | Agent | [4cca5cdc](https://ccdexplorer.io/testnet/transaction/4cca5cdcccbedbb069b0a8cf3a857b11b59cdf23633c3e9a5dc7c64047a45c0c) | Released |
| After judge | Cancels rejected block R | Owner | [f298361a](https://ccdexplorer.io/testnet/transaction/f298361a12e90282bbf1077a28b036733d624bdcc723d8c6362a4eb9154748c5) | BlockCancelled |
| After judge | Revokes the adjudicator | Owner | [be913e13](https://ccdexplorer.io/testnet/transaction/be913e136e92ad01821d4bdb04ab8d91d8342c47adb80805890107841f12bb71) | AdjudicatorRevoked |
| After judge | Releases A2 after its adjudicator is revoked | Agent | [84f06903](https://ccdexplorer.io/testnet/transaction/84f06903c00ce90403603d91cbc7fd725e9af6ef98f6cc6f84da5259b5253d4b) | Denied AdjudicatorRevoked on block 6 |
| After judge | Registers the adjudicator again | Owner | [1163861b](https://ccdexplorer.io/testnet/transaction/1163861bd4e049120b8cbed263653658c0666ccaffe6a64e2c0ce1dd8eb49ed2) | AdjudicatorRegistered |
| Window case | Creates block W (1 CCD) | Owner | [d28e2ee4](https://ccdexplorer.io/testnet/transaction/d28e2ee45af39e173199ff9d784ba28d7a29d4f80cb77a2051c287b262ac1f75) | BlockCreated |
| Window case | Accepts block W with the badge | Payee | [69768eda](https://ccdexplorer.io/testnet/transaction/69768edae20464cdf4670e3fc47e31c2035b629923ea6ecebb197d37805dbca2) | BlockAccepted |
| Window case | Delivers block W | Payee | [8ae94680](https://ccdexplorer.io/testnet/transaction/8ae946809c551d8a60e552a8c07a9dd68de0acc2d1f8d73510318dc4d048f8ab) | DeliverySubmitted |
| Window case | Judge records an Accepted decision on block W (8) | Adjudicator | [d951401c](https://ccdexplorer.io/testnet/transaction/d951401caaad27adf76ca7cf1c3169da7be61c2b02310172e97e4b03de3d747f) | Accepted |
| Window case | Revokes the adjudicator inside the open window of block W | Owner | [14884e99](https://ccdexplorer.io/testnet/transaction/14884e99a67fd75262746395bbd2de4af702443bb72b21c49ecbeef57aefbcc8) | AdjudicatorRevoked |
| Window case | Releases W while its window is open | Agent | [ab871243](https://ccdexplorer.io/testnet/transaction/ab87124306971b7d8894dea09d274fcec05958a818b11912ffbe2acf85d1b163) | Denied AdjudicatorRevoked on block 8 |
| Window case | Releases W after its window (automatic) | Agent | [25b92231](https://ccdexplorer.io/testnet/transaction/25b92231852d8e5e9241500de7605aa10b48c6a37d47743bff800a3aeee29e81) | Denied AdjudicatorRevoked on block 8 |
| Window case | Holds block W before the adjudicator is registered again | Owner | [719ca507](https://ccdexplorer.io/testnet/transaction/719ca50701e30e4a2f6468e41bc7826bceb3357cc9dde2d597b7a4f5582eb72e) | Held |
| Window case | Registers the adjudicator again | Owner | [8d11fca8](https://ccdexplorer.io/testnet/transaction/8d11fca88590df4d4d484307123d2b3924699664405baf589a6d4b517647eedc) | AdjudicatorRegistered |

### Chain state after the run

The contract is not paused. Automatic release is on, the adjudicator is active, the window is 60 seconds, and the envelope is 10 CCD per block and 12 CCD per day. The next block id is 9.

| Block | Amount | State | Note |
|---|---|---|---|
| 0 (smoke run) | 5 CCD | Released | Approval, [674cd6e1](https://ccdexplorer.io/testnet/transaction/674cd6e17fb6cb8424443fee51669a35b92515759775ec9a50b50973600c8256) |
| 1 (smoke run) | 10 CCD | Approved | Not released. The daily cap refuses the agent until earlier releases leave the 24-hour window. |
| 2 (H) | 2 CCD | Released | Approval, [36f4ce12](https://ccdexplorer.io/testnet/transaction/36f4ce12b91ad779535dc5e02b4d83a27a798fa7dfe3688edb0c3db80803d631) |
| 3 (J) | 2 CCD | Released | Judgment decision `0b47556a…`, released in [4cca5cdc](https://ccdexplorer.io/testnet/transaction/4cca5cdcccbedbb069b0a8cf3a857b11b59cdf23633c3e9a5dc7c64047a45c0c) |
| 4 (U) | 1 CCD | Delivered | Undetermined judgment. The owner decides. |
| 5 (R) | 1 CCD | Cancelled | Rejected judgment. |
| 6 (A2) | 2 CCD | Delivered, held | Accepted judgment. Release refused `AdjudicatorRevoked`. Held in [2e5200b2](https://ccdexplorer.io/testnet/transaction/2e5200b288845b0cea778f9cbf383f694d3b2e0b70e03ff0109da5ca7fc3cff7). The owner decides. |
| 7 (browser run) | 0.5 CCD | Released | Approval, [202f1549](https://ccdexplorer.io/testnet/transaction/202f154903c0f186ce1e1ee47a1e14e7cd51736ffd4e4fbd0ceb6bc9e0666237) |
| 8 (W) | 1 CCD | Delivered, held | Accepted judgment. Both releases refused `AdjudicatorRevoked`. Held in [719ca507](https://ccdexplorer.io/testnet/transaction/719ca50701e30e4a2f6468e41bc7826bceb3357cc9dde2d597b7a4f5582eb72e). The owner decides. |

### Fees and balances

| Group | Transactions | Total (CCD) | Per transaction (CCD) |
|---|---|---|---|
| Gate 2: deploy and init | 2 | 713.940904 | 8.63 to 705.32 |
| Gate 2: smoke and bootstrap | 15 | 131.327785 | 6.55 to 12.36 |
| Live run: setup, prepare and after judge | 33 | 524.205628 | 10.38 to 23.95 |
| Live run: adjudicate | 6 | 120.807454 | 18.90 to 21.16 |
| Live run: window case | 9 | 211.534105 | 22.57 to 24.92 |
| Browser run, hold and DailyCap refusal | 7 | 150.945580 | 19.61 to 24.88 |
| Total | 72 | 1852.761456 | |

The 72 transactions, from the module deploy to the browser run, cost 1852.761456 CCD in total. The module deploy alone cost 705.315792 CCD. The plan budgeted about 300 CCD for about 40 calls, including the deploy. The module deploy alone cost 705.32 CCD, so the run overran that budget. The owner has not yet accepted the overrun.

Cost per transaction rose during the session, with the same module: 6.55 to 12.36 CCD in the smoke run, 10.38 to 15.19 in setup, 19.49 to 23.95 after the judge, 19.61 to 24.88 in the browser run, and 22.57 to 24.92 in the window case. The cause was not checked. Budget 25 CCD per call for the demo, and measure again before go-live.

Refused calls cost fees too. The ten refused calls cost 196.760066 CCD in total. The owner paid for eight of them as sponsor, at 12.26 to 24.03 CCD each. The adjudicator paid for the two refused decisions, at 20.81 to 20.83 CCD each.

The owner's balance was 17940.776234 CCD at the start of the live run and 17314.516895 CCD after the window case. The drop of 626.259339 CCD equals the owner's fees for setup, prepare and after-judge (378.337629 CCD), the browser run (107.346267 CCD) and the window case (140.575443 CCD). After the window case, the four accounts matched their expected balances to the micro CCD.

### Notes

- The first setup attempt stopped at block H's creation, with HTTP 400 ("amount must be CCD above zero, with at most six decimals"). The retry passed. The cause was not isolated. The only change between the attempts was in `app/scripts/e2e-testnet.ts`. No app code changed.
- Blocks 4, 6 and 8 wait for the owner. Block 4 is Undetermined. Blocks 6 and 8 are held, so that the re-registered adjudicator cannot release them before the owner decides.
- Open question: should a re-registered adjudicator's pending decisions stay releasable? The contract says yes today. The spec covers revocation only.
- The revoke after the judge came 20 seconds after block 6's window had closed. The rule that a revoke stops an open window was tested live only by the window case (block 8).
- The app's default receipts sync failed against this gateway from height 51142583 on, because the gateway refused bursts of 8 heights. A paced driver read one height at a time, with a 250 ms pause, to bring the receipts cache to the chain tip. It ran twice: after the live run and after the window case. The driver is a scratch file outside the app code. Before go-live, the app's sync must work under these gateway limits. On 8 Dec 2026 a verification run of the sync hit the same limit, and a retry resumed from the stored cursor. The sync reads 20-block chunks, and the judge's scan reads at most 60 heights a pass (`JUDGE_SCAN_HEIGHTS` in `app/src/config.ts`).
- Checks 33 and 42 have the same name, "adjudicator is active again". Both pass. The name was not changed.
- The judge in this run is the advisory fake model `advisory-fake-model`. Its judgments show the mechanics only.
- The app server holds the verifier seed on testnet, as disclosed. Anyone with that seed can sign badge attestations for this testnet contract.
- The live run predates two app changes made after the final review. The Host and Origin guard (C-1) refuses requests that name another host or come from another page. Judgment answers (I-2) are now deleted 30 days after their block closes. Neither change alters a contract call. The guard is covered by `app/test/guard.test.ts` (5 tests). The owner, payee and decisions pages were checked in Chromium on the guarded server: 9 of 9 checks pass. Chain writes in that check were recorded, not sent.

## v3 Gate 1 (22 Nov 2026, offline, no chain writes)

Gate 1 checks the v3 contract before any deploy. This run made no chain calls and spent no CCD.

**Result: Gate 1 passed.** The full Rust suite ran 117 tests, and all 117 passed.

### Checks

| Check | Expected | Got | Result |
|---|---|---|---|
| full Rust suite (`cargo test --no-fail-fast`) | all pass | 117 passed, 0 failed, no warnings | pass |
| contract tests (`tests/payout_blocks.rs`) | all pass | 100 passed | pass |
| attestation tests (`tests/attestation.rs`) | all pass | 10 passed | pass |
| vector tests (`tests/vectors.rs`) | all pass | 7 passed | pass |
| second build of the module | same SHA-256 | same SHA-256, 82,622 bytes | pass |
| wrong policy expectation | `policy_scenarios_hold` fails | fails at `tests/vectors.rs:355` | pass |
| contract accepts Low confidence as Accepted | `first_ruling_mapping_holds` fails | fails | pass |
| restore after both mutation checks | source and module as before | source matches its backup; module SHA-256 `476be4f0...` | pass |

### Module

- File: `contract/concordium-out/module.wasm.v3`
- Size: 82,622 bytes
- SHA-256: `476be4f0cb2ca11ce7791b39225b31565ccab6c75b82694bed4cbe858669d4f1`
- Built with `cargo concordium build`. It is not a verifiable build yet.
- Superseded on 23 Nov: the empty-delivery fix changed the module to 82,721 bytes, SHA-256 `75b3acc8...`. The figures above are for the earlier build. See `docs/module-size-v3.md`.

### Coverage

- `tests/vectors/v3-policy.json` holds the 12 first-ruling mappings and 30 scenarios. Each of the 20 deny reasons has at least one scenario. The scenarios cover the window end, the decision deadline, the appeal deadline, the 24-hour cap roll, the 3,600,000 ms decision expiry, and the 72-hour pause.
- The fixtures in `tests/fixtures/` come from `PAYOUT_WRITE_FIXTURES=1 cargo test --test vectors regenerate_fixtures`. `fixtures_are_current` fails when a committed file no longer matches the contract.
- The state fixture covers all 12 State fields, all 7 statuses, both ruling outcomes, an appeal, ledger entries, a pause, active and revoked judges, and replay ids. The events fixture has 24 examples covering all 16 event variants. The params fixture has 11 examples.

### Notes

- The app does not read these fixtures yet. Task 13 decodes them in TypeScript and checks that the bytes match.
- The mutation checks changed the policy file and the contract source for a short time. Both were restored from backups, and the hashes were checked again.

## v3 testnet deployment and smoke run (23 Nov 2026 UTC, contract `<13128,0>`)

The v3 contract is `<13128,0>`, recorded in `deploy/testnet-v3.json`. Its module is `contract/concordium-out/module.wasm.v3`, 82,721 bytes, SHA-256 `75b3acc81ad75f114ea54afd7680a8a7b5559b60fcf5375c80d401de336236e2`. This is the embedded-schema build after the empty-delivery fix, not a verifiable build.

### Deployment

| Step | Transaction | Energy | Cost |
|---|---|---|---|
| Module deploy | `c71e1d442662f859a24b13bee0c8dd6f2707f15c0fd9d063d31227a305426c72` | 91,153 | 759.50 CCD |
| Init | `bafca60b9bf5bf35d2e7d13826905e7b8d2a7716d689414994270c59a47a544d` | 1,142 | 9.52 CCD |

Deploy and init cost 769.02 CCD together, and the owner balance fell by the same amount. Read back after init: policy 3, not paused, 10 CCD per block, 20 CCD daily cap, no judges, no blocks, next id 0.

### Roles

| Role | Account | Credential |
|---|---|---|
| owner (admin) | 44Rt6Ck5ZtvHdDdjY3sH5kz2FbkxYrCWPmhaBMXY1pf9yrbegE | 0 |
| payee (worker, badge 1385) | 4MMcTyrPBboJ8r6jPg1uzZNZce5z7guj1xa1QdFuoweSwXUEa2 | 1 |
| judge A | 3nECVr1DQDue9LMkuCpPPa7UdU332u5EyXS78g8VdRaRkC5Eyp | 3 |
| judge B | 3Zjf3XEanV48Bfj4qdEhsVd3tU9aSJmUY423CsRymPiEoEs8mm | 2 |
| release | 35edpyAXu6hAAA9fnHfenqbUnTbBE8YJGUWjQPgXxN44KP6WtP | 4 |

The release account was created on 23 Nov (credential transaction `ac308ee3fdf9e5976379c09cc585b8653e4bb5499f24527c6c2122b5ee4fff85`) and funded from the testnet drop with 20,000 CCD. Judge B is the spare account from v2. It was registered after the smoke run (see Judge B below).

### Checks

- `deploy.ts --check` passed at 05:39:56 UTC after the deploy, and again at 06:00:14 UTC before the smoke run.
- The worker badge (token 1385) checked valid on testnet at 06:00 UTC.
- `smoke-v3.ts --check` passed at 06:38:22 UTC on the state the run left. It reads the chain and sends nothing.
- `deploy.ts --check` passed at 06:39:15 UTC after judge B: judges 2, blocks 4, next id 4, not paused.
- After the read change, the app test suite gave 225 tests: 221 pass, 0 fail, 4 live tests skipped. `tsc --noEmit` exits 0.

### Smoke run

The run came in two parts. Run 1 stopped at the spend guard before block D. Run 2 resumed from that state.

- Run 1 (06:00:14 to 06:04:40 UTC, `logs/task14-smoke-run1.log`): a 50 CCD deposit, judge A registered, blocks A, B and C created, accepted and delivered. Blocks A and C were judged and released. Block B was approved by the owner before any ruling and released on the approval path, with no judgment. The guard stopped the run before block D's create. Owner fees: 115.00 CCD.
- Run 2 (06:25:14 to 06:27:21 UTC, `logs/task14-smoke-run2.log`): block D created (10 CCD), accepted, delivered and judged. Its release was denied by the daily cap, as the run expects. The owner paused the contract, a create during the pause was denied with Paused, and the owner ended the pause. Owner fees: 89.05 CCD.
- Run 2 then failed on its own final read, which could not decode the state (see Findings). Its final check did not run.
- Final check (06:38:22 UTC, `smoke-v3.ts --check`, read-only): blocks A, B and C Released; block D Delivered; next block id 4; ledger 15 CCD; 10 CCD reserved; not paused. It passed.
- The rulings in this run were not made by a model. `smoke-v3.ts` sends judge A's ruling itself, with a fixed "satisfied" answer (`judgeAccepts`). The run tests the contract's rules and the spend guard. It does not test the judge's answers.

### Judge B

Judge B registered in transaction `b3af53600cd1ae038625ba7da4d7af791b95f38c0cb8c708c19db559f246e89f` at 06:38:47 UTC. The owner paid 18.09 CCD. Judge A's registration cost 8.03 CCD on the empty state. Judge B's cost more because the state held four blocks (see Findings).

### Findings

- The state entry keeps stale bytes after a shrink. concordium-std 11.0.0 `commit_state` truncates the entry to its current size, so it never shrinks it (concordium-std 11.0.0, `src/impls.rs`, lines 2656 to 2664). After the pause ended, the entry held 1,137 bytes and the state held 1,129. The contract's `view` returns exactly the 1,129 bytes, and they are a prefix of the entry. The app now reads the state through the view, and its strict decoder is unchanged. A later contract version would need to shrink the entry explicitly. That is not tested.
- Call cost grows with state. Every block stays in one state entry that each call reads and writes. Judge A's registration cost 8.03 CCD on an empty state. Judge B's cost 18.09 CCD with four blocks. Real use needs settled blocks pruned or stored per block, which means a new deploy (about 760 CCD at the current rate).
- The view returns the whole state. The node's return-value size limit (not measured here) will cap how many blocks the state can hold, and it may do so before the raw entry would.
- Upstream: a quick search found no fix for `commit_state`. The latest concordium-std source was not checked.

## v3 synthetic judgment through Gemini (23 Nov 2026 UTC)

One synthetic judgment went through the judge's own prompt (`judge-v3.0`), the model routing in `app/src/model.ts`, and the parser in `app/src/judge.ts`. The script is `app/scripts/judge-synthetic.ts`. Its brief and delivery were made up: a three-line poem about the sea. No judge pass ran, no chain call was made, and no client content was sent. The owner confirmed paid billing and approved one synthetic judgment (AskUser answer, 23 Nov). `JUDGE_MODEL` was set for that process only.

- Model: `gemini-4-hydrogen` (stable ID), paid tier, no temperature sent.
- First attempt: the API answered 503 UNAVAILABLE. No answer came back, so no judgment was made. The owner approved one judgment, so one retry followed 30 seconds later with the same content.
- Retry: 53,989 ms. Tokens: prompt 244, answer 22, thinking 95. Cost at list price: 0.001244 USD ($1.50 input and $7.50 output per 1M tokens, from the pricing page read on 23 Nov).
- Raw answer: `{"satisfied": true, "verdict": "delivered", "confidence": "high"}`
- The answer parses as a judgment. The judge would record Accepted.
- Evidence hash: `aa3e97a43d6fd238f8b6227ac18b8154f403d2f3d4116301449dc19fa8a59007`

### Findings

- Latency: 54 seconds for a 244-token prompt, close to the judge's 60-second timeout (`JUDGE_TIMEOUT_MS`). The thinking was short, so the delay most likely came from the service. One call does not show the usual delay. Measure more calls before the live judged runs rely on the timeout.
- Failed calls: in the live judge, a failed model call records an Undetermined decision on chain at once, paid by the judge's account. The judge tries again on later passes, up to three attempts, and each attempt sends the content to the model again. Safety blocks are not final yet. Making them final needs a judge change.
- Availability: one 503 in two calls. A short outage costs time. A block that uses up its attempts ends Undetermined, not with a wrong ruling.
- Output limit: 22 answer tokens and 95 thinking tokens, far below the 16,384 ceiling. Nothing was cut short.

## v3 Gate 2: 72-hour pause test (28 Nov 2026 UTC, contract `<13128,0>`)

The owner approved this test on 28 Nov 2026. The owner paused the v3 contract once, and the pause ends by itself. `app/scripts/pause-v3.ts` sent the pause and one refused create. It did not send `set_paused(false)`, so the pause runs its full 72 hours. The pause ends at 2026-12-01T05:22:43.830Z.

### Plan

Read-only, 05:22:07 UTC, `pause-v3.ts --plan`:

- Chain: next block id 4, judged ledger 15 CCD, reserved 10 CCD, not paused.
- Owner fees 991.254869 CCD of the 1,400 CCD cap. Bounds: 20 CCD for `set_paused`, 18 CCD for the create. Worst case 1,029.25 CCD.

### Transactions

| Step | Transaction | Result | Owner fee |
|---|---|---|---|
| Owner pauses the contract (`set_paused(true)`) | `7f5daeb10d96bd8af19c9ec05bb68fd3958f22ff22ee99fe03798f64befa353c` | PausedChanged: paused, until 2026-12-01T05:22:43.830Z | 17.09 CCD |
| Owner creates a 1 CCD block during the pause | `503aeb81ab7c206531f563239eccedbd0a46a6954c93807f34a61fb8c05b81aa` | Denied Paused, no block | 17.83 CCD |

Owner fees went from 991.254869 CCD to 1,026.175870 CCD. Headroom under the cap is 373.82 CCD.

### Checks

- The pause end is 72 hours after the call. `pauseEndOk` allows 10 minutes either way. The difference here is about 4 seconds.
- The refused create returned Denied Paused with no block. The next block id stayed 4, and the reserve stayed 10 CCD.
- `pause-v3.ts --check` at 05:23:14 UTC: paused, 4,320 minutes left.
- Send log: `logs/pause-v3-send.log`.

### Result

Block D was released on 8 Dec 2026 at 18:00:56 UTC, after the pause had ended (2026-12-01T05:22:43.830Z). The owner approved the release. Block D's ruling came from the advisory fake model of 23 Nov, so this release does not show a live judgment. The release went through, so the contract was not paused at that time. The read-only check planned for 1 Dec is not recorded in this file. See the v3 Gate 3 section.

### Notes

- Block B: approved by the owner before any ruling (`ReleaseApproved`), then released on the approval path. Blocks A and C were the judged blocks.
- The contract keeps the pause end in the state after the pause ends. Its checks use `now < until`, so the pause is over once that time passes. `smoke-v3.ts --check` and `app/src/resume.ts` treat any stored pause end as a pause. They expect `null`, so they fail on this state until they are changed.
- Each new pause call sets a new 72-hour end, so pauses can be chained. This is disclosed for the whitepaper.


## Judge no-answer rule: review notes (28 Nov 2026 UTC)

This change was committed as `f6361c6` on branch `judge-noanswer-f8` and merged into `payout-blocks` as `9368cc4` on 8 Dec 2026. The merge changes `README.md`, `app/src/judge.ts`, and `app/test/judge.test.ts`.

A model call that gives no answer (a timeout, an HTTP error such as 429 or 503, an empty reply, or a network failure) sends nothing to the chain on that try. The row stays pending, and the next pass tries again. On the third no-answer, before the cutoff, the judge sends one final Undetermined and then stops. An answer that does not parse still records an Undetermined decision on that try, as before.

Review 80953c57 (read-only, 28 Nov) approved the change, with no Critical or Important findings. Fresh checks at the review: `tsc` exit 0; judge tests 35 of 35 pass; full `npm test` 247 run, 243 pass, 0 fail, 4 skipped. On 8 Dec 2026 the full suite on the merge base `c8208d4` gave 313 tests, 309 pass, 0 fail, 4 skipped. A check with a stubbed fetch, which makes no network call, showed that the adapter throws for HTTP 429 (RESOURCE_EXHAUSTED), HTTP 503 (UNAVAILABLE), a timeout, and an empty reply. The real Gemini 429 and 503 replies have not been observed, because no call was made to produce them. The judge now calls Nebius, and no real 429 or 503 reply from it has been observed either.

Two review notes are accepted as documented limits:

- A no-answer clears the row's link to an earlier decision id. The chain keeps that decision's event. Only the row's pointer is lost.
- A row that never reaches the attempt limit stays pending after the cutoff, and nothing is sent. The judge gives the block no ruling.

## v3 Gate 3: model-ruled settlement on testnet (8 Dec 2026 UTC, contract `<13128,0>`)

Gate 3 needed the owner's approval of a model provider and one live judged run. The owner chose DeepSeek V4.1 Flash on Nebius for the testnet judge at 09:15 UTC. At 17:44 UTC the owner approved the live judge run, with a spend cap of 1.00 USD in any 24 hours and zero data retention (ZDR) on. The owner approved each live step separately.

**Result: settled on testnet, signed off by the owner on 8 Dec 2026.** Block 4 was judged Accepted by a live model, and it was released to the payee. Block D was released on the owner's approval. Its ruling came from the advisory fake model of 23 Nov, so it is not a live ruling. The owner signed off Gate 3 on 8 Dec 2026.

### Pre-run check

On 8 Dec 2026 at 09:06 UTC, five synthetic calls went to the same model. All five answered Accepted, with latencies of 418 to 865 ms, for 0.0013002 USD at list price in total. No chain call was made.

### Chain steps

| Step | Sent by | Transaction | Result | Fee (CCD) |
|---|---|---|---|---|
| Create block 4 (1 CCD) | Owner | [2dbcd8d6](https://ccdexplorer.io/testnet/transaction/2dbcd8d6b047e83b118594ef774defdcf8bd10b6484aa4f145a7022a10569192) | BlockCreated | 25.896724, owner |
| Accept block 4 | Payee | [3a9349dc](https://ccdexplorer.io/testnet/transaction/3a9349dcbf62866b7444909f1e349b53283a0eacb8aad0bd817730f7d9a78159) | BlockAccepted | 26.763669, payee |
| Deliver block 4 (file SHA-256 `35275fd8…`) | Payee | [e44e1dcd](https://ccdexplorer.io/testnet/transaction/e44e1dcd20de3cad5adbe79512e74c62e5aaf465b44ca98b2e6d236553a64a45) | DeliverySubmitted | 25.847032, payee |
| Judge A records Accepted (decision `a3e7101a…`) | Judge A | [ddc1f1bd](https://ccdexplorer.io/testnet/transaction/ddc1f1bd33f2d10583eb9ec28c622d98aa268c01c04bfb8e87418ddcc94a3c65) | WindowOpened, DecisionRecorded | 29.033944, judge account |
| Release block 4 (1 CCD to payee) | Release account | [d1e0cfe6](https://ccdexplorer.io/testnet/transaction/d1e0cfe6d8283184c8ebcafda2f5ffe3602da996df3aa4d688d88984d575b661) | Released, 17:52:28 UTC | 32.188880, owner as sponsor |
| Release block D (10 CCD to payee) | Release account | [be97a059](https://ccdexplorer.io/testnet/transaction/be97a05919c7f7dba82b58535cba7a1e38258ce92d7f29743bcabd2d7f674bfc) | Released, 18:00:56 UTC | 32.234496, owner as sponsor |

The model call for block 4 took 1,293 ms. Tokens: prompt 311, answer 23, thinking 579. Cost was 0.001631 USD at list price, under the 1.00 USD cap. The decision landed at 17:45:23 UTC, and the review window closed at 17:46:23 UTC. Block 4 was released with no appeal. The judge process was stopped at about 17:52 UTC, after its one ruling. Decision id `a3e7101ae1cf01f38ebbbd4e98bead8995fbe3ab548c34b11d2e2982c797c60d`, evidence hash `cca1dfcdc19bdeb7ed041a18709d09651290a7def0e773173054066aa80bc1c2`.

### Contract state after Gate 3

- Blocks 0 to 4 are all Released. The next block id is 5.
- Contract free balance 14.000000 CCD.
- Judges A and B are active.
- Not paused. The pause ended at 2026-12-01T05:22:43.830Z, and the stored pause end stays in the state.
- Owner fees since the v3 setup: 1,116.495970 CCD of the 1,400 CCD cap.

### Fees above the approvals and guidance

The owner accepted these overruns as recorded on 8 Dec 2026:

- Release of block 4: 32.19 CCD, against the 26 CCD in its approval.
- Judge decision: 29.03 CCD, against the 27 CCD estimate in its approval.
- Create of block 4: 25.90 CCD, above the 20 to 25 CCD guidance.
- Release of block D: 32.23 CCD, against about 32 CCD in its approval.

### Caveats

- Judges A and B are run by one operator, so their rulings are not independent. Only judge A ruled in Gate 3.
- The brief and delivery were synthetic. One ruling does not measure judgment quality. The owner and payee pages now say which rulings a live model made.
- The owner stated that ZDR is on for the Nebius account, and on 8 Dec 2026 chose to keep it on. The agent cannot read that setting. Nebius's public terms conflict on training, so the terms for real client content are not confirmed. Gate 3 sent only synthetic brief and delivery text to Nebius.

### Receipts sync bug (found and fixed 8 Dec 2026, merged from `receipts-release-fix`)

From block D's release at 18:00:56 UTC, every sync tick failed with `NOT NULL constraint failed: receipts.payee`, and the receipts CSV stopped at block 4. A receipt took the payee, the delivery hash, and the ruling ids from the cache's events only. A new cache starts at the chain tip, so the cache held no creation event for block D. A failed chunk rolled back and kept its cursor, so every tick failed the same way.

The fix takes those facts from the contract block when the cache holds no event for them. A test reproduced the failure first: a block created before the cache started, then released. On a copy of the live cache, the stalled chunk now syncs. Block D (id 3) gets its receipt, with the payee and hashes from the contract, and the cursor moves past the stalled chunk. The branch is merged, and the demo server restarted on the merged code on 8 Dec 2026. The live CSV now shows block D (transaction be97a059).

Blocks 0 to 2 were released before the cache started, so the cache has no receipts for them. The owner chose no backfill, so these blocks stay a documented gap.

### Spend guard bounds (8 Dec 2026, branch `call-bounds`)

The create bound (18 CCD) and the release bound (23 CCD) in `app/src/spend.ts` were below the 8 Dec costs. With those costs, the bound test failed first on the create bound. With the old release bound, it also fails on the release assertion. The bounds are now 30 CCD for a create and 36 CCD for a release. The full suite gave 313 tests, 309 pass, 0 fail, 4 skipped, and `tsc --noEmit` exits 0.

## v3 demo run: block 5 (8 Dec 2026 UTC, contract `<13128,0>`)

The demo run used the v3 contract to create, accept, deliver, approve and release one 2 CCD block. The owner approved the run with a 100 CCD limit on the owner's spend. The brief and the delivery were synthetic. The owner approved the release, so no judge ruled on block 5, and no model was called.

### Pre-run check

Read-only, at 20:38 UTC on 8 Dec 2026:

- The contract was not paused. Its free balance was 14.000000 CCD, and the next block id was 5.
- The payee's agent badge, `JyP9VsLzkvyGx1Ti9UY4V` (token 1385), was valid, and its registry status was Active.
- Balances: owner 16,078.917911 CCD, payee 19,834.756548 CCD, release account 19,994.826989 CCD.
- Owner fees since the v3 setup: 1,116.495970 CCD of the 1,400 CCD cap.

### Chain steps

| Step | Sent by | Transaction | Result | Fee (CCD) |
|---|---|---|---|---|
| Create block 5 (2 CCD) | Owner | [4a2b8b5f](https://ccdexplorer.io/testnet/transaction/4a2b8b5f62607ab84b300daadc5a5e79f5e1e94e1fb64542d92406ab58a80c2d) | BlockCreated | 29.964607, owner |
| Accept block 5 | Payee | [b214eddd](https://ccdexplorer.io/testnet/transaction/b214eddd82a4291411ed23c541cc369c22ee32f3f788b4c4d4829feb17ae43e3) | BlockAccepted | 30.756862, payee |
| Deliver block 5 (file SHA-256 `a658576b…`) | Payee | [f24a601b](https://ccdexplorer.io/testnet/transaction/f24a601bbad1ef0ee37b6da55c9915a7501716627c7b0942465b8bc3e589b53c) | DeliverySubmitted | 29.823520, payee |
| Approve block 5 | Owner | [b09ead97](https://ccdexplorer.io/testnet/transaction/b09ead978305f99eaec6df642fa20c12f3b7387114a88a7a3e31bc0927f9a252) | ReleaseApproved | 28.987854, owner |
| Release block 5 (2 CCD to payee) | Release account | [fcd45af6](https://ccdexplorer.io/testnet/transaction/fcd45af6605c97ae51aa70b14bcedcd07f6690c6e2ea281fe6f265e7eddefa2c) | Released | 34.490228, owner as sponsor |

None of the five calls shows a Denied event.

### Result and fees

- Block 5 was released. The payee received 2.000000 CCD. Blocks 0 to 5 are all Released.
- The contract's free balance is 12.000000 CCD, and it is not paused.
- Owner spend on the run: 93.442689 CCD (create, approve and the sponsored release). This was under the 100 CCD limit.
- Payee fees: 60.580382 CCD (accept and delivery).
- Both accounts: 154.02 CCD. The estimate shown to the owner was 123 to 137 CCD.
- Owner fees since the v3 setup: 1,209.938659 CCD, leaving 190.06 CCD under the 1,400 CCD cap.
- The app's receipts sync hit the gateway's rate limit once, then logged one new receipt.

Create, accept and delivery each cost about 4 CCD more than the same step for block 4, about 15 to 16% more. The release cost 2.30 CCD more than block 4's release. The approval cost 28.99 CCD, against 12.05 CCD for the approval of block B in the 23 Nov smoke run. The cause is not established. The contract holds more state now, and the network price may have changed. A read-only check of the network's energy rate would tell the two apart. That check has not been run.

### Spend guard bounds (8 Dec 2026, branch `approve-bound`)

The approve cost 28.99 CCD, over its 18 CCD bound, so the spend guard reserved too little for it. The approve bound is now 32 CCD. That change is committed as `d57530d` on branch `approve-bound`.

The create bound (30 CCD) was 0.04 CCD above the block 5 create (29.96 CCD). The release bound (36 CCD) was 1.51 CCD above the block 5 release (34.49 CCD). On the same branch, these bounds are now 33 CCD and 38 CCD. Each change was tested red, then green. The create and release change is committed as `81a811b29306def1cdc0780ec1ec585150a208e0` on branch `approve-bound`.

The full suite on the branch gave 319 tests, 315 pass, 0 fail, 4 skipped, and `tsc --noEmit` exits 0.

### Owner decisions (8 Dec 2026)

- The owner approved the run with a 100 CCD limit on the owner's spend.
- The owner accepted the run's fees as recorded.
- The owner raised the approve bound to 32 CCD, and set the create and release bounds to 33 and 38 CCD.
- The owner decided to film block 5 as it stands. The video needs no new chain calls and no CCD.
