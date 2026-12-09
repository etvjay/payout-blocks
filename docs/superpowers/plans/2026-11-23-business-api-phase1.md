# Business API and SDK, Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let our own tools run each owner and payee action through an SDK that signs with the caller's key, and keep only the server jobs that need our secret (badge attestations, brief and file storage) behind API keys.

**Architecture:** One transaction layer (`app/src/tx.ts`) builds, signs, and sends contract calls for any signer. It holds a per-account lock file and records each call's fee. The SDK in `sdk/` wraps it for owner, payee, and release calls, and checks the contract against `deploy/testnet-v3.json` before it signs. The server adds `/api/v1` routes that need an API key. The demo pages keep their server-side signing.

**Tech Stack:** TypeScript on Node 24, tests with `node:test` through `tsx` (`npm test` in `app/`), `@concordium/web-sdk` 12.0.3, Express 5.3.0, SQLite (`app/src/db.ts`). The contract does not change.

**Spec:** `docs/superpowers/specs/2026-11-23-business-api-design.md`

---

## Global Constraints

- Build starts after the 9 Dec 2026 submission (owner decision, 23 Nov). Nothing here sends a chain call until the owner approves that step.
- Testnet only. Contract `<13128,0>` as recorded in `deploy/testnet-v3.json`. No contract change, no redeploy, no mainnet address.
- Owner fee cap: `OWNER_FEE_CAP_MICRO_CCD = 1_400_000_000n` (owner decision, 23 Nov).
- Payee fee cap: `PAYEE_FEE_CAP_MICRO_CCD = 500_000_000n` (my call; the owner may change it).
- Delivery file: at most `MAX_DELIVERY_BYTES = 5_242_880` bytes, or 413.
- Brief text: at most `BRIEF_MAX_CHARS = 20_000` characters, counted as code points. Its hash is SHA-256 over the UTF-8 bytes.
- Attestation lifetime: `ATTESTATION_LIFETIME_MS = 300_000`.
- The server listens on 127.0.0.1 and refuses other host names (`guardRequest` in `app/src/server.ts`). `/api/v1` follows the same rule.
- API keys have two scopes, `attest` and `store`. Only SHA-256 hashes are stored, in `app/keys/api-keys.json` (git-ignored). No key can create, accept, deliver, approve, cancel, withdraw, or pause.
- The SDK never sends a key to the server. The server never signs a chain call for an SDK caller. The demo pages keep server-side signing for demo accounts.
- `sdk/` imports `app/src/tx.ts` and `app/src/encoding.ts`, has no `package.json`, and runs with the app's dependencies and test command. This is my call; the SDK is not published.
- Live runs use the approved testnet judge model in `JUDGE_MODEL` (23 Nov: `gemini-4-hydrogen`; from 8 Dec 2026: DeepSeek V4.1 Flash on Nebius, see docs/go-live.md). Offline tests use `app/scripts/judge-synthetic.ts`.
- No commit or push until the owner approves committing. Then commit at the end of each task.

## Review Focus

1. Fees are not balance drops. Payouts raise the payee balance, and an owner withdraw or extra deposit moves the owner balance. A fee is the `cost` in the finalized summary of a transaction the account paid, or `sponsor.cost` when the account sponsored it. A payout or a withdraw must leave the fee total unchanged. Tested in Task 3.
2. A brief at the limit. 20,000 characters with accents or emoji is accepted when the hash matches. 20,001 characters get 400, and a hash mismatch gets 409. Tested in Task 8.
3. A file at the limit. Exactly 5,242,880 bytes is accepted, one byte more gets 413, and a file that does not match `X-Delivery-Sha256` gets 400. Tested in Task 8.
4. Two processes on one account. They must not use the same nonce. A live lock makes the second caller wait, then fail with a clear message. A lock left by a dead process is cleared. Tested in Task 2.
5. An expired or refused attestation. The SDK asks for an attestation and sends `accept_block` in one call. A refusal returns the chain's reason, and the attestation is never reused. Tested in Task 6.

---

## Tasks

Each task ends with `npm test` passing in `app/` and `npx tsc -p tsconfig.json --noEmit` exiting 0.

### Task 1: Shared transaction layer

**Files:**
- Create: `app/src/tx.ts`
- Modify: `app/src/chain.ts` (the private `invoke` function)
- Test: `app/test/tx.test.ts`

**Interfaces:**
- Produces: `type Account = { address: string; signer: sdk.AccountSigner }` and `sendCall(p: { client: sdk.ConcordiumGRPCWebClient; contract: sdk.ContractAddress.Type; sender: Account; sponsor?: Account; entrypoint: string; parameter: Uint8Array; amountMicroCcd?: bigint }): Promise<string>`. It returns the finalized transaction hash in hex.
- Consumes: the helpers `inLane`, `nextMetadata`, `send`, `awaitFinal`, `knownSummary`, and `UPDATE_ENERGY`. They move from `chain.ts` to `tx.ts` unchanged.

