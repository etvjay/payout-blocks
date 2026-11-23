# Payout blocks v2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship payout blocks v2 on Concordium testnet: owner withdraw, due dates, a release envelope, recorded denials, holds, and a dispute-window release driven by an AI judgment. Include the judge worker, local delivery upload, and receipts. Live and recorded before 9 Dec 2026.

**Architecture:** A new contract instance (v2 module; v1 stays deployed and untouched) enforces each rule and records every refusal as a `Denied` event. A judgment only records a verdict. An accepted verdict opens a window, and the block releases when the window ends unless the owner holds it. A TypeScript app runs the owner and payee pages and a release loop that reads outcomes from chain events. A separate judge worker calls a model and submits decisions from an adjudicator account.

**Tech Stack:** Rust with concordium-std 11.0.0, concordium-smart-contract-testing 5.0.0, cargo-concordium 5.0.0. TypeScript on Node 24.21 with @concordium/web-sdk 12.0.3, Express 5.3.0, node:sqlite, and node:crypto (Ed25519, no new dependency). Model provider: pending owner approval (Gate 3).

**Spec:** `docs/superpowers/specs/2026-11-22-payout-blocks-v2-design.md` (approved 22 Nov 2026). The v1 spec and plan are the record of the first run.

## Global Constraints

- Testnet only. Chain id `ccd:4221332d34e1694168c2a0c0b3fd0f27`. Testnet CCD only. No mainnet keys, PLT, or fiat.
- Deadline: submit by 9 Dec 2026 (target Tue 8 Dec). Demo video three minutes or less. Public repository only after the owner's go-ahead and git identity, by Mon 7 Dec.
- Judgment window: default 172,800,000 ms (48 hours). Owner range 60,000 to 604,800,000 ms. A change applies only to later Accepted decisions.
- Decision expiry: after now and at most 3,600,000 ms ahead. Badge attestation expiry: after now and at most 900,000 ms ahead.
- Daily cap: rolling 86,400,000 ms (24 hours).
- Delivery files: text/plain and text/markdown are judged. Any other type is stored and gets Undetermined. Cap 5 MiB (5,242,880 bytes).
- Brief text: at most 20,000 characters (plan call). Its SHA-256 is fixed at block creation.
- Retention: brief text and delivery files are deleted 30 days after Released or Cancelled. On-chain data stays.
- The demo says the testnet identity has no real identity checks, and that the app server holds the verifier key on testnet.
- No client material goes to a model provider until the owner approves the provider and its data terms (Gate 3).
- Entrypoints: v1 names stay (`deposit`, `create_block`, `accept_block`, `submit_delivery`, `approve_release`, `release`, `cancel_block`, `set_paused`). v2 adds `withdraw`, `set_envelope`, `set_window`, `set_auto_release`, `register_adjudicator`, `revoke_adjudicator`, `set_verifier_key`, `set_hold`, `submit_decision`, and `view` (read-only, for tests).
- Statuses unchanged, tags 0 to 5: Created, Accepted, Delivered, Approved, Released, Cancelled.
- Serialization is Concordium Serial: little-endian integers, one byte for `bool` and `Option`, u32 length for collections. Field and variant order is the order listed in Task 1. The app decodes that order and nothing else.
- A policy refusal completes the call and emits `Denied`. A revert is only for the causes in Task 1. A revert rolls back its events, so never revert a refusal that must be recorded.
- A release pays only the block's amount, to the block's payee. A judgment never names an amount, payee, or destination.
- v2 files: module `contract/concordium-out/module.wasm.v2`, deploy record `deploy/testnet-v2.json`, database `app/data/payout-blocks-v2.sqlite`. v2 code never reads v1 files. Leave `contract/concordium-out/module.wasm.v1` (SHA-256 236bca84a547bd120977e14d45f0a76b5fd0b65be05a75fb8a2fcfc03d41d8dc) and `deploy/testnet.json` unchanged.
- Keys live only in git-ignored keystores and `.env`. Never print seeds or identity objects.
- Commands: contract `cd contract && cargo concordium build --out concordium-out/module.wasm.v2 && cargo test`. App `cd app && node --import tsx --test test/*.test.ts && npx tsc -p tsconfig.json --noEmit`.
- Cost: a testnet contract call costs about 4.7 to 7.6 CCD, and a denied call costs the same as a success. Budget about 40 calls, around 300 CCD with deploy. Keep at least 2,000 CCD spare (about 19,482 CCD on 21 Nov).
- Disk: root has about 10 GB free. Delete nothing without the owner's OK.
- Git: no commit until the owner sets git identity. Until then, changes stay uncommitted and the report says so.

## Review Focus

1. Judge output that is malformed, unknown, or times out is recorded as Undetermined, never Accepted. Test: `parser_maps_bad_output_to_undetermined` (Task 13).
2. A decision id, once used, never works again, even after a denial, and moves no money. Test: `replayed_decision_id_denied` (Task 4).
3. An automatic release one millisecond before window end is refused; at window end it succeeds. Test: `auto_release_at_window_edge` (Task 5).
4. An upload over 5 MiB, or whose SHA-256 differs from the submitted hash, is refused, and nothing is stored or submitted. Test: `upload_rejects_wrong_hash_and_oversize` (Task 11).
5. The daily cap holds across the rolling 24-hour boundary. Test: `daily_cap_rolls_at_24h` (Task 3).

## Plan-Level Calls

The design did not settle these. Build them as written here.

- Revert `RoleConflict` (tag 12) when the admin or the agent is registered as an adjudicator. The design's revert list gains this one entry.
- Event `WindowSet { window_ms }`, so window changes are on chain.
- `Released` carries `path` (Approval or Judgment) and `decision_id` (Option).
- `Denied` carries `block: Option<u64>`, because a refused create has no id. `create_block` returns nothing; the id comes from `BlockCreated`.
- Admin `release` on a Delivered block is `WrongStatus`. Automatic release is for agent and adjudicator callers only, and it is capped. The owner approves first.
- Badge attestation is required once a verifier key is set. With no key, accept ignores attestation, and the report says NOT_IMPLEMENTED.
- Tests read state through `view`, because the testing crate's `contract_state_lookup` key encoding is not verified.
- The release loop waits 15 minutes after any Denied result for a block.
- The judge retries an Undetermined delivery at most 3 times, then leaves it for the owner.

