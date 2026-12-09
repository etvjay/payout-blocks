# Demo recording record

The demo video is recorded on the live testnet pages. Every write is a real testnet transaction, and nothing on screen is mocked. The demo runs on testnet only: test CCD has no value, and the identities are testnet test identities. No real identity checks ran.

## Status (8 Dec 2026)

- The current capture is the block 5 run on contract `<13128,0>` (v3), recorded 8 Dec 2026. It shows the owner page, the payee page, and five CCDExplorer transaction pages. It is 52 seconds with no captions yet, and it is not in the repo yet. The chain steps are in [e2e-results.md](e2e-results.md), under the heading "v3 demo run: block 5".
- The three-minute script is not filmed on v3. A recording for it still needs these on screen: the note on which rulings a live model made (it replaced the advisory label on 8 Dec 2026), the testnet disclosure, a refusal with its reason, the receipts CSV, and the limits card. If the judgment path is shown, use the 60-second review window and say so on screen.
- The explorer shows test amounts with a euro sign. The on-screen text must say that test CCD has no value.
- Block 5 in the 22 Nov runs below is a different block from block 5 on `<13128,0>`.

## Earlier notes (22 Nov 2026)

- The video in `docs/demo/payout-blocks-demo.mp4` is the v1 recording, made on contract `<13109,0>`.
- The v2 live browser run passed 11 of 11 checks on contract `<13116,0>` (block 7, approval path). See [live-browser-run.md](live-browser-run.md). The v2 screenshots are `docs/screenshots/v2-*.png`.
- Record it on the guarded server (C-1 fix). The owner, payee and decisions pages passed 9 of 9 checks there. See [e2e-results.md](e2e-results.md).

## Runs

| Run | When (UTC, 22 Nov 2026) | Scenes | Result |
|---|---|---|---|
| 1 | about 00:29 to 00:47 | Title to payee-paid, then receipts | 4 of 5 checks passed. The receipts CSV did not list the release within 15 minutes, because the cache had not reached the release block. |
| 2 | about 03:26 to 03:33 UTC (three passes) | Payee-paid (recorded, not in the cut), receipts, CCDExplorer link, refusal, limits | 4 of 4 checks on each pass. Pass 2a hid the refusal reason below the caption bar, so pass 2b scrolls to it. Pass 2c, the cut, also explains the euro amounts on the explorer. No pass sent a chain transaction. |

Run 1 sent the block 5 transactions: create (2 CCD), accept, delivery, approve and release. The release is `c125043ee4c5a9ca99d985bec104635ecfaf0aa8151cacc2cbbcf0ef83502a88` at block 51124452. Run 2 sends none. The final video joins run 1's first 116 seconds (up to the payee's paid view) with run 2's receipts, explorer, refusal and limits scenes.

## Run 2 and the final video

Run 2 ran in three passes. None sent a chain transaction. Each pass passed all four driver checks: the payee page shows block 5 as paid, the receipts CSV lists release [c125043e…](https://ccdexplorer.io/testnet/transaction/c125043ee4c5a9ca99d985bec104635ecfaf0aa8151cacc2cbbcf0ef83502a88), the registry refusal shows its reason, and the recording runs to the end.

- Pass 2a passed its checks, but the refusal reason sat below the caption bar, so a viewer could not see it. The driver now scrolls to the accept form and the message.
- Pass 2b showed the reason in the frames.
- Pass 2c is the cut. The explorer shows the test amount as "Transferred €2.000000", so its caption now says the explorer shows test amounts in euros and test CCD has no value. The explorer page loaded with no fallback card, and the frame shows block 51,124,452.

The app ran for passes 2a and 2b, then stopped on purpose. It ran again for pass 2c, then stopped. Balances were unchanged after both stops, so the restarts sent nothing.

Final video: `docs/demo/payout-blocks-demo.mp4`

- 152.40 s, H.264, 1280×800, 25 fps, 1,990,422 bytes. SHA-256 `1f8df5a9cfd82d838f5d228a366fa14564bf6d61eb61c6d5e7b0f0f2532a1eca`.
- 0:00 to 1:56, run 1: title, owner problem captions over the live owner page, create, accept, delivery, approve, payee paid.
- 1:56 to 2:32, run 2: receipts card (1:56), CCDExplorer page (2:06), refusal (2:14), limits (2:22). The payee-paid scene is not repeated.
- On-screen captions, no voiceover.
- Live captures: the owner and payee pages, and the refusal. The receipts scene shows the app's CSV text on a card. The title and limits are text cards. The explorer scene is the live CCDExplorer page.
- Testnet disclosure: the title card says test CCD and test identities. The limits card says no real identity checks ran.

## Sync stall and fix

Run 1 stopped because the app's receipts cache had stalled. Its cursor stayed at block 51113147 for several minutes while the chain moved on. Chain reads returned Bad Gateway or hung, and the sync had no per-call timeout, so one hung call stopped it.

The fix was test-driven:

- Every chain read has a 20 second timeout and is aborted when it expires.
- Block lookups run once per height. Eight reads run at once and keep their order.
- The sync stores 20-block chunks. A failed chunk repeats on the next sync.
- Before the change, 10 of 37 chain and receipts tests failed. After it, all 37 pass.
- The full suite has 74 tests: 70 pass, 0 fail, and 4 live tests are skipped (they need `LIVE_CHECKS=1`). `npx tsc --noEmit -p .` exits 0.
- On the fixed code, the stalled range (blocks 51113048 to 51113147) read with no failures in 54.7 seconds, and block 51124452 returns the release event.

The cache looked empty before the release because no contract event exists below block 51122998. The deploy (block 51108441) and init (block 51108444) are the only earlier transactions. The sync was behind the first event, not losing events.

A new cache no longer reads from the contract's init block. Since 8 Dec 2026 it starts at the chain tip, so its receipts begin at that point. Start the app before the release you will show.

## Receipts sync on 8 Dec 2026

After block D's release at 18:00:56 UTC, every sync tick failed with `NOT NULL constraint failed: receipts.payee`, and the receipts CSV stopped at block 4. A receipt took the payee, the delivery hash, and the ruling ids from the cache's events only. A new cache starts at the chain tip, so the cache held no creation event for block D. A failed chunk rolled back and kept its cursor, so every tick failed the same way.

The fix on branch `receipts-release-fix` takes those facts from the contract block when the cache holds no event for them. A test reproduced the failure first. On a copy of the live cache, the stalled chunk now syncs, and block D's receipt (id 3) is stored. The receipts for blocks 0 to 2 are not in the cache, because they were released before the cache started. See [e2e-results.md](e2e-results.md).

## Costs (testnet CCD)

Balances were read on chain before and after run 1:

| Account | Before (micro CCD) | After run 1 (micro CCD) | Change |
|---|---|---|---|
| Owner | 18997039868 | 18949779191 | -47.26 CCD: create, approve and the sponsored release (release fee 14.41 CCD, paid as sponsor) |
| Payee | 19949093971 | 19929915743 | -19.18 CCD: fees of 21.18 CCD for accept and delivery, less 2 CCD received from the release |
| Agent | 19962065026 | 19962065026 | None |

The contract held 4.5 CCD before run 1 and 2.5 CCD after it, because the 2 CCD block was paid out. A 2 CCD top-up deposit (`c248845a8d74c3f3b4398cf5d8849aa85480e3da6904227227581a684ea443f9`) came before run 1.

At about 01:44 UTC the balances were unchanged, so nothing had been written since run 1. Run 2 wrote nothing: the balances re-read at about 03:34 UTC, after all three passes, match the post-run-1 figures. Mainnet fees are not measured.
