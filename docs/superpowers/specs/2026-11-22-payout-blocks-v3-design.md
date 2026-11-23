# Payout blocks v3: payee rules and paid worker

Status: revised after the builder check and the owner's answers (22 Nov 2026). The owner chose full v3 (option A), and the recommended option for each of D1 to D3, on 22 Nov. Owner approved the doc on 22 Nov 2026. Nothing is built yet.
Builds on: docs/superpowers/specs/2026-11-22-payout-blocks-v2-design.md. The v2 contract (testnet <13116,0>) stays deployed unchanged, because the v2 contract has no upgrade path. v3 is a new contract instance.
Project: /home/ubuntu/payout-blocks

## Intent and why

In v2 the owner can keep a payee's money after a judge accepts the work. The owner can cancel a delivered block, hold it with no time limit, or revoke the judge. A rejected block pays only if the owner approves it, so a silent owner leaves the payee with nothing. Judgment is meant to be the stronger role, but the owner's stops override it.

v3 makes the contract's terms the only rules. Judgment decides the outcome. Either losing party may appeal once, and a different judge decides the appeal. When no judgment arrives by its deadline, anyone can trigger a 50/50 split. After delivery, no single party can cancel or hold the money. The admin keeps an emergency pause (D1). It can delay payouts, but it cannot cancel, hold, or redirect them.

The paid worker (an AI agent) is the payee. It is a separate account from the owner and the judges, and its badge attestation binds to it.

## Goals

1. After delivery, no single party can cancel or hold the money. The rules below are the only way it moves. The admin pause (D1) can delay release and settle; see rule 11.
2. Judgment decides the outcome. One appeal, decided by a different judge, can overturn it. The owner cannot approve over a ruling (D3).
3. Each block's terms are fixed at creation: payee, amount, due time, review window, and decision time. The worker sees them before accepting.
4. Anyone can trigger a payout, refund, or split once the rules allow it.
5. Every refusal and every decision is an event with a reason, as in v2.
6. Judgment payouts stay under a per-block maximum and a rolling 24-hour cap, both fixed at deploy. The daily cap is at least the per-block maximum.
7. The live testnet runs cover each path: approval, judgment, appeal, refund, split, and pause.

## Non-goals

- Euro or EURQ escrow. Euro escrow waits for Protocol Level Locks (roadmap, January 2027). EURQ is only the candidate currency for the judge fee.
- Verify and Access, age proofs, Web3 ID.
- Multi-chain support.
- A judge set with bonds, staking, or independent operators. That is the step after v3.
- Upgrading the v2 contract.
- x402 payments inside the contract. x402 pays accounts, not contracts, so it stays off chain and pays judges only.

## Anti-goals

- Any way for the owner to cancel or hold a delivered block.
- Any caller moving money to an address other than the rule's destination.
- Presenting a judgment as correct, or the judges as independent, when one party operates them all.
- A refusal that leaves no record.
- A timer or cap that a single party can change after the block exists.

## Constraints

- Concordium testnet only. Rust contract on concordium-std 11.0.0, no_std. Toolchain: cargo 1.98.0, cargo-concordium 5.0.0.
- A contract cannot call a model. Judgment runs off chain and reaches the contract as signed transactions from judge accounts.
- A reverted call rolls back its events. A policy refusal therefore completes the call and logs Denied.
- Cost: the v2 module (82,670 bytes) cost 705.32 CCD to deploy, against a plan of about 300 CCD for the whole run. Per-call fees were 4.7 to 7.6 CCD in the v2 spike and reached about 25 CCD later; the cause is not known. v3 needs a smaller module and measured costs before any deploy, and the deploy needs the owner's budget approval.
- Owner balance about 17,314 CCD (22 Nov).
- Judge decisions expire at most one hour after submission (v2 rule).
- Final submission 9 Dec 2026, 23:59 UTC. Demo video three minutes or less. Public repository. Testnet only.
- Git identity is not set. The repository stays uncommitted until the owner sets it and approves a commit.