## Gates and Schedule

Dates follow the design's schedule.

- Gate 1 (Wed 25 Nov, after Task 7): all Rust tests and vectors pass; module hash recorded. If it fails, apply cut lines.
- Gate 2 (Thu 26 Nov, after Task 9): v2 deployed; `deploy.ts --check` passes; smoke run shows Released and Denied on testnet.
- Gate 3 (owner approval by Thu 26 Nov): model provider and data terms approved. Without approval, judgments stay advisory (cut line 3).
- Gate 4 (Fri 4 Dec): judge worker stable; otherwise cut line 3 applies.

Schedule: Tasks 1 to 7 Mon 23 to Wed 25 Nov. Task 8 Wed to Thu. Task 9 Thu 26. Tasks 10 to 12 Fri 27 to Sun 29. Task 13 Sat 28 Nov to Tue 1 Dec. Task 14 Wed 2 to Thu 3 Dec. Demo and docs Sat 5 to Mon 7 Dec. Submit Tue 8 Dec.

Cut lines, in order: 1) badge attestation (no key set, NOT_IMPLEMENTED); 2) decision log page (receipts only); 3) judge unstable or no provider approval (advisory, auto release off).

---

### Task 1: Contract state, events, and admin funds

**Files:**
- Copy first: `contract/src/lib.rs` to `contract/v1/lib.rs`, and `contract/tests/payout_blocks.rs` to `contract/v1/payout_blocks_tests.rs` (reference only).
- Rewrite: `contract/src/lib.rs`, `contract/tests/payout_blocks.rs` (keep the v1 helpers `Harness`, `call`, `balance`, `outcome`, `events`; add `assert_denied`, `assert_released`, `assert_reverted`, `tick_to`).

**Interfaces:**
- Produces, in serial order:
  - `InitParams { admin, agent, policy_version: u32 }`
  - `State { admin, agent, policy_version: u32, paused: bool, auto_release: bool, window_ms: u64, envelope: Option<Envelope>, verifier_key: Option<[u8; 32]>, adjudicators: BTreeMap<AccountAddress, bool>, next_id: u64, reserved: Amount, ledger: Vec<(Timestamp, Amount)>, replay_ids: BTreeSet<[u8; 32]>, blocks: BTreeMap<u64, Block> }`
  - `Envelope { per_block: Amount, daily: Amount }`
  - `Block { payee, amount, due: Timestamp, status: Status, delivery_hash: Option<[u8; 32]>, brief_hash: [u8; 32], held: bool, judgment: Option<Judgment> }`
  - `Judgment`: `Accepted { decision_id, adjudicator, window_end: Timestamp }` (tag 0), `Rejected { decision_id, adjudicator }` (tag 1)
  - `Status`: Created 0, Accepted 1, Delivered 2, Approved 3, Released 4, Cancelled 5
  - `Event` tags: 0 `Deposited { amount }`; 1 `BlockCreated { id, payee, amount, due }`; 2 `BlockAccepted { id }`; 3 `DeliverySubmitted { id, hash }`; 4 `ReleaseApproved { id }`; 5 `Released { id, payee, amount, delivery_hash, path: ReleasePath, decision_id: Option<[u8; 32]> }`; 6 `BlockCancelled { id }`; 7 `PausedChanged { paused }`; 8 `Withdrawn { amount }`; 9 `Denied { block: Option<u64>, reason: DenyReason }`; 10 `DecisionRecorded { block, decision_id, outcome: Outcome, evidence_hash }`; 11 `WindowOpened { block, window_end }`; 12 `Held { block, held }`; 13 `AdjudicatorRegistered { adjudicator }`; 14 `AdjudicatorRevoked { adjudicator }`; 15 `EnvelopeSet { per_block, daily }`; 16 `AutoReleaseSet { on }`; 17 `VerifierKeySet { key: Option<[u8; 32]> }`; 18 `WindowSet { window_ms }`
  - `Error` tags: 0 ParseParams, 1 NotAdmin, 2 NotPayee, 3 NotAgentOrAdmin, 4 NotAdjudicator, 5 UnknownBlock, 6 WrongStatus, 7 InsufficientFreeBalance, 8 AttestationInvalid, 9 TransferFailed, 10 LogFull, 11 Accounting, 12 RoleConflict
  - `DenyReason` tags: 0 ENVELOPE_NOT_SET, 1 PER_BLOCK_MAX, 2 DAILY_CAP, 3 PAUSED, 4 HELD, 5 WINDOW_OPEN, 6 NO_ACCEPTED_DECISION, 7 AUTO_RELEASE_OFF, 8 DUE_PASSED, 9 NOT_DELIVERED, 10 REPLAY, 11 EXPIRED, 12 STALE_BINDING, 13 POLICY_VERSION, 14 ALREADY_DECIDED, 15 ADJUDICATOR_REVOKED
  - `ReleasePath { Approval 0, Judgment 1 }`, `Verdict { Delivered 0, NotDelivered 1, Unclear 2 }`, `Confidence { High 0, Low 1 }`, `Outcome { Accepted 0, Rejected 1, Undetermined 2 }`
  - Define every enum and variant now, even where a later task first uses it.
