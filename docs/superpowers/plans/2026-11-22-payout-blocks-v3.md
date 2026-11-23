# Payout blocks v3 Implementation Plan

Status: approved by the owner on 22 Nov 2026, to be run inline with executing-plans (one task at a time, checkpoints at each gate). The owner kept the 50/50 split for an unresolved appeal and chose the app-only cut for cut line 3. Code starts with Task 1. Deploy waits for budget approval.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship payout blocks v3 on Concordium testnet: a new contract with per-block review windows and decision times, one appeal decided by a second judge, 50/50 splits when no decision lands, a 72-hour admin pause, owner approval only before a ruling, deploy-time caps, and a paid worker that must hold its badge. Include the owner, worker, and decision pages, two judge accounts, and live runs for each path. Live and recorded before 9 Dec 2026.

**Architecture:** A new contract instance (v3 module; v2 stays deployed and unchanged) enforces the terms, roles, caps, and refusals, and records every refusal as `Denied`. Judges rule from two adjudicator accounts held by the judge process. Anyone can trigger release and settle once the rules allow it, and the app's release loop does so. A TypeScript app serves the owner, worker, and decision pages.

**Tech Stack:** Rust with concordium-std 11.0.0, concordium-smart-contract-testing 5.0.0, cargo-concordium 5.0.0. TypeScript on Node 24.21 with @concordium/web-sdk 12.0.3, Express 5.3.0, node:sqlite, and node:crypto. Model provider: pending owner approval (Gate 3).

**Spec:** `docs/superpowers/specs/2026-11-22-payout-blocks-v3-design.md` (approved 22 Nov 2026, as revised after the builder check).

## Global Constraints

- Testnet only. Chain id `ccd:4221332d34e1694168c2a0c0b3fd0f27`. Testnet CCD only. No mainnet keys and no fiat. The judge fee may use testnet EURQ (a PLT) in Task 18. The contract never holds a PLT.
- Deadline: submit by 9 Dec 2026 (target Tue 8 Dec). Demo video three minutes or less. Repository public only after the owner's go-ahead and git identity, by Mon 7 Dec.
- Amounts are micro CCD (1 CCD = 1,000,000). Per-block maximum 10 CCD (`10000000`). Daily cap 20 CCD (`20000000`) over a rolling 86,400,000 ms. Both are fixed at deploy.
- Window and decision time are per block. Testnet range 60,000 to 604,800,000 ms. Defaults: window 172,800,000 ms (48 hours); decision time 259,200,000 ms (72 hours, counted from delivery).
- Appeal deadline: the block's decision time, counted from the appeal.
- Pause: at most 259,200,000 ms per call. It ends by itself.
- Decision expiry: after now and at most 3,600,000 ms ahead. Badge attestation expiry: after now and at most 900,000 ms ahead.
- Attestation domain tag `payout-blocks/badge/v3`. Badge id at most 64 bytes.
- Delivery files: text/plain and text/markdown are judged. Other types are stored and get Undetermined. Cap 5,242,880 bytes.
- Brief text at most 20,000 characters. Its SHA-256 is fixed at creation.
- Retention: brief text and delivery files are deleted 30 days after the block reaches a terminal status. A stored file no block uses is closed an hour after upload and deleted 30 days later. On-chain data stays.
- Policy version 3.
- Demo disclosures: the testnet identity has no real identity checks; the server holds the verifier key; the owner test key signs approvals; judgments are advisory until a live model run passes; the owner may register judges; the owner can force a 50/50 split by revoking judges or setting short decision times; a losing party's appeal ends in a 50/50 split if the appeal judges stay Undetermined.
- No client material goes to a model provider before Gate 3.
- v2 stays unchanged: `contract/concordium-out/module.wasm.v2`, `deploy/testnet-v2.json`, `app/data/payout-blocks-v2.sqlite`. v3 files: `contract/concordium-out/module.wasm.v3`, `deploy/testnet-v3.json`, `app/data/payout-blocks-v3.sqlite`.
- Serialization is Concordium Serial: little-endian integers, one byte for `bool` and `Option`, u32 length for collections. Field and variant order follows Task 1. The app decodes that order and nothing else.
- A policy refusal completes the call and emits `Denied`. A revert is only for the causes listed in Task 1, and it rolls back its events.
- A payout moves only the block's amount to the block's payee. No judgment names an amount, payee, or destination.
- Keys live only in git-ignored keystores and `.env`. Never print seeds or identity objects.
- Commands: contract `cd contract && cargo concordium build --out concordium-out/module.wasm.v3 && cargo test`. App `cd app && node --import tsx --test test/*.test.ts && npx tsc -p tsconfig.json --noEmit`.
- Cost: v2 calls cost 4.7 to 7.6 CCD, and some reached about 25 CCD later (cause unchecked). A denied call costs the same as a success. The v3 deploy needs the owner's budget approval after Task 12's measurement.
- Disk: the root filesystem had about 4.3 GB free on 22 Nov. Check `df -h /` before each build, because Rust builds need room. Delete nothing without the owner's OK.
- Git: no commit until the owner sets git identity and approves commits. Until then, changes stay uncommitted, and the report says so.
- Snapshot first: there is no git history. Before Task 1, copy `contract/src`, `contract/tests`, and `app/src` (source only) to `/home/ubuntu/payout-blocks-v2-snapshot/`, outside the repository.

## Review Focus

1. A first ruling exactly at the decision deadline is refused, and one millisecond earlier is accepted. Test: `first_ruling_at_deadline_edge` (Task 5).
2. An appeal filed in the last millisecond of the window works, and one at the window end is refused. An appeal ruling exactly at its deadline is refused. Tests: `appeal_at_window_edge`, `appeal_ruling_at_deadline_edge` (Task 8).
3. A judge revoked after its ruling does not stop that block's payout. Test: `revoke_after_ruling_keeps_payout` (Task 10).
4. Owner approval and a ruling on the same block: whichever lands first decides, and the second is refused. Tests: `ruling_after_approval_refused` (Task 5), `approve_refused_after_ruling` (Task 6).
5. A capped payout refused today is paid once the rolling window frees the cap. Test: `capped_release_retry_after_roll` (Task 7).

## Plan-Level Calls

The design did not settle these. Build them as written here.

