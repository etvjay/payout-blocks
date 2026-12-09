# Business API Phase 2: Judge Network and Judgment API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** Written and approved as written by the owner on 23 Nov 2026. Not started. Nothing here is built, deployed, or sent to the chain before the 9 Dec 2026 submission. Each gate below needs the owner's approval before the step it guards.

**Goal:** Let judges, information agents, and block parties use the judge network through our SDK and API. Each block carries its own clauses, a random panel rules on each clause, and judges post bonds that a missed block can slash.

**Architecture:** A new contract, `network-contract/` (contract name `payout_network`), holds the judge pool, bonds, blocks with clauses, panels, rulings, appeals, and information hashes. It reads each badge's owner and status from the CIS-8004 registry on chain. The app adds a clause model, a judge process that signs its own rulings, a panel runner, a Judgment API under `/api/v1/judgments` and `/api/v1/info`, and SDK groups for judges and information agents. The v3 contract, its deploy record, and the demo stay as they are.

**Tech Stack:** Rust with concordium-std 11.0.0 for the contract, tested with `cargo test`. TypeScript on Node 24, tested with `node:test` through `tsx` (`npm test` in `app/`). `@concordium/web-sdk` 12.0.3, Express 5.3.0, SQLite (`app/src/db.ts`).

**Depends on:** phase 1 (`docs/superpowers/plans/2026-11-23-business-api-phase1.md`), Tasks 1 to 4: `app/src/tx.ts`, `app/src/account-lock.ts`, `app/src/fees.ts`, and the SDK skeleton in `sdk/`.

**Spec:** `docs/superpowers/specs/2026-11-23-judge-network-design.md` (approved as revised on 23 Nov 2026).

**Build method:** subagent-driven, after the submission, as approved for phase 1.

"Phase A" and "Phase B" mean the judge network phases in the spec: one judge, and a panel of three. They are not Business API phases. Not in this plan: Phase C attestation, an open pool, a standalone Judgment API, EURQ fees, and mainnet.

---

## Global Constraints

- Build starts after the 9 Dec 2026 submission (owner decision, 23 Nov).
- Gates. Each needs the owner's explicit approval before the step it guards:
  - G1: the network contract spec (Task 1).
  - G2: the deploy budget for the new contract (Task 8), then the deploy.
  - G3: each testnet chain write in Task 13, including the operator badge registrations for a panel of three.
  - G4: content sent to a model provider. Live runs use synthetic content and only the approved testnet judge model (`gemini-4-hydrogen` on 23 Nov; DeepSeek V4.1 Flash on Nebius from 8 Dec 2026).