## Approaches considered

- A. Full v3 (chosen 22 Nov): one appeal decided by a second judge, a 50/50 split when no judgment arrives in time, no owner cancel after delivery, no hold, and no setters for timers, caps, or the verifier key after deploy.
- B. Minimal v3: the same, but the first judgment is final. Faster to build. A wrong judgment cannot be corrected on chain. This is the fallback if the build runs late.
- C. Keep v2: no new contract. The demo and whitepaper must say the owner can cancel, hold, and revoke judges.

Rejected defaults at a deadline:
- Pay the worker: protects only the worker.
- Refund the owner: protects only the owner.
- Split only when the owner objects: lets the owner force a 50% outcome on any delivery.

## Roles and trust

- Owner (the admin account, and the payer). Funds, creates blocks, cancels a block only before the worker accepts it, approves a block only before any ruling (D3), appeals an accepted ruling once, registers and revokes judges, pauses (D1), and withdraws free balance.
- Worker (the payee). Accepts, delivers once, appeals a rejected ruling once, and can trigger any payout the rules allow.
- Judges (adjudicators). Decide delivered blocks and decide appeals. They cannot move money. Payouts happen only through release and settle, under the rules.
- Anyone. Can trigger release, settle, and the refund of a block past its due time, whenever the rules allow.
- Verifier (app server, testnet only). Signs badge attestations for the worker. The demo says the server holds this key.

Trust limits. The contract enforces timing, caps, roles, bindings, and replay checks. It does not check whether a judgment is right, whether two judges are independent, or whether the owner chose them fairly. The owner can register a judge it controls, which would defeat the appeal. The owner can also force a 50/50 split, by revoking judges before they rule or by setting a short decision time. The worker sees both before accepting. The admin can pause again after a pause ends, and each pause is logged. A delivery the judge cannot read is Rejected. The server stores the file before it records the delivery on chain. A file is removed if the chain refuses the delivery and no block uses it. A file whose chain answer never came is kept, because the delivery may have landed. A file no block uses is closed an hour after upload and deleted 30 days later. The judge still waits up to 2 minutes (JUDGE_UPLOAD_GRACE_MS) for a file that is missing, as a fallback. A file still missing after that is Rejected, and the worker can appeal within the review window; the appeal judge reads the stored file. Independent judge operators are the fix after v3.

## Block lifecycle

Created -> Accepted (worker) -> Delivered (worker) -> Approved (owner, before any ruling) -> Released (paid to worker)
Delivered -> first ruling in time -> window ends with no appeal -> Released (anyone, capped) or Refunded (anyone)
Delivered -> appeal (owner after Accepted, worker after Rejected) -> appeal ruling in time -> Released, Refunded, or Split
Delivered -> no first ruling by the decision deadline -> Split (anyone)
Delivered -> appeal with no ruling by the appeal deadline -> Split (anyone)
Created -> Refunded (owner cancels, or anyone after the due time)
Accepted, due time passed, no delivery -> Refunded (anyone)

Terminal statuses: Released, Refunded, Split. A terminal block never changes.

## Payout rules (the contract enforces these)

