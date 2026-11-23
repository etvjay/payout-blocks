# Live badge check

Checked on 21 Nov 2026 against the Concordium Agent Registry on testnet. The check only reads.

Command: `cd app && LIVE_CHECKS=1 node --import tsx --test test/badge.live.test.ts`. The full log is in the git-ignored workspace at `.superpowers/sdd/2026-11-21-production-payout-blocks/task5-live.log`.

## Result on 22 Nov 2026 (before the live run)

The registry now answers `badge_valid: true` for our agent badge `JyP9VsLzkvyGx1Ti9UY4V` (testnet, status Active), and `checkBadge` returns valid. The check was run again at the start of the live run, with `cd app && LIVE_CHECKS=1 node --import tsx --test test/badge.live.test.ts`. The log is in the git-ignored workspace at `.superpowers/sdd/2026-11-22-payout-blocks-v2/logs/task14-badge-check.log`. The cause of the change is not recorded in this repository.

## Result on 21 Nov 2026 (kept as the earlier record)

| Badge | Registry answer | checkBadge result |
| --- | --- | --- |
| `JyP9TwhskJ6cKHDzW23Yj` (another project's agent) | badge_valid true, network testnet, on-chain status Active | valid |
| `JyP9VsLzkvyGx1Ti9UY4V` (our agent) | badge_valid false, network testnet, on-chain status Active | not valid: "no agent_uri set on chain — the agent has no card to check" |

One test passed. `checkBadge` agrees with the registry's own fields for both badges.

On 21 Nov our badge was invalid until an agent card was published at a public URL and set on chain. On 22 Nov the registry showed it valid.

## Endpoint

`GET https://agent-registry-mcp.concordium.com/v1/badge-check/<id>`. The `check-badge/<id>?network=testnet` path returned the same answer for the valid badge.
