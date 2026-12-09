# x402 Paid Record Read Implementation Plan

> **For agentic workers:** the route is superpowers:executing-plans, inline, as the owner decided on 9 Dec 2026 (see Execution). Steps use checkbox (`- [ ]`) syntax for tracking.

**Execution method:** superpowers:executing-plans, inline, in this session, decided by the owner on 9 Dec 2026.

**Goal:** Serve the stored record of a final block on Concordium testnet for a fixed 0.1 CCD x402 payment, with the sponsor key held only by a separate facilitator process.

**Architecture:** One GET route in the existing Express server. Without a payment it answers 402 with requirements, and 404 when the block has no receipts row. With a payment it checks the envelope, verifies and settles through a loopback facilitator (the only holder of the sponsor key), confirms the transfer on chain, and serves the record. Payment keys (sender and nonce) are stored in SQLite, so each payment settles once and serves once. The payer's client signs with the payee key from the keystore.

**Tech Stack:** TypeScript run by tsx, Express 5.3.0, node:sqlite, node:test, @concordium/web-sdk 12.0.3, @x402/core 2.32.0, @x402/concordium 2.32.0 (exact pins).

**Spec:** `docs/superpowers/specs/2026-12-09-x402-paid-record-read-design.md` (approved as written, 9 Dec 2026).

## Global Constraints

- Network: `ccd:4221332d34e1694168c2a0c0b3fd0f27` (CHAIN_ID). Testnet only. The facilitator and the record route refuse any other network.
- Scheme `exact`, asset `CCD`, amount `100000` micro CCD, `x402Version` 2, `maxTimeoutSeconds` 120.
- payTo is the owner account, `admin` in `deploy/testnet-v3.json` (credential 0). Route: `GET /api/v1/records/:blockId`.
- Headers: `PAYMENT-REQUIRED`, `PAYMENT-SIGNATURE`, `PAYMENT-RESPONSE`.
- The facilitator binds 127.0.0.1 only and loads only the sponsor key file (fields `address` and `signingKeyHex`, mode 0600). No key or seed is printed or logged.
- The record route and its modules import no keystore loader and no key path (static test).
- The server process keeps the owner, payee, and release keys it already holds. This build adds none.
- Record fields: only those listed in Task 4.
- Waits: facilitator finalization 120 s; record server settle timeout 150 s; verify timeout 20 s.
- Pins: `@x402/core` 2.32.0, `@x402/concordium` 2.32.0, `@concordium/web-sdk` 12.0.3 (one copy in the tree).
- Each task ends with `cd app && npm test` and `npx tsc -p tsconfig.json --noEmit` (exit 0). Baseline before this build: 318 pass, 0 fail, 4 skipped.
- No commit, push, account creation, key file, server restart, facilitator start, or chain write without the owner's yes, with amounts first.
- No em dashes or en dashes in new prose.

## Review Focus

1. Server restarts after a payment is submitted but before it finalizes. A retry reads the chain by the stored hash: final gives 200 once, failed gives 402, pending gives 503 with the hash. Test: Task 9, "resumes a submitted payment after restart".
2. The facilitator answers settle with a failure and no hash (expiry passed at settle, sponsor signing failed, submission refused). The key is marked failed, the answer is 402 with that reason, and the same payload is refused afterwards. Test: Task 9, "marks a settle without a hash failed and refuses the same payload".
3. Malformed input: block id `abc`, `-1`, `1.5`, or `99999999999999999999`; a signature header that is not base64 JSON. The answer is 400, never 500, and no verify or settle call is made. Test: Task 10, "malformed block id and header answer 400 with no facilitator call".
4. A transfer finalizes as failed on chain (for example, the payee is short of funds after verify). The key is marked failed, the answer is 402 `payment_failed`, and no record is served. Test: Task 9, "marks a failed on-chain transfer failed and answers 402".
5. The facilitator's settle reply is slower than the finalization wait. The record server's settle timeout must exceed the 120 s wait, or a live payment is marked failed while it may still land. Test: Task 2, "settle timeout exceeds the finalization wait".

## File Structure

