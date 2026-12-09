# x402 paid record read: minimal flow on testnet

Status: approved as written by the owner on 9 Dec 2026 (AskUser: "Approve as written"). Nothing is built, committed, or sent to the chain yet. Approved: the paid record read approach, and a sponsor key held by a separate facilitator process. Next: the implementation plan, then a test-first build.

Project: /home/ubuntu/payout-blocks. Work goes in the worktree /home/ubuntu/worktrees/payout-blocks/x402-paid-read (branch x402-paid-read from 946e20a).

Builds on:
- The x402 spike: `app/spike-x402/` and `docs/x402-spike.md` (one payment on testnet, 23 Nov 2026). The spike code is throwaway. The build moves its checks into `app/src`, with tests.
- The v3 design note on x402 (`docs/superpowers/specs/2026-11-22-payout-blocks-v3-design.md`), which allows a plain-transfer fallback.
- The public network design draft (9 Dec 2026, uncommitted), which holds the public sponsor question.

## Intent and why

The hackathon judges agent payments over x402 on Concordium testnet, and it asks for the core flow to work end to end. The app has no x402 path today. The spike paid one 0.1 CCD fee outside the app.

This build adds one paid route. An agent pays a fixed CCD price over x402 and receives the stored record of a final block. The route shows the whole x402 sequence (402, signed payment, verify, settle, serve) inside the app, with a test for each failure case. The escrow contract and the judge path do not change.

## Approaches

The owner picked B on 9 Dec 2026.

- A. x402 judge fee on the judging path, as the 23 Nov plan describes. Payment would sit inside the judge run, which already has the tightest timing (judge timeout 60 s; one model call took 54 s on 23 Nov). Failures there touch funds. A later stage.
- B. Paid record read (chosen). One read-only route. No contract or judge change, so failures stay off the escrow path.
- C. Plain transfer with an on-chain check. No sponsor and no facilitator, so it is the simplest. It drops the x402 part the hackathon scores.

## Goals and non-goals

Goals:
1. One x402 route serves a final block's record for a fixed CCD price on testnet.
2. The library's exact scheme (`@x402/concordium` 2.32.0) verifies and settles the payment, and a second account pays the energy.
3. Every failure case returns no record, and each case has a test.
4. The record route holds no signing key, and the sponsor key stays in the facilitator process. The payer's client holds only the payer's key.

Non-goals:
- Judge fees over x402, contract changes, judge path changes.
- EURQ or other tokens (the spike did not test them).
- Mainnet, public exposure, hosting. The server stays on 127.0.0.1.
- API keys, the Judgment API, the SDK, the MCP server.
- Brief text, delivery files, raw model output, refunds.
- A product price. The 0.1 CCD price shows the mechanics only.

Anti-goals (failures even when the code runs):
- A record served for a block that is not final, or for a payment that did not finalize.
- A payment used for more than one read.
- A facilitator that holds any key other than the sponsor's.

## What the library and the chain require

- The facilitator adds the sponsor signature with its own key. The client cannot sign the sponsor side. So the sponsor must be an account the facilitator holds. That is why the 9 Dec sponsor choice means the facilitator holds the second account's key.
- The library refuses: a sponsor address it does not hold (`fee_payer_not_managed_by_facilitator`), a transaction sponsor that differs from the required one (`sponsor_mismatch`), a sender that is a facilitator signer (`sponsor_as_sender`), an expired transaction or one that expires too far ahead (`transaction_expired`, `expiry_too_far_in_future`), a wrong recipient or amount, a bad sender signature, and a failed preflight check.
- The library does not check replays. The payload carries the sender, nonce, and expiry, and no block id (the client sets no memo). So our code must enforce the one-use rule, and it can tie a payment to a block only through the envelope's resource URL. A memo carrying the block id would bind it on chain, but that needs a custom client payload (a builder call).
- Energy: the sponsor paid 5.173011 CCD for the 23 Nov payment of 0.1 CCD. Testnet fees look about 30% dearer since then (cause not split). So the 0.1 CCD price does not cover its own cost on testnet. A real price waits for a mainnet energy measurement (`docs/go-live.md`).
- Fee cap: owner-paid fees are 1,209.94 CCD of the 1,400 CCD cap (8 Dec), so 190 CCD of headroom.