- Status tags: Created 0, Accepted 1, Delivered 2, Approved 3, Released 4, Refunded 5, Split 6.
- Refund reason tags: Cancelled 0, Expired 1, Rejected 2. Split reason tags: NoRuling 0, NoAppealRuling 1.
- Release path tags: Approval 0, Judgment 1, Appeal 2. Role tags: First 0, Appeal 1.
- The worker is the payee account, and it is the account the badge check binds. Check it against the v2 agent account (`4MMcTyrP...`) before Task 14. The pre-run badge check in Task 19 confirms it. The payee cannot be the admin or a judge.
- Judge accounts: `judgeA` is the v2 adjudicator `3nECVr1D...`. `judgeB` is a new account from the stored identity, using the next unused credential number. Record only its address.
- Release account: `release` is a third new account, made the same way and funded by the owner. The release loop signs with it, and it is the non-party in Task 19.
- The appeal judge sees the same brief and delivery as the first judge, but not the first ruling. The judge process picks an active account other than the first judge.
- Split: the worker gets `floor(amount / 2)`, and the owner gets the rest as free balance.
- Owner approval is allowed before any ruling and refused after one. A ruling on an approved block is refused.
- Cut line 3 (no appeals) is an app change only. The deployed contract still accepts appeals, so the app stops offering them, and the report says so. The design's option B would need a second contract and another deploy budget. The owner chose this on 22 Nov 2026.
- Live timing: 60-second windows for the judgment, refund, and split runs; 120-second window and 300-second decision time for the appeal run; 60-second decision time for the split run (with the judge process stopped).
- Live pause: the Task 14 pause starts after the smoke run (Fri 27 Nov) and ends by itself on Mon 30 Nov. Creates are refused during it, and smoke block (d) is refused as Paused until it ends. Block (d) is then released, and it is the last judged payout before the live runs.
- Live amounts: the judgment and appeal payouts are 10 CCD each, which fills the 20 CCD daily cap. A 1 CCD block judged Accepted then gets Denied DailyCap.
- Live judged runs start at least 24 hours after block (d) pays, so the rolling cap is empty again.

## Gates and Schedule

- Budget gate: the owner approves the deploy budget after the module measurement (Task 2 sends the early estimate; Task 12 confirms it).
- Gate 1 (Thu 26 Nov, after Task 11): all Rust tests pass, and the module hash and size are recorded.
- Gate 2 (Fri 27 Nov, after Task 14): v3 deployed, `deploy --check` passes, and the smoke run shows Released and Denied on testnet.
- Gate 3 (owner approval by Thu 26 Nov): model provider, data terms, and the key. Without it, no content goes to a provider, and live runs use the fake model with an on-screen label.
- Gate 4 (Fri 4 Dec): cut-line review.

Schedule: Tasks 1 to 12 Mon 23 to Thu 26 Nov. Task 13 Thu 26 to Fri 27. Task 14 Fri 27, after budget approval, then the 72-hour pause (ends Mon 30 Nov). Tasks 15 to 17 Sat 28 Nov to Tue 1 Dec. Task 18 Wed 2 Dec, only after the go-ahead. Task 19 Step 1 on Mon 30 Nov, after the pause, then Wed 2 to Thu 3 Dec. Fixes Thu 3. Cut-line review Fri 4. Task 20 Sat 5 to Mon 7 Dec. Submit Tue 8 Dec.

Cut lines, in order: 1) the x402 fee becomes a plain transfer (Task 18). 2) Sponsored release calls become direct calls from the release loop (Task 17). 3) Appeals are off in the app (see Plan-Level Calls).

---

### Task 1: Types, init, deposit, withdraw, and view

**Files:**
- First: copy `contract/src/lib.rs` to `contract/v2/lib.rs` for reference, and read v2 lines 344 to 537 in full (attestation, accept, delivery). The builder did not read them.
- Rewrite: `contract/src/lib.rs`, `contract/tests/payout_blocks.rs`. Extend the harness in `contract/tests/common/mod.rs`.

**Interfaces:**
- Produces:
  - `InitParams { admin, policy_version: u32, per_block_max: Amount, daily_cap: Amount, verifier_key: [u8; 32] }`. Init refuses (ParseParams) a zero per-block maximum, a daily cap below it, or an all-zero verifier key.
  - `State { admin, policy_version, paused_until: Option<Timestamp>, per_block_max, daily_cap, verifier_key, adjudicators: BTreeMap<AccountAddress, bool>, next_id: u64, reserved: Amount, ledger: Vec<(Timestamp, Amount)>, replay_ids: BTreeSet<[u8; 32]>, blocks: BTreeMap<u64, Block> }`. No setter exists for the caps, the key, or the policy version.
  - `Block { payee, amount, due, status, brief_hash, delivery_hash: Option<[u8; 32]>, delivered_at: Option<Timestamp>, decision_deadline: Option<Timestamp>, window_ms: u64, decision_ms: u64, ruling: Option<Ruling>, appeal: Option<Appeal> }`.
  - `Ruling { decision_id, adjudicator, outcome, window_end }`. The outcome is Accepted or Rejected, never Undetermined.
  - `Appeal { by_payee: bool, deadline, decision_id: Option<[u8; 32]>, outcome: Option<Outcome>, adjudicator: Option<AccountAddress> }`.
  - Tags. Status: Created 0, Accepted 1, Delivered 2, Approved 3, Released 4, Refunded 5, Split 6. Outcome: Accepted 0, Rejected 1, Undetermined 2. Verdict: Delivered 0, NotDelivered 1, Unclear 2. Confidence: High 0, Low 1.
  - Error: ParseParams 0, NotAdmin 1, NotPayee 2, NotAdjudicator 3, NotParty 4, UnknownBlock 5, WrongStatus 6, InsufficientFreeBalance 7, AttestationInvalid 8, TransferFailed 9, LogFull 10, Accounting 11, RoleConflict 12, BadTerms 13, EmptyDelivery 14.
  - DenyReason: PerBlockMax 0, DailyCap 1, Paused 2, WindowOpen 3, WindowClosed 4, AppealOpen 5, NotFinal 6, NotDelivered 7, Replay 8, Expired 9, StaleBinding 10, PolicyVersion 11, AlreadyDecided 12, AlreadyApproved 13, AlreadyAppealed 14, SameJudge 15, JudgeIsPayee 16, PastDeadline 17, NoSecondJudge 18, DuePassed 19.
  - Event: Deposited 0 {amount}; BlockCreated 1 {id, payee, amount, due, window_ms, decision_ms}; BlockAccepted 2 {id}; DeliverySubmitted 3 {id, hash, decision_deadline}; ReleaseApproved 4 {id}; Released 5 {id, payee, amount, delivery_hash, path, decision_id}; Refunded 6 {id, amount, reason}; Split 7 {id, worker_amount, owner_amount, reason}; PausedChanged 8 {paused, until}; Withdrawn 9 {amount}; Denied 10 {block: Option<u64>, reason}; DecisionRecorded 11 {block, role, decision_id, outcome, evidence_hash}; WindowOpened 12 {block, window_end}; AppealOpened 13 {block, by_payee, deadline}; AdjudicatorRegistered 14 {adjudicator}; AdjudicatorRevoked 15 {adjudicator}.
  - ReleasePath: Approval 0, Judgment 1, Appeal 2. RefundReason: Cancelled 0, Expired 1, Rejected 2. SplitReason: NoRuling 0, NoAppealRuling 1. Role: First 0, Appeal 1.
  - Define every enum now, even where a later task first uses it.