Create:
- `app/src/x402/store.ts`: payment rows and states.
- `app/src/x402/record-content.ts`: the record body from receipts and judgments.
- `app/src/x402/chain-status.ts`: transfer status by hash, read from testnet.
- `app/src/x402/facilitator-client.ts`: HTTP client for the facilitator.
- `app/src/x402/record.ts`: route logic with injected dependencies.
- `app/src/x402/facilitator.ts`: facilitator app and sponsor key loader.
- `app/src/x402-facilitator-main.ts`: facilitator process entry.
- `app/src/x402/client.ts`: payer flow (402, sign, retry).
- `app/scripts/x402-read.ts`: live payer command (payee key).
- `app/scripts/x402-sponsor-key.ts`: writes the sponsor key file.
- `app/test/x402-*.test.ts` and `app/test/x402-fixtures.ts`.
- `docs/x402-paid-read.md`.

Modify: `app/package.json` and its lock (dependencies, scripts `x402-facilitator` and `x402-read`), `app/src/config.ts`, `app/src/db.ts`, `app/src/server.ts`.

## Tasks

### Task 1: Pin dependencies and check for one SDK copy

**Files:** Modify `app/package.json`, `app/package-lock.json`.

- [ ] **Step 1: Baseline.** In `app/`, run `npm install`, `npm test`, and `npx tsc -p tsconfig.json --noEmit`. Expected: 318 pass, 0 fail, 4 skipped; tsc exit 0.
- [ ] **Step 2: Add the pins.** Add `"@x402/concordium": "2.32.0"` and `"@x402/core": "2.32.0"` to `dependencies`, then run `npm install`.
- [ ] **Step 3: Check the SDK copy.** Run `npm ls @concordium/web-sdk`. Expected: one copy at 12.0.3. A nested copy stops the task and goes to the owner.
- [ ] **Step 4: Re-run.** Expected: same test counts, tsc exit 0.

### Task 2: Constants, payment table, and the timeout ordering

**Files:** Modify `app/src/config.ts`, `app/src/db.ts`. Test: `app/test/x402-config.test.ts`.

**Produces:**
- config: `X402_PRICE_MICRO_CCD = '100000'`, `X402_ASSET = 'CCD'`, `X402_MAX_TIMEOUT_SECONDS = 120`, `X402_FINALIZATION_WAIT_MS = 120_000`, `X402_VERIFY_TIMEOUT_MS = 20_000`, `X402_SETTLE_TIMEOUT_MS = 150_000`, `X402_FACILITATOR_PORT` (env, default 3402), `X402_FACILITATOR_URL` (default `http://127.0.0.1:3402`), `X402_SPONSOR_KEY_FILE` (default `app/keys/x402-sponsor.key.json`).
- db table `x402_payments`: `key TEXT PRIMARY KEY`, `block_id INTEGER NOT NULL`, `sender TEXT NOT NULL`, `nonce TEXT NOT NULL`, `amount_micro_ccd TEXT NOT NULL`, `expires_at INTEGER NOT NULL`, `state TEXT NOT NULL`, `tx_hash TEXT`, `reason TEXT`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`.

- [ ] **Step 1: Failing tests.** `CHAIN_ID` equals the testnet id. `X402_SETTLE_TIMEOUT_MS > X402_FINALIZATION_WAIT_MS` ("settle timeout exceeds the finalization wait"). The price is `'100000'`. After `useDatabase(':memory:')` the table has the columns above.
- [ ] **Step 2: Run** `node --import tsx --test test/x402-config.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the constants and the `CREATE TABLE IF NOT EXISTS x402_payments` statement in `SCHEMA`.
- [ ] **Step 4: Run** again. Expected: PASS.

### Task 3: Payment store

**Files:** Create `app/src/x402/store.ts`. Test: `app/test/x402-store.test.ts`.

**Produces:**
```ts
type PaymentState = 'settling' | 'submitted' | 'final' | 'failed';
type Payment = { key: string; blockId: number; sender: string; nonce: string; amountMicroCcd: string; expiresAt: number; state: PaymentState; txHash: string | null; reason: string | null };
paymentKey(sender: string, nonce: string): string;                  // `${sender}:${nonce}`
insertSettling(p: Omit<Payment, 'state' | 'txHash' | 'reason'>): void; // throws when the key exists
markSubmitted(key: string, txHash: string): void;                   // only from 'settling'
markFinal(key: string): void;                                        // only from 'submitted'
markFailed(key: string, reason: string): void;                       // from 'settling' or 'submitted'
findPayment(key: string): Payment | undefined;
```

- [ ] **Step 1: Failing tests:** 'insert then find'; 'a second insert of the same key throws'; 'submitted is reachable only from settling'; 'final and failed cannot move'.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** on `db()` from `db.ts`.
- [ ] **Step 4: Run.** Expected: PASS.

