# Payout blocks v2: mechanism and dispute-window judgment

Status: approved by the owner (22 Nov 2026) after the builder check. Next: the implementation plan. Nothing is built yet.
Builds on: docs/superpowers/specs/2026-11-21-production-payout-blocks-design.md. The v1 contract (testnet 13109,0) stays deployed as the record of the first run. v2 is a new contract instance.
Project: /home/ubuntu/payout-blocks

## Intent and why

Payout blocks hold testnet CCD and release it after the owner approves a delivery. Two gaps matter. The contract enforces amounts, payees, approval, and pause, but not deadlines, spending limits, or refusal records. The owner also cannot take back unreserved funds, hold a payment, or let an AI check speed up a clean release.

Judges and buyers will ask what separates this from Cord and XDC AI. This design answers with rules the contract enforces, and with one bounded way for AI judgment to act: it can release a block after a dispute window, and nothing else. A model's output never names a payee, an amount, or a destination.

## Goals

1. The owner withdraws unreserved funds.
2. The owner sets an envelope for the agent: a maximum per block and a rolling 24-hour cap. Until the envelope is set, the agent and adjudicators cannot release.
3. Due dates are enforced. No acceptance or delivery after the due time.
4. Every policy refusal leaves an on-chain record with a reason.
5. The owner can hold a delivered block. A held block never releases automatically.
6. An adjudicator account submits a judgment on a delivery. An accepted judgment opens a window. The block releases after the window unless the owner holds it.
7. A judgment is bound to the block, the delivery, the brief, and the policy version, and it cannot be replayed.
8. (Should) Badge check on chain, as a signed attestation from the app's verifier key.

## Non-goals

- Business-first identity (company accounts, CIS-8004 owner checks). A separate project, after a testnet spike.
- A developer kit or library. The code is kept clean enough to package later.
- Consensus between several adjudicators.
- Porting GenLayer. Hardware attestation of any kind.
- PLT or fiat payouts. Mainnet. Several agents per owner.
- The deferred go-live minors, except where the code we touch needs them.

## Anti-goals

- No path where model output alone sends money to an address the owner did not name.
- No refusal without a record: an event, or a reverted call with a reason.
- No claim that a judgment is correct, or that the judge is hardware-attested.
- No client material sent to a model provider without the owner's agreement.

## Constraints

- Concordium testnet. Rust contract on concordium-std (no_std).
- A Concordium contract cannot call a model or fetch a URL. Judgment runs off chain and reaches the contract as account-signed transactions.
- A failed update rolls back its state and events on Concordium, so a refusal that must leave a record completes the call instead.
- Sponsored release calls work (spike Gate B). Contract calls cost about 4.7 to 7.6 CCD each on testnet (spike).
- Submission deadline 9 Dec 2026; the platform locks at the deadline. Demo video three minutes or less. A public repository is required. Testnet only.
- Git identity is not set. No commits until the owner sets it.
- v1 keeps its balance. v1 has no withdraw, so any unreserved v1 balance stays on testnet 13109,0. v2 starts with fresh funds, and the demo says so.
- Testnet funding: the owner account held about 19,482 CCD on 21 Nov (spike), which covers the live runs. Fund the adjudicator from the owner account. The spike's 20,000 CCD drops came from a third-party endpoint, not a documented faucet, so do not plan around it.

## Approaches considered

Order of the three directions:
- Mechanism first, identity spike in parallel. Chosen. It ports logic we already tested, it does not wait on company documents, and it gives payout blocks a real difference.
- Identity spike first. Not now. It waits on the owner's identity steps and could stall everything else.
- Developer kit first. Not now. Largest scope, one user, least slack before 9 Dec. The kit can come from this code later.

Authority of the AI:
- Advisor only. The AI records a signed opinion and moves nothing. This is the fallback.
- Dispute-window release. Chosen. An accepted judgment opens a window. The owner can hold the block. If nothing holds it, it releases. This changes the approved flow: the owner no longer approves every release.
- Two-of-three consensus. Closest to Nomos's validator agreement, but it triples signing and fee cost and needs three operators. Later.

## Roles and trust

