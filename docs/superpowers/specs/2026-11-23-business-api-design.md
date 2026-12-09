# Business API and developer SDK, phase 1

Status: approved by the owner (23 Nov 2026), revised after the builder check and the owner's answers on fees. Nothing is built, and nothing is sent to the chain before the owner approves each step.
Builds on: docs/superpowers/specs/2026-11-22-payout-blocks-v3-design.md. Uses the v3 contract (testnet <13128,0>) unchanged. No redeploy.
Project: /home/ubuntu/payout-blocks

## Intent and why

Today every action runs through the app's server. The server holds the owner, payee, and release keys and signs each call. That is fine for a demo, but nobody else can use the system without our keys.

Phase 1 moves signing to the caller. Our own tools build each owner and payee call with the SDK, sign it with their own key, and submit it to the chain. For SDK callers, the server keeps only the jobs that need our secret: badge attestations, file and brief storage, and the two read routes it already has. The demo pages keep server-side signing in phase 1 (see Calls made).

This matters for the people who will use the system. An agent should control the account its badge belongs to. A business should keep its funds under its own key. A freelancer who does not write code will need a wallet in the browser, which is a separate project.

In phase 1 the business API is smaller than a typical REST API: an SDK that signs and submits, plus the server routes for the parts only we can do.

## Scope

- Callers: our own tools, on this machine.
- Accounts: our owner, payee, and release accounts, as today.
- Not in phase 1: outside businesses, outside agents, public sign-up, the judgement network, and any contract change.

## Goals

1. Our tools can run each owner and payee action through the SDK: deposit, create, approve, cancel, accept, deliver, appeal, withdraw.
2. Each SDK action is signed with the caller's own key. The SDK never sends a key to the server, and the server never signs a chain call for an SDK caller.
3. The server issues a badge attestation only when the badge is valid, on testnet, Active, and owned by the block's payee.
4. A refusal from the chain comes back with the contract's reason.
5. Every flow runs end to end on testnet with the existing contract.

## Non-goals

- Outside callers, public sign-up, hosted onboarding, and an npm release. Publishing is an outward write and needs its own approval.
- Judge registration, judge revocation, and pause through the SDK or the API. These stay on the owner page.
- Browser wallet signing for the pages.
- Judgement reads beyond the existing decisions and receipts. The judgement network is a later project.
- Contract changes, redeploys, multi-chain, EURQ, and Verify and Access.

## Anti-goals

- No key the server holds may move funds for an SDK caller.
- An API key must not create, accept, deliver, approve, cancel, withdraw, or pause anything. It can only request attestations, store files and briefs, and discard unused files.
- A ruling from our judges must not be presented as independent.

## Facts the design relies on

Contract (contract/src/lib.rs):
- Owner only: create_block, withdraw, approve_release, set_paused, register_adjudicator, revoke_adjudicator, and cancel_block for a Created block.
- Payee only: accept_block and submit_delivery. The sender must be the block's payee.
- Appeal: the owner appeals an Accepted ruling, and the payee appeals a Rejected one.
- Anyone: release, settle, and cancel_block to refund a Created or Accepted block once it is past its due time.
- release pays an approved block, which is not capped, or a judged block once its window has closed with no open appeal. Judgment payouts stay under the per-block maximum and the daily cap. A pause refuses release and settle.
- settle splits or refunds once the decision, appeal, or window deadline has passed.
- accept_block needs an attestation. The verifier signs the contract address, block, payee, badge, and expiry. The contract accepts it only before its expiry, which is at most 15 minutes ahead.

App (app/src):
- The server holds the owner, payee, and release keys and signs their calls today (server.ts).
- attestationFor signs with the verifier seed. The seed stays on the server.
- The delivery route stores the file before the chain records the delivery. If the chain refuses the delivery and no block uses the file, the route removes it at once (server.ts). With the SDK, the chain call happens on the caller's side, so the SDK must call the DELETE route itself.
- The brief is stored only after the chain accepts the create (server.ts).
- A file no block uses starts its 30-day clock an hour after upload. Closed briefs and files are deleted 30 days after their block closes (uploads.ts).
- Limits: delivery files up to 5 MiB (5,242,880 bytes). Brief text up to 20,000 characters (config.ts).
- The server answers only requests whose host name is local. Phase 1 callers are on this machine, so this stays.
- State and block reads come from the public testnet node (GRPC_URL in config.ts). Decisions and receipts come from the server's database, which a background sync keeps current (/decisions and /receipts.csv).

Budget:
- The owner fee cap is 1,400 CCD. The owner raised it from 1,200 on 23 Nov. About 991 CCD was spent through 23 Nov, so about 409 CCD is left (docs/go-live.md). The guard counts owner fees only (app/src/spend.ts). On 23 Nov the owner account held 16,204.16 CCD and the payee account 19,876.37 CCD (read-only query), so the cap is the limit, not the balance.
- In the demo run, one owner lifecycle (create, approve, and the sponsored release) cost about 47 CCD (docs/demo-recording.md). Call costs rose during testing and keep rising with state.
- In the same run the payee paid about 21 CCD for accept and delivery. The payee pays these fees from its own account (owner decision, 23 Nov), so they are not counted in the owner cap.
- A call the contract refuses still runs on chain and pays its fee.
- Phase 1 needs no deploy.

## Approach

Three ways were considered.

A. Hosted API. The server signs for the caller. This is the smallest change, but it works only for accounts whose keys we hold. It fails for agents and freelancers.

B. Separate API service. A second process with its own keys. It draws a cleaner boundary, but the keys stay on our side, so it does not solve the custody problem.