## Design

Keys and processes:
- Record route (in `app/src/x402`): no key. It reads the local database (receipts and judgments rows) and calls the facilitator on 127.0.0.1 only. The server process keeps the role keys it already holds (owner, payee, release); this build does not change that.
- Facilitator (new process): holds one key, the second account's (credential 5, derived from the testnet identity seed the way `app/spike/accounts.ts` derives keys). It serves `GET /supported` (sponsor address), `POST /verify`, and `POST /settle`, bound to 127.0.0.1.
- Payer client (script): signs with the payee key (credential 1) from the existing keystore, as the spike does. It never sees the sponsor key.
- Sponsor key file: one file in `app/keys/` (git-ignored, mode 0600) with only the sponsor key, no seed. Never printed.

Flow:
1. `GET /api/v1/records/:blockId` with no payment. If the block has no receipts row, the answer is 404 and no payment is asked. If it has one, the answer is 402 with a `PAYMENT-REQUIRED` header: scheme `exact`, network `ccd:4221332d34e1694168c2a0c0b3fd0f27`, asset `CCD`, amount `100000` micro CCD, `payTo` the owner account, `maxTimeoutSeconds` 120, and `extra.feePayer` set to the sponsor address.
2. The payer client signs a sponsored transfer for those requirements and retries with `PAYMENT-SIGNATURE`.
3. The record server runs its own checks first: the envelope's resource names this block, and the payment key (sender and nonce) is neither finalized nor pending. It asks the facilitator to verify. A failed verify returns 402 with the reason, and no settle happens. The key is stored only after a successful verify, so a rejected payload leaves no trace. Storing the key as pending and calling settle happen under a lock per key, so two identical requests cannot both settle.
4. The facilitator settles: it adds the sponsor signature, submits, and waits up to 120 s for finalization. On finalization the server stores the payment and returns 200 with the record and a `PAYMENT-RESPONSE` header.

Replay and binding rules:
- The payment key is the sender address and nonce from the signed header.
- A finalized key is refused on any later request (402, `payment_already_used`).
- A key that was submitted but is not yet final answers 503 with the transaction hash. A retry checks that transaction: finalized for this block returns 200 once, failed returns 402, and still pending returns 503.

Record content:
- From the receipts row: block id, payee, amount, status, path, decision id, appeal decision id, delivery hash, brief hash, transaction hash.
- From the judgments row: model id, prompt version, temperature, evidence hash.
- The payment's network and transaction hash.
- Left out: brief text, delivery file, raw model output, and judge state. The hashes are already on chain.

Failure cases (no row returns a record):

| Case | Response | Settle called |
| --- | --- | --- |
| No payment header | 402 with requirements | no |
| Block has no receipts row | 404 | no |
| Malformed `PAYMENT-SIGNATURE` | 400 | no |
| Wrong amount | 402 with the verify reason | no |
| Wrong recipient | 402 | no |
| Expired, or expiry more than 120 s ahead | 402 | no |
| Sender is the sponsor | 402 (`sponsor_as_sender`) | no |
| Sponsor in the transaction is not the required one | 402 (`sponsor_mismatch`) | no |
| Bad sender signature | 402 | no |
| Payment key already finalized | 402 (`payment_already_used`) | no |
| Envelope names another block | 402 (`resource_mismatch`) | no |
| Facilitator unreachable | 503 | no |
| Settle fails, or the transaction fails on chain | 402 with the reason; payment marked failed | yes |
| Finalization not seen within 120 s | 503 with the hash; payment pending | yes |
| Two identical requests at once | one settles; the other gets the same result | one |

