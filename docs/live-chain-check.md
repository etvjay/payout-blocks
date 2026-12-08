# Live chain check

Checked on 21 Nov 2026, about 16:10 UTC, against Concordium testnet.

Command: `cd app && npm run test:live`. The full log is in the git-ignored workspace at `.superpowers/sdd/2026-11-21-production-payout-blocks/task4-live2.log`.

The check only reads. It sent no transaction.

## Contract

- Address: `<13109,0>` on testnet, chain `ccd:4221332d34e1694168c2a0c0b3fd0f27`
- Module reference: `236bca84a547bd120977e14d45f0a76b5fd0b65be05a75fb8a2fcfc03d41d8dc`
- Init transaction: `ff9d2837e20d8a749b93cdc664e196081ba33699411332d8245fec706308e7cb`, in block 51108444
- Admin (owner): `44Rt6Ck5ZtvHdDdjY3sH5kz2FbkxYrCWPmhaBMXY1pf9yrbegE`
- Agent: `4MMcTyrPBboJ8r6jPg1uzZNZce5z7guj1xa1QdFuoweSwXUEa2`

## Results

| Check | Result |
|---|---|
| The testnet state matches the deploy record | Pass |
| `readBlock` refuses an id the contract has not created | Pass |
| `readEvents` reads the contract events in the last 300 finalized blocks | Pass |

Three passed and none failed.

The state at the run: not paused, next id 0, no blocks, 0 micro CCD reserved.

The event scan covered blocks 51109121 to 51109468 and found no events. The init transaction logs none, and no transaction has reached this contract yet.

## Measured on testnet

- Block time: 2.0 s (600 blocks in 1,200 s).
- `readState`: 265 ms. `readBlock` reads the whole state, so it costs the same: 363 ms.
- Event scan: 96 s for 348 blocks, about 275 ms per block.
- Scan from the init block to the tip, first run: 245 s for 891 blocks (log `task4-live.log`). Its cost grows with chain age, so the live check reads the last 300 blocks. A new receipts cache no longer makes this scan from the init block (since 8 Dec 2026).
- Fetching one block's events: 157 ms when run alone, 29 ms with 8 running at once (one probe, 21 Nov).

## Not covered yet

- Real events from this contract. Task 8 sends the end-to-end transactions and checks the events they log. Until then, event decoding is covered only by mocked tests.
- Refused calls on chain with the production module. The mocked tests cover the reject mapping only.

## v2 read-only check (22 Nov 2026)

Task 8 of the v2 plan. Command: `cd app && LIVE_CHECKS=1 node --import tsx --input-type=module`, calling `outcomeOf` on six v1 transactions of contract `<13109,0>`. The check only reads. It sent no transaction.

| v1 transaction | Event | Result |
|---|---|---|
| `7656c2b7` | Deposited | Decoded, 6,000,000 micro CCD |
| `0d6062a7` | BlockCreated (block 3) | Decoded |
| `0d25f3db` | BlockAccepted (block 0) | Decoded |
| `080a8424` | DeliverySubmitted (block 0) | Decoded |
| `1a1a6e3a` | ReleaseApproved (block 0) | Decoded |
| `4b408eac` | PausedChanged | Decoded |
| `11ce4ed3` | Released (block 0) | Not decoded: `contract data ends early at byte 81` |

The events that did not change in v2 decode the same way. The v1 `Released` event has no `path` or `decision_id` field, so the v2 decoder reads past its end. That is expected. The v2 app reads only v2 logs, from the v2 init block on.

Not covered by this check: the v2 events (Denied, DecisionRecorded, and the rest) and v2 refusals. No v2 transaction exists until the testnet deploy in Task 9.