- Testnet only, with test CCD. Chain `ccd:4221332d34e1694168c2a0c0b3fd0f27`. Registry `<12802,0>`, entrypoint `CIS-8004.agentOf`, argument the token id as tag 8 plus 8 bytes little endian. Checked read-only on 23 Nov: the owner field matched the public check for tokens 1385 and 1283.
- Bond: `BOND_MICRO_CCD = 100_000_000n`, posted from the judge's own account. A missed block slashes `SLASH_MICRO_CCD = 10_000_000n`. A judge whose bond falls below `POOL_EXIT_MICRO_CCD = 50_000_000n` leaves the pool. A judge may top up to `TOP_UP_TARGET_MICRO_CCD = 100_000_000n` and re-enter once its badge is Active.
- A miss is a drawn judge (first or appeal panel) that gives no ruling on every judged clause of its block by the decision deadline. Undetermined rulings are not misses. Slashing needs a decision time of at least `SLASH_MIN_DECISION_MS = 600_000`.
- Panel size is 1 or 3, fixed at block creation. A Phase B block is refused unless the active pool has three distinct operators. Phase B draws three distinct operators, none shared with the payee, the owner, or an information sender.
- Scores: integers from 0 to 100 per dimension. Confidence: High or Low. Only High counts. A clause passes when every dimension meets its minimum.
- Block outcome, in this order: a Rejected clause with no appeal refunds the owner. Otherwise, a clause with no high-confidence first ruling at its decision deadline splits the block 50/50. Otherwise the block pays. Partial passes pay nothing.
- Redraw: at most `MAX_REDRAWS = 1` per block. It is allowed (a) at or after the halfway point of the decision time, when a judged clause has fewer than `MIN_HIGH_CONFIDENCE_RULINGS = 2` High rulings in Phase B, or (b) at any time after a drawn judge is revoked before it rules.
- Due time: a delivery after the block's due time is denied, as in v3 (`DuePassed`). An Accepted block with no delivery is refunded after its due time.
- Pause: `PAUSE_MS = 259_200_000` (72 hours, as in v3). While paused, nothing is slashed. The contract keeps a running total of paused time, and each deadline check subtracts it.
- Upload grace: `UPLOAD_GRACE_MS = 120_000`, equal to `JUDGE_UPLOAD_GRACE_MS`. No draw before it has passed.
- Appeals: the owner may appeal after Accepted, the payee after Rejected, once, inside the review window. The appeal panel uses a different judge and a different operator from the first panel, rules on every judged clause, and its ruling governs the payout. If no eligible judge exists, the appeal is refused and the first ruling stands. If the appeal panel gives no ruling by the appeal deadline, the split rule applies. An overridden panel is not slashed and keeps its fee.
- Fees: each panel's fee is split equally between owner and payee. Each judge is paid off chain through the x402 route proven in the spike. Amounts stay open until Task 8 measures the judging cost.
- Keys: the judge process signs its own rulings with its own key. The server holds no judge key. The Judgment API gives files, never signatures.
- Limits: `MAX_INFO_BYTES = 5_242_880`, the same as `MAX_DELIVERY_BYTES`. Clauses per block: a placeholder until Task 8 sets it. The per-block maximum (10 CCD) and daily cap (20 CCD) carry over from v3 unless the owner changes them at deploy.
- State growth: each call reads and writes the whole contract state, and concordium-std 11.0.0 never shrinks a stored entry. Task 1 decides how old blocks stop raising call cost. The deploy budget depends on that decision.
- Phase 1 rules still apply: the SDK never sends a key to the server, and pause and judge registration stay off the SDK and the API.
- No commit or push until the owner approves committing. Then commit at the end of each task. The agent does not set git identity.

## Review Focus

1. A score exactly at its minimum passes, and one point below it fails. Tested in Task 6.
2. Clauses that disagree. One Rejected clause and one clause with no ruling refunds the owner and does not split the block. Tested in Task 6.
3. A pause during a decision window. No judge is slashed, and each deadline moves by the pause time. Tested in Task 7.
4. A badge revoked after the draw. Its ruling is refused, and one redraw replaces the judge. Tested in Tasks 5 and 6.
5. A file missing from the server, or the empty-file hash. The chain call is never sent, and the empty-file hash is refused. Tested in Tasks 4 and 11.

## Calls in This Plan (for review)

1. A call with rulings must cover every judged clause. A partial call is refused, so it counts as no ruling, which is a miss.
2. Phase B median: when the count is even, use the lower of the two middle scores.
3. A replacement redraw (Review Focus 4) may happen at any time after the revocation, not only at the halfway point.
4. A judge's API key is bound to its account. It reads files only for blocks where that account is drawn.
5. A missing delivery is recorded Rejected, as in v3. A missing information file is recorded Undetermined, so the block splits at the deadline, as the owner decided on 23 Nov.
6. Information files keep the same retention as deliveries (`RETENTION_DAYS = 30`).
7. A clause of kind Due is checked by the contract against the block's due time. It has no ruling and nothing to appeal.

---

## Tasks

Each contract task ends with `cargo test --no-fail-fast` passing in `network-contract/`. Each app task ends with `npm test` passing in `app/` and `npx tsc -p tsconfig.json --noEmit` exiting 0.