1. Terms at creation: payee, amount, due time, brief hash, review window (default 48 hours), and decision time (default 72 hours, counted from delivery). On testnet the window and the decision time each range from 60 seconds to 7 days, enforced at creation. The amount cannot exceed the per-block maximum. Deploy requires the daily cap to be at least the per-block maximum (rule 12), so any block can be paid by judgment once the rolling 24-hour total allows it.
2. The payee is not the admin or any registered judge, active or revoked. Refused at creation.
3. Cancel and expiry. The owner cancels a Created block at any time. A Delivered block cannot be cancelled. After the due time, anyone can refund a Created block, or an Accepted block with no delivery.
4. First ruling. A first ruling (Accepted or Rejected) counts only if it arrives before the block's decision deadline. It sets the result and opens the review window. A ruling after the deadline is refused (PastDeadline). An Undetermined ruling leaves the block open for another ruling until the deadline. A judge cannot rule on a block where it is the payee. A delivery the judge cannot read is Rejected, with no model call: a file still missing 2 minutes after the delivery's chain time (JUDGE_UPLOAD_GRACE_MS), a file that is not UTF-8 plain text or Markdown, or an empty file. A file still missing inside that grace is waited for, and nothing is sent. A hash mismatch or a missing brief stays Undetermined.
5. Window ends with no appeal. Anyone can trigger the result once the window ends. Accepted pays the worker (capped). Rejected refunds the owner (uncapped). Once a first ruling is recorded, the decision deadline no longer applies to that block, so the deadline cannot turn the ruling into a split. Only the window and any appeal decide it.
6. Appeal. The losing party may appeal once, inside the window. The owner appeals an Accepted result. The worker appeals a Rejected result. An appeal after the window is refused (WindowClosed). An appeal is refused if no active judge other than the first judge exists at that time (NoSecondJudge). The appeal ruling must arrive within the decision time counted from the appeal (the appeal deadline). A judge cannot rule on an appeal of its own ruling. An Undetermined appeal ruling can be retried until the appeal deadline. The appeal ruling is final. Accepted pays the worker. Rejected refunds the owner. No ruling by the appeal deadline makes a 50/50 split.
7. Owner approval. The owner can approve a Delivered block only before any ruling is recorded (D3, chosen 22 Nov). An approved block is payable, and anyone can trigger the release. Approval is not capped. A ruling on an approved block is refused (AlreadyApproved). After a ruling, owner approval is refused (AlreadyDecided), and the ruling decides the block.
8. Split. When a block has no first ruling by its decision deadline, or its appeal has no ruling by the appeal deadline, anyone can trigger a 50/50 split. The worker receives half the amount, rounded down. The owner receives the rest as free balance.
9. Caps. Judgment payouts to the worker (window end with Accepted, or an accepted appeal) must be within the per-block maximum. Their total in the rolling 24 hours must stay within the daily cap (D2, chosen 22 Nov: 20 CCD). Approvals, refunds, and splits are not capped. A payout over the cap is refused (DailyCap) and logged, and anyone can retry it later.
10. Revocation. Revoking a judge stops it from ruling on new blocks and appeals. Its recorded rulings stand, and open windows keep running. A call from a revoked judge reverts (NotAdjudicator), because it has no role. If every judge is revoked before a block is ruled, the block ends in a split. This is a trust limit (see Roles and trust).
11. Pause (D1, chosen 22 Nov: 72 hours). The admin pause stops new blocks, release, and settle. Judgments, appeals, approvals, accepts, deliveries, withdrawals, and cancellations still work. A pause lasts at most 72 hours and ends by itself when that time runs out. The admin may end it early, or pause again with a new call, and each call is an event. Deadlines keep running during a pause. The pause is an emergency control. It delays payouts, but it does not cancel, hold, or redirect them.
12. Fixed at deploy. The per-block maximum (10 CCD), the daily cap (20 CCD per rolling 24 hours, D2), the verifier key, and the policy version are set at deploy. No entry point changes them. Deploy refuses a zero per-block maximum, a daily cap below the per-block maximum, and a missing verifier key.

## Contract v3 interface (outline; the builder sets exact types)

Init: admin, policy_version, per-block maximum, daily cap, verifier key (required).