- Entrypoints in this task: `init_payout_blocks`, `deposit` (payable), `withdraw(Amount)` (admin), `view()` (read-only).
- Free balance is the contract balance minus `reserved`, saturating at zero.
- `withdraw`: admin only (NotAdmin). Zero is ParseParams. Above free balance is InsufficientFreeBalance. A failed transfer is TransferFailed. Emits Withdrawn. Works while paused.
- Removes the v2 setters and the agent role here. The first-ruling path is in Task 5, appeals in Task 8, and the cap (judgment payouts only) in Task 7. The status and path enums are defined here.

**Steps:**
- [ ] Step 1: Read v2 lines 344 to 537 and the v2 harness. Record in the report anything that changes the plan.
- [ ] Step 2: Write failing tests: `init_refuses_zero_max_and_low_daily_cap` (ParseParams); `init_refuses_zero_key` (ParseParams); `view_returns_init_defaults` (no pause, empty ledger, no blocks); `withdraw_only_free_balance` (free plus 1 µCCD reverts; exactly free succeeds and emits Withdrawn); `withdraw_only_by_admin` (NotAdmin).
- [ ] Step 3: Run `cargo test`. Expected: the new tests fail.
- [ ] Step 4: Implement the types, the tags, init, deposit, withdraw, and view.
- [ ] Step 5: Run `cargo test`. Expected: these tests pass.

### Task 2: Create, cancel, pause, and the judge registry

**Files:** Modify `contract/src/lib.rs`, `contract/tests/payout_blocks.rs`.

**Interfaces:**
- Consumes: Task 1 types.
- Produces: `CreateBlockParams { payee, amount, due, brief_hash, window_ms, decision_ms }`; `create_block(CreateBlockParams)` (admin); `cancel_block(u64)`; `set_paused(bool)` (admin); `register_adjudicator(AccountAddress)` (admin); `revoke_adjudicator(AccountAddress)` (admin).
- `create_block` order: admin only (NotAdmin). A payee equal to the admin, or present in `adjudicators` active or revoked, is RoleConflict. Window or decision time outside 60,000 to 604,800,000, an amount of zero or above `per_block_max`, or a due time not after now is BadTerms. While paused, emit `Denied { block: None, Paused }` and stop. An amount above free balance is InsufficientFreeBalance. On success: `reserved += amount`, id from `next_id`, status Created, emit BlockCreated.
- `set_paused(true)` sets `paused_until = now + 259,200,000`. `set_paused(false)` clears it. Emit PausedChanged. A pause is in force while `now < paused_until`.
- `cancel_block(id)`: admin in Created refunds at any time (Cancelled). Anyone in Created, or in Accepted with no delivery, at or after due refunds (Expired). Anything else is WrongStatus. A refund decreases `reserved`, makes no transfer, and emits Refunded.
- `register_adjudicator(a)`: admin only. `a` equal to the admin is RoleConflict. Sets `adjudicators[a] = true` and emits AdjudicatorRegistered. A revoked judge can be registered again. `revoke_adjudicator(a)`: admin only, idempotent, sets false, and emits AdjudicatorRevoked.

**Steps:**
- [ ] Step 1: Write failing tests: `create_requires_admin`; `create_rejects_payee_that_is_admin_or_judge` (active and revoked judges both RoleConflict); `create_rejects_bad_terms` (window 59,999 and 604,800,001; decision time the same; zero amount; amount above per-block max; due in the past); `create_refused_while_paused` (Denied Paused, reserved unchanged, no block); `create_refused_above_free_balance`; `cancel_releases_reserve`; `owner_cancels_created_any_time`; `anyone_refunds_created_after_due`; `pause_lasts_72_hours` (still paused at `paused_until - 1`, not paused at `paused_until`); `set_paused_false_clears_pause`.
- [ ] Step 2: Run `cargo test`. Expected: the new tests fail.
- [ ] Step 3: Implement.
- [ ] Step 4: Run `cargo test`. Expected: Tasks 1 and 2 pass.
- [ ] Step 5: Build `contract/concordium-out/module.wasm.v3`. Record its size and SHA-256 in `docs/module-size-v3.md`. Send the owner the early size and deploy estimate, with the budget request (design target Mon 23 Nov).

### Task 3: Payee steps and delivery

**Files:** Modify `contract/src/lib.rs`, `contract/tests/payout_blocks.rs`.

**Interfaces:**
- Produces: `AcceptParams { id, attestation: Attestation }` (Attestation is defined in Task 4); `SubmitDeliveryParams { id, hash }`; `accept_block(AcceptParams)`; `submit_delivery(SubmitDeliveryParams)`.
- Accept: payee only (NotPayee). Status Created (WrongStatus). At or after due: Denied DuePassed and stop. Then the attestation check (Task 4). Status becomes Accepted, and emit BlockAccepted.
- Delivery: payee only. Status Accepted (WrongStatus). The hash of an empty file reverts (EmptyDelivery). At or after due: Denied DuePassed. Otherwise set `delivery_hash`, `delivered_at = now`, `decision_deadline = now + decision_ms`, and status Delivered. Emit DeliverySubmitted.
- The attestation check is one function, `check_attestation`. In this task it accepts any attestation; Task 4 replaces its body.

**Steps:**
- [ ] Step 1: Write failing tests: `accept_only_by_payee`; `accept_refused_at_due`; `delivery_only_after_accept`; `delivery_refused_at_due` (block stays Accepted, and the owner can still cancel after due); `delivery_sets_decision_deadline` (`delivered_at + decision_ms`); `owner_cannot_cancel_accepted_before_due` (WrongStatus); `anyone_refunds_accepted_without_delivery_after_due` (Expired); `cancel_refused_after_delivery` (WrongStatus).
- [ ] Step 2: Run. Expected: the new tests fail.
- [ ] Step 3: Implement.
- [ ] Step 4: Run. Expected: all tests so far pass.

### Task 4: Badge attestation (required)

**Files:** Modify `contract/src/lib.rs`, `contract/tests/attestation.rs`. Create `contract/tests/vectors/make_attestation.py` and `contract/tests/vectors/v3-attestation.json`.

**Interfaces:**
- Produces: `Attestation { badge_id: String, expiry: Timestamp, signature: SignatureEd25519 }`.
- Signed message bytes, in order: `payout-blocks/badge/v3` (ASCII); contract address (`to_bytes`); block id as u64 little-endian; payee (32 bytes); badge id length as u32 little-endian; badge id (UTF-8); expiry as u64 little-endian milliseconds. The v2 agent field is gone.
- Check in accept: attestation required (missing is AttestationInvalid). Badge id at most 64 bytes. `now < expiry <= now + 900,000`, otherwise AttestationInvalid. `verify_ed25519_signature(PublicKeyEd25519(verifier_key), signature, message)` must be true, otherwise AttestationInvalid.

