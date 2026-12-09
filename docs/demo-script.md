# Demo script

Length: under three minutes. Testnet only. The demo says so on screen.

Current capture: the block 5 run on contract `<13128,0>` (v3), recorded 8 Dec 2026. It is 52 seconds with no captions yet, and it shows the owner page, the payee page, and five CCDExplorer transaction pages. The file is not in the repo yet. The three-minute script below is not filmed on v3. The earlier 2:32 video, `docs/demo/payout-blocks-demo.mp4`, is the 22 Nov recording on the v1 flow, and it stays as the record of that run. How it was recorded and cut: `docs/demo-recording.md`.

## Before recording

1. Start the app with `cd app && npm start`. Open the owner page and the payee page side by side.
2. Check the agent's badge with `GET https://agent-registry-mcp.concordium.com/v1/badge-check/JyP9VsLzkvyGx1Ti9UY4V`. It must show valid before recording.
3. Have the CCDExplorer testnet link ready for the release transaction: `https://ccdexplorer.io/testnet/transaction/<hash>`.
4. Use live captures only. The v2 captures listed in `docs/live-browser-run.md` (`docs/screenshots/v2-live-*.png`, `v2-owner.png`, `v2-payee.png`, `v2-decisions.png`) are the latest in the repo. The block 5 capture on v3 is not in the repo yet. Do not show the mocked captures.
5. The receipts scene reads the app's cache. Before recording, check that `GET /receipts.csv` already lists the release you will show. A new cache starts at the chain tip, so it lists only releases made after it starts. Start the app before the release you show.

## Script

| Time | On screen | Say |
|---|---|---|
| 0:00 to 0:20 | Title, then the owner page | Freelancers often wait for pay after the work is done. A 2024 Hong Kong study of 212 video production workers found 62.3% had payment delays on their most recent job. Bectu's 2025 survey found 37% of freelancers say late pay hurt their cash flow or put them in debt. |
| 0:20 to 0:50 | Owner page: create a block for the payee, 2 CCD, due in seven days | The owner funds the block on chain. The contract reserves the amount. |
| 0:50 to 1:15 | Payee page: enter the agent's badge id, accept the block | The payee accepts only with the agent's badge. The server checks the badge in the registry first. |
| 1:15 to 1:35 | Payee page: send the delivered file | The browser computes the file's SHA-256. The server checks the block, stores the file, and then sends the hash to the chain. |
| 1:35 to 1:55 | Owner page: approve. Then the release | Only an approved block can be released. The payee receives 2 CCD. |
| 1:55 to 2:15 | Receipts CSV, then the release transaction on CCDExplorer | Every receipt carries the release transaction, so anyone can check it. |
| 2:15 to 2:40 | A refusal: release before approval, or accept with an invalid badge | The contract and the badge check refuse what they should. |
| 2:40 to 3:00 | Limits | Testnet only, a test identity, synthetic brief and delivery text, one live model ruling on testnet whose quality is not measured, and the app holds the owner's key and the verifier key in this demo. The go-live path is in the repository. |

## Notes

- Confirm each button label and page text during recording. This script was written before the real run.
- The final cut uses on-screen captions, not a voiceover. The Say column gives each caption's point. The explorer scene shows test amounts in euros, and its caption says so. The block 5 capture has no captions yet, so its on-screen text must add that.
- Use the transaction hashes from the real runs, recorded in `docs/e2e-results.md`, `docs/live-browser-run.md` and `docs/demo-recording.md`.
- Do not describe the identity as real, or the approval as signed by the owner's wallet.
- Do not describe a judgment as a real judge's decision. Say which rulings a live model made, and label a ruling from the advisory fake model as advisory. If the demo shows the judgment path, use the testnet review window of 60 seconds and say so on screen.