- Init sets: admin, agent, policy_version; paused false; auto_release false; window_ms 172_800_000; envelope, verifier_key None; adjudicators empty; next_id 0; reserved 0; ledger, replay_ids empty.
- Entrypoints: `init_payout_blocks(InitParams)`; `deposit()` (payable); `create_block(CreateBlockParams { payee, amount, due, brief_hash })` (admin); `withdraw(Amount)` (admin); `cancel_block(u64)` (admin); `set_paused(bool)` (admin); `view() -> State`.
- `create_block` order: admin (NotAdmin); paused emits `Denied { block: None, PAUSED }` and returns; zero amount or due not after now is ParseParams; amount above free balance is InsufficientFreeBalance. On success: reserved += amount, id from next_id, emit BlockCreated.
- `withdraw`: admin; zero is ParseParams; above free balance is InsufficientFreeBalance; transfer to admin (failure is TransferFailed); emit Withdrawn. Works while paused.
- `cancel_block`: admin; unknown is UnknownBlock; status must be Created, Accepted, or Delivered (else WrongStatus). Then reserved -= amount, status Cancelled, emit BlockCancelled.
- Free balance = `self_balance - reserved`, saturating.

- [ ] **Step 1: Preserve v1.** Copy the two files. Run `sha256sum contract/concordium-out/module.wasm.v1`. Expected: `236bca84a547bd120977e14d45f0a76b5fd0b65be05a75fb8a2fcfc03d41d8dc`.
- [ ] **Step 2: Write failing tests:** `create_block_requires_admin` (NotAdmin); `create_block_refuses_amount_above_free_balance` (InsufficientFreeBalance, no block); `create_block_refused_while_paused` (call succeeds, `Denied { block: None, PAUSED }`, reserved unchanged); `create_block_rejects_zero_amount_and_past_due` (ParseParams); `withdraw_only_free_balance` (free + 1 reverted; exactly free succeeds, emits Withdrawn); `withdraw_allowed_while_paused`; `withdraw_only_by_admin` (NotAdmin); `cancel_releases_reserve`; `cancel_only_by_admin` (NotAdmin); `view_returns_init_defaults` (window_ms 172_800_000, auto_release false, envelope None).
- [ ] **Step 3: Build and run** `cargo concordium build --out concordium-out/module.wasm.v2 && cargo test`. Expected: the ten new tests fail (compile error or assertion).
- [ ] **Step 4: Implement** the state, enums, and entrypoints in `contract/src/lib.rs`.
- [ ] **Step 5: Run the same command.** Expected: the ten Task 1 tests pass.
- [ ] **Step 6: Commit** once git identity is set: `feat: payout blocks v2 state and admin funds`.

### Task 2: Payee steps, due dates, and approval

**Files:** Modify `contract/src/lib.rs`, `contract/tests/payout_blocks.rs`.

**Interfaces:**
- Consumes: Task 1 types.
- Produces: `AcceptParams { id: u64, attestation: Option<Attestation> }` with `Attestation { badge_id: String, expiry: Timestamp, signature: SignatureEd25519 }` (Task 7 checks it); `SubmitDeliveryParams { id: u64, hash: [u8; 32] }`; `accept_block(AcceptParams)`; `submit_delivery(SubmitDeliveryParams)`; `approve_release(u64)` (admin).
- Accept: payee only (NotPayee); unknown is UnknownBlock; status Created (WrongStatus); at or after due emits `Denied { block, DUE_PASSED }` and stops; else status Accepted, emit BlockAccepted.
- Delivery: payee; unknown; status Accepted; at or after due emits `Denied DUE_PASSED` and status stays Accepted; else set delivery_hash, status Delivered, emit DeliverySubmitted.
- Approve: admin; unknown; status Delivered (WrongStatus); status Approved; emit ReleaseApproved.

- [ ] **Step 1: Write failing tests:** `accept_only_by_payee` (NotPayee); `accept_refused_at_due` (tick to due; DUE_PASSED; status Created); `delivery_only_after_accept` (WrongStatus); `delivery_refused_at_due` (DUE_PASSED; status Accepted; cancel still works); `delivery_resubmission_after_approval_refused` (WrongStatus; hash unchanged); `approve_only_after_delivery` (WrongStatus on Accepted); `approve_only_by_admin` (NotAdmin); `cancel_refused_after_approval` (WrongStatus); `accepted_block_can_be_cancelled_after_due`.
- [ ] **Step 2: Run.** Expected: nine new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: 19 tests pass (Tasks 1 and 2).
- [ ] **Step 5: Commit** once identity is set.

### Task 3: Release envelope and capped releases

**Files:** Modify `contract/src/lib.rs`, `contract/tests/payout_blocks.rs`.

**Interfaces:**
- Produces: `EnvelopeParams { per_block: Amount, daily: Amount }`; `set_envelope(EnvelopeParams)` (admin; zero allowed, turns off; emits EnvelopeSet); `release(u64)` (extended in Task 5).
- Release rules in this task (Approved blocks only):
  1. Caller admin or agent, else NotAgentOrAdmin (revert).
  2. Drop ledger entries with `now - t >= 86_400_000`.
  3. Paused emits `Denied PAUSED`.
  4. Unknown is UnknownBlock.
  5. Status not Approved is WrongStatus.
  6. Admin is uncapped. Agent: envelope None, or per_block zero, or daily zero, gives `Denied ENVELOPE_NOT_SET`. Amount above per_block gives `PER_BLOCK_MAX`. Ledger sum plus amount above daily gives `DAILY_CAP`.
  7. Pay: reserved -= amount; transfer to payee (failure TransferFailed); status Released; if agent, push `(now, amount)` to ledger; emit `Released { path: Approval, decision_id: None }`.
- A denial leaves the block Approved and moves no money.