**Steps:**
- [ ] Step 1: Generate the vector with PyNaCl (check first that it is installed) and a fixed test seed. This seed is for tests only and is never used on a network. Use block 0, payee `[3; 32]`, badge id `JyP9VsLzkvyGx1Ti9UY4V`, a fixed expiry, and the harness contract address. Write `v3-attestation.json` with the message, signature, and public key.
- [ ] Step 2: Write failing tests: `accept_with_valid_attestation` (message equals the vector); `accept_without_attestation_refused`; `attestation_for_other_payee_refused`; `attestation_for_other_block_refused`; `attestation_expiry_bounds` (now and now + 900,001 refused; now + 900,000 accepted); `badge_id_over_64_bytes_refused`.
- [ ] Step 3: Run. Expected: the new tests fail. If the harness cannot run the ed25519 host call, record that in `docs/e2e-results.md` and cover the signature with the live check in Task 19.
- [ ] Step 4: Implement `attestation_message` and `check_attestation` for v3.
- [ ] Step 5: Run. Expected: all tests so far pass.

### Task 5: First rulings

**Files:** Modify `contract/src/lib.rs`, `contract/tests/payout_blocks.rs`.

**Interfaces:**
- Produces: `SubmitDecisionParams { block, decision_id, delivery_hash, brief_hash, policy_version, satisfied, verdict, confidence, evidence_hash, expiry }` (the v2 fields); `submit_decision(SubmitDecisionParams)`.
- Check order. The order decides which denial a call gets.
  1. Sender is an active adjudicator, otherwise NotAdjudicator (revert). Unknown block is UnknownBlock (revert).
  2. Replay: a `decision_id` already in `replay_ids` is Denied Replay. Otherwise insert the id now. Every later denial still uses the id.
  3. Expiry: `now >= expiry`, or `expiry > now + 3,600,000`, is Denied Expired.
  4. Status Approved is Denied AlreadyApproved. Any other status except Delivered is Denied NotDelivered.
  5. Delivery or brief hash mismatch is Denied StaleBinding. Policy version mismatch is Denied PolicyVersion.
  6. Sender equal to the block's payee is Denied JudgeIsPayee.
  7. No ruling and no appeal (first ruling): `now >= decision_deadline` is Denied PastDeadline. Accepted or Rejected sets `ruling = { decision_id, adjudicator, outcome, window_end: now + window_ms }` and emits WindowOpened. Undetermined sets nothing.
  8. A ruling already present, with no appeal: Denied AlreadyDecided. Appeal rulings are in Task 8.
  9. Every recorded outcome emits DecisionRecorded with role First. Nothing else changes.

**Steps:**
- [ ] Step 1: Write failing tests: `adjudicator_only` (admin, payee, and stranger get NotAdjudicator); `revoked_adjudicator_cannot_submit`; `accepted_opens_window` (window_end is now + window_ms); `rejected_opens_window`; `undetermined_records_nothing_but_uses_id`; `replayed_decision_id_denied` (below); `first_ruling_at_deadline_edge` (deadline minus 1 ms accepted; at deadline Denied PastDeadline); `expiry_bounds`; `stale_delivery_hash_denied`; `stale_brief_hash_denied`; `not_delivered_denied`; `policy_version_mismatch_denied`; `judge_as_payee_denied` (register the payee as a judge after the block exists, since creation refuses that); `already_decided_denied`; `ruling_after_approval_refused` (AlreadyApproved).

  ```rust
  #[test]
  fn replayed_decision_id_denied() {
      // Judge submits id X on block 0 as Unclear: Undetermined, and the id is now used
      assert_recorded(&h.decide(JUDGE, 0, X, Verdict::Unclear, Confidence::Low), Outcome::Undetermined);
      // Same id on block 0 with a clear verdict: Replay, nothing recorded
      assert_denied(&h.decide(JUDGE, 0, X, Verdict::Delivered, Confidence::High), DenyReason::Replay);
      // Same id on block 1: still Replay, because the replay check comes before the status check
      assert_denied(&h.decide(JUDGE, 1, X, Verdict::Delivered, Confidence::High), DenyReason::Replay);
  }
  ```

- [ ] Step 2: Run. Expected: the new tests fail.
- [ ] Step 3: Implement.
- [ ] Step 4: Run. Expected: all tests so far pass.

### Task 6: Owner approval and approved releases

**Files:** Modify `contract/src/lib.rs`, `contract/tests/payout_blocks.rs`.

**Interfaces:**
- Produces: `approve_release(u64)` (admin); `release(u64)` (anyone), with the Approved branch only. The judgment branch is Task 7.
- `approve_release`: admin only (NotAdmin). Status Delivered (WrongStatus). A ruling present is Denied AlreadyDecided. Otherwise status Approved and emit ReleaseApproved.
- Approved release: pays the amount to the payee from any caller, uncapped. `reserved -= amount`, status Released, and emit Released with path Approval and `decision_id: None`.
- While paused: Denied Paused, and the block stays Approved.
- Any other status in this task is WrongStatus (revert).

**Steps:**
- [ ] Step 1: Write failing tests: `approve_only_by_admin`; `approve_only_after_delivery`; `approve_refused_after_ruling` (AlreadyDecided, status unchanged); `approved_block_paid_by_anyone`; `release_pays_once` (second call WrongStatus); `release_frees_reserve`; `release_denied_while_paused` (stays Approved, pays after unpause); `approve_allowed_during_pause` (approval is recorded, and release is still refused); `release_refused_before_approval` (Delivered without ruling is WrongStatus); `cancel_refused_after_approval` (WrongStatus).
- [ ] Step 2: Run. Expected: the new tests fail.
- [ ] Step 3: Implement the Approved branch and approval.
- [ ] Step 4: Run. Expected: all tests so far pass.

### Task 7: Judgment releases under caps

**Files:** Modify `contract/src/lib.rs`, `contract/tests/payout_blocks.rs`.

**Interfaces:**
- Produces: the judgment branch of `release(u64)`, checked in this order:
  1. Drop ledger entries at least 86,400,000 ms old, so each payout counts for exactly 24 hours.
  2. Paused: Denied Paused.
  3. Status must be Delivered, otherwise WrongStatus (revert).
  4. An appeal present with no outcome: Denied AppealOpen.
  5. An appeal with an Accepted outcome: pay by the Appeal path, with no window wait, because the appeal ruling is final. An appeal with a Rejected outcome: WrongStatus (revert), since settle refunds it.
  6. No appeal: the first ruling must be Accepted. A Rejected or missing ruling is WrongStatus (revert). `now < ruling.window_end`: Denied WindowOpen.
  7. `amount > per_block_max`: Denied PerBlockMax. The ledger sum plus `amount` above `daily_cap`: Denied DailyCap. PerBlockMax is defensive, because creation already refuses such amounts; test it on the cap function directly.
  8. Pay. Push `(now, amount)` to the ledger. Path Judgment with the ruling's decision id (no appeal), or path Appeal with the accepted appeal's decision id.
- A denied release keeps the block Delivered. Approved releases stay uncapped (Task 6).