- Owner (admin account): funds, creates blocks, approves, holds, sets the envelope, registers adjudicators and the verifier key, and turns auto-release on or off.
- Agent: releases blocks within the envelope. Cannot create, approve, or change anything.
- Payee: accepts the block, submits the delivery hash once, and uploads the delivery file to the app.
- Adjudicator (new account, one for the demo): submits judgments. It can also trigger an automatic release once a window has ended, within the envelope. It cannot choose an amount, a payee, or a destination.
- Verifier (new key on the app server, should-have): signs badge attestations after the public badge check. On testnet the app server holds this key, and the demo says so.

The contract checks who decided and what they said. It does not check whether they were right. The owner trusts the adjudicator and the verifier to decide well, within the bounds below.

## Block lifecycle

Created -> Accepted (payee) -> Delivered (payee) -> Approved (owner) -> Released. Cancelled from Created, Accepted, or Delivered by the owner. Delivery happens once per block, as in v1.

Two paths reach Released. Owner approval, then release. Or an accepted judgment, then the window ends with no hold, then release. A hold is a flag on a Delivered block, not a state.

## Mechanism changes (contract v2)

1. Withdraw. The owner withdraws up to the free balance (balance minus reserved). Allowed while paused.
2. Due dates. Accept and delivery are denied after the block's due time. Cancel works as today.
3. Envelope. The owner sets a per-block maximum and a daily cap over a rolling 24 hours. The envelope limits releases by the agent and by adjudicators, and only those count toward the cap. Until the envelope is set, those callers cannot release. The owner's own releases are not capped. A release the envelope refuses stays open for a later attempt.
4. Denials recorded. A policy refusal completes the call, moves no money, and emits Denied with a reason code. Judgment refusals are always Denied, so the decision log shows them. A revert is for a caller who is not allowed, malformed input or a bad credential, an unknown block, a block in the wrong status for the action (as in v1), an amount the contract cannot pay, or an internal fault. Each revert names its error.
5. Hold. The owner holds a Delivered block. A held block never releases automatically. The owner clears a hold by approving, by cancelling, or by clearing it directly. Clearing only makes the block eligible again. A contract does not act on its own, so release happens on the next release call by an allowed caller.
6. Release callers. The agent or the admin releases an approved block, as in v1. For automatic release, an active adjudicator may also call. The destination is always the block's payee, and the amount is always the block's amount.
7. Badge attestation (should). Accept needs an attestation naming this payee, this block, and this agent. It must be signed by the registered verifier key and valid for at most 15 minutes. If this is cut, the off-chain badge check stays, and the on-chain gate is reported NOT_IMPLEMENTED.
8. Brief hash. The owner writes the brief in the app. The create call carries its SHA-256 hash, which is stored with the block and cannot change. The app stores the brief text off chain.
9. Pause. Pause stops releases (owner releases included) and new blocks. Withdraw, accepts, deliveries, approvals, cancellations, holds, and judgments still work while paused. v1 paused releases only; approvals and cancellations were never blocked.

## Judgment path (contract v2)

1. Adjudicators. The owner registers and revokes adjudicator accounts. Only active ones can submit. Revoking one also stops automatic release from any of its decisions, including open windows. The owner can still approve, hold, or cancel those blocks.
2. Decision. An adjudicator submits: block id, decision id (32 bytes, unique), delivery hash, brief hash, policy version, satisfied (yes or no), verdict (delivered, not delivered, or unclear), confidence (high or low), evidence hash, and an expiry.
3. Checks, in this order. Caller is an active adjudicator (else revert). Block exists (else revert). Decision id is new (else Denied: REPLAY). Every decision that passes this check uses its id, whatever its outcome. Expiry is in the future and at most one hour ahead (else Denied: EXPIRED). Block is Delivered (else Denied: NOT_DELIVERED). Delivery hash and brief hash match the block (else Denied: STALE_BINDING). Policy version matches the number the contract stores, set at deployment (else Denied: POLICY_VERSION). No terminal decision yet on this delivery, where terminal means Accepted or Rejected (else Denied: ALREADY_DECIDED).
4. Mapping, the same as the GenLayer producer. Accepted only for (yes, delivered, high). Rejected only for (no, not delivered, high). Everything else is Undetermined.
5. Accepted. Records the decision and sets the window end to now plus the window length. Default 48 hours. The owner can change it within 60 seconds to 7 days on testnet, so the demo can run a short window (my call on the range). A change applies only to later Accepted decisions. Open windows keep their end time.
6. Rejected. Records the decision. No money moves. The owner decides: approve or cancel. No automatic resubmission in v2.
7. Undetermined. Records the decision with outcome Undetermined and marks its decision id used. The delivery stays open for a new decision with a new id. No money moves.
8. Automatic release. Allowed when the block is Delivered, its decision is Accepted by an adjudicator that is still active, the window has ended, it is not held, the auto-release switch is on, it is not paused, and the envelope allows it (item 3). A release the envelope refuses leaves the block Delivered, so a later attempt can succeed. The switch is off by default and only the owner turns it on.
9. Owner override. The owner can approve any Delivered block at any time, whatever the decision. Approval clears the hold.

