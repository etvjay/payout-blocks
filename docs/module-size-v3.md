# Module size and deploy estimate, v3

Measured 23 Nov 2026 on the v3 contract source after the empty-delivery fix (`contract/src/lib.rs`, SHA-256 `9ba52d1b36107a35a7a305551565af49a5c6954a2b00e756134c75990423faa1`). Nothing has been deployed.

## Final builds

| Build | Size (bytes) | SHA-256 | File |
|---|---|---|---|
| v3, embedded schema (proposed for the deploy) | 82,721 | 75b3acc81ad75f114ea54afd7680a8a7b5559b60fcf5375c80d401de336236e2 | `contract/concordium-out/module.wasm.v3` |
| v3, no embedded schema (`--no-schema-embed`) | 81,014 | 8334b79e584aa84e51f44efee682a81f41a2b3f88de76c8c3086431115c689e1 | `contract/concordium-out/module-v3-noschema.wasm` |

The schema adds 1,707 bytes. Two builds of the embedded version on 23 Nov gave the same SHA-256.

## Reference builds

| Build | Size (bytes) | SHA-256 | Notes |
|---|---|---|---|
| v3, before the empty-delivery fix (22 Nov) | 82,622 | 476be4f0cb2ca11ce7791b39225b31565ccab6c75b82694bed4cbe858669d4f1 | Not deployed. Replaced by the embedded build above. |
| v2, deployed | 82,670 | a8f30d115f6ee658397adc447fce85facb9cc9b09c785fe6204da1bdb389b16b | `contract/concordium-out/module.wasm.v2` |
| v1, deployed | 37,148 | not recorded | `contract/concordium-out/module.wasm.v1` |
| v3 at Task 2 | 64,265 | not kept | build size in the ledger |
| v3 at Task 3 | 69,791 | 8b7df495d54941c7b7b7190fdaacec3c386f4985fe2d7d310497f08ff4ad2d0a | Task 3 build, overwritten later |

## Deploy estimate

- The v2 module deploy cost 705.315792 CCD for 82,670 bytes on 22 Nov 2026. That is 0.008532 CCD per byte (see `docs/e2e-results.md`).
- Assumption: the cost is linear in module size, and the fee level stays at its 22 Nov value.
- The v1 module deploy cost about 152 CCD for 37,148 bytes on 21 Nov, which is 0.004092 CCD per byte. The per-byte cost doubled in one day. The cause is not checked, so a change before the deploy would move these numbers.

| Build | Size (bytes) | Estimated deploy (CCD) |
|---|---|---|
| embedded schema | 82,721 | 705.75 |
| no embedded schema | 81,014 | 691.19 |

Init cost 8.63 CCD in v2. The v2 smoke run cost 95.06 CCD. The whole v2 run cost 1,852.76 CCD over 72 transactions. Outside the deploy, the average was 16.16 CCD per transaction.

Budget check (23 Nov): deploy 705.75 + init 8.63 + smoke 95.06 = 809.44 CCD, under the approved cap of 850 CCD. This estimate is linear from v2's measured fee. The deploy's own fee is the figure that counts.
Measured on 23 Nov (05:39 UTC): deploy 759.50 CCD (energy 91,153) and init 9.52 CCD (energy 1,142), 769.02 CCD in all. The cost per energy unit is now about 8,333 micro CCD, against about 7,743 for v2, so the estimate above was low. Scaled to the new cost, the v2 smoke run would cost about 102 CCD, and the total would be about 871 CCD, over the 850 CCD cap. The owner raised the cap to 900 CCD (about 05:50 UTC), then to 1,000 CCD (about 06:14 UTC) so the run could finish, and then to 1,200 CCD (23 Nov, after judge B) for the remaining owner-paid calls. Run 1 started at 06:00:14 UTC under a 110 CCD limit on the owner's fees (src/spend.ts, checked before each call). Owner fees, not counting the 50 CCD deposit, were 991.15 CCD after judge B: deploy and init 769.02, run 1 115.00, run 2 89.05, judge B 18.09. About 208.85 CCD is left under the 1,200 CCD cap. Calls cost more as blocks build up in the one state entry: judge A's registration cost 8.03 CCD on an empty state, and judge B's cost 18.09 CCD. The 1,200 CCD cap covers the remaining owner-paid calls: the Task 19 live runs and the 72-hour pause test. The guard in src/spend.ts checks each call before it is sent, and stops any call that would take the fees over the cap.

## Commands

- Build, not verifiable: `cd contract && cargo concordium build --out concordium-out/module.wasm.v3`
- Build without the embedded schema: `cargo concordium build --no-schema-embed --out concordium-out/module-v3-noschema.wasm`
- Verifiable build for the deploy: `cargo concordium build --verifiable --out concordium-out/module.wasm.v3`. It runs in Docker with the image `concordium/verifiable-sc-wasm32v1:1`. Docker 29.1.3 is installed. The image is not pulled yet. The owner approved the embedded build, so this build is not planned for the deploy.