**Steps:**
- [ ] Step 1: Write failing tests: `judgment_release_at_window_end` (one millisecond before is WindowOpen; at `window_end` it pays with path Judgment); `judgment_release_refused_during_open_appeal` (AppealOpen); `daily_cap_refuses_third_payout` (per-block 10 and daily 20: two 10 CCD payouts succeed, the third is Denied DailyCap and the block stays Delivered); `capped_release_retry_after_roll` (below); `approved_release_ignores_cap` (approve a block while the ledger holds 20 CCD; it still pays); `rejected_result_never_released` (WrongStatus); `denied_release_keeps_block_delivered`; `pause_during_window_keeps_deadlines` (release refused while paused, a ruling still records during the pause, and the window still closes); `release_works_after_pause_expires` (no unpause call; release succeeds once 72 hours pass).

  ```rust
  #[test]
  fn capped_release_retry_after_roll() {
      // per-block 10 CCD, daily 20 CCD. Blocks A, B, C each 10 CCD, Accepted at t0 with windows over
      let t0 = h.now();
      assert_released(&h.release(ANYONE, A), ReleasePath::Judgment); // ledger: (t0, 10)
      assert_released(&h.release(ANYONE, B), ReleasePath::Judgment); // ledger: 20
      assert_denied(&h.release(ANYONE, C), DenyReason::DailyCap);    // 20 + 10 > 20
      h.tick_to(t0 + DAY_MS - 1);
      assert_denied(&h.release(ANYONE, C), DenyReason::DailyCap);
      h.tick_to(t0 + DAY_MS);                                        // both entries are at t0, so both age out here
      assert_released(&h.release(ANYONE, C), ReleasePath::Judgment);
  }
  ```

- [ ] Step 2: Run. Expected: the new tests fail.
- [ ] Step 3: Implement.
- [ ] Step 4: Run. Expected: all tests so far pass.

### Task 8: Appeals and appeal rulings

**Files:** Modify `contract/src/lib.rs`, `contract/tests/payout_blocks.rs`.

**Interfaces:**
- Produces: `appeal(u64)` (owner or payee).
- `appeal(id)` checks, in order: status Delivered with a ruling present, otherwise WrongStatus (revert). Sender is the admin for an Accepted ruling, or the payee for a Rejected ruling, otherwise NotParty (revert). `now >= ruling.window_end`: Denied WindowClosed. An appeal already present: Denied AlreadyAppealed. No active adjudicator other than `ruling.adjudicator`: Denied NoSecondJudge. Otherwise set `appeal = { by_payee, deadline: now + decision_ms, None, None, None }` and emit AppealOpened.
- Appeal ruling, through `submit_decision`, when a ruling and an appeal with no outcome both exist. Checks in this order: active adjudicator; replay; expiry; binding; policy version; sender is not `ruling.adjudicator` (SameJudge); sender is not the payee (JudgeIsPayee); `now >= appeal.deadline` (PastDeadline). Accepted or Rejected sets `appeal.outcome`, `decision_id`, and `adjudicator`, and emits DecisionRecorded with role Appeal. Undetermined records only the id. An appeal that already has an outcome is Denied AlreadyDecided.
- An appeal ruling never changes the ruling or its `window_end`.

**Steps:**
- [ ] Step 1: Write failing tests: `owner_appeals_accepted_only`; `payee_appeals_rejected_only` (the other side gets NotParty); `appeal_at_window_edge` (`window_end - 1` accepted; `window_end` Denied WindowClosed); `appeal_refused_twice` (AlreadyAppealed); `appeal_refused_without_second_judge` (NoSecondJudge); `stranger_cannot_appeal` (NotParty); `appeal_deadline_is_decision_time_from_appeal`; `same_judge_cannot_rule_on_appeal` (SameJudge); `appeal_ruling_at_deadline_edge` (`deadline - 1` accepted; at deadline Denied PastDeadline); `undetermined_appeal_retried_until_deadline` (the appeal stays open and a second ruling is accepted); `appeal_accepted_releases_by_appeal_path` (payable at once, while the window is still open); `appeal_rejected_refunds_owner` (Task 9).
- [ ] Step 2: Run. Expected: the new tests fail.
- [ ] Step 3: Implement.
- [ ] Step 4: Run. Expected: all tests so far pass.

### Task 9: Settle, refunds, and splits

**Files:** Modify `contract/src/lib.rs`, `contract/tests/payout_blocks.rs`.

**Interfaces:**
- Produces: `settle(u64)` (anyone).
- `settle` checks, in order: paused, Denied Paused. Status Delivered only, otherwise WrongStatus (revert).
  - Appeal present:
    - outcome None: `now < appeal.deadline` is Denied NotFinal. Otherwise split with NoAppealRuling.
    - outcome Rejected: refund the owner (Rejected).
    - outcome Accepted: WrongStatus (release pays it).
  - No appeal:
    - no ruling: `now < decision_deadline` is Denied NotFinal. Otherwise split with NoRuling.
    - ruling Rejected: `now < window_end` is Denied WindowOpen. Otherwise refund the owner (Rejected).
    - ruling Accepted: WrongStatus (release pays it).
- Split: worker gets `amount / 2` rounded down, and the owner gets the rest. Transfer the worker share to the payee (TransferFailed on failure). `reserved -= amount`, status Split, emit Split. The owner's share becomes free balance.
- Refund: `reserved -= amount`, status Refunded, emit Refunded. No transfer.
- Refunds and splits are never capped.

**Steps:**
- [ ] Step 1: Write failing tests: `rejected_refunds_after_window` (WindowOpen before, refund after); `rejected_with_open_appeal_waits` (NotFinal before the appeal deadline); `rejected_appeal_refunds_owner`; `accepted_block_not_settled` (WrongStatus); `no_ruling_splits_after_deadline` (NotFinal at `deadline - 1`; split at deadline); `split_odd_amount` (3 µCCD: worker 1, owner 2, sums equal); `appeal_without_ruling_splits_at_appeal_deadline` (NoAppealRuling); `refund_and_split_ignore_cap` (daily cap full; both still succeed); `ruling_never_split_by_deadline` (a first ruling just before the decision deadline, with the window still running at that deadline: settle is WindowOpen, not a split); `release_after_refund_refused` (WrongStatus).
- [ ] Step 2: Run. Expected: the new tests fail.
- [ ] Step 3: Implement.
- [ ] Step 4: Run. Expected: all tests so far pass.

### Task 10: Revocation, invariants, and trust edges

**Files:** Modify `contract/tests/payout_blocks.rs`. Change `contract/src/lib.rs` only where a new test exposes a gap.

**Interfaces:** No new entry points. The test harness gains `assert_invariants(&State)`: `reserved` equals the sum of amounts of non-terminal blocks; the contract balance covers `reserved`; no terminal block changes status.