- [ ] **Step 1: Write the failing test.** In `tx.test.ts`, use a fake client in the style of `chain.test.ts`. Assert that `sendCall` with `sponsor` set builds a sponsored transaction that names the sponsor, and that without `sponsor` it builds a transaction signed by `sender` alone. Both carry the same receive name and parameter as today's `invoke`.
- [ ] **Step 2: Run it and see it fail.** `cd app && node --import tsx --test test/tx.test.ts` fails because `../src/tx.ts` does not exist.
- [ ] **Step 3: Move the code.** Move the helpers and the sending path into `tx.ts`. `invoke` in `chain.ts` keeps its name, looks up the role's account, and calls `sendCall`. Behavior does not change.
- [ ] **Step 4: Run the suite.** `npm test` passes. Every test that passed on 23 Nov still passes, and the new test passes.

### Task 2: Per-account lock file

**Files:**
- Create: `app/src/account-lock.ts`
- Modify: `app/src/tx.ts` (wrap the nonce read through finalization in `withAccountLock`)
- Test: `app/test/account-lock.test.ts`

**Interfaces:**
- Produces: `withAccountLock<T>(address: string, run: () => Promise<T>, options?: { dir?: string; waitMs?: number; staleMs?: number }): Promise<T>`. The lock file is `<dir>/<address>.lock`, created with flag `wx`, and it holds the process id and the start time. Defaults: `dir` is `app/data/locks/`, `waitMs` is 90,000, `staleMs` is 300,000.
- Behavior: a lock held by a live process and younger than `staleMs` makes the caller wait up to `waitMs`, then throw `account <address> is busy in another process; try again`. A lock whose process is gone, or that is older than `staleMs`, is removed and taken. The lock is released in a `finally`.

- [ ] **Step 1: Write the failing tests.** (a) A second call on the same address waits, then throws the busy error once `waitMs` is past (use `waitMs: 50`). (b) A lock file naming a process id that is not running is removed and taken. (c) The lock is released when `run` throws.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement** with `fs.open(path, 'wx')`, and `process.kill(pid, 0)` to test whether the process is alive.
- [ ] **Step 4: Add a two-process test.** Spawn two `node --import tsx` children that each hold the lock for two seconds. The second starts only after the first finishes.
- [ ] **Step 5: Run the suite and check the ignore rule.** `npm test` passes. `git check-ignore app/data/locks/x.lock` lists the path.

### Task 3: Fee ledger for both guards

