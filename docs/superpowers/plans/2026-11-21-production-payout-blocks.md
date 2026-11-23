# Production Payout Blocks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a testnet product where a production house funds a project, approves each freelancer delivery, and a Concordium contract releases the payment, with a Verified by Concordium badge check and receipts.

**Architecture:** A Rust Concordium smart contract holds the project's testnet CCD in blocks and releases a block only after the owner approves it. A TypeScript service runs the owner and payee pages and the agent's release loop. It checks the agent's badge through the Agent Registry and builds receipts from on-chain events.

**Tech Stack:** Rust 1.98 with concordium-std 11.0 (verify in Task 1) and cargo-concordium (to install). TypeScript on Node 24.21, `@concordium/web-sdk` 12.0.3, Express, and Node's built-in `node:sqlite`.

**Spec:** `docs/superpowers/specs/2026-11-21-production-payout-blocks-design.md`

## Global Constraints

- Network: Concordium testnet only. Chain id `ccd:4221332d34e1694168c2a0c0b3fd0f27`. gRPC `grpc.testnet.concordium.com:20000`. No mainnet keys anywhere.
- Money: testnet CCD only. No PLT in this plan.
- SDK: `@concordium/web-sdk` pinned at 12.0.3. Do not use `@concordium/node-sdk` 9.5.3, which is missing library files.
- Contract entrypoints, exactly: `deposit`, `create_block`, `accept_block`, `submit_delivery`, `approve_release`, `release`, `cancel_block`, `set_paused`.
- Block statuses, exactly: `Created`, `Accepted`, `Delivered`, `Approved`, `Released`, `Cancelled`.
- Roles: admin is the owner's account. Agent is the agent's account. Payee is the block's payee account.
- Badge check: `GET https://agent-registry-mcp.concordium.com/v1/badge-check/<agent id>`. Accept only when `badge_valid` is true, `network` is `testnet`, and `on_chain.status` is `Active`. Fail closed on any error.
- Receipts come from contract events. The SQLite file is a cache.
- Keys live in `.env` or a keystore file that git ignores. Never commit them.
- Repository: `/home/ubuntu/payout-blocks`, git initialised in Task 0.

## Review Focus

1. A release called twice for one block pays once. Test: `release_pays_once` (Task 2).
2. A release before owner approval fails, even when the agent calls it. Test: `release_refused_before_approval` (Task 2).
3. A block above the free balance is refused at creation. Test: `create_block_refuses_amount_above_free_balance` (Task 2).
4. A payee cannot accept a block when the badge is invalid or on another network. Test: `accept refused with 403 when the badge is invalid` (Task 7).
5. A delivery sent after approval cannot change the approved hash. Test: `delivery_resubmission_after_approval_refused` (Task 2).

## Decision Gates

- **Gate A (end of Task 1):** a contract can transfer CCD to a payee account on testnet. If not, stop and return to the owner with the off-chain option.
- **Gate B (end of Task 1):** a sponsored contract call works. If not, the agent account holds testnet CCD for fees, and the spike records that choice.
- **Gate C (4 Dec):** the end-to-end testnet run passes. If not, script the payee side and keep the payment real (cut line in the design).

## Schedule (rough)

Tasks 0 and 1: 22 to 24 Nov. Tasks 2 and 3: 24 to 27 Nov. Tasks 4 and 5: 27 to 29 Nov. Tasks 6 and 7: 30 Nov to 3 Dec. Task 8: 3 to 5 Dec. Task 9: 6 to 9 Dec. Submit early, because the platform locks at the deadline.

---

### Task 0: Project scaffold

**Files:**
- Create: `.gitignore` (ignores `.env`, `*.keystore.json`, `node_modules/`, `target/`)
- Create: `README.md` (placeholder), `docs/tooling.md`
- Create directories: `contract/`, `app/`, `scripts/`, `spike/`, `deploy/`

**Interfaces:** Produces: none.