### Task 1: Registry status field and the network contract spec

**Files:**
- Create: `docs/superpowers/specs/YYYY-MM-DD-network-contract-design.md` (dated on the build day)
- Create: `network-contract/fixtures/registry/agent-of-1385.hex`, `network-contract/fixtures/registry/agent-of-1283.hex`

**Interfaces:**
- Produces: the byte position and encoding of the status field in the `CIS-8004.agentOf` return value, for `registry.rs` (Task 3).

- [ ] **Step 1: Decode the status field.** Read the module schema of `<12802,0>` (read-only, no transaction). Confirm that token 1385 reads Active, as the public check reports.
- [ ] **Step 2: Save the fixtures.** Write the two dry-run return values from 23 Nov to the fixture files. Each test that parses them must read the owner key the public check reports for that token.
- [ ] **Step 3: Write the spec.** It lists each rule in the design's Design section with its entrypoint, the storage layout, the state-growth decision, and the energy estimate from dry runs. Submit it for G1.

Verification: the owner approves the spec (G1). The spec names every entrypoint in Task 2.

### Task 2: Contract crate skeleton

**Files:**
- Create: `network-contract/Cargo.toml` (`concordium-std = "11.0.0"`, edition 2021), `network-contract/src/lib.rs`, `network-contract/src/{registry,pool,blocks,panel,rulings,money}.rs`, `network-contract/src/tests.rs`

**Interfaces:**
- Produces: a contract named `payout_network` with a `#[receive]` stub for each entrypoint, each returning `Error::NotImplemented`: `deposit`, `withdraw`, `admit_judge(AccountAddress)`, `join_pool(u64)`, `top_up_bond(u64)`, `revoke_judge(AccountAddress)`, `withdraw_bond`, `create_block(CreateBlockParams)`, `accept_block(AcceptParams)`, `submit_delivery(SubmitDeliveryParams)`, `submit_info(SubmitInfoParams)`, `draw_panel(u64)`, `redraw_panel(u64)`, `submit_rulings(SubmitRulingsParams)`, `record_misses(u64)`, `appeal(u64)`, `settle(u64)`, `set_paused(bool)`, `view`.
- Produces: the parameter structs, defined in `lib.rs` in the field order the spec gives.

- [ ] **Step 1: Write a smoke test.** One test calls `view` on an empty state and expects an empty state back.
- [ ] **Step 2: Run it and see it fail.** `cargo test --no-fail-fast` fails because the crate does not exist yet.
- [ ] **Step 3: Add the crate and the stubs.**
- [ ] **Step 4: Run `cargo test --no-fail-fast` and see it pass.**

### Task 3: Registry read, pool, and bonds

**Files:**
- Create: `network-contract/src/registry.rs`, `network-contract/src/pool.rs`
- Modify: `network-contract/src/lib.rs`
- Test: `network-contract/src/tests.rs`

**Interfaces:**
- Produces: `registry::read_badge(host, token_id: u64) -> Result<Badge, Error>`, with `Badge { owner: AccountAddress, active: bool }`. It invokes `CIS-8004.agentOf` on `<12802,0>` and decodes the return value with the layout from Task 1. Errors: `RegistryUnavailable`, `BadgeNotFound`.
- Consumes: the fixtures from Task 1, served by a mock of the registry entrypoint in the test host.

- [ ] **Step 1: Write the failing tests.**
  - `pool_join_needs_admission_and_exact_bond`: refused before `admit_judge`, refused with 99 CCD, accepted with exactly 100 CCD.
  - `join_refused_when_badge_owner_is_not_sender`
  - `join_refused_when_badge_not_active`
  - `admin_cannot_join`
  - `top_up_bond_restores_target_and_rejoins_when_active`
  - `withdraw_bond_only_after_revocation_and_closed_blocks`
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement `registry.rs` and the pool entrypoints.**
- [ ] **Step 4: Run `cargo test --no-fail-fast` and see them pass.**

