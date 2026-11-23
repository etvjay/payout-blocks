# Production payout blocks: design

Status: approved 21 Nov 2026, with on-chain enforcement
Plan: docs/superpowers/plans/2026-11-21-production-payout-blocks.md (project at /home/ubuntu/payout-blocks)
Craft: commercial production (film, video and photo production houses)
Path: B now (blocks with a badge), A later (purchase orders and invoice matching)

## Problem

Freelance crew and suppliers often wait for money after the work is done. Payment waits on client funds or on an approval chain nobody tracks. The evidence:

- A Hong Kong study (Lingnan University, published 2 April 2024, 212 responses) found 62.3% had payment delays on their most recent job. This is not a UK figure.
- Bectu's 2025 survey (over 5,500 responses across film, TV, theatre, live events, fashion and broadcasting) found 37% of freelancers say late payments hurt their cash flow or put them in debt. It covers production but is cross-sector.

## Users

- Payer: the owner or production manager. Funds a project and approves deliveries.
- Payee: freelance editors, colourists, sound and VFX people, and rental suppliers.
- Finance: the production accountant, who uses receipts and a CSV export.

## Core flow (testnet, on chain)

1. The owner's agent is registered in the Agent Registry and earns the Verified by Concordium badge, backed by the owner's Concordium ID.
2. The owner deposits testnet CCD into a block contract and creates blocks. Each block has a payee account, an amount, a due date and a status. The contract reserves the amount.
3. The payee checks the agent's badge with the public badge check and accepts the block.
4. The payee submits a delivery hash (SHA-256 of the file). The contract records it.
5. The owner approves the delivery on chain. Only then can the agent call release.
6. The contract pays the payee. Each release emits an on-chain event, and the receipt is built from those events, with the transaction hash.

## What the agent may and may not do

- May: check badges, call release for approved blocks, read events, and write receipts.
- May not: create blocks, raise amounts, change payees, submit deliveries for payees, approve, or release an unapproved block. The contract refuses these calls.
- The owner can pause the contract at any time.
- An overdue block stays unpaid and triggers a reminder.

## Where Concordium is used

- Concordium ID and the Verified by Concordium badge for the owner's agent.
- The Agent Registry's public badge check, used by payees before they accept.
- A Concordium smart contract that holds the funds, enforces each step, and emits the receipt events.
- Sponsored transactions for the agent's release calls, if the spike confirms them. Otherwise the agent account holds testnet CCD for fees.
- x402 is not on the payment path. An x402 payment comes from an account, not from a contract balance, so it cannot pay out a block that the contract holds. x402 can return later as an optional paid service.

## Decision: enforcement on chain (approved 21 Nov)

The contract holds the money and enforces amounts, payees, approval and pause. This gives stronger proof and more Concordium depth. The cost is a new contract to build. My estimate is 3 to 5 extra days, which may be low for a first Concordium contract. The plan starts with a spike that tests the risky parts before we build on them.

## How it differs from nearby products

- XDC AI (per Concordium's October 2026 update): an agent payments marketplace that pairs spending limits with the badge, on mainnet. We add named payees, release on accepted delivery, due dates and production-accounting receipts.
- Payman: verified-human payments with policy checks and an audit trail, sold to banks. We sell to production houses, and payees check the badge themselves.
- Lumanu: approved payouts after business and representative checks, with usage-based fees. Its onboarding pages describe platform checks, not a portable badge. We add the badge, delivery-linked release and receipts.

The difference is thin on paper. Release on accepted delivery is the sharpest point. The buyer test below decides whether it matters.

## Path to A

A adds a purchase order per project, matches each invoice to its block and accepted delivery, and exports to accounting. Blocks become purchase-order lines.

## Build plan to 9 December (rough)

- 21 to 24 Nov: register Checkpoint 1 (due Sunday 22 Nov, 23:59 UTC). Settle the owner identity route. Run the testnet spike, with Gates A and B.
- 24 to 27 Nov: contract with tests, and deployment.
- 27 to 29 Nov: chain client and badge check.
- 30 Nov to 3 Dec: release loop, receipts, owner and payee pages.
- 3 to 5 Dec: end-to-end testnet run and negative cases.
- 6 to 9 Dec: demo video (three minutes or less), CCDExplorer link, public repository, go-live plan. Submit early, because the platform locks at the deadline.
- Cut line: if the end-to-end run is not working by 4 Dec, script the payee side and keep the payment real.

## Buyer test (first week, in parallel)

Talk to five production owners or production managers. Ask whether they would prefund a supplier block for one project. If none will, stop before building the payee side.

## Risks

- The brief asks for "an agent you already run." We build a new one. Organisers may read this strictly. You accepted this risk earlier.
- The contract is new ground for us. The 3 to 5 day estimate may be low.
- Payees need a Concordium account to receive CCD, and an account needs an identity. That is a sign-up barrier for freelancers.
- Crowded market: Lumanu, Wrapbook (payroll), Payman and XDC AI.
- Buyers may not prefund.
- Testnet only, with no fiat. PLT (stablecoin) payouts are not in the MVP. The facilitator lists PLT payments as "next."
- In the demo, the app holds the owner's key, so approval is not truly owner-signed. A production version needs approval signed in the owner's wallet.
- The testnet identity route is unconfirmed.

## Open checks (week 1)

- The owner identity route on testnet: a test provider, or the owner's own ID. The owner decides.
- One identity holding several accounts.
- Sponsored contract calls.
- A contract transferring CCD to an account (the core of the design).
- Whether missing Checkpoint 1 costs anything. The FAQ did not load.
- The organisers' view of "an agent you already run."