- [ ] **Step 1:** Run `git init` and add `.gitignore`.
- [ ] **Step 2:** Install `cargo-concordium` on rustc 1.98. Record the version in `docs/tooling.md`.
- [ ] **Step 3:** In `app/`, run `npm init -y`, then install `@concordium/web-sdk@12.0.3` and `express`. Use `node:sqlite` (built into Node 24), so no native build is needed.
- [ ] **Step 4:** Verify: `node -e "require('@concordium/web-sdk'); console.log('ok')"` prints `ok`.
- [ ] **Step 5:** Commit: `chore: scaffold payout blocks`.

### Task 1: Testnet spike (go or no-go)

**Files:**
- Create: `spike/RESULTS.md`, `spike/contract/` (a minimal contract), `spike/send.ts`

**Blocker:** a verified owner identity. The user's own sign-up is in progress, and Concordium's wallet guide says the result can take up to seven days. A testnet route without documents needs the user's approval first. Verify that one identity can hold several accounts.

**Funding (added on approval):** each account needs testnet CCD for fees and the deposit. Sources: the testnet Browser Wallet's Request CCD (once per account, only for an account with no incoming transactions; the amount is not documented) or the wallet proxy's testnet GTU drop (third-party code, unverified).

- [ ] **Step 1:** Create the owner, agent and payee accounts. Record the addresses in `spike/RESULTS.md`. Record whether one identity holds all three.
- [ ] **Step 2:** Fund each account with testnet CCD (see Funding above). Record the source, the amounts and the balances in `spike/RESULTS.md`.
- [ ] **Step 3:** Register the agent in the testnet Agent Registry and call the public badge check. Record the output. If the badge cannot be issued, record that and stop this step.
- [ ] **Step 4:** Deploy a minimal contract with a payable `deposit` and an admin-only `pay(to, amount)`. Check that a non-admin call fails, and that the admin call moves CCD to the payee. Record the module reference and transaction hashes. This is Gate A.
- [ ] **Step 5:** Send a contract update with sponsored fees. Record PASS or FAIL. This is Gate B.
- [ ] **Step 6:** Commit `spike/`.

**Verification:** `spike/RESULTS.md` lists each check as PASS or FAIL, with a transaction hash or the error text.

### Task 2: Contract core

**Files:**
- Create: `contract/Cargo.toml`, `contract/src/lib.rs`. Tests sit in `lib.rs` under `#[cfg(test)]`, using concordium-std's `TestHost`.

**Interfaces:**
- Produces: `State { admin: AccountAddress, agent: AccountAddress, paused: bool, next_id: u64, reserved: Amount, blocks: BTreeMap<u64, Block> }`
- Produces: `Block { payee: AccountAddress, amount: Amount, due: Timestamp, status: Status, delivery_hash: Option<[u8; 32]> }`
- Entrypoints: `init(admin, agent)`; `deposit()` (payable); `create_block(payee, amount, due) -> u64` (admin); `accept_block(id)` (payee; status `Created`); `submit_delivery(id, hash)` (payee; status `Accepted`); `approve_release(id)` (admin; status `Delivered`); `release(id)` (agent or admin; status `Approved`); `cancel_block(id)` (admin; not `Approved` or later); `set_paused(paused)` (admin).
- Events: `BlockCreated`, `BlockAccepted`, `DeliverySubmitted`, `ReleaseApproved`, `Released`, `BlockCancelled`, `PausedChanged`, `Deposited`.
- Free balance = contract balance minus `reserved`. `create_block` adds to `reserved`. `release` and `cancel_block` remove the block's amount from `reserved`.