- [ ] **Step 1: Write failing tests:** `release_refused_before_approval` (Accepted; WrongStatus); `release_pays_once`; `release_only_by_agent_or_admin` (NotAgentOrAdmin); `release_frees_its_reserve`; `release_paused_denied` (block still Approved; works after unpause); `envelope_not_set_denies_agent`; `envelope_zero_turns_off`; `set_envelope_only_by_admin`; `owner_release_uncapped`; `per_block_max` (envelope 10 CCD, block 11 CCD); `daily_cap_rolls_at_24h`; `denied_release_stays_approved`.

  ```rust
  #[test]
  fn daily_cap_rolls_at_24h() {
      // envelope: per_block 10 CCD, daily 15 CCD; approved blocks A and B, 10 CCD each
      let t0 = h.now();
      assert_released(&h.release(AGENT, A), ReleasePath::Approval); // ledger: (t0, 10 CCD)
      h.tick_to(t0 + 3_600_000);
      assert_denied(&h.release(AGENT, B), DenyReason::DailyCap);   // 10 + 10 > 15
      h.tick_to(t0 + DAY_MS - 1);
      assert_denied(&h.release(AGENT, B), DenyReason::DailyCap);
      h.tick_to(t0 + DAY_MS);
      assert_released(&h.release(AGENT, B), ReleasePath::Approval); // A ages out at exactly 24 h
  }
  ```

- [ ] **Step 2: Run.** Expected: twelve new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: all tests so far pass.
- [ ] **Step 5: Commit** once identity is set.

### Task 4: Adjudicators, decisions, and windows

**Files:** Modify `contract/src/lib.rs`, `contract/tests/payout_blocks.rs`.

**Interfaces:**
- Produces: `register_adjudicator(AccountAddress)` (admin; admin or agent address gives RoleConflict; emits AdjudicatorRegistered); `revoke_adjudicator(AccountAddress)` (admin; idempotent; emits AdjudicatorRevoked); `set_window(u64)` (admin; outside 60_000 to 604_800_000 is ParseParams; emits WindowSet); `SubmitDecisionParams { block: u64, decision_id: [u8; 32], delivery_hash: [u8; 32], brief_hash: [u8; 32], policy_version: u32, satisfied: bool, verdict: Verdict, confidence: Confidence, evidence_hash: [u8; 32], expiry: Timestamp }`; `submit_decision(SubmitDecisionParams)`.
- `submit_decision` order:
  1. Sender is an active adjudicator, else NotAdjudicator (revert).
  2. Unknown block is UnknownBlock (revert).
  3. If decision_id is in replay_ids, emit `Denied { block, REPLAY }`. Otherwise insert decision_id into replay_ids now. Every later step runs after this insert, so a refused id is still used up.
  4. Need `now < expiry <= now + 3_600_000`, else EXPIRED.
  5. Status Delivered, else NOT_DELIVERED.
  6. delivery_hash and brief_hash match the block, else STALE_BINDING.
  7. policy_version matches state, else POLICY_VERSION.
  8. Block judgment is None, else ALREADY_DECIDED.
  9. Map (satisfied, verdict, confidence): (true, Delivered, High) gives Accepted; (false, NotDelivered, High) gives Rejected; all others Undetermined. Accepted sets judgment to `Accepted { decision_id, adjudicator, window_end: now + window_ms }` and emits WindowOpened. Rejected sets `Rejected { decision_id, adjudicator }`. Undetermined changes nothing else. Every outcome emits DecisionRecorded.
  - Nothing else changes: no amount, payee, envelope, pause, or admin.

- [ ] **Step 1: Write failing tests:** `adjudicator_only` (admin, agent, payee, stranger: NotAdjudicator); `revoked_adjudicator_cannot_submit`; `register_rejects_admin_and_agent` (RoleConflict); `set_window_limits` (59_999 and 604_800_001 ParseParams; 60_000 and 604_800_000 succeed); `accepted_opens_window` (window_end = now + window_ms); `undetermined_records_and_uses_id` (later same id is REPLAY); `rejected_moves_no_money`; `replayed_decision_id_denied`; `stale_delivery_hash_denied`; `stale_brief_hash_denied`; `expiry_bounds` (expiry = now and now + 3_600_001 EXPIRED; now + 3_600_000 succeeds); `not_delivered_denied`; `policy_version_mismatch_denied`; `already_decided_denied` (after Accepted and after Rejected); `window_change_applies_only_to_later_decisions`.

  ```rust
  #[test]
  fn replayed_decision_id_denied() {
      // judge submits decision X for block 0 with verdict Unclear: Undetermined
      assert_recorded(&h.decide(JUDGE, 0, X, Verdict::Unclear, Confidence::Low), Outcome::Undetermined);
      // same id, same block: refused, no money moves
      assert_denied(&h.decide(JUDGE, 0, X, Verdict::Delivered, Confidence::High), DenyReason::Replay);
      // same id on block 1: still REPLAY, which comes before the status check
      assert_denied(&h.decide(JUDGE, 1, X, Verdict::Delivered, Confidence::High), DenyReason::Replay);
  }
  ```

- [ ] **Step 2: Run.** Expected: new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: all tests so far pass.
- [ ] **Step 5: Commit** once identity is set.

### Task 5: Hold, automatic release, and release callers

**Files:** Modify `contract/src/lib.rs`, `contract/tests/payout_blocks.rs`.

**Interfaces:**
- Produces: `SetHoldParams { id: u64, held: bool }`; `set_hold(SetHoldParams)` (admin; status Delivered else WrongStatus; emits Held); `set_auto_release(bool)` (admin; emits AutoReleaseSet); `approve_release` also sets `held = false`; `release(u64)` extended; test helper `ready_for_auto_release()` (envelope 10 CCD per block and 15 CCD daily; window 60_000; auto on; one adjudicator; one 5 CCD block created, accepted, delivered; an Accepted decision at t0).
- `release` order, replacing Task 3:
  1. Caller: admin is owner; agent is agent; active adjudicator is adjudicator; revoked adjudicator emits `Denied ADJUDICATOR_REVOKED`; anyone else is NotAgentOrAdmin (revert).
  2. Drop expired ledger entries.
  3. Paused emits `Denied PAUSED`.
  4. Unknown is UnknownBlock.
  5. Status Approved: approval path. Admin uncapped; agent and adjudicator capped (Task 3 caps).
  6. Status Delivered: automatic path. Admin is WrongStatus (revert). Agent or adjudicator only. Checks in order: HELD; AUTO_RELEASE_OFF; NO_ACCEPTED_DECISION; ADJUDICATOR_REVOKED (accepting adjudicator inactive); WINDOW_OPEN (now < window_end); caps (ENVELOPE_NOT_SET, PER_BLOCK_MAX, DAILY_CAP).
  7. Other status is WrongStatus.
  8. Pay as in Task 3. Path Judgment on the automatic path (decision_id Some), Approval otherwise.