## Denial reasons and events

Denial reasons: ENVELOPE_NOT_SET, PER_BLOCK_MAX, DAILY_CAP, PAUSED, HELD, WINDOW_OPEN, NO_ACCEPTED_DECISION, AUTO_RELEASE_OFF, DUE_PASSED, NOT_DELIVERED, REPLAY, EXPIRED, STALE_BINDING, POLICY_VERSION, ALREADY_DECIDED, ADJUDICATOR_REVOKED.

Reverts: NotAdmin, NotPayee, NotAgentOrAdmin, NotAdjudicator, UnknownBlock, WrongStatus, InsufficientFreeBalance, AttestationInvalid, ParseParams, TransferFailed, LogFull, Accounting.

New events: Withdrawn, Denied (block, reason), DecisionRecorded (block, decision id, outcome, evidence hash), WindowOpened (block, window end), Held, AdjudicatorRegistered, AdjudicatorRevoked, EnvelopeSet, AutoReleaseSet, VerifierKeySet. Released adds the path (owner or judgment) and the decision id when there is one.

## App and judge (outline)

- App pages: owner (withdraw, envelope, adjudicators, auto-release switch, hold); payee (accept, delivery, file upload); a decision log that shows every Denied and DecisionRecorded event with its reason. Receipts include the decision id and evidence hash.
- File upload: the payee uploads the delivery file to the local app. The demo upload is local only, with no public upload link in v2 unless the owner asks for one. The app computes its SHA-256 and refuses the upload if the hash differs from the submitted one. Text and Markdown only, 5 MB cap. Any other type gets Undetermined.
- Judge worker: a separate process. It uses the adjudicator key from an environment variable or a git-ignored keystore. It reads Delivered blocks from chain events, fetches the file and the brief, and asks one fixed question. It parses the answer into the triple. A parse failure or model failure becomes Undetermined. It records the model ID, prompt version, temperature setting, raw output, and evidence hash. It is idempotent by (block, delivery hash, policy version), and it reconciles with chain events after a restart.

## Evidence and privacy

- On chain: hashes, decisions, and events. No files, no brief text.
- Off chain: files, brief text, and evidence bundles are kept 30 days after the block reaches Released or Cancelled, then deleted. This retention default is my call.
- The file and the brief text go to the model provider. The brief counts as client material, so the same retention and provider terms apply to both. The demo uses synthetic content. Real client material needs the owner's agreement and a provider with suitable terms.

## Invariants the tests must hold

- Free balance = contract balance minus reserved. Reserved = sum of open blocks' amounts.
- A block releases at most once. A released or cancelled block never changes again.
- A denied call moves no money.
- A decision only records a verdict. An accepted verdict also opens a window. No decision changes an amount, payee, envelope, pause, or admin.
- Automatic release needs an Accepted decision for the block's current delivery hash and brief hash, from an adjudicator that is still active.
- A decision id is accepted once.
- Pause blocks release. Withdraw still works while paused.
- The daily cap holds across the rolling 24 hours, including at the boundary.

## Tests and evidence