### Task 4: Blocks, clauses, delivery, and information

**Files:**
- Create: `network-contract/src/blocks.rs`
- Modify: `network-contract/src/lib.rs`
- Test: `network-contract/src/tests.rs`

**Interfaces:**
- Produces: `CreateBlockParams { payee, amount, due, brief_hash, window_ms, decision_ms, panel_size: u8, clauses: Vec<ClauseSpec> }`. `ClauseSpec { text_hash: [u8; 32], check: Check, dimensions: Vec<Dimension> }`. `Check` is `Judged` or `Due`. `Dimension { name: String, min: u8 }`, with a name of 1 to 32 bytes and a minimum from 0 to 100.
- Produces: `AcceptParams { id: u64, token_id: u64 }` and `SubmitInfoParams { id: u64, clause_index: u8, hash: [u8; 32], token_id: u64 }`. `submit_info` records the sender, the clause, the hash, and the time.
- Consumes: `registry::read_badge` (Task 3).

- [ ] **Step 1: Write the failing tests.**
  - `create_refused_when_payee_is_admin_or_judge`
  - `panel_size_must_be_one_or_three`
  - `phase_b_block_refused_without_three_operators_in_pool`
  - `judged_clause_needs_a_dimension_and_due_clause_has_none`
  - `clause_limit_enforced` (`MAX_CLAUSES` is a placeholder until Task 8)
  - `amount_above_per_block_max_refused`
  - `accept_refused_when_badge_owner_is_not_payee`
  - `delivery_refused_with_empty_file_hash` (`EMPTY_FILE_SHA256` from v3)
  - `late_delivery_denied_as_in_v3`
  - `info_refused_from_payee_or_owner`
  - `info_refused_with_empty_file_hash`
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement `blocks.rs`.**
- [ ] **Step 4: Run `cargo test --no-fail-fast` and see them pass.**

### Task 5: Panel draw and redraw

**Files:**
- Modify: `network-contract/src/panel.rs`
- Test: `network-contract/src/tests.rs`

**Interfaces:**
- Produces: `draw_panel(id)`, callable by anyone after the delivery and `UPLOAD_GRACE_MS`. The seed is the slot time of the call, the only block-level value concordium-std 11.0.0 exposes. It records a `PanelDrawn` event with the judge accounts.
- Produces: `redraw_panel(id)`, which follows the redraw rule in the Global Constraints.
- Exclusions for every draw: the payee, the owner, every information sender on the block, and any judge whose operator matches one of these or another panel member's. A revoked judge is never drawn.

- [ ] **Step 1: Write the failing tests.**
  - `draw_refused_before_upload_grace`
  - `draw_excludes_payee_owner_and_info_senders`
  - `draw_excludes_shared_operator`
  - `revoked_judge_not_drawn`
  - `phase_b_draw_has_three_distinct_operators`
  - `redraw_only_at_halfway_and_only_once`
  - `revoked_before_ruling_replaced_once`
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.** The draw is a small deterministic generator seeded from the slot time and the block id. Each pool member's owner and status are read with `registry::read_badge` at draw time.
- [ ] **Step 4: Run `cargo test --no-fail-fast` and see them pass.**

### Task 6: Rulings and outcomes

**Files:**
- Modify: `network-contract/src/rulings.rs`
- Test: `network-contract/src/tests.rs`

**Interfaces:**
- Produces: `SubmitRulingsParams { id: u64, rulings: Vec<ClauseRuling> }` and `ClauseRuling { clause_index: u8, scores: Vec<u8>, confidence: Confidence, evidence_hash: [u8; 32] }`, with `Confidence` as `High` or `Low`.
- The caller must be on the current panel, first or appeal. The contract reads the caller's badge at each call and refuses a revoked or inactive one.
- Produces: the per-clause outcome (Accepted, Rejected, or Undetermined) and the block outcome from the Global Constraints.