- Nothing releases by itself. Unhold and window end only make a block eligible.

- [ ] **Step 1: Write failing tests:** `hold_only_on_delivered`; `held_block_refused` (HELD); `auto_off_by_default_refused`; `auto_release_needs_accepted_decision` (Rejected and no judgment, both NO_ACCEPTED_DECISION); `auto_release_at_window_edge`; `revoked_adjudicator_stops_open_window`; `auto_release_is_capped`; `auto_release_by_adjudicator_allowed`; `admin_cannot_auto_release`; `owner_approval_overrides_rejection`; `approve_clears_hold`; `pause_blocks_window_release`; `unhold_does_not_release_by_itself`; `unregistered_caller_refused`.

  ```rust
  #[test]
  fn auto_release_at_window_edge() {
      let mut h = ready_for_auto_release(); // Accepted at t0, window 60_000 ms
      let window_end = h.window_end(0);     // t0 + 60_000
      h.tick_to(window_end - 1);
      assert_denied(&h.release(AGENT, 0), DenyReason::WindowOpen);
      h.tick_to(window_end);
      assert_released(&h.release(AGENT, 0), ReleasePath::Judgment);
  }
  ```

- [ ] **Step 2: Run.** Expected: new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: all tests pass.
- [ ] **Step 5: Commit** once identity is set.

### Task 6: Vector file, parameter fixtures, and state fixture

**Files:** Create `contract/tests/vectors/v2-policy.json`, `contract/tests/vectors.rs`, `contract/tests/fixtures/state-v2.hex`, `contract/tests/fixtures/state-v2.json`, `contract/tests/fixtures/events-v2.json`, `contract/tests/fixtures/params-v2.json`.

**Interfaces:** Consumes Tasks 1 to 5. Produces the fixtures that Task 8 decodes. They are the cross-language proof of serial order.

- [ ] **Step 1: Read the reference vectors.** Copy only cases whose meaning matches a rule here, and keep each source case id: `/home/ubuntu/nomos/primitives/ppa/vectors/v0.1.json`, `/home/ubuntu/nomosnear/primitives/ppa/vectors/payout-policy-v2.json`, `/home/ubuntu/nomosnear/primitives/ppa-adjudication-producer/vectors/v0.4.0.json`.
- [ ] **Step 2: Write `v2-policy.json`:** the 12 (satisfied, verdict, confidence) combinations with expected outcome; one scenario per DenyReason with expected reason; boundary times (window 60_000 edge, cap 86_400_000 rollover, expiry 3_600_000, window bounds).
- [ ] **Step 3: Write `vectors.rs`.** Replay each mapping row on a fresh harness (Accepted and Rejected are terminal). Replay each scenario and assert its reason.
- [ ] **Step 4: Write fixtures.** `regenerate_fixtures` writes the files when `PAYOUT_WRITE_FIXTURES=1`. `fixtures_are_current` compares fresh serialization with the committed files.
  - `state-v2.hex` and `state-v2.json`: a scripted run that touches every field (one block per status, an Accepted and a Rejected judgment, ledger entries, an envelope, active and revoked adjudicators, replay ids, a verifier key, a window change).
  - `events-v2.json`: one example per Event variant.
  - `params-v2.json`: one example per parameter type so far.
- [ ] **Step 5: Run** `PAYOUT_WRITE_FIXTURES=1 cargo test --test vectors regenerate_fixtures && cargo test --test vectors`. Expected: every row passes and `fixtures_are_current` passes.
- [ ] **Step 6: Commit** once identity is set.

### Task 7: Badge attestation (should, cut line 1)

**Files:** Modify `contract/src/lib.rs`. Create `contract/tests/attestation.rs`, `contract/tests/vectors/make_attestation.py`, `contract/tests/vectors/v2-attestation.json`.

**Interfaces:**
- Consumes: `Attestation` (Task 2), `VerifierKeySet` (Task 1).
- Produces: `set_verifier_key(Option<[u8; 32]>)` (admin; emits VerifierKeySet).
- Signed message, exact bytes in order: the ASCII bytes of `payout-blocks/badge/v2`; contract index u64 LE; subindex u64 LE; block id u64 LE; payee 32 bytes; stored agent 32 bytes; badge_id length u32 LE; badge_id UTF-8; expiry u64 LE ms. The contract address comes from `host.self_address()`.
- Accept, after Task 2 checks: no key means attestation is ignored. With a key: attestation None is AttestationInvalid; badge_id over 64 bytes is AttestationInvalid; expiry must satisfy `now < expiry <= now + 900_000`; the signature must verify via `CryptoPrimitives {}.verify_ed25519_signature(PublicKeyEd25519(key), signature, &message)`, and false is AttestationInvalid.

- [ ] **Step 1: Generate the vector.** `make_attestation.py` uses PyNaCl with a fixed test seed (labelled test only, used on no network). It signs the message for a fixed contract address, block 0, payee `[3; 32]`, agent `[2; 32]`, badge id `JyP9VsLzkvyGx1Ti9UY4V`, and a fixed expiry. It writes `v2-attestation.json` with message, signature, and public key hex.
- [ ] **Step 2: Write failing tests:** `accept_with_valid_attestation` (message equals the vector); `accept_without_attestation_refused_when_key_set`; `attestation_for_other_payee_refused`; `attestation_for_other_block_refused`; `attestation_expiry_bounds` (now and now + 900_001 refused; now + 900_000 accepted); `badge_id_over_64_bytes_refused`; `key_unset_ignores_attestation`; `set_verifier_key_only_by_admin`.
- [ ] **Step 3: Run.** Expected: new tests fail. If the harness cannot run the ed25519 host call, record that in `docs/e2e-results.md` and move the signature check to the live test in Task 14.
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run `cargo test`.** Expected: all tests from Tasks 1 to 7 pass. This is Gate 1: record `sha256sum contract/concordium-out/module.wasm.v2`.
- [ ] **Step 6: Commit** once identity is set.