- [ ] **Step 1:** Write these failing tests: `create_block_requires_admin`, `create_block_refuses_amount_above_free_balance`, `accept_only_by_payee`, `delivery_only_after_accept`, `approve_only_after_delivery`, `release_refused_before_approval`, `release_pays_once`, `release_only_by_agent_or_admin`, `cancel_refused_after_approval`, `set_paused_blocks_release`, `delivery_resubmission_after_approval_refused`.
- [ ] **Step 2:** Run the contract tests (`cargo test` in `contract/`, or `cargo concordium test` if the wrapper is required; Task 1 settles which). Confirm all eleven fail for the expected reason.
- [ ] **Step 3:** Implement the state machine until they pass.
- [ ] **Step 4:** Run the tests. Expect `11 passed`.
- [ ] **Step 5:** Commit.

### Task 3: Build, deploy and record

**Files:**
- Create: `scripts/deploy.ts`, `deploy/testnet.json`

**Interfaces:**
- Consumes: the module from Task 2.
- Produces: `deploy/testnet.json` with `{ moduleRef, contractIndex, contractAddress, admin, agent }`.

- [ ] **Step 1:** Build the module and record its SHA-256.
- [ ] **Step 2:** Deploy it, initialise it with the admin and agent accounts, and write `deploy/testnet.json`.
- [ ] **Step 3:** Verify: `npx tsx scripts/deploy.ts --check` reads the contract state and matches the file.
- [ ] **Step 4:** Commit.

### Task 4: Chain client

**Files:**
- Create: `app/src/chain.ts`, `app/src/config.ts`
- Test: `app/test/chain.test.ts` (mocked client), `app/test/chain.live.test.ts` (run by hand on testnet)

**Interfaces:**
- Produces: `createBlock(p: { payee: string; amountCcd: string; due: Date }): Promise<string>` (transaction hash)
- Produces: `acceptBlock(id: number): Promise<string>`, `submitDelivery(id: number, hashHex: string): Promise<string>`, `approveRelease(id: number): Promise<string>`, `release(id: number): Promise<string>`, `cancelBlock(id: number): Promise<string>`
- Produces: `readBlock(id: number): Promise<Block>` (status as the `Status` string union), `readEvents(fromBlock: bigint): Promise<ReceiptEvent[]>`

- [ ] **Step 1:** Write failing mocked tests: `createBlock encodes the parameters the contract expects`, `readBlock maps status values to the Status union`.
- [ ] **Step 2:** Implement with `@concordium/web-sdk` 12.0.3.
- [ ] **Step 3:** Run `npm test`. Run the live test by hand and save its output to `docs/live-chain-check.md`.
- [ ] **Step 4:** Commit.

### Task 5: Badge check

**Files:**
- Create: `app/src/badge.ts`
- Test: `app/test/badge.test.ts` (fixtures for valid, invalid and wrong-network responses)

**Interfaces:**
- Produces: `checkBadge(agentId: string): Promise<{ valid: boolean; network: string; reason?: string }>`. The result is valid only when `badge_valid` is true, `network` is `testnet`, and `on_chain.status` is `Active`.

- [ ] **Step 1:** Write failing fixture tests: a valid response passes; `badge_valid: false` fails; `network: "mainnet"` fails; a network error fails closed.
- [ ] **Step 2:** Implement with a 60-second in-memory cache.
- [ ] **Step 3:** Run one live check against the testnet Agent Registry and save the output.
- [ ] **Step 4:** Commit.

### Task 6: Release loop, receipts and reminders

**Files:**
- Create: `app/src/agent.ts`, `app/src/db.ts`, `app/src/receipts.ts`
- Test: `app/test/agent.test.ts`, `app/test/receipts.test.ts`

**Interfaces:**
- Consumes: `chain.ts` (Task 4).
- Produces: `runReleaseOnce(): Promise<ReleaseOutcome[]>` releases each `Approved` block once, skips other statuses, and retries transient errors up to three times.
- Produces: `syncReceipts(): Promise<number>` stores each `Released` event with block id, payee, amount, delivery hash, approval time and transaction hash. It is idempotent.
- Produces: `overdueBlocks(now: Date): Promise<Block[]>` lists blocks past due in `Created`, `Accepted` or `Delivered`.
- Produces: `receiptsCsv(): string` with columns `block_id,payee,amount_ccd,delivery_hash,approved_at,released_tx`.
- Test names: `runReleaseOnce pays an approved block once`, `runReleaseOnce skips blocks that are not Approved`, `syncReceipts is idempotent`, `receiptsCsv has the documented columns`, `overdueBlocks lists unpaid past-due blocks`.