**Steps:**
- [ ] Step 1: Write failing tests: `revoke_after_ruling_keeps_payout` (judge accepts; judge is revoked; release still pays after the window, with path Judgment); `revoke_before_ruling_refuses_decision` (NotAdjudicator revert); `all_judges_revoked_splits_at_deadline`; `revoke_does_not_change_appeal_outcome`; `owner_cannot_cancel_or_hold_delivered` (no entry point exists for hold; cancel is WrongStatus); `re_registered_judge_rules_again`; `ruling_and_appeal_leave_terms_unchanged` (amount, payee, due, window, decision time, caps, pause, and admin match before and after each ruling and appeal); `invariants_hold_after_every_step` (a scripted run through create, accept, deliver, ruling, appeal, settle, release, split, refund, and pause, with `assert_invariants` after each call).
- [ ] Step 2: Run. Expected: any gap shows as a failure.
- [ ] Step 3: Fix the contract where a test exposes a gap.
- [ ] Step 4: Run the full suite. Expected: every test in Tasks 1 to 10 passes.

### Task 11: Vectors, fixtures, and Gate 1

**Files:** Create `contract/tests/vectors/v3-policy.json`, `contract/tests/vectors.rs`, `contract/tests/fixtures/state-v3.hex`, `contract/tests/fixtures/state-v3.json`, `contract/tests/fixtures/events-v3.json`, `contract/tests/fixtures/params-v3.json`.

**Interfaces:** Consumes Tasks 1 to 10. Produces the fixtures that Task 13 decodes. They prove Rust and TypeScript agree on serial order.

**Steps:**
- [ ] Step 1: Write `v3-policy.json`. Include the 12 (satisfied, verdict, confidence) mappings for first rulings, using the v2 rule (Accepted only for satisfied, Delivered, High; Rejected only for not satisfied, NotDelivered, High; Undetermined for every other row); one scenario per DenyReason with its expected reason; and boundary cases at the window edge, the decision deadline, the appeal deadline, the 24-hour roll, the 3,600,000 ms expiry, and the 72-hour pause edge.
- [ ] Step 2: Write `vectors.rs`. Replay each mapping row and each scenario on a fresh harness. `regenerate_fixtures` writes the fixtures when `PAYOUT_WRITE_FIXTURES=1`. `fixtures_are_current` compares fresh bytes with the committed files. The fixtures cover every State field, one block per status, both ruling outcomes, an appeal, ledger entries, a paused state, active and revoked judges, replay ids, and one example per Event variant and parameter type.
- [ ] Step 3: Run `PAYOUT_WRITE_FIXTURES=1 cargo test --test vectors regenerate_fixtures && cargo test`. Expected: every test passes.
- [ ] Step 4: Gate 1. Record `sha256sum contract/concordium-out/module.wasm.v3` and the test count in `docs/e2e-results.md`.

### Task 12: Final module size and deploy estimate

**Files:** Modify `docs/module-size-v3.md`.

**Steps:**
- [ ] Step 1: Build the final module and record its size and SHA-256.
- [ ] Step 2: Check `cargo concordium build --help` for an option that leaves out the embedded schema. If one exists, build that variant too and record both sizes. If none exists, record that.
- [ ] Step 3: Estimate the deploy cost from the v2 measurement (705.32 CCD for 82,670 bytes), and state the assumption.
- [ ] Step 4: Send the owner the final sizes and the estimate. Deploy waits for the budget approval.

### Task 13: App chain layer for v3

**Files:** Modify `app/src/config.ts`, `app/src/chain.ts`, `app/src/encoding.ts`, `app/src/attestation.ts`, `app/src/db.ts`, `app/test/chain.test.ts`, `app/test/encoding.test.ts`, `app/test/attestation.test.ts`, `app/test/parity.test.ts`.

**Interfaces:**
- `config.ts`: `POLICY_VERSION = 3`; `ROLES = ['owner', 'payee', 'judgeA', 'judgeB', 'release'] as const`; `MODULE_FILE` default `../../contract/concordium-out/module.wasm.v3`; `DEPLOY_FILE` default `../../deploy/testnet-v3.json`; `DB_FILE` default `../data/payout-blocks-v3.sqlite`; `JUDGE_PROMPT_VERSION = 'judge-v3.0'`; `JUDGE_MAX_ATTEMPTS = 3`; `JUDGE_DECISION_MINUTES = 30`; `JUDGE_TIMEOUT_MS = 60_000`; `DEFAULT_WINDOW_SECONDS = 172_800`; `DEFAULT_DECISION_SECONDS = 259_200`; `TIMING_MIN_SECONDS = 60`; `TIMING_MAX_SECONDS = 604_800`.
- `chain.ts`: `STATUSES` (Task 1 tags 0 to 6); `DECISION_OUTCOMES`; `DENY_REASONS` (tags 0 to 19); `CONTRACT_ERRORS` (tags 0 to 13); `decodeState` for the v3 fields; `decodeEvent` for tags 0 to 15. Calls: `createBlock({ payee, amountCcd, due, briefHash, windowSeconds, decisionSeconds })`, `withdraw`, `cancelBlock`, `setPaused`, `registerAdjudicator`, `revokeAdjudicator`, `acceptBlock(id, attestation)`, `submitDelivery`, `approveRelease`, `release(id)`, `settle(id)`, `appeal(id)`, `submitDecision(fields)`. `outcomeOf(txHash)` as in v2. Reads: `readState`, `readBlock`, `readEvents`. Removed: `setEnvelope`, `setWindow`, `setAutoRelease`, `setHold`, `setVerifierKey`.
- `encoding.ts`: one encoder per parameter type from Task 1, matching `params-v3.json` byte for byte.
- `attestation.ts`: `attestationMessage({ contractIndex, contractSubindex, blockId, payee, badgeId, expiry })`, `signAttestation(message, seedHex)` (node:crypto Ed25519), and `verifierPublicKey(seedHex)`.

**Steps:**
- [ ] Step 1: Write failing tests: `decodeState` reads `state-v3.hex` and equals `state-v3.json`; `decodeEvent` reads each entry in `events-v3.json`; each encoder reproduces `params-v3.json`; `CONTRACT_ERRORS[13]` is BadTerms; `DENY_REASONS[19]` is DuePassed; `attestationMessage` equals the vector; `signAttestation` reproduces the vector signature.
- [ ] Step 2: Run `cd app && node --import tsx --test test/*.test.ts`. Expected: the new tests fail.
- [ ] Step 3: Implement.
- [ ] Step 4: Run the tests and `npx tsc -p tsconfig.json --noEmit`. Expected: pass, and exit 0.

### Task 14: Deploy v3 and smoke run (Gate 2, after budget approval)

**Files:** Modify `scripts/deploy.ts`, `docs/go-live.md`, `docs/e2e-results.md`. Create `scripts/smoke-v3.ts`. Deploy writes `deploy/testnet-v3.json` with `{ network, chainId, moduleRef, moduleSha256, contractIndex, contractSubindex, contractAddress, admin, payee, judgeA, judgeB, policyVersion: 3, perBlockMaxMicroCcd, dailyCapMicroCcd, verifierKeyPublic, deployTx, initTx }`.