- [ ] **Step 1: Write the failing tests.**
  - `score_at_minimum_passes`
  - `score_below_minimum_rejects`
  - `low_confidence_is_undetermined`
  - `phase_b_uses_lower_median_of_high_scores`
  - `partial_call_refused`
  - `off_panel_judge_refused`
  - `revoked_badge_refuses_ruling`
  - `rejected_outranks_missing_ruling`
  - `one_accepted_one_rejected_refunds_owner`
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement `rulings.rs`.**
- [ ] **Step 4: Run `cargo test --no-fail-fast` and see them pass.**

### Task 7: Misses, slashing, appeals, and pause

**Files:**
- Modify: `network-contract/src/money.rs`, `network-contract/src/panel.rs` (the appeal draw)
- Test: `network-contract/src/tests.rs`

**Interfaces:**
- Produces: `record_misses(id)`, callable by anyone after the decision deadline. It slashes `SLASH_MICRO_CCD` from each drawn judge (first or appeal panel) that gave no ruling on a judged clause. Slashed money stays locked in the contract, and no account can withdraw it. A judge below `POOL_EXIT_MICRO_CCD` leaves the pool.
- Produces: `appeal(id)`, and `settle(id)`, which pays, refunds, or splits the block by the outcome rules and waits for any open appeal.
- Produces: `set_paused(bool)`. While paused, nothing is slashed. The paused total moves every deadline.

- [ ] **Step 1: Write the failing tests.**
  - `miss_slashes_only_drawn_judge_and_locks_money`
  - `no_slash_when_decision_time_under_ten_minutes`
  - `pool_exit_below_fifty_ccd`
  - `pause_moves_deadlines_and_stops_slashing`
  - `appeal_panel_excludes_first_operator`
  - `appeal_ruling_governs_payout`
  - `overridden_panel_not_slashed`
  - `appeal_refused_without_eligible_judge`
  - `settle_waits_for_open_appeal`
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement `money.rs` and the appeal draw.**
- [ ] **Step 4: Run `cargo test --no-fail-fast` and see them pass.**

### Task 8: Contract review, build, and budget packet (G2)

**Files:**
- Modify: `network-contract/src/tests.rs` (only if a rule has no test)
- Create: `docs/superpowers/specs/YYYY-MM-DD-network-deploy-budget.md`

**Interfaces:**
- Produces: the clause limit per block, the module size and SHA-256, the deploy and init cost estimate, and the energy estimate for each entrypoint. Tasks 4 and 12 use these values.

- [ ] **Step 1: Mutation check.** For each rule test, invert or remove the rule in a scratch copy, confirm the matching test fails, and restore. Record the table in the progress ledger.
- [ ] **Step 2: Build.** Run `cargo concordium build` in `network-contract/`. Record the module size and its SHA-256.
- [ ] **Step 3: Budget packet.** Estimate the deploy and init cost from the v3 deploy (769.02 CCD) scaled to the module size, and add the state-growth figures from Task 1. Submit for G2. Nothing is deployed before G2.

Verification: G2 is approved, and the clause limit is written into the spec.

### Task 9: App encoding and chain layer

**Files:**
- Create: `app/src/network-encoding.ts`, `app/src/network-chain.ts`, `app/src/clauses.ts`
- Test: `app/test/network-encoding.test.ts`, `app/test/clauses.test.ts`, `app/test/network-chain.test.ts`

**Interfaces:**
- Produces: `clauseHash(text: string): string` (SHA-256 over the UTF-8 bytes, hex); `validateClauses(clauses: ClauseSpec[]): void`, which throws for each rule the contract enforces, so the SDK refuses before it signs; `encodeNetworkCreateBlock`, `encodeNetworkAccept`, `encodeNetworkDelivery`, `encodeNetworkInfo`, `encodeNetworkRulings`; `readNetworkState(client, contract)`; and `sendNetworkCall(p)`, which wraps `sendCall` from `app/src/tx.ts`, checks the cap, and records the fee.
- Parity: the Rust tests in Tasks 4 to 7 write each encoded parameter to `network-contract/fixtures/params/<name>.hex`. The TS tests compare their output with those files byte for byte.