### Task 4: Record content

**Files:** Create `app/src/x402/record-content.ts`. Test: `app/test/x402-record-content.test.ts`.

**Produces:**
```ts
type RecordBody = { blockId: number; payee: string; amountMicroCcd: string; status: string; path: string; decisionId: string | null; appealDecisionId: string | null; deliveryHash: string | null; briefHash: string | null; transactionHash: string; judgment: { modelId: string | null; promptVersion: string | null; temperature: number | null; evidenceHash: string | null } | null };
recordFor(blockId: number): RecordBody | undefined;
```
Rules: read `receipts` by `block_id`. `judgment` comes from a `judgments` row whose `decision_id` equals the receipt's `decision_id` or `appeal_decision_id`, otherwise null. Never read `raw_output`, `briefs`, `uploads`, or `judge_calls`.

- [ ] **Step 1: Failing tests:** 'no receipts row gives undefined'; 'the body has exactly the listed fields'; 'a judgment with another decision id gives judgment null'; 'brief text and raw model output never appear in the body' (fixture: brief text in `briefs`, `RAW-SECRET` in `judgments.raw_output`).
- [ ] **Steps 2 to 4:** Run (FAIL), implement, run (PASS).

### Task 5: Transfer status from the chain

**Files:** Create `app/src/x402/chain-status.ts`. Test: `app/test/x402-chain-status.test.ts`.