**Steps:**
- [ ] Step 1: Confirm the budget approval in writing before any transaction.
- [ ] Step 2: Create `judgeB` and `release` from the stored identity, each with the next unused credential number, and fund both from the owner. Record only their addresses.
- [ ] Step 3: Deploy and init with per-block maximum 10,000,000 µCCD, daily cap 20,000,000 µCCD, and the verifier public key derived from `VERIFIER_SEED_HEX`. `deploy --check` reads state and fails unless admin, policy version 3, pause, caps, and key all match.
- [ ] Step 4: Register `judgeA` and `judgeB`, and deposit 200 CCD.
- [ ] Step 5: Run the smoke run one step at a time. (a) Create a 5 CCD block with window 60 s and decision time 300 s. Accept, deliver, `judgeA` rules Accepted, wait out the window, release (Judgment). The ledger now holds 5 CCD. (b) Create a 10 CCD block, approve it, and release it (Approval, uncapped). (c) Create a 10 CCD block, accept, deliver, rule Accepted, wait out the window, and release (Judgment). The ledger now holds 15 CCD. (d) Create a fourth 10 CCD block, accept, deliver, rule Accepted, wait out the window, and release. Expected: Denied DailyCap, because 15 + 10 > 20. (e) Set the 72-hour pause, then check that a create is refused (Denied Paused). Block (d) stays unreleased until Task 19 Step 1.
- [ ] Step 6: Record every transaction hash and its expected event in `docs/e2e-results.md`. Gate 2: PASS or FAIL. Stop and report on FAIL.

### Task 15: Server routes and pages (owner, worker, decisions)

**Files:** Modify `app/src/server.ts`, `app/public/owner.html`, `app/public/payee.html`, `app/public/decisions.html`, `app/test/api.test.ts`. Reuse `app/src/uploads.ts` from v2 for the brief store and delivery upload (same limits and 30-day retention).

**Interfaces:**
- `GET /state`: paused (with until), per-block maximum, daily cap, free balance, judges (active or revoked), and blocks with status, window, decision time, decision deadline, ruling, and appeal.
- `POST /blocks` (owner): `{ payee, amountCcd, dueIso, briefText, windowSeconds, decisionSeconds }`. Outside the testnet range is 400. A Denied create is 409 with the reason. Success is 201 with `txHash`.
- Owner calls: `POST /withdraw`, `/paused` (`{ paused }`), `/judges` (`{ address }`), `/judges/:address/revoke`, `/blocks/:id/approve`, `/blocks/:id/cancel`, `/blocks/:id/appeal`. The server signs owner calls with the owner test key and says so on screen.
- Payee calls: `POST /blocks/:id/accept` (always signs an attestation with the verifier seed; 403 when the badge check fails), `/blocks/:id/delivery-file` (v2 upload rules; the file is stored before the chain call, and removed if the chain refuses the call), `/blocks/:id/appeal` (for a Rejected ruling).
- Anyone: `POST /blocks/:id/release` and `/blocks/:id/settle`.
- Denial-capable calls read `outcomeOf`. A Denied result is 409 `{ error, reason }`.
- Owner page: no hold, auto-release, window, envelope, or verifier controls. Shows the pause and its time left. Worker page: shows the terms before accept (window, decision time, and deadlines), and an appeal button after a Rejected ruling. Both pages show the disclosures listed in Global Constraints.

**Steps:**
- [ ] Step 1: Write failing API tests with fake dependencies. A window of 59 s returns 400. A Denied create returns 409 with the reason. An invalid badge on accept returns 403. An appeal by the wrong side is refused with the NotParty reason. The pause endpoint returns the until time.
- [ ] Step 2: Run. Expected: the new tests fail.
- [ ] Step 3: Implement the routes and pages.
- [ ] Step 4: Run the tests and typecheck. Start the server with fake dependencies, submit one owner form and one worker form in agent-browser, and save `docs/screenshots/v3-owner.png` and `docs/screenshots/v3-payee.png`.

### Task 16: Judge process with two accounts

**Files:** Modify `app/src/judge.ts`, `app/src/judge-main.ts`, `app/src/db.ts` (table `judgments`), `app/test/judge.test.ts`. Modify `app/src/model.ts` only for Gate 3.

**Interfaces:**
- Table `judgments`: primary key (block_id, role, delivery_hash, policy_version); state (`pending`, `recorded`, `undetermined`, `refused`); attempts; decision_id; adjudicator; evidence_hash; model_id; prompt_version; temperature; raw_output; updated_at.
- `judgeOnce(deps)`:
  - First rulings for Delivered blocks with no ruling and `now < decision_deadline - 60 s`, using `judgeA` or another active judge.
  - Appeal rulings for blocks with an open appeal, using an active judge other than the first ruling's adjudicator. The appeal judge gets the same brief and delivery, not the first ruling.
- Undetermined is retried up to `JUDGE_MAX_ATTEMPTS` times per block and role. Each retry uses a fresh decision id, because the contract uses up an id even when its ruling is Undetermined. A Denied submission is `refused` and is not retried. A delivery the judge cannot read (still not stored 2 minutes after its chain time, not UTF-8 plain text or Markdown, or empty) is Rejected with no model call. A file still missing inside that upload grace is waited for, and nothing is sent. A hash mismatch or a missing brief is Undetermined with no model call. A timeout or parse failure is Undetermined.
- Restart: a `pending` row looks for its DecisionRecorded event. If found, it becomes `recorded`. If not, resubmit with a new id and expiry now plus 30 minutes.
- `judge-main.ts` loops every 30 seconds and logs one line per decision. The server process never holds a judge key.
- If the x402 spike passes (Task 18), the judge flow pays the fee here: the owner pays for a first judgment and the appellant for an appeal, as x402 payments, or as plain transfers if cut line 1 applies.