Entry points:
- deposit (payable)
- create_block(payee, amount, due, brief_hash, window_ms, decision_ms): admin. Refuses a payee that is the admin or any registered judge (RoleConflict). Refuses a window or decision time outside 60 seconds to 7 days, or an amount above the per-block maximum (BadTerms).
- withdraw(amount): admin, free balance only, works while paused
- cancel_block(id): admin in Created; anyone after the due time in Created, or in Accepted with no delivery
- set_paused(bool): admin. true pauses for at most 72 hours; false ends a pause early.
- register_adjudicator(account): admin. Refuses the admin.
- revoke_adjudicator(account): admin
- accept_block(id, attestation): payee; Created; before due. The attestation must name this block, this payee, this contract, and an expiry at most 15 minutes ahead.
- submit_delivery(id, hash): payee; Accepted (WrongStatus); not the hash of an empty file (EmptyDelivery, a revert); before due; records delivered_at.
- approve_release(id): admin; Delivered, with no ruling recorded (D3)
- release(id): anyone; refused while paused. Pays Approved blocks (uncapped), Accepted blocks after the window with no appeal (capped), and blocks whose appeal ruling is Accepted (capped).
- settle(id): anyone; refused while paused. Refunds Rejected blocks after the window with no appeal, and blocks whose final appeal ruling is Rejected. Splits blocks with no first ruling by the decision deadline, and blocks whose appeal has no ruling by the appeal deadline.
- submit_decision(params): active judge; first ruling or appeal ruling
- appeal(id): owner on Accepted; worker on Rejected
- view(): read-only

Removed from v2: set_hold, set_auto_release, set_window (window and decision time are per block now), set_envelope, set_verifier_key, the global window_ms, and the agent's release role.

Reverts (for callers who are not allowed, invalid input, wrong status, or internal faults): NotAdmin, NotPayee, NotAdjudicator, NotParty, UnknownBlock, WrongStatus, RoleConflict, BadTerms, EmptyDelivery, InsufficientFreeBalance, AttestationInvalid, ParseParams, TransferFailed, LogFull, Accounting.

Denials (logged as Denied, no money moves): PerBlockMax, DailyCap, Paused, WindowOpen, WindowClosed, AppealOpen, NotFinal, NotDelivered, Replay, Expired, StaleBinding, PolicyVersion, AlreadyDecided, AlreadyApproved, AlreadyAppealed, SameJudge, JudgeIsPayee, PastDeadline, NoSecondJudge, DuePassed.

Events: Deposited; BlockCreated (with window and decision time); BlockAccepted; DeliverySubmitted; ReleaseApproved; Released (path Approval, Judgment, or Appeal, with the decision id when there is one); Refunded (amount and reason: Cancelled, Expired, or Rejected); Split (worker amount, owner amount, reason); PausedChanged (with the end time); Withdrawn; Denied (block, reason); DecisionRecorded (block, decision id, role First or Appeal, outcome, evidence hash); WindowOpened (block, window end); AppealOpened (block, by, deadline); AdjudicatorRegistered; AdjudicatorRevoked.

Block fields: payee, amount, due, status, brief_hash, delivery_hash, delivered_at, window_ms, decision_ms, decision_deadline (set at delivery), judgment (outcome, decision id, adjudicator, window end), and appeal (by, deadline, decision id, outcome, adjudicator).

Attestation: keeps the v2 layout but binds the payee and drops the agent field. It uses a new domain tag.

Module size: the app decodes chain bytes itself (chain.ts), so the embedded schema may be droppable. The builder measures the module with and without it, and reports size and estimated cost before any deploy. The target is a module smaller than v2's.

## Judge workers

- Two adjudicator accounts on testnet, both held by the judge process, not the web server (as in v2).
- The judge decides first judgments and appeals with the binding checks from v2: delivery hash, brief hash, policy version, expiry at most one hour ahead, and a fresh decision id.
- Mapping as in v2: Accepted only for (satisfied, delivered, high); Rejected only for (not satisfied, not delivered, high); everything else is Undetermined. The judge sends (not satisfied, not delivered, high), with no model call, for a delivery it cannot read: a file still missing after the 2-minute upload grace, a file that is not UTF-8 plain text or Markdown, or an empty file. A hash mismatch or a missing brief is sent as an Undetermined answer, with no model call.
- One hosted model and provider, approved by the owner before judge work starts (a v2 open item, needed by Thu 26 Nov). Judgments stay advisory until a live run passes, as in v2.
- For an appeal, the judge process uses an account other than the one that made the first judgment. The contract enforces this too.

