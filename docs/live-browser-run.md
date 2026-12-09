# Browser runs on the live testnet pages

This file covers two earlier runs. The v1 run on `<13109,0>` comes first. The v2 run on `<13116,0>` is at the end. The current v3 result is the block 5 run in [e2e-results.md](e2e-results.md).

## v1 run (22 Nov 2026, contract `<13109,0>`, block 4)

Run on 22 Nov 2026 (UTC) against the testnet contract `<13109,0>`. The app ran on 127.0.0.1:3000. A Chrome DevTools driver (`/tmp/pb-browser-live.mjs`, kept outside the repo) drove headless Chromium through the real owner and payee pages, from creating a block to the payee seeing it as paid. Every write was a real testnet transaction. Nothing was mocked. The driver stopped at the first failed step and did not retry a write.

**Result: 9 of 9 checks passed.** The driver exited with code 0 (log: `/tmp/pb-browser-live.log`). The app was stopped after the run, and nothing listens on port 3000 now.

### Checks

| Check | Result |
|---|---|
| Owner creates block 4 (0.5 CCD) on the chain | pass |
| Owner page shows block 4 as Created | pass |
| Payee accepts with agent badge `JyP9VsLzkvyGx1Ti9UY4V` | pass |
| Browser SHA-256 of the deliverable equals the driver's own hash (`68b57c4c...`) | pass |
| Payee submits the delivery hash | pass |
| Owner approves the release | pass |
| The app releases block 4 on its own | pass |
| Payee page shows Released and "Paid. The payment is final on the chain." | pass |
| No page error or console error | pass |

### Transactions