- [ ] **Step 1: Write the failing tests.** Include a clause hash of a fixed text, rejection of a minimum of 101, and parity for each encoder.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement the three modules.**
- [ ] **Step 4: Run `npm test` and `npx tsc -p tsconfig.json --noEmit`.**

### Task 10: Judge process and panel runner

**Files:**
- Create: `app/src/judge-network.ts`, `app/src/judge-network-main.ts`, `app/src/panel.ts`
- Modify: `app/src/config.ts` (add `JUDGE_NETWORK_PROMPT_VERSION = 'judge-network-v1.0'`)
- Test: `app/test/judge-network.test.ts`, `app/test/panel.test.ts`

**Interfaces:**
- Produces: `judgeClauses(deps, block, clauses, files): Promise<ClauseRuling[]>`. It uses `Model` from `app/src/model.ts` and `evidenceHash` from `app/src/judge.ts`, and it takes `JUDGE_MAX_ATTEMPTS`, `JUDGE_TIMEOUT_MS`, and `JUDGE_CUTOFF_MS` from `app/src/config.ts`.
- The model must return strict JSON with one score per dimension and a confidence. Anything else is Low, which is Undetermined.
- Produces: `runPanelStep(deps)`. It reads state and, for each block, does the one action that is due: draw, redraw, judge, record misses, or settle. It never sends the same action twice.
- `judge-network-main.ts` starts one judge process with its own keystore entry. The server holds no judge key.

- [ ] **Step 1: Write the failing tests.**
  - `unreadable_delivery_recorded_rejected_without_model_call`
  - `missing_information_recorded_undetermined`
  - `unparseable_answer_is_low_confidence`
  - `no_attempt_starts_within_cutoff_of_deadline`
  - `step_does_not_repeat_a_sent_action`
  - `miss_recorded_once`
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement with fake clocks and `fakeModel` from `app/src/model.ts`.**
- [ ] **Step 4: Run `npm test` and `npx tsc -p tsconfig.json --noEmit`.**

### Task 11: Information route, Judgment API, and store before chain

**Files:**
- Create: `app/src/info.ts`, `app/src/judgment-api.ts`
- Modify: `app/src/server.ts` (mount the routes), `app/src/uploads.ts` (store information files), `app/scripts/api-key.ts` (scopes `judge` and `info`)
- Test: `app/test/info.test.ts`, `app/test/judgment-api.test.ts`

**Interfaces:**
- `POST /api/v1/info` (scope `info`): the body is the file, and the header `X-Info-Sha256` names its hash. It stores the file and returns `{ sha256 }`. A hash mismatch gets 400, and an empty file gets 400.
- `GET /api/v1/judgments/cases` (scope `judge`): the blocks where the key's account is drawn.
- `GET /api/v1/judgments/cases/:blockId/delivery` and `GET /api/v1/judgments/cases/:blockId/info/:sha256` (scope `judge`, drawn judges only).
- Store before chain: the SDK calls the store route first and sends the chain call only after the store succeeds.
- Known v3 gap: the v3 delivery route records the hash on chain before it stores the file. Phase 2 does not change v3. Any fix to v3 waits for the owner's decision after the submission.