**Produces:**
```ts
type TransferState = { state: 'final' | 'failed' | 'pending' | 'unknown'; sender?: string; recipient?: string; amountMicroCcd?: string; asset?: string };
statusOf(raw: unknown): TransferState;                 // pure mapping, tested offline
transferStatus(hash: string): Promise<TransferState>;  // testnet gRPC, endpoint from config.ts
```
Reference for the mapping: `waitForFinalization` in `app/node_modules/@x402/concordium/dist/esm/index.mjs` (present after Task 1's install; around line 76).

- [ ] **Step 1: Capture two fixtures, read only.** A finalized transfer (the spike transaction `60ea97b4d61894ac93b36e3cc4e3085fd30decb770e4d065587af78429f67cb0`, 23 Nov) and an unknown hash (all zeros). Save them under `app/test/fixtures/`. No keys.
- [ ] **Step 2: Failing tests:** 'maps a finalized transfer'; 'maps a failed transaction to failed'; 'maps a known but unfinalized transaction to pending'; 'maps an unknown hash to unknown'.
- [ ] **Steps 3 and 4:** Run (FAIL), implement, run (PASS). The gRPC call itself is covered only by the live step.

### Task 6: Facilitator client

**Files:** Create `app/src/x402/facilitator-client.ts`. Test: `app/test/x402-facilitator-client.test.ts`.

**Produces:**
```ts
type FacilitatorClient = {
  supported(): Promise<{ network: string; feePayer: string }>;
  verify(payload: PaymentPayload, requirements: PaymentRequirements): Promise<VerifyResponse>;
  settle(payload: PaymentPayload, requirements: PaymentRequirements): Promise<SettleResponse>;
};
class FacilitatorUnavailable extends Error {}
createFacilitatorClient(baseUrl: string, timeouts: { verifyMs: number; settleMs: number }): FacilitatorClient;
```
Types come from `@x402/core/types`. POST bodies are `{ paymentPayload, paymentRequirements }`. A network error, timeout, non-2xx reply, or non-JSON reply throws `FacilitatorUnavailable`.

- [ ] **Step 1: Failing tests** against a local `node:http` stub on 127.0.0.1: 'supported reads the fee payer'; 'verify and settle forward the bodies'; 'a slow reply throws FacilitatorUnavailable'; 'a non-JSON reply throws FacilitatorUnavailable'; 'a refused connection throws FacilitatorUnavailable'.
- [ ] **Steps 2 to 4:** Run (FAIL), implement, run (PASS).

### Task 7: Facilitator app, sponsor key loader, and process entry

**Files:** Create `app/src/x402/facilitator.ts`, `app/src/x402-facilitator-main.ts`. Test: `app/test/x402-facilitator.test.ts`. Modify `app/package.json` (script `"x402-facilitator": "tsx src/x402-facilitator-main.ts"`).

**Produces:**
```ts
loadSponsorKey(file: string): { address: string; signingKeyHex: string };  // throws unless the mode is 0600 and both fields exist; the error never contains the key
assertTestnet(network: string): void;                                      // throws for any network but the testnet id
createFacilitator(scheme: FacilitatorScheme, network: string, feePayer: string): Express;
```
`FacilitatorScheme` is the subset of the library's facilitator scheme used here: `getExtra`, `verify`, `settle`.

Routes: `GET /supported` returns `{ kinds: [{ x402Version: 2, scheme: 'exact', network, extra: { feePayer } }] }`. `POST /verify` and `POST /settle` take `{ paymentPayload, paymentRequirements }` and return the scheme's result. A missing field answers 400. A thrown error answers 500 with `{ error }` and no key material.

Entry (`x402-facilitator-main.ts`): `assertTestnet(CHAIN_ID)`; `loadSponsorKey(X402_SPONSOR_KEY_FILE)`; signer `toConcordiumFacilitatorSigner(address, buildBasicAccountSigner(signingKeyHex), { host: new URL(GRPC_URL).hostname, port: GRPC_PORT, useTls: true, network: CHAIN_ID })`; scheme `new ExactConcordiumScheme({ signer, requireFinalization: true, finalizationTimeoutMs: X402_FINALIZATION_WAIT_MS, maxExpiryOffsetSeconds: X402_MAX_TIMEOUT_SECONDS })` from `@x402/concordium/exact/facilitator`; listen on `127.0.0.1` at `X402_FACILITATOR_PORT`. It logs the address and port only.

- [ ] **Step 1: Failing tests:** 'loadSponsorKey refuses a file that is not mode 0600'; 'a missing field is refused'; 'the error text never contains the key'; 'assertTestnet refuses the mainnet id'; 'GET /supported lists the fee payer'; 'POST /verify forwards to the scheme'; 'a missing body field answers 400'; 'a thrown scheme error answers 500 without key material'.
- [ ] **Steps 2 to 4:** Run (FAIL), implement, run (PASS).

### Task 8: Library checks without the chain

**Files:** Create `app/test/x402-fixtures.ts`, `app/test/x402-library.test.ts`.

**Produces (tests only):** `signedPayment({ senderKeyHex, sender, payTo, amountMicroCcd, sponsor, nonce, expiry, network })` builds a client payload offline, the way the library's client does: `Transaction.transfer`, then `addMetadata`, `addSponsor`, `Transaction.sign`, `Transaction.toJSON`, with BigInt values made JSON-safe. Keys are fixed test values, not account keys. The fake facilitator signer returns the sponsor address and throws 'offline' from `getAccountInfo`, so any check that needs the chain fails loudly.

- [ ] **Step 1: Failing tests**, each asserting the library's invalid reason: 'sponsor in the payload differs from feePayer' gives `sponsor_mismatch`; 'sender is the sponsor' gives `sponsor_as_sender`; 'expiry in the past' gives `transaction_expired`; 'expiry 600 s ahead with maxTimeoutSeconds 120' gives `expiry_too_far_in_future`; 'feePayer not held here' gives `fee_payer_not_managed_by_facilitator`.
- [ ] **Step 2:** Run. If the library returns a different reason, read its source before changing an expectation.
- [ ] **Steps 3 and 4:** Pass. Signature and preflight checks need account info, so they are live-only (step L5).

### Task 9: Record route logic

**Files:** Create `app/src/x402/record.ts`. Test: `app/test/x402-record.test.ts`.

**Produces:**
```ts
type Answer =
  | { status: 200; body: RecordBody & { payment: { network: string; transactionHash: string } }; paymentResponse: { success: true; transaction: string; network: string; payer: string } }
  | { status: 402; body: { error: string; reason?: string }; paymentRequired?: PaymentRequired }
  | { status: 400 | 404 | 503; body: { error: string; transactionHash?: string } };
type RecordDeps = {
  facilitator: FacilitatorClient;
  chain: (hash: string) => Promise<TransferState>;
  recordFor: (blockId: number) => RecordBody | undefined;
  store: { findPayment; insertSettling; markSubmitted; markFinal; markFailed };  // Task 3 functions
  requirementsFor: (feePayer: string) => PaymentRequirements;                     // fixed price, payTo, asset, network
  now: () => Date;
};
createRecordHandler(deps: RecordDeps): (input: { blockId: number; signatureHeader: string | undefined; requestUrl: string }) => Promise<Answer>;
```

Flow, in this order:
1. No receipts row: 404. No payment is asked and no facilitator call is made.
2. No `PAYMENT-SIGNATURE`: call `supported()` for the fee payer (failure gives 503), then answer 402 with `PAYMENT-REQUIRED` data (`resource.url` is `requestUrl`, `accepts` holds the requirements).
3. Header is not base64 JSON: 400.
4. Identical requests in flight share one result. The in-flight entry is set before any later step.
5. The envelope's `resource.url` pathname must equal `/api/v1/records/${blockId}`: 402 `resource_mismatch`.
6. `accepted` must match the issued requirements (scheme, network, asset, amount, payTo, maxTimeoutSeconds, extra.feePayer): 402 `requirements_mismatch`.
7. Stored key: `final` gives 402 `payment_already_used`. `failed` gives 402 with its reason. `settling` with no request in flight gives `markFailed('settle_interrupted')` and 402. `submitted` goes to step 11.
8. `verify`: unreachable gives 503 and stores nothing. Invalid gives 402 with `invalidReason` and stores nothing.
9. `insertSettling`, with `expiresAt` from `signedTransaction.header.expiry`. Then `settle`. Unreachable gives 503 and the key stays `settling`. A failure with no hash gives `markFailed(errorReason)` and 402. A hash gives `markSubmitted` and step 11.
10. A failure that carries a hash goes to step 11 as well.
11. Chain check for the stored hash with `chain(hash)`:
    - `final`, with sender equal to the payload sender, recipient equal to payTo, and amount equal to the price: `markFinal`, then 200 with the record from `recordFor`, `payment` from the network and hash, and the `PAYMENT-RESPONSE` data.
    - `final` with other fields: `markFailed('on_chain_mismatch')`, then 402.
    - `failed`: `markFailed('payment_failed')`, then 402 `payment_failed`.
    - `pending`: 503 with the hash.
    - `unknown` and now at or past `expiresAt`: `markFailed('not_submitted')`, then 402.
    - `unknown` before `expiresAt`: 503 with the hash.

- [ ] **Step 1: Failing tests** with fake deps and an in-memory database (`useDatabase(':memory:')`):
  - 'returns 404 without asking for payment when no receipts row exists'
  - 'answers 402 with requirements when no payment is sent'
  - 'answers 503 when supported() is unreachable and no payment is sent'
  - 'answers 400 for a signature header that is not base64 JSON'
  - 'refuses an envelope that names another block (402 resource_mismatch, no verify)'
  - 'refuses requirements that differ from the issued ones (402 requirements_mismatch, no verify)'
  - 'returns the verify reason and stores no key when verify is invalid'
  - 'answers 503 and stores no key when verify is unreachable'
  - 'settles once and serves the record with PAYMENT-RESPONSE data'
  - 'refuses a final key with payment_already_used and no second settle'
  - 'shares one settle and one answer between identical requests in flight' (the fake settle waits on a deferred promise)
  - 'marks a failed on-chain transfer failed and answers 402'
  - 'marks a settle without a hash failed and refuses the same payload'
  - 'keeps the key settling when the facilitator is unreachable at settle, then answers 402 settle_interrupted'
  - 'resumes a submitted payment after restart' (final gives 200 once, failed gives 402, pending gives 503 with the hash, unknown past expiry gives 402 `not_submitted`)
  - 'refuses a final transfer whose on-chain amount differs (402 on_chain_mismatch)'
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement steps 1 to 11.
- [ ] **Step 4:** Run. Expected: PASS. Then `npm test`.

### Task 10: Route wiring, default wiring, and static checks

**Files:** Modify `app/src/server.ts`. Create the default wiring in `app/src/x402/record.ts`. Test: `app/test/x402-api.test.ts`, `app/test/x402-static.test.ts`.

- Register `GET /api/v1/records/:blockId` with `route(...)`. Reuse `blockIdOf(req, res)`, which refuses anything that is not a whole, safe integer with 400. Pass the `PAYMENT-SIGNATURE` header and the absolute request URL to the handler. Set `PAYMENT-REQUIRED` on a 402 with no payment and `PAYMENT-RESPONSE` on a 200. Every other answer is JSON.
- `record.ts` exports the default handler, built from the real facilitator client (URL and timeouts from config), `transferStatus`, `recordFor`, the store, the owner address (`loadDeployRecord().admin`), and the library's server scheme for requirements. It also exports `useRecordDeps(partial)`, the same pattern as `useServerDeps`, so tests can swap in fakes.

Tests (`x402-api.test.ts`, the same harness as `api.test.ts`: listen on port 0 on 127.0.0.1, then fetch):
- 'GET record answers 404 for a block with no receipts row'
- 'GET record answers 402 whose PAYMENT-REQUIRED header decodes to amount 100000, asset CCD, the owner payTo, and the fee payer'
- 'GET record answers 200 with PAYMENT-RESPONSE after a settled payment'
- 'malformed block id and header answer 400 with no facilitator call' (ids `abc`, `-1`, `1.5`, `99999999999999999999`; a non-base64 signature header)

Static tests (`x402-static.test.ts`):
- 'record modules import no keystore loader and no key path': `record.ts`, `record-content.ts`, `store.ts`, `chain-status.ts`, `facilitator-client.ts`, and `server.ts` do not contain `loadKeystore`, `KEYSTORE_FILE`, `accountOf`, `X402_SPONSOR_KEY_FILE`, or `sponsor-key`.
- 'the facilitator listens on 127.0.0.1 only': `x402-facilitator-main.ts` calls `listen` with `'127.0.0.1'`.

- [ ] **Step 1: Failing tests** as listed.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.

### Task 11: Payer flow and live command

**Files:** Create `app/src/x402/client.ts`, `app/scripts/x402-read.ts`. Test: `app/test/x402-client.test.ts`. Modify `app/package.json` (script `"x402-read": "tsx scripts/x402-read.ts"`).

**Produces:**
```ts
payForRecord(opts: { url: string; createPayload: (requirements: PaymentRequirements) => Promise<{ x402Version: number; payload: unknown }> }): Promise<{ status: number; body: unknown; paymentResponse?: unknown }>;
```
Flow: GET the URL. On a 402, decode `PAYMENT-REQUIRED`, take `accepts[0]`, call `createPayload(accepted)`, assemble `{ x402Version, resource: required.resource, accepted, payload }`, GET again with `PAYMENT-SIGNATURE`, and decode `PAYMENT-RESPONSE` if present. A first answer other than 402 is returned as is.

Live command: `npm run x402-read -- <blockId>`. It builds the payee signer from the keystore (`accountOf(loadKeystore(), 'payee')`) and creates `new ExactConcordiumScheme({ accountAddress, signer }, { grpcUrl, useTls: true })` from `@x402/concordium/exact/client`, where `grpcUrl` is the GRPC_URL host with GRPC_PORT. It prints the status, the record, the transaction hash, and a CCDExplorer transaction link. It prints no key.

- [ ] **Step 1: Failing tests:** 'payForRecord completes the 402 round trip against the test server, using a fake facilitator'; 'a first answer that is not 402 is returned unchanged'; 'a 402 without accepts throws'.
- [ ] **Steps 2 to 4:** Run (FAIL), implement, run (PASS). The live command runs only at step L4.

### Task 12: Sponsor key file writer

**Files:** Create `app/scripts/x402-sponsor-key.ts`. Test: `app/test/x402-sponsor-key.test.ts`.

**Produces:**
```ts
buildSponsorKeyFile(seedHex: string, credNumber: number, address: string): { address: string; signingKeyHex: string };  // key from ConcordiumHdWallet.fromHex(seedHex, 'Testnet').getAccountSigningKey(0, 0, credNumber)
writeSponsorKeyFile(file: string, content: { address: string; signingKeyHex: string }): void;  // refuses an existing file; mode 0600
```
CLI: `tsx scripts/x402-sponsor-key.ts <address>`. It reads the seed from the keystore that `KEYSTORE_FILE` names, derives credential 5, and writes the file to the path that `X402_SPONSOR_KEY_FILE` names. Before writing, it checks with a read-only `getAccountInfo` that the account exists on chain. It prints the file path and the address only.

- [ ] **Step 1: Failing tests** (temp directory, test seed `'42'.repeat(32)`): 'writes a file with mode 0600'; 'refuses to overwrite an existing file'; 'derives a different key for each credential number'; 'the file holds only address and signingKeyHex'.
- [ ] **Steps 2 to 4:** Run (FAIL), implement, run (PASS).

### Task 13: Docs and ledger

**Files:** Create `docs/x402-paid-read.md`. Ledger entries go in the git-ignored SDD ledger.

- [ ] **Step 1:** Write the doc: how to start the facilitator and the server (`RELEASE_LOOP=off`), the payer command, the answers from Task 9, and the known gaps.
- [ ] **Step 2:** Add ledger entries for each task and each live step, with UTC times.

### Task 14: Verification before handoff

- [ ] **Step 1:** `cd app && npm test`. Expected: 0 fail; the count is 318 plus the new tests. Report the exact numbers.
- [ ] **Step 2:** `cd app && npx tsc -p tsconfig.json --noEmit`. Expected: exit 0.
- [ ] **Step 3:** `grep -nP "\x{2014}|\x{2013}"` over the new and changed files. Expected: no matches.
- [ ] **Step 4:** `git status` and `git diff --stat` for the review. No commit.

## Where the Live Steps Run

The worktree has no `app/data` or `app/keys` (both git-ignored), so the live steps set the existing overrides to the main tree's files: `DB_FILE` (`/home/ubuntu/payout-blocks/app/data/payout-blocks-v3.sqlite`) and `KEYSTORE_FILE` (`/home/ubuntu/payout-blocks/app/keys/testnet.keystore.json`). `X402_SPONSOR_KEY_FILE` points at `/home/ubuntu/payout-blocks/app/keys/x402-sponsor.key.json`. The deploy record is tracked, so the worktree copy serves.

Owner decision (9 Dec 2026): the branch stays unmerged until the live proof. Landing it (commit and merge) needs its own yes.

## Live Steps (each needs its own yes, amounts first)

- **L1. Create credential 5.** The payout-blocks keystore holds the identity object. Adapt the credential flow in `app/spike/accounts.ts` to read that keystore (`KEYSTORE_FILE`) instead of the spike keystore, then create credential 5. Cost: the credential deployment fee (measured at the step) and funding from the testnet drop (the amount is stated at the yes; the faucet amount conflict, 20,000 or 2,000 CCD, is still open). Target: at least 10 CCD in the sponsor account, enough for one read with margin.
- **L2. Write the sponsor key file** (`app/keys/x402-sponsor.key.json`, mode 0600). No chain write.
- **L3. Start the facilitator and restart the record server** with `RELEASE_LOOP=off`, on ports 3402 and 3000 at 127.0.0.1, with the overrides in Where the Live Steps Run. The first start adds the additive `x402_payments` table to the live database. The demo server is down, so this needs a yes.
- **L4. One paid read of block 4** with the payee key. Amount: 0.1 CCD to the owner account, plus sponsor energy (about 5 to 7 CCD, re-measured). Checks on CCDExplorer: the transaction is finalized, the sender is the payee account, the recipient is the owner account, the amount is 100000 micro CCD, and the sponsor paid the energy. Record the sponsor balance change and the time from 402 to 200. Then repeat the same payment: expect 402 `payment_already_used` and no second transfer.
- **L5. Bad-signature check.** One payload with a changed signature byte, sent to the facilitator. Expect refusal at verify and no settle. No CCD is spent.

## Known Gaps (carried into the handoff)

- A reply lost after a settle that landed makes the payer pay again (Review Focus 2, and the design's known gap).
- Blocks 0 to 2 have no receipts rows, so they stay unreadable.
- Testnet only. This build's sponsor is the payer's own second account, a demo model. Outside payers wait on the public design's sponsor decision.

## Self-Review

- Spec coverage: the route and the 402 requirements (Tasks 9 and 10); the payment rules and replay (Tasks 3 and 9); the facilitator and sponsor key (Tasks 7 and 12); the record content (Task 4). The design's 15 failure rows map to the Task 9 tests, the Task 8 library checks, and step L5 for the bad signature. Live checks: L4 and L5.
- Types: `Answer`, `RecordDeps`, `Payment`, `TransferState`, `FacilitatorClient`, and the store functions use the same names in every task that uses them.
- Review Focus: each of the five lines names its test in the owning task.
- Proportion: this plan states interfaces and test names, with no function bodies.

## Execution

Owner decision (9 Dec 2026, AskUser): executing-plans, inline, in this session, test first, with an in-session review after each task. Progress reports after Tasks 5, 8, 10, and 14. Live read cut-off: 21:00 UTC. If the live read is not working by then, record the state and stop. The branch stays unmerged until the live proof and a separate yes.

The subagent-driven route is not used. It adds a fresh subagent per task, which the standing rule rules out.
