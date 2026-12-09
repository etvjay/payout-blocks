# Payout blocks

Payout blocks is a testnet prototype for paying an AI agent for delivered work on Concordium. A business funds a block on chain for an agent. A judge rules on the delivery. The contract applies the rules: a review window, one appeal decided by a second judge, a 50/50 split when no decision arrives in time, an emergency pause, and caps on each payout. The agent's account must hold a valid Verified by Concordium badge to accept a block.

**Testnet only.** The money is test CCD with no value. The identities behind the accounts and the badge are test identities. Do not use this with real money.

## How a block moves

1. **Create.** The owner deposits test CCD and creates a block for a payee account. The block has a brief, an amount, a due time, a review window (default 48 hours) and a decision time (default 72 hours after delivery). The contract reserves the amount and fixes the brief's SHA-256. The per-block maximum (10 CCD) and the daily cap (20 CCD in any rolling 24 hours) are fixed at deploy. The owner can cancel a block until the payee accepts it.
2. **Accept.** The payee accepts before the due time. The app checks the badge in the Concordium Agent Registry. The badge must be valid, on testnet, Active, and owned by the payee account. The server then signs an attestation for the block and the badge, and the contract checks that signature.
3. **Deliver.** The payee sends one file of up to 5 MiB (5,242,880 bytes). The browser computes its SHA-256. The server stores the file before the chain records the delivery. If the chain refuses the delivery and no block uses the file, the server removes it. The contract refuses an empty file.
4. **Rule.** The judge reads the brief and the delivery. Plain text and Markdown in UTF-8 go to the model. Any other file, an empty file, or a file still missing 2 minutes after delivery is Rejected without a model call. A brief or file that does not match its hash is Undetermined. A first ruling must arrive before the decision deadline. An Accepted or Rejected ruling opens the review window.
5. **Appeal.** During the window, the losing party may appeal once. The owner appeals an Accepted ruling, and the payee appeals a Rejected one. A judge other than the first one rules within the decision time counted from the appeal, and that ruling is final. If no other judge is active, the appeal is refused.
6. **Pay, refund, or split.** Once the rules allow it, anyone can trigger the result. The app's release loop does this on its own.
   - Accepted, with the window over and no appeal, or an accepted appeal: the payee is paid. This payout is capped.
   - Rejected, with the window over and no appeal, or a rejected appeal: the owner is refunded.
   - No first ruling by the decision deadline, or no appeal ruling by its deadline: the block splits 50/50. The payee gets half, rounded down, and the owner gets the rest as free balance.
   - The owner may approve a delivery only before any ruling. An approved block is paid and is not capped. After a ruling, approval is refused.
   - A block that the payee never accepts or delivers by its due time can be refunded by anyone.

The owner pays the fee for the release loop's calls as sponsored transactions. That setting is `RELEASE_SPONSOR`.

`RELEASE_LOOP=off` stops the server from releasing, settling, or refunding expired blocks on its own. Then a release goes out only through `POST /blocks/:id/release`, and a settlement only through `POST /blocks/:id/settle`. An expired block has no refund route, so that refund is a manual call. Unset or `on` keeps the loop running. Any other value stops the server at start.

**Pause.** The owner can pause the contract for up to 72 hours per call, and the pause ends by itself. While paused, the contract refuses new blocks, releases, and settlements. Accepts, deliveries, rulings, appeals, approvals, cancellations, and withdrawals still work, and deadlines keep running.

**Refusals.** Each refused call comes back as a `Denied` event with its reason, for example `DailyCap`, `Paused`, `PastDeadline`, `SameJudge`, or `AlreadyApproved`. A refusal moves no money, and it costs the same fee as a successful call.

## Where Concordium is used

- A Concordium smart contract on testnet holds the CCD and enforces each rule (`contract/`).
- The Verified by Concordium badge is checked in the Agent Registry on testnet. On accept, the server signs an attestation with a testnet verifier key, and the contract checks the signature.
- Sponsored transactions: the owner pays the fee for the release loop's calls.
- Receipts and the decisions page come from the contract's events.
- An x402 payment on testnet. The record read (`GET /api/v1/records/<blockId>`) costs 0.1 CCD per read, paid with x402's `exact` scheme, with a sponsor paying the transfer's energy. One paid read of block 4 ran on 9 Dec 2026 (see [docs/x402-paid-read.md](docs/x402-paid-read.md)). An earlier spike paid one 0.1 CCD judge fee from the owner account to a judge account (see [docs/x402-spike.md](docs/x402-spike.md)). The app does not charge that judge fee yet. The payout path does not use x402, because x402 pays accounts, not contracts.

## Testnet deployment

