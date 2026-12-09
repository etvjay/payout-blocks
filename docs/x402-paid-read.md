# x402 paid record read

Status (9 Dec 2026): merged into `payout-blocks` (merge `d5683a1`) and pushed. Built and tested offline: 415 tests, 411 pass, 4 skipped, 0 fail. The live steps ran on testnet on 9 Dec 2026: L1 to L4 (sponsor funded and key file written, facilitator and record server started, one paid read of block 4). L5 checked the sender signature in verify mode only, with no settlement. Testnet only.

A payer pays 0.1 CCD to the owner account to read one block's record. The payment uses the x402 flow with Concordium's `exact` scheme. The sponsor account pays the transfer's energy, so the payer pays only the price.

## How a read works

1. `GET /api/v1/records/<blockId>` with no payment header returns 402. The `PAYMENT-REQUIRED` header names the price (100000 micro CCD, which is 0.1 CCD), the owner account as the payee, and the sponsor account as the fee payer.
2. The payer signs a CCD transfer from its own account with those requirements.
3. The payer repeats the request with a `PAYMENT-SIGNATURE` header. The record server checks the payment, has the facilitator verify and settle it, and reads the transfer from the chain.
4. A final transfer with the issued sender, recipient, and amount returns 200. The body holds the record. The `PAYMENT-RESPONSE` header holds the transaction hash.

The record holds the block's receipt, the metadata of the judgment that decided it, and the payment's network and transaction. It leaves out the brief text, the delivery file, the raw model output, and the judge state.

## Parts

| Part | Start command | Holds |
|---|---|---|
| Record server | `npm start`, port 3000 on 127.0.0.1 | The keystore for its other routes. The record route reads no key. |
| Facilitator | `npm run x402-facilitator`, port 3402 on 127.0.0.1 | The sponsor key file only. |
| Payer | `npm run x402-read -- <blockId>` | The payee key, read from the keystore. |
| Sponsor key writer | `npm run x402-sponsor-key -- <address>` | Reads the keystore seed and writes the key file. |

## Runbook for the live steps (run on 9 Dec 2026; each step needed the owner's yes)

1. **Fund the sponsor (L1).** Create credential 5 under the payout-blocks identity and fund it. The owner sets the amounts at the yes.

2. **Write the sponsor key file (L2).**

   ```
   KEYSTORE_FILE=<keystore> X402_SPONSOR_KEY_FILE=<key file> npm run x402-sponsor-key -- <sponsor address>
   ```

   The writer makes one read-only chain call. It refuses an existing file. It writes nothing unless the account's credential at on-chain index 0 lists credential 5's public key from this keystore. It prints the file path and the address only. The default key file is `app/keys/x402-sponsor.key.json`, which is git-ignored and must be mode 0600.

3. **Start the facilitator (L3).**

   ```
   X402_SPONSOR_KEY_FILE=<key file> npm run x402-facilitator
   ```

   It refuses a key file that is not mode 0600, and any network but testnet. It listens on 127.0.0.1 only, on `X402_FACILITATOR_PORT` (default 3402).

4. **Restart the record server with the release loop off (L3).**

   ```
   RELEASE_LOOP=off DB_FILE=<database> KEYSTORE_FILE=<keystore> npm start
   ```

   `RELEASE_LOOP` must be `on` or `off`. The first start adds the `x402_payments` table to the database. Run one record server per database, because the in-flight lock lives in that process.

5. **Pay for a record (L4).**

   ```
   RECORD_SERVER_URL=http://127.0.0.1:3000 KEYSTORE_FILE=<keystore> npm run x402-read -- <blockId>
   ```

   It prints the status, the body, the payment transaction hash, and its CCDExplorer link.

## Answers