**Files:**
- Create: `app/src/fees.ts`
- Modify: `app/src/tx.ts` (record each finalized call's fee), `app/src/spend.ts` (owner cap 1,400 CCD, new `PAYEE_FEE_CAP_MICRO_CCD`)
- Test: `app/test/fees.test.ts`; update `app/test/spend.test.ts` and keep its balance-drop test for the baseline

**Interfaces:**
- Produces: `recordFee(p: { address: string; txHash: string; microCcd: bigint; at: Date }): void` and `feesPaidBy(address: string): bigint`. Both use a table `fees (tx_hash TEXT PRIMARY KEY, address TEXT, micro_ccd TEXT, at TEXT)`. The amount is stored as text so bigint values stay exact.
- Fee rule: for an unsponsored call, the sender pays the subject `cost` of its finalized summary. For a sponsored call, the sponsor pays `sponsor.cost`. Confirm both field names in `node_modules/@concordium/web-sdk/lib/esm/types/blockItemSummary.d.ts` before coding.
- Owner total: `OWNER_FEES_BEFORE_LEDGER_MICRO_CCD + feesPaidBy(owner)`. Set the baseline once, when the ledger switches on, from `ownerFeesSpent(balance)` read at that moment. Check first that the owner's history shows no withdraw and no extra deposit since 23 Nov.
- Payee total: `feesPaidBy(payee)`, counted from the ledger's start. Fees before that are not counted. In the 23 Nov runs the payee paid about 21 CCD per block.

- [ ] **Step 1: Write the failing tests.** (a) A payout to the payee leaves `feesPaidBy(payee)` unchanged. (b) A sponsored call records its fee on the sponsor only. (c) The payee guard refuses at one micro CCD over 500 CCD. (d) An owner withdraw leaves the owner total unchanged. (e) `OWNER_FEE_CAP_MICRO_CCD` is `1_400_000_000n`.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement** `fees.ts`, the hook in `tx.ts`, and the `spend.ts` changes.
- [ ] **Step 4: Run the suite.** `npm test` passes, including the balance-drop test.
- [ ] **Step 5: Run `npx tsc -p tsconfig.json --noEmit`.** Exit 0.

### Task 4: SDK skeleton and deploy check

**Files:**
- Create: `sdk/index.ts`, `sdk/deploy-check.ts`, `sdk/accounts.ts`
- Modify: `app/tsconfig.json` (so `tsc` checks `sdk/` too)
- Test: `app/test/sdk-deploy-check.test.ts`

**Interfaces:**
- Produces: `createSdk(p: { client: sdk.ConcordiumGRPCWebClient; deployRecord: DeployRecord; contract: { index: bigint; subindex: bigint; moduleSha256: string } }): Sdk`. It throws before any network call when the contract index or subindex, the module hash, the network, or the chain id differs from the deploy record. `Sdk` has the groups `owner`, `payee`, `release`, and `reads`, which Tasks 5 to 7 fill in.
- Produces: `accountFor(keystoreFile: string, role: Role): Account`, which wraps `loadKeystore` and `accountOf` from `app/src/config.ts`.

- [ ] **Step 1: Write the failing tests.** A mismatched contract index throws. A mismatched module hash throws. A chain id other than `CHAIN_ID` throws. A matching record returns an `Sdk`, and the fake client records zero calls.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the suite and `tsc`.**

### Task 5: SDK owner calls

**Files:**
- Create: `sdk/owner.ts`
- Modify: `sdk/index.ts`
- Test: `app/test/sdk-owner.test.ts`

**Interfaces:**
- Produces: `type CallResult = { ok: true; txHash: string } | { ok: false; txHash: string; reason: DenyReason }`. A refused call is read with `outcomeOf` from `chain.ts`. A node rejection throws `ChainRejected`.
- Produces: `owner.deposit(amountCcd: string)`, `owner.createBlock({ payee, amountCcd, due: Date, briefHash, windowSeconds, decisionSeconds, briefText })`, `owner.approve(id)`, `owner.cancel(id)`, `owner.withdraw(amountCcd)`, `owner.appeal(id)`. Each returns `CallResult`.
- Each call runs `assertWithinCap` with its bound from `CALL_BOUNDS_MICRO_CCD` before it sends, and records its fee after it finalizes.
- `createBlock` deposits first when the free balance is short. The deposit is a separate call, and its amount is escrow, not fees.
- `createBlock` posts `briefText` to `POST /api/v1/briefs` (Task 8) only after the create finalizes with `ok: true`. A refused create posts nothing.

- [ ] **Step 1: Write the failing tests.** The `create_block` call carries the bytes from `encodeCreateBlockParams`. A refused create returns `ok: false` with the reason. The guard refuses before sending when fees plus the bound exceed the cap, and the fake records no send. A refused create posts no brief.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the suite.**

### Task 6: SDK payee calls

**Files:**
- Create: `sdk/payee.ts`
- Modify: `sdk/index.ts`
- Test: `app/test/sdk-payee.test.ts`

**Interfaces:**
- Produces: `payee.accept(blockId: number, badgeId: string): Promise<CallResult>`. It calls `POST /api/v1/attestations` (Task 8), then sends `accept_block` with the attestation it received, in one call.
- Produces: `payee.deliver(blockId: number, file: Uint8Array): Promise<CallResult>`. It computes the SHA-256, posts the file to `POST /api/v1/blocks/:id/delivery-file`, then sends `submit_delivery`. If the chain refuses, it calls `DELETE /api/v1/blocks/:id/delivery-file`. If the outcome is unknown, it keeps the file.
- Produces: `payee.appeal(blockId: number): Promise<CallResult>`, which sends `appeal` as the payee.

- [ ] **Step 1: Write the failing tests.** The attestation request comes before `accept_block`. A refused accept returns the chain's reason. A chain refusal calls DELETE. An unknown outcome does not call DELETE. An attestation is never reused across calls.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the suite.**

### Task 7: SDK release calls and reads

**Files:**
- Create: `sdk/release.ts`, `sdk/reads.ts`
- Modify: `sdk/index.ts`
- Test: `app/test/sdk-release.test.ts`

**Interfaces:**
- Produces: `release.release(id)`, `release.settle(id)`, and `release.refund(id)`, which sends `cancel_block` once the due time has passed. Each returns `CallResult` and signs with the release account. Each uses `releaseCallOptions()` from `chain.ts`, so the owner sponsors them unless `RELEASE_SPONSOR=none`.
- Produces: `reads.state()` and `reads.block(id)` from the chain (`readState`, `readBlock`), and `reads.decisions()` and `reads.receipts()` from `GET /decisions` and `GET /receipts.csv`. Reads need no key.

- [ ] **Step 1: Write the failing tests.** Release is sponsored by the owner by default. With `RELEASE_SPONSOR=none` it is not sponsored. The reads make no call that needs a key.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the suite.**

### Task 8: API keys and `/api/v1` routes

**Files:**
- Create: `app/src/api-keys.ts`, `app/src/api.ts`, `app/scripts/api-key.ts`
- Modify: `app/src/server.ts` (mount the router; move the accept route's badge steps into `checkAcceptBadge(blockId, badgeId)`, which returns a 403 refusal or an attestation input, and call it from both the accept route and the new attestation route), `app/src/config.ts` (add `API_RATE_LIMIT_PER_MINUTE = 60` as a default; the builder may change it)
- Test: `app/test/api-v1.test.ts`

**Interfaces:**
- `POST /api/v1/attestations` (scope `attest`): body `{ blockId, badgeId }`. Returns 200 with `{ badgeId, expiry, signature }`. Returns 403 when the badge fails the checks the accept route runs today (`checkBadge` and `boundToPayee`), with the same messages. Returns 404 when there is no such block.
- `POST /api/v1/briefs` (scope `store`): body `{ blockId, text }`. Returns 201 with `{ briefHash }`. Returns 400 for empty text or text over `BRIEF_MAX_CHARS`. Returns 404 for an unknown block. Returns 409 when the SHA-256 of the text differs from the block's brief hash.
- `POST /api/v1/blocks/:id/delivery-file` (scope `store`): raw body, required header `X-Delivery-Sha256` (64 hex characters). Returns 201 with `{ sha256 }`. Returns 413 above `MAX_DELIVERY_BYTES`, 400 when the header does not match the body, and 409 when the block is not Accepted (`WrongStatus`) or is past due (`DuePassed`).
- `DELETE /api/v1/blocks/:id/delivery-file` (scope `store`): header `X-Delivery-Sha256`. Removes the file and returns 204 when no block uses it. Returns 409 when one does.
- Authentication: `Authorization: Bearer <key>`. Returns 401 when the key is missing, unknown, or revoked. Returns 403 when its scope is missing. Returns 429 over `API_RATE_LIMIT_PER_MINUTE`.
- `scripts/api-key.ts create --name <n> --scope <attest|store>` prints the key once and stores only its hash. `list` and `revoke <name>` are also supported.

- [ ] **Step 1: Write the failing tests** for each refusal above, plus: 20,000 characters with accents accepted and 20,001 refused; a file of 5,242,880 bytes accepted and 5,242,881 refused with 413; a refused delivery's file removed by DELETE when unused, and kept with 409 when used; a key with only `store` refused on `/attestations` with 403.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.** Do not change the accept route's responses. The existing tests in `api.test.ts` must still pass.
- [ ] **Step 4: Run the suite.**

### Task 9: Live testnet run (after 9 Dec and owner approval)

**Files:**
- Create: `app/scripts/sdk-smoke.ts` (with `--plan`, which reads the chain and sends nothing, as `smoke-v3.ts` does)
- Test: `app/test/sdk.live.test.ts` (runs only with `LIVE_CHECKS=1`)

- [ ] **Step 1: Plan run.** `npx tsx scripts/sdk-smoke.ts --plan` prints the calls, their bounds, and the owner total against the 1,400 CCD cap. It sends nothing.
- [ ] **Step 2: Run with owner approval.** Create (owner SDK), accept (payee SDK, attestation from `/api/v1`), deliver (payee SDK, file through `/api/v1`), a judged ruling from the judge worker (`app/src/judge-main.ts`) with the approved testnet judge model (`gemini-4-hydrogen` on 23 Nov; DeepSeek V4.1 Flash on Nebius from 8 Dec 2026), and release (release SDK, owner-sponsored). Each call runs `assertWithinCap` first.
- [ ] **Step 3: Record results.** Each call's fee from the ledger, the owner total, and the payee total, in `docs/e2e-results.md`.

### Task 10: Regression and docs

- [ ] **Step 1:** `npm test` and `npx tsc -p tsconfig.json --noEmit` in `app/`. Expected: both pass.
- [ ] **Step 2:** `cargo test --no-fail-fast` in `contract/`. Expected: 118 pass, since the contract does not change.
- [ ] **Step 3:** Read-only check of the owner and payee pages with the agent-browser skill. They load state and the decision list. Any chain write needs the owner's approval first.
- [ ] **Step 4:** Update `README.md` and `docs/go-live.md` for the two fee caps and API keys. Add `docs/api.md` for the `/api/v1` routes and their error codes.