### Task 8: App chain layer for v2

**Files:** Modify `app/src/config.ts`, `app/src/chain.ts`, `app/src/encoding.ts`, `app/test/chain.test.ts`, `app/test/encoding.test.ts`. Create `app/src/attestation.ts`, `app/test/attestation.test.ts`, `app/test/parity.test.ts` (reads `../contract/tests/fixtures/`).

**Interfaces:**
- `config.ts`: `Role = 'owner' | 'agent' | 'payee' | 'adjudicator'`; `MODULE_FILE` from `PAYOUT_MODULE_FILE`, default `../../contract/concordium-out/module.wasm.v2`; `DEPLOY_FILE` from `PAYOUT_DEPLOY_FILE`, default `../../deploy/testnet-v2.json`; `DB_FILE` default `app/data/payout-blocks-v2.sqlite`; `POLICY_VERSION = 2`; `loadKeystore` requires all four roles.
- `chain.ts`: `CONTRACT_ERRORS` in Error tag order (index 7 InsufficientFreeBalance, 12 RoleConflict; Paused removed); `DENY_REASONS` in tag order; `decodeState(bytes)` in State order (bigint amounts, Date times, lowercase hex); `decodeEvent(bytes)` as a union on `name` for tags 0 to 18; `outcomeOf(txHash): Promise<{ ok: true, events } | { ok: false, reason }>` (required, because a denied transaction succeeds at transaction level). Exports: `createBlock({ payee, amountCcd, due, briefHash })`, `withdraw`, `setEnvelope({ perBlockCcd, dailyCcd })`, `setWindow(seconds)`, `setAutoRelease`, `registerAdjudicator`, `revokeAdjudicator`, `setVerifierKey(hexOrNull)`, `setHold(id, held)`, `acceptBlock(id, attestation?)`, `submitDelivery`, `approveRelease`, `release` (agent, sponsored by owner), `cancelBlock`, `setPaused`, `submitDecision` (adjudicator), `readState`, `readBlock`, `readEvents`.
- `encoding.ts`: `encodeInitParams({ admin, agent, policyVersion })` and one encoder per parameter type, matching the fixtures byte for byte.
- `attestation.ts`: `attestationMessage({ contractIndex, contractSubindex, blockId, payee, agent, badgeId, expiry })`; `signAttestation(message, seedHex)` via node:crypto Ed25519 (JWK, no new dependency); `verifierPublicKey(seedHex)`.

- [ ] **Step 1: Write failing tests:** `decodeState` reads `state-v2.hex` and equals `state-v2.json`; `decodeEvent` reads each entry in `events-v2.json`; each encoder reproduces `params-v2.json`; `CONTRACT_ERRORS[7]` and `[12]`; `attestationMessage` equals the vector; `signAttestation` reproduces the vector signature exactly (Ed25519 is deterministic).
- [ ] **Step 2: Run** `cd app && node --import tsx --test test/*.test.ts`. Expected: new tests fail.
- [ ] **Step 3: Implement.** Keep v1 names where the meaning is unchanged.
- [ ] **Step 4: Run tests and typecheck.** Expected: pass, and `npx tsc -p tsconfig.json --noEmit` exits 0.
- [ ] **Step 5: Read-only live check.** With `LIVE_CHECKS=1`, read one v1 transaction from `docs/e2e-results.md` to confirm the web-sdk event shape `outcomeOf` reads. Record it in `docs/live-chain-check.md`.
- [ ] **Step 6: Commit** once identity is set.

### Task 9: Deploy v2 and bootstrap testnet (Gate 2)

**Files:** Modify `scripts/deploy.ts`, `docs/go-live.md`, `docs/e2e-results.md`, `app/keys/testnet.keystore.json` (adds the adjudicator entry). Create `scripts/smoke-v2.ts`, `deploy/testnet-v2.json` (written by deploy).

**Interfaces:** Produces `deploy/testnet-v2.json` with `{ network, chainId, moduleRef, moduleSha256, contractIndex, contractSubindex, contractAddress, admin, agent, adjudicator, policyVersion: 2, deployTx, initTx }`.

- [ ] **Step 1: Build** `cd contract && cargo concordium build --out concordium-out/module.wasm.v2`. Record the SHA-256 in `docs/go-live.md`. Confirm the v1 hash is unchanged.
- [ ] **Step 2: Update `scripts/deploy.ts`.** Read `MODULE_FILE`; init with `policy_version = POLICY_VERSION`; write `DEPLOY_FILE`. `--check` reads state through `decodeState` and fails unless admin, agent, policyVersion 2, paused false, autoRelease false, windowMs 172_800_000, and envelope null all match.
- [ ] **Step 3: Create the adjudicator account.** Use credential number 3 from the stored spike identity object, following `spike/accounts.ts`. No new identity step. Fund 100 CCD from the owner in `scripts/smoke-v2.ts`. Record only the address and credential number. Credential deployment can be slow, so check the account before continuing.
- [ ] **Step 4: Deploy and check.** `npx tsx scripts/deploy.ts`, then `npx tsx scripts/deploy.ts --check`. Expected: every field OK.
- [ ] **Step 5: Smoke run, one step at a time** in `scripts/smoke-v2.ts`: deposit 200 CCD; envelope 10 CCD per block, 12 CCD daily; register the adjudicator; window 60 s; auto release on; create a 5 CCD block with brief hash; accept, deliver, approve; agent releases (Released, Approval). Then create and approve a 10 CCD block; agent releases (`Denied DAILY_CAP`, because 5 + 10 > 12). Record every transaction hash in `docs/e2e-results.md`.
- [ ] **Step 6: Gate 2.** Every step shows its expected event. Record PASS or FAIL. Stop and report on FAIL.
- [ ] **Step 7: Commit** once identity is set.