| Status | Body | When |
|---|---|---|
| 200 | the record, plus `payment` with `network` and `transactionHash` | The transfer is final, with the issued sender, recipient, and amount. The `PAYMENT-RESPONSE` header carries the hash. |
| 402 | `payment_required`, plus a `PAYMENT-REQUIRED` header | No `PAYMENT-SIGNATURE` header. Only this answer carries requirements. |
| 400 | `malformed_payment` | The header does not decode to a complete payment. No facilitator call is made. |
| 404 | `record_not_found` | No receipts row exists for the block. |
| 402 | `resource_mismatch` | The payment names another block's record URL, or its stored key belongs to another block. |
| 402 | `requirements_mismatch` | The payment accepted other requirements than the ones issued for this request. |
| 402 | `payment_already_used` | A finalized payment has this sender and nonce. |
| 402 | `payment_invalid`, with `reason` | The facilitator refused the payment at verify, for example with `transaction_expired`. |
| 402 | `payment_failed`, with `reason` | When settle returns no hash, the reason is the facilitator's error reason, or `settle_failed` if it gives none. `payment_failed` means the transfer failed on chain. `on_chain_mismatch` means the chain shows another sender, recipient, or amount. `not_submitted` means the transfer was never seen and its expiry has passed. `settle_interrupted` means a settle was cut short. |
| 503 | `payment_in_progress` | A second payload for a payment already in flight. Nothing changes. |
| 503 | `payment_pending`, with `transactionHash` | The transfer is submitted but not final, or the chain read failed. Retry the same request. The route reads the chain again and settles nothing new. |
| 503 | `facilitator_unavailable` | The facilitator timed out, returned an error status, or sent an unreadable reply. Before a settle, retry the same request. After a settle attempt, the next request answers 402 `payment_failed` with `settle_interrupted`, and the payer signs a new payment. |

## Payment rules

- A payment is keyed by its sender account and nonce. Once it is finalized, every later request with it answers `payment_already_used`.
- The payment must name this block's record URL.
- The payment must accept the requirements issued for the request, fee payer included.
- The requirements set a 120 second timeout. The facilitator refuses an expiry more than 600 seconds ahead.
- The library checks expiry, recipient, amount, the sender's signature, and a preflight simulation. It does not check replays or the block, so the route does.

## Known gaps

- If the 200 reply is lost after the transfer lands, a retry answers `payment_already_used`. The same happens if the record server stops after it sends a settle but before it saves the transaction hash; that payment is then marked `settle_interrupted`. In both cases the payer must sign a new payment, and the first transfer stays on chain.
- A finalized transfer whose outcome this SDK cannot read answers 503 `payment_pending` and stays submitted. An operator must check it by hand.
- The facilitator listens on loopback and checks no caller. Any process on this machine can call it, but it settles only a payment that the payer signed.
- Blocks 0 to 2 have no receipts rows, so the route answers `record_not_found` for them.
- Testnet only. The sponsor is credential 5 of the operator's own seed. That is a demo model. An outside payer would need a sponsor decision first.
- Sponsor energy: the 23 Nov spike paid 5.17 CCD of energy for one transfer. The L4 read on 9 Dec paid 6.245483 CCD. Energy on mainnet is not measured.
- The `NOT_FOUND` reply for an unknown transaction hash is modeled from a test fixture. The live steps on 9 Dec did not reach it.
- The sender-signature check ran only against the live chain. On 9 Dec, L5 (verify only, no settlement) refused a changed signature with `invalid_sender_signature`. A first L5 attempt returned a gateway fault (502) under the same label, so only the re-run counts. The preflight check has no separate live result.

## Facilitator API

- `GET /supported` returns `{ kinds }`, with the network and the fee payer.
- `POST /verify` and `POST /settle` take `{ paymentPayload, paymentRequirements }`. They answer 200 with the scheme's result, valid or not. They answer 400 when a field is missing, and 500 when the scheme throws. The 500 body names the route only.

## Tests

`cd app && npm test` covers the route answers, the record logic, the payment store, the library checks offline, the payer flow, the facilitator, the sponsor key writer, and the static guards that keep the keystore and the sponsor key out of the record route. The live checks are not part of `npm test`.