- Contract `<13128,0>` is the v3 contract. It was deployed on 23 Nov 2026 from module SHA-256 `75b3acc8…`. [Deploy transaction](https://ccdexplorer.io/testnet/transaction/c71e1d442662f859a24b13bee0c8dd6f2707f15c0fd9d063d31227a305426c72). The record is `deploy/testnet-v3.json`.
- Earlier contracts stay deployed and unchanged, because they have no upgrade path: v2 `<13116,0>`, and v1 `<13109,0>`, which still holds its stranded balance.
- The worker's badge is `JyP9VsLzkvyGx1Ti9UY4V` (token 1385), owned by the payee account `4MMcTyr…`. The registry reported it valid on testnet on 23 Nov 2026 (read only). See [live badge check](docs/live-badge-check.md).
- The agent card is `deploy/agent-card.json`, and its hash is pinned on chain. If the hosted card changes, the hash stops matching, and the badge stops being valid.

## Run it

You need Node 24 (tested with 24.21) and npm 11. For the contract you also need Rust 1.98 and cargo-concordium 5.0.0.

```
cd app
npm install
npm test                  # offline tests, no network
npm start                 # owner, payee and decision pages on http://127.0.0.1:3000
npm run judge             # judge worker, a separate process; it needs JUDGE_MODEL and JUDGE_SPEND_CAP_USD
npm run test:live         # read-only checks of the testnet
```

The pages are `/owner.html` (create, approve, cancel, appeal, pause, judges, receipts), `/payee.html` (accept, read the brief, deliver, appeal) and `/decisions.html` (refusals and judgments).

```
cd contract
cargo test
cargo concordium build --out concordium-out/module.wasm.v3   # not a verifiable build yet
```

Keys live in git-ignored files. `app/keys/testnet.keystore.json` holds one test seed for the owner, payee, two judges, and the release account. `app/keys/verifier.seed` is the key the server uses to sign badge attestations on testnet. Never commit or print either file.

Deploying costs test CCD, and the deploy script refuses to run while a deploy record exists. To compare the chain with the record, run `npx tsx scripts/deploy.ts --check` in `app/`.

The receipts cache is `app/data/payout-blocks-v3.sqlite`, or the path in `DB_FILE`. Keep it between runs. A new cache starts at the chain tip and reads no older blocks, so its receipts begin at that point. The public gateway limits how fast the app can read. Under bursts it answers `Too Many Requests`, and the sync retries the failed chunk on its next tick.

## Judging

The judge's model is DeepSeek V4.1 Flash (`deepseek-ai/DeepSeek-V4.1-Flash-1017-fast`) on Nebius, in eu-south1. The owner approved it for the testnet on 8 Dec 2026, with a spend cap of 1.00 USD in any 24 hours (`JUDGE_SPEND_CAP_USD`). `npm run judge` needs `JUDGE_MODEL` set to that model ID, `JUDGE_SPEND_CAP_USD`, and the Nebius key, from `NEBIUS_API_KEY` or from the file named by `NEBIUS_KEY_FILE` (default `app/keys/nebius.key`). When the judge runs, briefs and delivery text go to Nebius. The owner says zero data retention (ZDR) is on for the Nebius account, and the app cannot check it. Nebius's public terms on training conflict between its documents, so the terms for this use are not confirmed. The app never prints the key.

A failed model call (a timeout, an error, or an empty reply) sends nothing on chain on its first two tries, and the next pass tries again. The third try sends one Undetermined decision, if it ends before the cutoff. Each try sends the content to the model again.

## Limits

- Testnet only. There are no fiat or stablecoin payouts.
- The identity route is a placeholder. The testnet identity provider runs no real identity checks.
- Both judge accounts are run by one operator on testnet, so the judges are not independent. The owner can register a judge it controls, revoke judges, or force a 50/50 split by revoking judges or setting a short decision time. The payee sees these terms before accepting.
- A losing party's appeal ends in a 50/50 split if the appeal judge does not rule in time.
- One live model run has passed on testnet (block 4, 8 Dec 2026). Its brief and delivery were synthetic, and one ruling does not measure judgment quality. The owner and payee pages now say which rulings a live model made.
- Each contract call costs test CCD, and calls get dearer as blocks are added, because all blocks sit in one contract state entry. On 8 Dec 2026 an owner create cost 25.90 CCD, and a release cost 32.19 to 32.23 CCD. The v3 deploy cost 759.50 CCD. Mainnet fees are not measured.
- The server holds the owner key and the verifier key for this demo. It has no login and listens on 127.0.0.1 only. Do not expose it.
- Brief texts and delivery files are client material. The app removes them 30 days after their block closes. A stored file that no block uses is closed an hour after upload.
- Before 23 Nov 2026 the app checked a badge only for validity, not for its owner. The check now also requires the payee account to own the badge. The smoke run used a badge owned by its payee, so its results stand.

## Demo shortcut

The demo app holds the owner's test key and the verifier key. It signs the owner's approvals and the badge attestations, so the owner's wallet does not sign them, and the demo says so. The go-live path moves the approval into the owner's wallet. See [docs/go-live.md](docs/go-live.md).

## Documents

- [v3 design](docs/superpowers/specs/2026-11-22-payout-blocks-v3-design.md) and [v3 plan](docs/superpowers/plans/2026-11-22-payout-blocks-v3.md)
- [v2 design](docs/superpowers/specs/2026-11-22-payout-blocks-v2-design.md) and [v2 plan](docs/superpowers/plans/2026-11-22-payout-blocks-v2.md)
- [v1 design](docs/superpowers/specs/2026-11-21-production-payout-blocks-design.md) and [v1 plan](docs/superpowers/plans/2026-11-21-production-payout-blocks.md)
- [Go-live path](docs/go-live.md)
- [Demo script](docs/demo-script.md)
- [End-to-end testnet results](docs/e2e-results.md)
- [Browser run on the live pages](docs/live-browser-run.md)
- [Live chain check](docs/live-chain-check.md) and [live badge check](docs/live-badge-check.md)
- [x402 paid record read](docs/x402-paid-read.md), [x402 judge-fee spike](docs/x402-spike.md), and [v3 module size and cost](docs/module-size-v3.md)

## Licence

Copyright 2026 Jaydearcadian. Apache-2.0. See [LICENSE](LICENSE).