### Task 10: App server routes and owner page

**Files:** Modify `app/src/server.ts`, `app/test/api.test.ts`. Create `app/public/owner.html`.

**Interfaces:** Consumes Task 8 exports and `outcomeOf`. Produces:
- `GET /state` returns `{ paused, autoRelease, windowSeconds, envelope, adjudicators, verifierKeySet, freeBalanceCcd, blocks }`.
- `POST /blocks` (owner) `{ payee, amountCcd, dueIso, briefText }` returns 201 `{ txHash }`.
- `POST /withdraw`, `/envelope`, `/window` (`{ seconds }`, 400 outside 60 to 604_800), `/auto-release`, `/paused`, `/adjudicators`, `/adjudicators/:address/revoke`, `/blocks/:id/approve`, `/blocks/:id/hold` (`{ held }`), `/blocks/:id/cancel`.
- `POST /blocks/:id/accept` `{ agentId }` (payee): v1 badge check (403 when invalid); if a verifier key is set, sign an attestation and pass it to accept.
- Denial-capable calls read `outcomeOf`; Denied returns 409 `{ error, reason }`. Other v1 error mapping is kept (ChainRejected 409, other 503). The v1 delivery route is removed; Task 11 replaces it.

- [ ] **Step 1: Write failing tests** with fake deps (v1 `useChainDeps` and `useServerDeps` pattern): window 59 and 604_801 give 400; a Denied create gives 409 with reason; invalid badge on accept gives 403; key set passes an attestation; key unset passes none.
- [ ] **Step 2: Run.** Expected: new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Build `owner.html`:** forms for brief and creation, withdraw, envelope, window, auto switch, adjudicators, hold, approve, cancel, pause. Show each 409 reason beside its form.
- [ ] **Step 5: Run tests and typecheck.** Start the local server with fake deps, submit one form in agent-browser, and save `docs/screenshots/v2-owner.png`.
- [ ] **Step 6: Commit** once identity is set.

### Task 11: Delivery upload, brief store, and retention

**Files:** Create `app/src/uploads.ts`, `app/public/payee.html`, `app/test/uploads.test.ts`. Modify `app/src/server.ts`, `app/src/db.ts`.

**Interfaces:**
- `MAX_DELIVERY_BYTES = 5_242_880`.
- `checkDelivery({ bytes, claimedSha256 })` throws `TooLarge` or `HashMismatch`.
- `saveBrief(text): { sha256 }`: refuses over 20,000 characters; table `briefs(sha256 PK, text, created_at, closed_at)`. `briefText(sha256)`.
- `purgeExpired(now)`: clears text and deletes files for briefs closed more than 30 days; keeps the row and hash.
- `POST /blocks/:id/delivery-file`: raw body via `express.raw({ type: () => true, limit: MAX_DELIVERY_BYTES })`; header `X-Delivery-Sha256` required. Order: size (413); missing header (400); hash mismatch (400 HASH_MISMATCH); submit delivery to chain (refused gives 409); on success store `app/data/uploads/<sha256>.bin` and record `uploads(sha256 PK, content_type, size, created_at)`; return 201 `{ txHash }`. A file is stored only after the chain accepts.
- `db.ts`: `PRAGMA journal_mode = WAL` and `busy_timeout = 5000`, because the server and judge share the file.

- [ ] **Step 1: Write failing tests:** `upload_rejects_wrong_hash_and_oversize` (wrong hash 400 with no file; 5_242_881 bytes 413 with no file; exactly 5_242_880 bytes with matching hash accepted); `upload_refused_when_block_not_accepted` (409, nothing stored); `non_text_upload_stored`; `brief_hash_matches_text`; `brief_over_limit_refused`; `purge_after_30_days` (29 days kept, 31 days purged with row kept).
- [ ] **Step 2: Run.** Expected: new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Build `payee.html`:** accept with agent id; file input where the browser computes SHA-256 with `crypto.subtle.digest` and sends `X-Delivery-Sha256`; show 409 reasons.
- [ ] **Step 5: Run tests and typecheck.** Upload a small text file in agent-browser against the local server, save `docs/screenshots/v2-payee.png`.
- [ ] **Step 6: Commit** once identity is set.

### Task 12: Release loop, outcomes, receipts, and decision log (should, cut line 2)

**Files:** Modify `app/src/agent.ts`, `app/src/main.ts`, `app/src/receipts.ts`, `app/src/db.ts`, `app/src/server.ts`, `app/test/agent.test.ts`, `app/test/receipts.test.ts`. Create `app/public/decisions.html`.

**Interfaces:**
- `ReleaseOutcome = { id, outcome: 'released' | 'denied' | 'already released' | 'failed', reason?: DenyReason, txHash? }`.
- `eligibleBlocks(state, now)`: Approved; or Delivered with an Accepted judgment, now at or after window_end, not held, auto on. Always requires not paused.
- `runReleaseOnce()` skips blocks in backoff. Any Denied result sets a 15-minute in-memory backoff for that block.
- `releaseBlock(id)` calls `release` as agent, sponsored by owner, and reads the outcome from events. Revert re-reads status to detect 'already released', as v1 does.
- Receipts columns: `block_id, payee, amount_ccd, delivery_hash, brief_hash, approved_at, released_path, decision_id, evidence_hash, released_tx`. `closed_at` is set on Released and BlockCancelled.
- `GET /decisions` lists Denied and DecisionRecorded events.