| Step | Sent by | Transaction |
|---|---|---|
| Create block 4 | owner | [457647d1](https://ccdexplorer.io/testnet/transaction/457647d1acf5d719a5d2da5c741b58a49ff770fbe191a64610261bfa408319bd) |
| Accept block 4 | payee | [b0d8fb98](https://ccdexplorer.io/testnet/transaction/b0d8fb98ce816d1cdf94e90208aeb2aae8bd01afa78fbd482556888708ad74e8) |
| Submit delivery | payee | [546afe7f](https://ccdexplorer.io/testnet/transaction/546afe7f536a6dbbf5eff6af9c75af1da81c25b999852f50217be0f9b818ec4f) |
| Approve block 4 | owner | [143b14cb](https://ccdexplorer.io/testnet/transaction/143b14cba3e0346ddcdf7f6c5c61324a643762481c86b7985d2b853cde59235c) |
| Release block 4, fee sponsored by owner | agent | [2d568f19](https://ccdexplorer.io/testnet/transaction/2d568f19d206b2f8198372d893247b56accddeb3642604cd103416b7e6ac1ef3) |

CCDExplorer shows Success for all five (checked 22 Nov 2026).

### Chain state after the run

- Blocks: 0 Released (2 CCD), 1 Delivered (1 CCD), 2 Released (1 CCD), 3 Created (1 CCD), 4 Released (0.5 CCD). Next block id: 5.
- Contract balance 2.5 CCD. Of that, 2 CCD is reserved for blocks 1 and 3. Not paused.
- Nonces after the run: owner 19 (was 17), agent 11 (was 10), payee 9 (was 7). These are the five transactions above.

The state before this run is the end state of the e2e run in [e2e-results.md](e2e-results.md).

### Screenshots

The real-run captures are in `docs/screenshots/`: `live-owner-created.png`, `live-payee-accepted.png`, `live-payee-delivery-ready.png`, `live-owner-approved.png`, `live-owner-released.png` and `live-payee-paid.png`. The mocked captures from the earlier browser check (`owner-statuses-mocked.png`, `payee-delivery-ready-mocked.png`) are not from the chain. Do not use them in the demo.

### Notes

- After Accept, the payee page showed "accepted" before its list had refreshed, so the panel and row still said Created for a few seconds. The refresh reads the chain. The next screenshot shows Accepted. This is a short lag, not a fault.
- The app's release loop released block 4 after the owner's approval. The owner paid the fee as sponsor.
- The identities are testnet test identities with no real identity checks. The app holds the owner's key, so approvals are signed by the app, not by the owner's wallet. The demo must say so.
- The run covered one block. The refused calls (early release, second release, paused release, invalid badge) are covered by the e2e run.

## v2 run (22 Nov 2026 UTC, contract `<13116,0>`, block 7)

The owner and payee pages on the v2 contract, driven by headless Chromium over the DevTools protocol. The driver is kept outside the repo. Every write was a real testnet transaction. The app ran on 127.0.0.1:3000 and was stopped after the run.

**Result: 11 of 11 checks pass, with no page or console error.** Block 7 (0.5 CCD) went from Created to Released. The app's release loop paid it after the owner approved it (Approval path, 11:14:20 UTC).

### Checks

| Check | Result |
|---|---|
| Owner creates block 7 (0.5 CCD) on the chain | pass |
| Owner page shows block 7 as Created | pass |
| Payee reads the brief, and its SHA-256 matches the hash computed by the driver | pass |
| Payee accepts with the valid agent badge | pass |
| The browser's SHA-256 of the file matches the driver's hash, and the delivery is on chain | pass |
| Owner approves the release on the chain | pass |
| The app releases the approved block on its own | pass |
| Payee page shows the block as released | pass |
| Decisions page lists the refused calls of the live runs | pass |
| Decisions page lists the judgments | pass |
| No page error or console error | pass |

### Transactions

| Step | Sent by | Transaction | Result |
|---|---|---|---|
| Create block 7 (0.5 CCD) | Owner | [1372ccb0](https://ccdexplorer.io/testnet/transaction/1372ccb0de20f2e7ebe48f8864fa17c61359642cb2479d077203a8c892f6efb5) | Created |
| Accept block 7 | Payee | [9018fdfa](https://ccdexplorer.io/testnet/transaction/9018fdfaee0a410709be813466bae3e7ad00ce848ca4c2897b25fec2ccdbff89) | Accepted |
| Submit the delivery (file SHA-256 `e932c4e8…4816`) | Payee | [79fbf171](https://ccdexplorer.io/testnet/transaction/79fbf171c85145015c3a56fbe67842fe2038ce1b4796bb32a261281c4eac5357) | Delivered |
| Approve block 7 | Owner | [ff18bf62](https://ccdexplorer.io/testnet/transaction/ff18bf628c472d485c41eb36ab250669e7245b45086155a2d830a5c7208ae560) | Approved |
| Release block 7 (Approval path), fee sponsored by the owner | Agent | [202f1549](https://ccdexplorer.io/testnet/transaction/202f154903c0f186ce1e1ee47a1e14e7cd51736ffd4e4fbd0ceb6bc9e0666237) | Released |
| Hold block 6, before the app started | Owner | [2e5200b2](https://ccdexplorer.io/testnet/transaction/2e5200b288845b0cea778f9cbf383f694d3b2e0b70e03ff0109da5ca7fc3cff7) | Held |
| Release pass of the app: block 1 (10 CCD), 11:13:06 UTC | Agent, fee sponsored by the owner | [6a602ceb](https://ccdexplorer.io/testnet/transaction/6a602ceb5b06c1fe9a324162632a1d8db21f6975c8a05102720d4c56694cd604) | Denied DailyCap on block 1 |

These seven transactions cost 150.945580 CCD in total.

### Screenshots

- Live captures from the v2 run: `docs/screenshots/v2-live-owner-created.png`, `v2-live-payee-accepted.png`, `v2-live-payee-delivered.png` and `v2-live-owner-approved.png`.
- Owner, payee and decisions pages: `v2-owner.png`, `v2-payee.png` and `v2-decisions.png`.

These live captures replaced the earlier fake-chain captures of the v2 pages.

### Chain state after the run

- Block 7 is Released. Block 1 stays Approved, and block 6 stays held.
- The full state after the live run is in the v2 live run section of [e2e-results.md](e2e-results.md).

### Notes

- Block 1 (10 CCD) was refused by the daily cap. Blocks 0 (5 CCD), 2 (2 CCD) and 3 (2 CCD) had been released within the previous 24 hours, so 9 CCD of the 12 CCD daily limit was in use.
- The owner page reads "Review window: 1 minutes" for the 60-second window. This is a plural error in `app/public/owner.html`. It is a deferred minor.
- This run predates the Host and Origin guard (C-1). The owner, payee and decisions pages were checked on the guarded server in Chromium: 9 of 9 checks pass. See [e2e-results.md](e2e-results.md).