- [ ] **Steps 1 to 5:** Write the failing tests, implement, run, and commit, in the same order as Task 2.

### Task 7: Owner and payee pages

**Files:**
- Create: `app/src/server.ts`, `app/public/owner.html`, `app/public/payee.html`
- Test: `app/test/api.test.ts`

**Interfaces:**
- Owner routes: `POST /blocks` (payee, amount, due) calls `createBlock`; `POST /blocks/:id/approve` calls `approveRelease`; `GET /blocks`; `GET /receipts.csv`.
- Payee routes: `POST /blocks/:id/accept` (body: `agentId`) calls `checkBadge` first and returns 403 when the result is not valid. `POST /blocks/:id/delivery` (body: `hash`, 64 hex characters) calls `submitDelivery`.
- Test names: `accept refused with 403 when the badge is invalid`, `delivery rejects a hash that is not 64 hex characters`, `GET /blocks lists each block's status`.

- [ ] **Steps 1 to 4:** Write the failing API tests, implement, and run them.
- [ ] **Step 5:** Open both pages in a browser and run one block from creation to receipt. Save screenshots for the demo.
- [ ] **Step 6:** Commit.

### Task 8: End-to-end testnet run and negative cases

**Files:**
- Create: `scripts/e2e-testnet.ts`, `docs/e2e-results.md`

**Interfaces:** Consumes Tasks 4 to 7.

- [ ] **Step 1:** Script one full run: create, accept (badge valid), deliver, approve, release. Check that the payee balance rose by the amount. Print the transaction hashes and CCDExplorer links.
- [ ] **Step 2:** Run the negative cases on testnet: release before approval fails, a second release fails, a paused contract refuses release, and an invalid badge blocks acceptance. Record each result.
- [ ] **Step 3:** Commit `docs/e2e-results.md`.

### Task 9: Demo, docs and submission pack

**Files:**
- Create: `README.md` (replace the placeholder), `docs/go-live.md`, `docs/demo-script.md`

- [ ] **Step 1:** README: what it does, how to run it on testnet, a link to the design, the x402 status (optional add-on, not in the payment path), and the demo shortcut (the app holds the test keys).
- [ ] **Step 2:** `docs/go-live.md`: mainnet path (owner-signed approval in a wallet, payee onboarding barrier, PLT payouts, key management, legal review of registry claims, and the Verified by Concordium badge terms).
- [ ] **Step 3:** Record a demo under three minutes following `docs/demo-script.md`. Add the CCDExplorer link.
- [ ] **Step 4:** Check the public repository: licence present, no secrets committed (`git log -p` search and a keystore check).
- [ ] **Step 5:** Commit.

---

## Self-Review

1. Spec coverage: funding and blocks (Tasks 2 to 4); owner approval (Tasks 2, 7); payee acceptance with badge (Tasks 5, 7); delivery hash (Tasks 2, 7); agent release (Task 6); receipts (Tasks 6, 8); pause and cancel (Task 2); overdue reminders (Task 6); sponsored fees (Gate B); go-live path (Task 9). The path to A is documented in Task 9, not built.
2. Names: entrypoints and statuses match across Global Constraints and Tasks 2 to 4.
3. Review Focus: lines 1, 2, 3 and 5 map to contract tests in Task 2; line 4 maps to Task 7.
4. Proportion: the plan describes tasks and interfaces, not code bodies.

## Execution Handoff

Review this plan. Then choose one: executing-plans (inline in this session, with checkpoints) or subagent-driven-development.