C. Direct signing (chosen). The SDK builds the transaction, the caller signs it, and the SDK submits it. The server adds attestations and storage.

The owner chose C on 23 Nov. Its cost is a chain client in the SDK and transaction code shared with the app.

## Design

### Components

1. Shared transaction layer. Move the transaction building from app/src/chain.ts and app/src/encoding.ts into a module that takes a signer. The app keeps its current behavior, and its tests keep passing.
2. SDK, in sdk/ in this repo. Not published.
   - owner: deposit, createBlock, approve, cancel, withdraw, appeal.
   - payee: accept, deliver, appeal.
   - anyone: release, settle, refund.
   - reads: state and block from the chain; decisions and receipts from the server's existing routes.
   - A chain refusal raises an error that carries the contract's reason.
3. Server routes under /api/v1. Each needs an API key.
   - POST /api/v1/attestations with blockId and badgeId. Runs the badge check and the payee binding, then returns the attestation.
   - POST /api/v1/briefs with the block id and the brief text. Stores the text only if its SHA-256 matches the block's brief hash.
   - POST /api/v1/blocks/:id/delivery-file with the file bytes and X-Delivery-Sha256. Stores the file if the block is Accepted and not past due, and returns the hash.
   - DELETE /api/v1/blocks/:id/delivery-file with X-Delivery-Sha256. Removes the stored file only if no block uses it.
4. API keys. A command creates a key. The server keeps only a hash, in a git-ignored file. Each key has a scope (attest or store) and a rate limit.
5. Deploy check. The SDK refuses to sign unless the contract address and module hash match deploy/testnet-v3.json.

### Main flows

- Create: the SDK computes the brief's SHA-256, deposits CCD if the balance is short, and signs create_block. After the call finalizes, it posts the brief text. A refused create stores nothing.
- Accept: the payee's SDK asks /api/v1/attestations for an attestation and signs accept_block with it. The attestation must be used before it expires, so the two steps run in one call.
- Deliver: the SDK uploads the file, then the payee signs submit_delivery. If the chain refuses the delivery, the SDK calls DELETE on the same route. If the outcome is unknown, the file stays, and the one-hour rule for unused files closes it.
- Approve, cancel, appeal, withdraw, release, settle, refund: one signed call each. The sender pays its fee. The release loop keeps its owner sponsorship as today. Accept and deliver are paid by the payee account (owner decision, 23 Nov).

## Calls made in this draft (minor, owner may change)

- The SDK lives in sdk/ and is not published.
- The demo pages keep server-side signing for the demo accounts in phase 1. This is the one exception to the rule that the server never signs a chain call for a caller. The pages are demo-only, and their keys stay on this machine.
- Pause and judge registration stay off the SDK and the API.
- API key scopes are attest and store. Reads need no key.
- Rate limits get a default per key, set in config.
- The pages and the SDK never send from the same account in the same run. A lock file per account enforces this across processes, because the app's per-account queue (app/src/chain.ts) only orders calls within one process.
- The brief is posted after the create finalizes, as the app does today. If the post fails, the brief text is missing until the owner posts it again, and the judge cannot read it until then.
- The owner guard counts owner fees, as today. A second guard counts payee fees against a cap of 500 CCD in app/src/spend.ts (about 23 blocks at 21 CCD each). That cap is my call, and the owner may change it.
- The SDK takes a caller's signer as the keystore entry the app already reads (seed and credential number). It never logs the key.
- Live runs use the judge worker with JUDGE_MODEL set to the approved testnet model: gemini-4-hydrogen as decided on 23 Nov, and DeepSeek V4.1 Flash on Nebius from 8 Dec 2026 (see docs/go-live.md). Offline tests use the synthetic judge script (app/scripts/judge-synthetic.ts).

## Safety

- The SDK takes the signer from the caller and never logs or sends it.
- An attestation is bound to this contract, block, payee, badge, and expiry. Someone who holds one still cannot accept, because the chain requires the payee's own signature.
- Delivery files are capped at 5 MiB, and briefs at 20,000 characters.
- The SDK refuses to sign for a contract other than the deploy record.
- The API never signs a chain call.
- Testnet only.

## Trust limits (stated, not solved)

- The verifier key signs badge attestations. Trust in accept rests on that key, as in v3.
- Our judges are one operator. Rulings must not be presented as independent.
- Our tools hold our keys on this machine, as the server does today.
- The demo pages' keys stay on the server in phase 1.

## Test plan (for the plan, after approval)

1. Unit: the shared layer builds the same transactions as today, the SDK refuses a deploy-record mismatch, and the payee guard refuses a call over its cap.
2. Refusals: accept with another party's badge (server 403), accept with an expired attestation (chain refuses), accept signed by a non-payee key (chain refuses), delivery after the due time (server 409), a refused delivery's file is removed, a brief whose hash does not match is refused, an API key without its scope (403), no key (401).
3. Live testnet: one full flow through the SDK: create, accept, deliver, a ruling from our judge worker, release. Record each call's fee and the owner's total against the cap.
4. Regression: npm test and cargo test pass, and the pages still work.

## Left to the builder

- Module boundaries for the shared layer.
- API key format and storage.
- Rate-limit numbers.
- Whether the SDK has its own test setup or uses the app's.

## Decided on 23 Nov

1. The owner fee cap is 1,400 CCD, raised from 1,200 before the Friday pause test.
2. The payee pays its own accept and delivery fees. The owner sponsors none of them.

## Approvals needed

- The owner approves this design. Nothing is built before that.
- The owner approves committing this document.
- The owner approves the plan, and then the build, which starts after the 9 Dec submission.