- Rust tests for every rule, positive and negative. Extend the 12 existing tests.
- A vector file of canonical cases for the mapping and the gate order, replayed by the Rust tests. Port from the Nomos and NEAR vector sets where the meaning matches.
- Adversarial cases: replayed decision id; decision for another block or delivery; decision from a revoked adjudicator; revocation during an open window; expired decision; auto-release one second before and at window end; hold during the window; pause during the window; cap at the 24-hour boundary; owner approval after a rejection; double release; release after cancel.
- Live testnet runs: owner-approve path; judgment path with a short window; negative runs for cap, pause, hold, undetermined, and a wrong binding.
- Evidence to record: cargo test output, contract build hash, deployment transaction hash, app test and typecheck output, one receipt per live run with transaction hashes, and a check that no secrets are in the repo.

## Scope and cut lines

Must: withdraw, due dates, envelope, denial events, hold, judgment registry, decisions, mapping, window, automatic release, undetermined handling, judge worker, file upload, tests, live runs.
Should: on-chain badge attestation; decision log page.

If late, cut in this order:
1. Badge attestation. Report the on-chain gate as NOT_IMPLEMENTED.
2. Decision log page. Show decisions in receipts only.
3. If the judge worker is not stable by Fri 4 Dec, judgments are recorded as advisory only. The auto-release switch stays off, and the demo shows the owner approval path.

Rough dates (writing-plans will firm these up):
- Sun 22 Nov: this design, builder check, owner approval.
- Mon 23 to Wed 25 Nov: contract v2, tests, vectors.
- Thu 26 Nov: deploy v2 to testnet and run the contract gates.
- Thu 26 to Sat 28 Nov: judge worker, file upload, attestation (should).
- Sun 29 Nov to Tue 1 Dec: app pages and receipts.
- Wed 2 to Thu 3 Dec: live runs and fixes.
- Fri 4 Dec: cut line.
- Sat 5 to Mon 7 Dec: demo video (short window, disclosed on screen), docs, go-live notes.
- Tue 8 Dec: submit. One day of buffer before 9 Dec. The public repository needs the owner's git identity and go-ahead by Mon 7 Dec.

## Owner answers (22 Nov)

- Model provider: I propose one hosted provider and model, with its data terms and the cost per judgment. The owner approves before the judge work starts (needed by Thu 26 Nov).
- Demo uploads: local only. No public upload link in v2 unless the owner asks for one.
- Attestation key: the app server holds the verifier key on testnet. The demo says so.

## Open items for the owner

1. Approve the model provider proposal (needed by Thu 26 Nov).
2. Git identity, and the go-ahead for a public repository (needed before the first commit, and before the repo goes public by Mon 7 Dec).

## Calls made in this design

- Withdraw works while paused. Pause stops releases and new blocks (mechanism 9).
- Policy refusals complete the call and emit Denied. Judgment refusals are always Denied. Reverts cover callers who are not allowed, malformed input, unknown blocks, wrong statuses, unpayable amounts, and internal faults.
- A Rejected verdict leads to an owner decision, not a resubmission.
- An Undetermined verdict allows a retry with a new decision id.
- The owner can override after any decision.
- An envelope of zero allows no agent or adjudicator release. The owner's releases are not capped.
- The adjudicator is a separate account from the agent and the admin.
- Files are text or Markdown, capped at 5 MB, kept 30 days after the terminal state.
- Auto-release is off by default.
- The brief hash is set at block creation and never changes.
- The window defaults to 48 hours, with a testnet range of 60 seconds to 7 days.
- Revoking an adjudicator stops automatic release from its decisions, including open windows.
- One delivery per block, as in v1.
- Every decision that passes the REPLAY check uses its id, whatever its outcome.
- Clearing a hold only makes the block eligible. The next release call does the release.
- A window change applies only to later decisions.
- Approvals and cancellations work while paused, as in v1.
- The brief counts as client material, with the file's rules.
- v1 keeps its balance, and v2 starts with fresh funds.

## What is left to the builder

Exact Rust types and encodings, the event schema, the test harness setup, the database schema, the prompt text and parser, the judge process layout, UI copy and layout, deployment steps, and how sponsored releases are paid.