## Owner calls (change any at approval)

1. Payer: the payee account (credential 1). The payee agent buys the record of its own block. This needs one new account, not two.
2. Price: 100000 micro CCD (0.1 CCD), the spike value. A demo price.
3. Receiver: the owner account (credential 0).
4. Route: `GET /api/v1/records/:blockId`, the namespace in the phase 1 plan, with payment as the only gate.
5. Live target: block 4, which has a live model ruling. Block 3 has an advisory fake ruling, and block 5 had no judge run.
6. Blocks 0 to 2 have no receipts rows, so they stay unreadable (a known v3 gap).
7. `app/spike-x402` stays as history in this build. Removing it is a separate yes.

## Live steps (each needs its own yes, amounts first)

1. Create the second account (credential 5) under the existing testnet identity, with the flow in `app/spike/accounts.ts`. Cost: the credential deployment fee (measured at the step) plus funding from the testnet drop, as that flow does.
2. Write the sponsor key file. No chain write, but it creates a new secret file.
3. Restart the record server and start the facilitator for the live run. The demo server is down, so this needs a yes. The release loop stays off.
4. One paid read of block 4 with the payee key: 0.1 CCD to the owner account, plus sponsor energy (about 5.2 CCD at 23 Nov prices, re-measured). Funding for the second account is listed at the yes; about 10 CCD covers one read at those prices, with margin (estimate, to measure).

## Tests (test first, watch each fail)

Unit tests with no chain. A fake facilitator covers the failure cases, and at least one case per check runs the library's own verify on a signed payload.
1. 404 for a block with no receipts row. 402 with the right requirements for one that has.
2. Each failure row above: the status, no settle call, and no record.
3. A finalized payment key used again: refused, with no second settle.
4. A payment envelope naming block A, sent for block B: refused.
5. Settle fails: payment marked failed, no record, and a retry gets 402.
6. Finalization not seen in time: 503 with the hash. A retry serves the record once if the transaction finalized for this block, and refuses if it failed.
7. Two identical requests at once: one settle.
8. Facilitator unreachable: 503, no record.
9. Record content: only the listed fields. A fixture with brief text, delivery text, and raw output must not leak any of them.
10. Facilitator: refuses a sender that is its sponsor, accepts calls only from 127.0.0.1, and loads only the sponsor key file.
11. The record server imports no key file (a static test).

Live, after the yes: one paid read of block 4. On CCDExplorer, check that the transaction is finalized, the sender is the payee account, the recipient is the owner account, the amount is 100000 micro CCD, and the sponsor paid the energy. Record the sponsor's balance change and the time from the 402 to the 200.

## Open items (not blocking this build)

1. Sponsor model for outside payers. The 9 Dec choice (the payer's own second account sponsors outside transfers) does not fit the library, because the facilitator must hold each sponsor key. Options for the public design: the operator sponsors and recovers energy in the price, or a payer-run facilitator that the record server accepts (not designed). This changes change 5 of the public network draft. Decide at the public design review.
2. Mainnet energy measurement, which sets the price floor.
3. Hosting (open question 5): where the facilitator and its key run.
4. Privacy (open question 2) before any outside content.
5. EURQ: needs test tokens from the issuer, so not in this build.
6. Judge fees over x402 (approach A): a later stage.

## Known gaps for the entry

- Blocks 0 to 2 cannot be read.
- A payment whose response is lost is not served again, so the payer pays again.
- Testnet only, and the demo server is down.

## What the builder decides

Module names, the facilitator's port and endpoint shapes, the key file format, the payment table name, the record field names, the npm scripts, and whether facilitator calls carry a shared token (loopback is the baseline). Whether the library's HTTP helpers fit the facilitator wrapper is also the builder's call.

## Time

My estimate: 7 to 8 hours for build, tests, one live run, and docs. Deadline: 23:59 UTC on 9 Dec 2026.