- [ ] **Step 1: Write failing tests:** `release_loop_reads_denial_reason` (Denied gives denied with DAILY_CAP and sets backoff); `released_outcome_comes_from_events`; `backoff_prevents_repeat_denied_calls` (two passes within 15 minutes make one call); `eligibility_matches_contract_rules` (approved; accepted before and after window end; held; paused; auto off; rejected); `receipts_csv_v2_columns`; `decisions_endpoint_lists_denials`.
- [ ] **Step 2: Run.** Expected: new tests fail.
- [ ] **Step 3: Implement.** Build `decisions.html`.
- [ ] **Step 4: Run tests and typecheck.** Expected: pass.
- [ ] **Step 5: Commit** once identity is set.

### Task 13: Judge worker (separate process; Gate 3 for the real model)

**Files:** Create `app/src/judge.ts`, `app/src/model.ts`, `app/src/judge-main.ts`, `app/test/judge.test.ts`. Modify `app/src/config.ts`, `app/src/db.ts` (table `judgments`), `app/package.json` (script `"judge": "tsx src/judge-main.ts"`).

**Interfaces:**
- `config.ts`: `JUDGE_PROMPT_VERSION = 'judge-v2.1'`; `JUDGE_TEMPERATURE = 0`; `JUDGE_MAX_ATTEMPTS = 3`; `JUDGE_DECISION_MINUTES = 30`; `JUDGE_TIMEOUT_MS = 60_000`; `JUDGE_MODEL` from env (empty means advisory only).
- `model.ts`: `interface Model { id: string; complete(prompt: string, timeoutMs: number): Promise<string> }`; `fakeModel(answers)` for tests; `providerModel(config)` written only after Gate 3.
- `judge.ts`: `parseJudgment(raw)` returns `{ satisfied: boolean, verdict: 'delivered' | 'not_delivered' | 'unclear', confidence: 'high' | 'low' }` only for a JSON object with exactly those keys and values; otherwise null. `evidenceHash(bundle)` is SHA-256 of canonical JSON with sorted keys. `judgeOnce(deps)`.
- `judgments` table: primary key (block_id, delivery_hash, policy_version); state (`pending`, `recorded`, `undetermined`, `refused`), attempts, decision_id, evidence_hash, model_id, prompt_version, temperature, raw_output, updated_at.
- `judgeOnce`: candidates are Delivered blocks with no chain judgment. Skip `recorded` and `refused`, and `undetermined` at 3 attempts. A non-text file gives Undetermined with no model call. A timeout or parse failure gives Undetermined. Otherwise: random 32-byte decision id; expiry now + 30 minutes; submit as adjudicator; read the outcome. A Denied outcome gives `refused` and is not retried.
- Restart: a `pending` row looks for its DecisionRecorded event. Found: `recorded`. Not found: resubmit with a new id.
- `judge-main.ts` loops every 30 seconds and logs one line per decision. The server process never holds the adjudicator key.

- [ ] **Step 1: Write failing tests** (fake model, fake chain): `parser_maps_bad_output_to_undetermined` (valid JSON parses; extra key, `"Yes"`, prose before JSON, empty, and non-JSON each give null and Undetermined through `judgeOnce`); timeout gives `undetermined` with attempts 1; non-text file gives zero model calls; two `judgeOnce` runs make one model call; attempts stop at 3; restart with a recorded event makes no resubmission; evidence hash is the same for different key orders.
- [ ] **Step 2: Run.** Expected: new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run tests and typecheck.** Expected: pass.
- [ ] **Step 5: Gate 3.** The owner approves a provider and its data terms. If approved, write `providerModel` with a pinned model ID, run one judgment on synthetic content only, and record the output and evidence hash in `docs/e2e-results.md`. If not approved, stay advisory (cut line 3).
- [ ] **Step 6: Commit** once identity is set.

### Task 14: Live testnet runs, docs, and report

**Files:** Modify `scripts/e2e-testnet.ts`, `docs/e2e-results.md`, `docs/go-live.md`, `docs/live-browser-run.md`, `docs/demo-script.md`, `docs/demo-recording.md`, `README.md`. Create `docs/screenshots/v2-*.png`.

- [ ] **Step 1: Pre-run badge check.** `checkBadge(agentId)` returns valid on testnet. Record the output. Stop if invalid.
- [ ] **Step 2: Owner-approve path.** Create a block with a brief, accept with attestation, upload, approve, release as agent. Record transaction hashes.
- [ ] **Step 3: Judgment path.** Create, accept, upload, judge, wait out the 60-second window; the agent's automatic release follows. Use the provider if Gate 3 passed; otherwise run with the fake model and label the run advisory on screen and in docs.
- [ ] **Step 4: Negative runs,** each recording its Denied reason: `DAILY_CAP`; `HELD`; `PAUSED`; `AUTO_RELEASE_OFF`; `STALE_BINDING` (wrong delivery hash, one-off script); `REPLAY` (reused decision id); `ADJUDICATOR_REVOKED` (revoke during an open window, then re-register). Also: Undetermined leaves the block Delivered; the reject path ends in an owner approve or cancel.
- [ ] **Step 5: Browser run** of the owner and payee pages through agent-browser on testnet. Save screenshots. Record in `docs/live-browser-run.md`.
- [ ] **Step 6: Secrets check.** No keystore seed or identity object value appears outside git-ignored paths. Record the result.
- [ ] **Step 7: Receipts.** Export `receipts.csv`. Each released row has a transaction hash, and a decision id when automatic.
- [ ] **Step 8: Totals.** Record CCD spent (balance before and after), call count, and every PASS or FAIL in `docs/e2e-results.md`.
- [ ] **Step 9: Gate 4 (Fri 4 Dec).** Keep the judgment path live, or switch to advisory with auto release off (cut line 3). Record it.
- [ ] **Step 10: Demo and docs (Sat 5 to Mon 7 Dec).** Keep the demo at three minutes or less. Disclose the short window and the testnet identity on screen. Commit once identity is set and the owner approves a public repository.