## x402 judge fee (separate spike)

- Each judgment is paid over x402, in EURQ if the facilitator supports it, otherwise in CCD.
- The owner pays the fee for a first judgment. The appellant pays the fee for an appeal. The fee is off chain, and the worker's payout is not touched.
- Charging the appellant stops free appeals.
- If the spike fails by the cut line, the fee becomes a plain transfer, and the demo says so.

## App and pages

- Owner page: create (with window and decision time), approve (before any ruling), cancel, appeal, withdraw, pause (with time left), judges. The hold, auto-release, window, envelope, and verifier controls are removed.
- Worker page: shows the terms before accept, accepts with the badge attestation, delivers, appeals a rejected judgment, and triggers any payout the rules allow.
- Decision and receipt pages: Denied, DecisionRecorded (with role), AppealOpened, Released (with path), Refunded, and Split.
- Release loop: calls release and settle when a block is due. It may send these as sponsored transactions, if that path works. Anyone can call them, so the loop is a convenience, not a trust point.

## Evidence and privacy

Same as v2. On chain: hashes, decisions, and events. Off chain: brief text and delivery files, deleted 30 days after the terminal status. A stored file no block uses is closed an hour after upload and deleted 30 days later. The model provider sees the brief and the file, so the demo uses synthetic content.

## Invariants the tests must hold

- Reserved equals the sum of amounts of non-terminal blocks, and the contract balance covers reserved.
- Each block pays out at most once. A terminal block never changes.
- A refusal moves no money and emits Denied.
- Caps hold across the rolling 24 hours, including at the boundary.
- A judgment or appeal never changes an amount, payee, deadline, cap, pause, or admin.
- The first judge and the appeal judge differ. A judge never rules on a block where it is the payee.
- The owner can neither cancel nor hold a delivered block.
- Revoking a judge does not change its recorded rulings.
- A block with a first ruling is never split by the decision-deadline rule.
- A pause ends by itself within 72 hours.
- Split amounts add up to the block amount, including odd amounts.

## Tests and evidence

- Rust tests for every rule, positive and negative. Port the v2 tests that still apply. Replace the hold and auto-release tests.
- Adversarial cases: cancel after delivery; owner cancel after accept (refused); hold attempt (no entry point); worker appeals an Accepted result; owner appeals a Rejected result; appeal with the same judge; appeal with no second judge; appeal after the window; appeal ruling after its deadline; first ruling after the deadline, and one second before it; undetermined appeal retried, then split at the appeal deadline; split with an odd amount; release one second before and at window end; release during an open appeal; revoke a judge after it rules (payout still allowed); revoke before it rules (ruling reverts); replayed decision id; stale delivery hash; expired decision; double release; release after refund; cap at the 24-hour boundary; daily cap below the per-block maximum (deploy refused); pause during a window; pause expiry (release works after 72 hours with no unpause); approval during pause (recorded, release refused); owner approval after a ruling (refused); block amount above the per-block maximum (refused at creation); judge as payee (refused); Created block past due, refunded by anyone.
- Live testnet runs: approval path; judgment path with a short window; appeal path with two judges; refund path (Rejected, window ends); split path (short decision time, no judgment); pause (set, release refused, expiry); cap refusal.
- Evidence to record: cargo test output; module hash; deploy transaction and contract address; app tests and typecheck; one receipt per live run with transaction hashes; a check that no secrets are in the repository.

## Scope and cut lines

Must: contract v3 and its tests, owner and worker pages, the judge process with two accounts, decision and receipt pages, the live runs for each path, and the module size and cost measurement.
Should: the x402 judge fee (after its spike) and sponsored release calls.

If late, cut in this order:
1. The x402 judge fee becomes a plain transfer, shown in the demo as such.
2. Sponsored release calls become direct calls from the release loop.
3. Drop the appeal (option B) if the appeal path is not stable by Wed 2 Dec.