**Steps:**
- [ ] Step 1: Write failing tests with a fake model and a fake chain. `parser_maps_bad_output_to_undetermined` (an extra key, `"Yes"`, prose before the JSON, an empty reply, and non-JSON each give Undetermined). `appeal_uses_other_judge` (first ruling by `judgeA`, appeal by `judgeB`). `appeal_prompt_excludes_first_ruling`. `undetermined_retried_three_times`. `non_text_upload_makes_no_model_call` (Rejected). `unstored_delivery_is_rejected_without_model_call`. `a_file_still_uploading_waits_out_the_grace` (no ruling and no model call inside the grace; the ruling once the file arrives). `empty_delivery_is_rejected_without_model_call`. `hash_mismatch_stays_undetermined`. `missing_brief_stays_undetermined`. `restart_with_recorded_event_makes_no_resubmission`. `evidence_hash_ignores_key_order`. `no_ruling_after_decision_deadline_minus_60s`.
- [ ] Step 2: Run. Expected: the new tests fail.
- [ ] Step 3: Implement.
- [ ] Step 4: Run the tests and typecheck.
- [ ] Step 5: Gate 3. The owner approves a provider, its data terms, and the key (`app/keys/anthropic.key`, git-ignored, or the provider's equivalent). If approved, write `providerModel` with a pinned model ID, run one judgment on synthetic content, and record the output and evidence hash in `docs/e2e-results.md`. If not approved, no content goes to a provider, and live runs use the fake model with an on-screen label. The owner accepts this fallback by Thu 26 Nov.

### Task 17: Release and settle loop, receipts, and decisions log

**Files:** Modify `app/src/agent.ts`, `app/src/receipts.ts`, `app/src/main.ts`, `app/test/agent.test.ts`, `app/test/receipts.test.ts`.

**Interfaces:**
- `eligibility(block, state, now)` returns one of `release`, `settle`, `cancel`, or nothing, using the rules from Tasks 2 and 6 to 9:
  - Approved: release.
  - Delivered with an accepted appeal, or with an Accepted first ruling and no appeal after the window ends: release.
  - Delivered with a rejected appeal, or with a Rejected first ruling and no appeal after the window ends: settle (refund).
  - Delivered with no ruling and the decision deadline passed: settle (split).
  - Appeal with no outcome and the appeal deadline passed: settle (split).
  - Created, or Accepted with no delivery, past due: cancel (refund).
  - Nothing while paused.
- `runReleaseOnce()` calls the matching function and reads the outcome from events. A Denied result sets a 15-minute backoff for that block. The calls are signed by the `release` account. They go out as sponsored transactions when that path works (the design makes it optional), and as direct calls otherwise.
- Receipts columns: block id, payee, amount, status, path, decision id, appeal decision id, delivery hash, brief hash, transaction hash. `decisionRows()` lists First and Appeal rulings, Denied events, appeals, splits, and refunds.

**Steps:**
- [ ] Step 1: Write failing tests: `eligibility_matches_contract_rules` (a table of states); `backoff_prevents_repeat_calls`; `released_outcome_from_events`; `split_eligible_only_after_deadline`; `cancel_eligible_after_due`; `receipts_columns_v3`; `decisions_list_includes_appeals_and_splits`.
- [ ] Step 2: Run. Expected: the new tests fail.
- [ ] Step 3: Implement.
- [ ] Step 4: Run the tests and typecheck.
- [ ] Step 5: Cut line 2. If the sponsored path fails by Wed 2 Dec, the loop sends direct calls from the `release` account, and the report says so.

### Task 18: x402 judge fee spike (only after the owner's go-ahead; cut line 1)

**Files:** Create `docs/x402-spike.md`. Spike code goes in `app/spike-x402/`, labelled throwaway.

**Steps:**
- [ ] Step 1: Confirm the owner's go-ahead in writing.
- [ ] Step 2: Pay one fee for one judgment over x402 to a judge account on testnet, in EURQ if the facilitator supports it, otherwise in CCD. Record the transaction hash and the receipt shape.
- [ ] Step 3: Time-box the spike to one day. If it fails by Wed 2 Dec, the fee becomes a plain transfer, shown as such in the demo (cut line 1).
- [ ] Step 4: Record the result. Keep the spike code labelled throwaway unless the owner asks to keep it. Keeping it is a new request.

### Task 19: Live testnet runs, browser run, and report

**Files:** Modify `scripts/e2e-testnet.ts`, `docs/e2e-results.md`, `docs/live-browser-run.md`, `docs/e2e-receipts.csv`. Create `docs/screenshots/v3-*.png`.

**Steps:**
- [ ] Step 1: Run the pre-run badge check on the payee account and record the output. Stop if it is invalid. Then, once the Task 14 pause expires on Mon 30 Nov, release smoke block (d) (10 CCD, Judgment path) and record it as the live retry check.
- [ ] Step 2: Judgment path (60-second window, 10 CCD). Create, accept, deliver, `judgeA` rules Accepted, wait out the window, release (Judgment).
- [ ] Step 3: Appeal path (120-second window, 300-second decision time, 10 CCD). `judgeA` rules Rejected, the payee appeals, `judgeB` rules Accepted, and release follows (Appeal). Record the appeal deadline.
- [ ] Step 4: Cap refusal. After the Step 2 and Step 3 payouts fill the 20 CCD cap, a 1 CCD block judged Accepted is Denied DailyCap. Record it. The retry after 24 hours is covered by the Rust test, and it is a live check only if the schedule allows.
- [ ] Step 5: Refund path (60-second window). Rejected ruling, no appeal, settle refunds the owner.
- [ ] Step 6: Split path (60-second decision time, judge process stopped). No ruling, and settle splits after the deadline. The worker gets `floor(amount / 2)`.
- [ ] Step 7: Approval path. The owner approves before a ruling, and the `release` account, a non-party, releases.
- [ ] Step 8: Negative runs, each recording its Denied reason: PAUSED (during the Task 14 pause: a create is refused, and release of block (d) is refused until expiry); REPLAY (reused id); STALE_BINDING (wrong delivery hash); PAST_DEADLINE (ruling after the decision deadline); APPEAL_OPEN (release during an open appeal); SAME_JUDGE (appeal ruling by the first judge); NO_SECOND_JUDGE (`judgeB` revoked before an appeal; re-register it afterwards); ALREADY_APPROVED (ruling after owner approval). Pause expiry runs live through Step 1.
- [ ] Step 9: Browser run of the owner, worker, and decision pages on testnet. Save screenshots and record the run in `docs/live-browser-run.md`.
- [ ] Step 10: Secrets check. Confirm no seed, keystore value, or identity object appears outside git-ignored paths. Record the result.
- [ ] Step 11: Totals. Record CCD spent (balances before and after), the call count, and every PASS or FAIL in `docs/e2e-results.md`.
- [ ] Step 12: Gate 4 (Fri 4 Dec). Keep appeals on, or turn them off in the app per cut line 3. Record the choice.

### Task 20: Demo, docs, and submission (Sat 5 to Tue 8 Dec)

**Files:** Modify `README.md`, `docs/demo-script.md`, `docs/demo-recording.md`, `docs/go-live.md`, and the whitepaper files under `outputs/`. Create the demo video.

**Steps:**
- [ ] Step 1: Update the README and the whitepaper to v3. Fix the README discrepancies from the v2 review: upload types (the code accepts any type up to 5 MB, and v3 judges text only); badge claims (the check binds the payee at accept, not the owner); the stale go-live section; and "PLT payouts not built".
- [ ] Step 2: Demo video of three minutes or less. Show the judgment path, one appeal, one cap refusal, and one split. Disclose the short windows, the testnet identity, the server-held verifier key, the owner test key, that judgment is advisory until a live model run passes, that the owner can register judges and force a split, and that a losing party's appeal can end in a split.
- [ ] Step 3: Add the CCDExplorer link for the contract and the path-to-production section. Make the repository public only after the owner's go-ahead and git identity.
- [ ] Step 4: Submit by Tue 8 Dec. The owner pastes the text, as before.