- [ ] **Step 1: Write the failing tests.**
  - `judge_key_reads_only_drawn_blocks`
  - `info_key_cannot_read_files`
  - `judge_key_cannot_store_or_attest`
  - `empty_file_refused`
  - `hash_mismatch_refused`
  - `store_before_chain` (no chain call is sent when the store fails)
  - `rate_limit_60_per_minute` (carried over from phase 1)
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test` and `npx tsc -p tsconfig.json --noEmit`.**

### Task 12: SDK groups and fee split

**Files:**
- Create: `sdk/judge.ts`, `sdk/info.ts`, `app/src/judge-fees.ts`
- Modify: `sdk/owner.ts` (`createBlock` takes `clauses` and `panelSize`, and gains `appeal`), `sdk/payee.ts` (`accept` takes a badge id and resolves the token id, plus `deliver` and `appeal`), `sdk/index.ts`
- Test: `app/test/sdk-network.test.ts`, `app/test/judge-fees.test.ts`

**Interfaces:**
- `payee.accept(blockId, badgeId)` resolves the token id from the `token_id` field of the public badge check. It never sends an unresolved token id.
- `judge.rulings(blockId, rulings)` sends from the judge's own account only. `judge.cases()` calls the Judgment API with the judge's key.
- `info.submit(blockId, clauseIndex, bytes)` stores through `POST /api/v1/info`, then sends `submit_info` from the information agent's account.
- `judgeFeeSplit(panelFee: bigint): { ownerShare: bigint; payeeShare: bigint; perJudge: bigint }`. The owner and payee shares are equal. Each judge's share is paid through x402 and recorded in `fees.ts`.

- [ ] **Step 1: Write the failing tests.** `owner.createBlock` sends the clause bytes from `encodeNetworkCreateBlock`. `payee.accept` resolves the token id. `judge.rulings` uses the judge's account as sender. `info.submit` sends no chain call when the store fails. `judgeFeeSplit` is exact in micro CCD.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test` and `npx tsc -p tsconfig.json --noEmit`.**

### Task 13: Live testnet runs and measurements (G3 and G4)

**Files:**
- Create: `deploy/testnet-network.json` (after G2)
- Modify: `app/src/deploy-check.ts` (check the network record too), `docs/e2e-results.md`

**Interfaces:**
- Consumes: every task above. The app reads the contract through `readNetworkState` and the registry through `CIS-8004.agentOf`.

- [ ] **Step 1: Deploy and check.** After G2 and G3, deploy and initialize `payout_network`, write `deploy/testnet-network.json`, and run the deploy check.
- [ ] **Step 2: Set up the pool.** Admit and register judges. A panel of three needs three operators, meaning three badge owner accounts. Each registration is a G3 chain write.
- [ ] **Step 3: Run the paths.** Phase A with one judge and an Accepted ruling, then release. Phase A miss with a decision time of at least 10 minutes, to see one 10 CCD slash locked in the contract. Phase B with three judges, the median, and a redraw when one is needed. An appeal with a different operator. Missing information, which splits the block at the deadline. A short pause that moves a deadline. Bond withdrawal after revocation. A revoked badge that stops rulings.
- [ ] **Step 4: Measure.** Energy and fee per call, per clause, and per registry read, from `usedEnergy` and the finalized summaries. State growth at 1, 5, and 10 blocks. Judge model latency against `JUDGE_TIMEOUT_MS` (60 s). Record everything in `docs/e2e-results.md`.

Verification: each run's transaction hashes and outcomes are in `docs/e2e-results.md`, and each run matches a rule that a test covers.

### Task 14: Docs and final verification

**Files:**
- Modify: `README.md`, `docs/go-live.md`, `docs/api.md` (created in phase 1), and the trust limits section of the whitepaper

- [ ] **Step 1: Update the docs.** Add the judge and information sections to `docs/api.md`. Add the design's trust limits to the whitepaper, including the slot-time draw limit, the registry as Concordium's trust point, and the missed-deadline-only penalty.
- [ ] **Step 2: Verify.** Run `cargo test --no-fail-fast` in `network-contract/`, and `npm test` plus `npx tsc -p tsconfig.json --noEmit` in `app/`. Report the test counts.
- [ ] **Step 3: Review.** Check each Review Focus item against its test, and each design rule against a task.