Target dates (writing-plans will firm these up):
- Sun 22 Nov: this doc, builder check, owner approval, Checkpoint 1.
- Mon 23 Nov: implementation plan; measure module size; budget request.
- Mon 23 to Thu 26 Nov: contract v3 and tests. Gate 3 (live judge run) also needs the Anthropic key by Thu 26 Nov.
- Fri 27 Nov: deploy after budget approval; contract gates.
- Sat 28 Nov to Wed 2 Dec: app pages, judge process, live runs.
- Thu 3 Dec: fixes. Fri 4 Dec: cut-line review.
- Sat 5 to Mon 7 Dec: demo video, repository docs, whitepaper and README updated to v3.
- Tue 8 Dec: submit, one day before the 9 Dec deadline.

## Owner decisions

- 22 Nov: full v3 (option A).
- D1, pause: a pause lasts at most 72 hours (rule 11). Chosen 22 Nov.
- D2, caps: 10 CCD per block and 20 CCD per rolling 24 hours, set at deploy. Chosen 22 Nov.
- D3, owner approval after a ruling: refused after any ruling (rule 7). Chosen 22 Nov.
- Still needed: budget approval after the module measurement; model provider approval (by Thu 26 Nov); go-ahead for the x402 spike; git identity and approval for the first commit.

## Calls made in this design (to check)

- Only the losing party may appeal.
- The decision time applies only to the first ruling. After a first ruling, only the window and any appeal decide the block.
- An appeal has its own deadline: the decision time counted from the appeal. An undetermined appeal ruling can be retried until then.
- Deploy refuses a daily cap below the per-block maximum, so no block is stranded.
- Anyone can refund a Created block after its due time.
- The verifier key is required at deploy, so every accept needs a badge attestation.
- A revoked judge's call reverts. Rule refusals complete the call and log Denied.
- Refunds and splits are not capped, since neither pays a judge-driven amount to the worker.
- Testnet range for the window and the decision time: 60 seconds to 7 days.
- The owner may register judges. Testnet has no other operators, so this stays.
- The owner may force a 50/50 split by revoking judges or setting a short decision time. The worker sees both before accepting.
- The split rounds the worker's share down.

## v2 code to change

From the builder check, confirmed by reading contract/src/lib.rs:
- `submit_decision` returns AlreadyDecided whenever a judgment is set. v3 needs a second ruling (the appeal) on the same block, so the check depends on the path.
- `release` applies `cap_refusal` to every non-admin caller. v3 applies the cap only to judgment payouts.
- Remove `set_window`, `set_hold`, `set_auto_release`, `set_envelope`, `set_verifier_key`, and the global `window_ms`.
- The release path enum has no Appeal, and the status enum has no Refunded or Split. The denial enum needs the new reasons.
- The builder did not read v2 lines 344 to 537 (attestation, accept, delivery). The plan needs a full read of those lines before any change to them.

## Builder check (22 Nov)

A builder read this doc, the v2 design, and the v2 contract. It asked eight questions and found four contradictions. Resolutions:
1. Decision time against the window: a ruling that landed late could be split. Fixed (rules 4 and 5).
2. Admin pause against "no party can stall the money": chosen 22 Nov as a 72-hour limit (rule 11).
3. Owner approval against "judgment decides": chosen 22 Nov as no approval after a ruling (rule 7).
4. A daily cap below the per-block maximum could strand a block. Deploy refuses it (rule 12). Values chosen 22 Nov: 10 CCD per block, 20 CCD per rolling 24 hours.
5. Short decision times let the owner force a split. Disclosed under trust limits. The 60-second testnet floor stays.
6. A block never accepted, after its due time: anyone can refund it (rule 3).
7. Verifier key optional or required: required at deploy.
8. Revert or denial for a revoked judge and for create-time refusals: revert for callers without a role and for invalid input; denial for rule refusals.

## What is left to the builder

Exact Rust types and encodings, event field order, test harness setup, app database changes, the judge prompt and parser, the judge process layout, UI copy, deployment steps, and the sponsored-release path.
