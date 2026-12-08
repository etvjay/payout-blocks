# Judge network design

Status: approved as revised (23 Nov 2026), as the basis for the contract design after the 9 Dec submission. The owner approved the bond amounts. The builder check is back and the owner has answered its six points. The testnet registry entrypoint was checked with a read-only call (build step 0). Nothing is built or committed. No build before the 9 Dec submission. The v3 contract and the submitted demo stay as they are.

Builds on: docs/superpowers/specs/2026-11-22-payout-blocks-v3-design.md (v3 contract and judges). The phase 1 Business API (docs/superpowers/specs/2026-11-23-business-api-design.md) leaves judges out and comes first.

Project: /home/ubuntu/payout-blocks

## Intent and why

A block is one agreement between two parties. It holds its own rules, definitions, dimensions, clauses, and readable service levels (SLAs). Judges rule on whether delivered work meets each clause and reaches the quality the clause asks for. When every clause is met, the money moves.

v3 runs two judges that the owner operates. That shows the flow on testnet, but it is not a network others can join. This design covers how judges join, how a judge is drawn for a block, how judges are held to account, how they are paid, and how agents bring information into a block.

## The owner's description

- Businesses and freelancers join the network through the Business API, the Judgment API, and the Developer SDK, to perform actions and handle deliverables. Agents can join as well.
- A block groups commitments between parties into one unit, with its own rules, definitions, dimensions, clauses, and readable SLAs.
- The Judgment API has two roles. As a judge, it rules on whether deliverables meet the clauses. As an information carrier, it brings facts from agents into a block.
- Two parties agree on a contract. Judges rule on whether deliverables satisfy the clauses and meet the required quality. When every clause is met, the financial obligations are executed.

## Terms

- Clause: one testable term of a block. A deterministic clause (a due time, an amount) is checked by the contract. A judged clause needs a ruling.
- Dimension: one measure of quality inside a judged clause, with a minimum score. Each block defines its own.
- Ruling: a judge's answer on one judged clause, with a score per dimension, a confidence of high or low (as in v3), and an evidence hash. The contract works out the outcome.
- Panel: the judges drawn for one block. One judge in Phase A, three in Phase B.
- Pool: the registered, active judges that panels are drawn from.
- Bond: CCD a judge posts in the contract. Only missed deadlines reduce it.
- Registry: the Concordium Agent Registry (CIS-8004). Each agent's badge is a token there, with an owner account and a status. The testnet registry is at <12802,0>. The contract reads both fields itself.
- Operator: the owner account of a judge's or payee's badge in the registry. The contract reads it, not our server.

## Scope and phases

- Blocks first. Judgments and information work inside blocks. A standalone Judgment API, which a participant can call without a block, is a later step.
- Phase A: one judge per block, from a pool the owner vets. Each judge posts a bond and holds an Active badge, which the contract reads from the registry. Appeals work as in v3, with a different operator as well as a different judge.
- Phase B: a panel of three per block, drawn from three different operators. Appeals go to a fresh panel.
- Phase C (later, not designed here): judges whose model runs are attested in a trusted execution environment.

## Goals

1. A judge joins only with a bond posted from its own account and a valid badge that the contract checks.
2. Each judged clause gets its own ruling. The contract pays only when every clause has passed.
3. Each dimension is scored, and the contract compares each score with its minimum.
4. Information an agent brings into a block is attributed to the agent that sent it. A judge rules on whether it meets the clause.
5. No party picks a block's judges. Panels are drawn at random from the pool.
6. A drawn judge that leaves a judged clause of its block without a ruling by the decision deadline loses 10 CCD of its bond.
7. Clause limits, fees, and caps come from measured costs.

## Non-goals

- Standalone judgments outside a block.
- Penalties for wrong rulings. Phases A and B penalize missed deadlines only.
- Open judge sign-up. Judges join through vetting.
- Attestation of model runs (Phase C).
- Mainnet, EURQ fees, and the Verify and Access product.
- Public access. The phase 1 rules still apply: our own tools only.

## Anti-goals

- The owner gains nothing from a slash or a missed deadline. A split still pays the owner half, as in v3, which is why the trust limits list it.
- A judge never rules on a block where it is the payee, or where it sent that block's information.
- A badge, a bond, or a ruling is never presented as proof that the ruling is correct.
- The contract never claims to check a fact. It checks hashes, registry records, roles, time, and money rules.

## Constraints

- Submission is due Wed 9 Dec 2026, 23:59 UTC. The v3 contract (testnet <13128,0>) and the demo stay as submitted.
- Budget: the v3 deploy cost 769.02 CCD. A new contract needs its own deploy approval from the owner.
- Testnet only. Bonds and fees use test CCD.
- Judge keys stay with each judge's operator. The server holds no judge key.
- Rulings need our server for the files. A delivery or information file must be stored there before a judge can read it. The badge check does not need the server, since the contract reads the registry.
- The contract cannot call a model, read a web page, or check a fact. Judging runs off chain and reaches the contract as signed transactions.
- Each call reads and writes the whole contract state, and old blocks stay in it. In the v3 smoke runs, create energy rose from 1,194 to 1,728 as blocks were held.
- Each registry check is a cross-contract call, so calls cost more than in v3. A dry run of CIS-8004.agentOf used 621 to 633 energy on testnet (23 Nov). The owner accepts the higher cost.

## Approaches considered

Decided by the owner on 23 Nov 2026. Rows marked "owner, 23 Nov" were answered after the builder check.

| Decision | Options considered | Chosen | Why |
|---|---|---|---|
| Who may judge first | Vetted and bonded judges; any bonded judge; committees of three | Vetted and bonded first, then committees of three | Owner: "1 then 3" |
| Badge check for judges and payees | Our server checks and signs; the contract reads the registry | The contract reads the registry (owner, 23 Nov) | The owner accepts the higher call cost. Our server is then out of the badge path. |
| Who joins the Phase B pool | Outside operators, vetted by us; anyone who passes a test; our own operators only | Outside operators, vetted by us | Independence needs operators we do not run. |
| What a bond is slashed for | Missed deadlines only; missed deadlines and reversed rulings | Missed deadlines only | The contract can check deadlines. A reversal shows disagreement, not error. |
| Where slashed money goes | Locked in the contract; paid to the worker | Locked in the contract | No party gains from a slash. |
| Bond size | 100 CCD with 10 CCD per missed block; smaller or larger amounts | 100 CCD, with 10 CCD per missed block (owner, 23 Nov) | Ten missed blocks drain it. No earlier design sets a bond. The owner approved both figures. |
| Ruling unit | One ruling per block; one ruling per clause | One ruling per clause | Each clause gets its own outcome, and the contract pays only when all of them pass. |
| Quality record | Pass or fail; score with a per-clause minimum | Score with a minimum | The contract enforces the bar. Quality is a matter of degree. |
| Information | The judge answers for it; the agent answers and a judge checks | The agent answers, a judge checks | The sender is on chain, so the agent is accountable. |
| Standalone Judgment API | Inside blocks first; standalone from the start | Inside blocks first | Payouts drive the contract. |
| Panel selection | Random draw; each party picks one judge | Random draw | Neither side picks the panel. |
| Panel seed | Slot time at the draw; verifier-signed seed; judge commit-reveal | Slot time at the draw, with its limit disclosed (owner, 23 Nov) | The contract can read only the slot time. A verifier seed would let our server pick the panels. Commit-reveal is harder to game, but it is later. |
| Outages | Our outages count as misses; a pause stops slashing and moves deadlines | A pause stops slashing and moves deadlines (owner, 23 Nov) | Judges should not pay for our downtime. Needs a new contract rule. |
| Phase A appeals | A different judge only (v3); a different judge and operator | A different judge and operator (owner, 23 Nov) | Matches Phase B. Appeals split until a second operator is vetted. |
| Missing information | Split 50/50 at the deadline; the owner is refunded | Split 50/50 at the deadline (owner, 23 Nov) | Neutral, and it matches v3's rule when no ruling comes. |
| Partial passes | All or nothing; per-clause shares | All or nothing (owner, 23 Nov) | Matches the owner's description: "when every clause is met". |
| Appeals in Phase B | Fresh panel of three; one judge; five judges | Fresh panel of three | An appeal should be at least as strong as the first decision. |
| Judge fees | Split equally; owner pays; payout pays | Split equally | Both parties keep a stake in fair judging. |

## Design

### Roles

- Owner (admin): creates and funds blocks, vets and registers judges, revokes judges, and pauses. The contract refuses the admin as a judge. The owner does not pick panels.
- Payee: a worker agent with a badge in the registry, as in v3. Accepts and delivers. Cannot judge its own block.
- Information agent: an agent with a badge in the registry that brings information into a block.
- Judge: a registered account with a bond and an Active badge in the registry. Its key stays with its operator.
- Registry: the CIS-8004 agent registry on testnet (<12802,0>), run by Concordium. The contract reads owner and status from it.
- Server: our server. Stores deliveries and information files, and serves them to judges. It holds no judge key and signs no badge.
- Release: sends release and settle, as in v3.

### Block terms

- A block has one or more clauses. Each clause has its text, hashed as the brief is in v3, and one check: the contract checks it, or a judge rules on it.
- Terms fixed at creation, as in v3: payee, amount, due time, brief hash, review window, decision time, and panel size (one judge or three). The payee sees them before it accepts.
- Deterministic clauses are checked by the contract: delivery by the due time, and amounts within the block's limits.
- Judged clauses name their dimensions and minimums. A time SLA is deterministic. A quality SLA is judged.
- The number of clauses per block is capped after cost is measured (open item).

### Rulings

- A judge rules on each judged clause. A ruling records one score per dimension (0 to 100), a confidence (high or low, as in v3), an evidence hash, and a decision id.
- A judge sends all its rulings for a block in one call.
- Only a high-confidence ruling counts. A low-confidence ruling, or a model answer that does not parse, is Undetermined and leaves the clause open. The contract works out the outcome from the scores: Accepted when every dimension meets its minimum, Rejected when any dimension falls below its minimum, both with high confidence. Otherwise the outcome is Undetermined.
- A clause passes when every dimension meets its minimum. In Phase A, the score is the judge's. In Phase B, it is the median of the panel's high-confidence scores for that dimension.
- The block pays only when every judged clause has passed and the review window has closed with no open appeal, as in v3. One outcome applies to the whole block, checked in this order: a Rejected clause with no appeal refunds the owner; otherwise, a clause with no high-confidence first ruling by its decision deadline splits the block 50/50, as in v3; otherwise the block pays. The decision deadline applies to each clause until that clause has a first ruling, so a ruling on record is never turned into a split (v3 rule, applied per clause). Partial passes pay nothing: one Accepted and one Rejected clause refunds the owner (owner, 23 Nov).

### Information

- An information agent sends information for one clause from its badge-bound account. The contract reads the agent's badge from the registry, then records the sender, the clause, a hash of the information, and the time.
- A judge rules on the clause with the information in view. Its ruling names the information hash.
- The chain shows who sent the information and that it has not changed. It does not show that the information is true.
- The information file reaches the judge the way a delivery does in v3: our server stores it before the chain records its hash, and the judge checks the hash before it rules. A file still missing after the upload grace counts as missing information, and the block splits 50/50 at its decision deadline (owner, 23 Nov).

### Pool and admission

- Phase A: the owner vets each judge and registers it. Registration needs a bond of 100 CCD from the judge's account, and an Active badge in the registry whose owner is that account. The contract reads both.
- Phase B: judges from outside operators join after vetting. The contract reads each panel member's owner from the registry and checks that the three owners are different. v3 checks the badge owner only in our server. The network contract reads it on chain, so no signed owner field is needed.
- The contract reads the badge status at each ruling, so a revoked or lapsed badge stops rulings at once.
- A revoked judge cannot be drawn or rule. Its recorded rulings stand, as in v3.
- Testnet: our records show no registry badge for judgeA or judgeB. Each judge needs an Active badge under its own account before a testnet draw. Registering them is a chain write, so it needs owner approval.

### Bonds and slashing

- A miss is a drawn judge that does not record a ruling on every judged clause of its block by the decision deadline. A missed block costs 10 CCD, however many clauses it has.
- Our outages do not count as misses. An owner pause stops slashing, and it moves the decision deadlines on by the pause time (owner, 23 Nov). This is a new rule in the network contract, since v3 pauses do not move deadlines.
- Undetermined rulings are recorded and are not misses.
- Slashed money is locked in the contract. No account can withdraw it.
- A judge whose bond falls below 50 CCD leaves the pool. It may top up to 100 CCD and re-enter once the registry shows its badge Active (my call).
- A judge may withdraw its bond only after revocation and after every block it was drawn for has closed.

### Drawing panels

- The draw runs once per block, in a call anyone can make after delivery and the upload grace. It uses the active pool at that moment, and it reads each pool member's owner and status from the registry. Its cost grows with the pool size. A judge revoked before the draw is not drawn (my call).
- Phase A: one judge, drawn at random from the active pool. The draw excludes the payee, the owner, any information sender, and any judge that shares an operator with them (my call).
- Phase B: three judges, drawn at random from three different operators, none sharing an operator with the payee, the owner, or an information sender. One panel per block.
- The seed is the current block's slot time, read at the draw (owner, 23 Nov). The only block-level value a contract can read in concordium-std 11.0.0 is the slot time. A party can estimate the slot time its own call will get, so it could try to time the draw. The limit is disclosed.
- Redraw: in Phase B, if a clause has fewer than two high-confidence rulings at the halfway point of the decision time, one redraw adds the missing seats. If the clause is still short at the deadline, the split rule applies.
- A drawn judge revoked before it rules is replaced by one redraw.
- The decision deadline is set per block, as in v3.

### Appeals

- Phase A: as in v3. Only the losing party may appeal, once, inside the review window: the owner after an Accepted ruling, the payee after a Rejected one. The appeal judge must be a different judge, with a different operator from the first judge (owner, 23 Nov). It must also pass the same recusal checks as a first panel. If no eligible judge exists, the appeal is refused and the first ruling stands, as in v3.
- Phase B: a fresh panel of three, drawn from judges that share no operator with the first panel.
- An appeal reopens the whole block. The appeal panel rules on every judged clause. The appeal ruling governs the payout and replaces the first panel's rulings. An overridden first panel is not slashed, since only missed deadlines count, and it keeps its fee (my call).
- If no ruling arrives by the appeal deadline, the split rule applies, as in v3.

### Fees

- Each panel's fee is split equally: half from the owner, half from the payee.
- Fees are paid off chain over x402 to each judge's account, as the v3 fee design says (x402 pays accounts, not contracts). The contract holds no fees. This replaces v3's rule that the owner pays the first fee and the appellant pays the appeal fee.
- Fee amounts are set after the judging cost is measured.
- How payments are collected and checked before a draw is an open item.

### Trust limits (for the whitepaper and the demo)

- Phases A and B penalize missed deadlines only. A wrong ruling costs the judge no money. Panels, appeals, and disclosure are the protection.
- Scores are a judge's opinion. The contract enforces the minimum, not the truth.
- The owner vets judges and can admit one it controls. The bond and the registry checks limit this but do not remove it.
- An operator is the badge owner account that the registry records. One party may hold several agent tokens under different accounts, and the contract cannot see that.
- Outside operators may use the same model provider, so their majorities can be correlated. Phase C addresses this.
- The registry contract and its admin belong to Concordium. We do not control them, and the contract trusts their records.
- An Undetermined ruling costs nothing, so a judge can avoid a hard call. Repeated Undetermined rulings show in the record.
- Information shows who sent it and that it did not change. It does not show that it is true.
- The owner can still force a 50/50 split with a short decision time, as in v3. A decision time under 10 minutes slashes no judge, so a short time brings no bond money.
- A party that can estimate the slot time of its own call could try to time the draw. The pool size and the operator rules limit what that can gain, but they do not remove it.
- Old blocks stay in contract state, and call cost rises with blocks held.

### Calls I made (to review)

1. Phase A draws one judge at random. The draw excludes the payee, the owner, any information sender, and any judge that shares an operator with them. The contract already refuses the admin as a judge, and it refuses a payee that is a judge at block creation.
2. Scores run on a fixed 0 to 100 scale. Each block sets its own dimensions and minimums.
3. In Phase B, a clause with fewer than two high-confidence rulings at the halfway point of the decision time gets one redraw of the missing seats. If it is still short at the deadline, the split rule applies.
4. An information agent's badge is read from the registry on each submission.
5. A judge sends all its rulings for a block in one call. The contract reads the judge's badge at each ruling.
6. A slash applies only when the decision time is at least 10 minutes. The judge's worst case is about six minutes: 2 minutes waiting for an upload, three model attempts of up to 60 seconds each, and a 60-second cutoff before the deadline.
7. A judge whose bond falls below 50 CCD leaves the pool.
8. A judge withdraws its bond only after revocation and after its drawn blocks close.
9. A drawn judge revoked before it rules is replaced by one redraw.
10. An appeal reopens the whole block, not only the contested clauses.
11. The per-block maximum (10 CCD) and the daily cap (20 CCD) carry over from v3 until the owner sets new values at deploy.
12. The appeal ruling governs the payout. An overridden first panel costs no bond, and it keeps its fee.
13. Repeated Undetermined rulings are not misses. The record shows how often each judge returned one.
14. Panel size is a block term, set at creation and shown to the payee before it accepts. A Phase B block needs three operators in the pool at creation, or it is refused.
15. A judge below 50 CCD may top up to 100 CCD and re-enter once the registry shows its badge Active.
16. When clauses disagree, a Rejected clause outranks a missing ruling: the owner is refunded, not split.

### Owner decisions (23 Nov, after the builder check)

The owner answered the six points that the builder check raised. The Approaches table records each answer, and the rules above follow them:

1. Seed: the block's slot time at the draw, with the limit disclosed.
2. Outages: an owner pause stops slashing and moves the decision deadlines by the pause time.
3. Operator source: the contract reads owner and status from the registry, not our server.
4. Phase A appeals: a different judge and a different operator.
5. Missing information: the block splits 50/50 at its decision deadline.
6. Partial passes: all or nothing.

On 23 Nov the owner approved this design as revised, including the bond amounts: 100 CCD, with 10 CCD slashed per missed block.

### Open items

- The clause limit per block, after measuring the cost per clause.
- Fee amounts, and how payments are collected and checked before a draw.
- The pool size before Phase B can start. It needs at least three operators, and more for redraws.
- The registry status field: its position and encoding in the CIS-8004.agentOf return, from the module schema, before the contract design. The entrypoint, its argument, and the owner field are confirmed (23 Nov, read-only).
- Registry badges for the testnet judge accounts (judgeA, judgeB): none in our records. Registering them is a chain write, so it needs owner approval.
- Standalone Judgment API (later).
- Phase C attestation of model runs (later).
- An open pool that admits judges by test (later option).
- EURQ as the fee currency (later).

### Build sequence (after the 9 Dec submission and owner approval)

0. Registry read on testnet (<12802,0>). Done 23 Nov, read-only: the entrypoint is CIS-8004.agentOf (camelCase, not agent_of); the argument is the token id as tag 8 plus 8 bytes little endian; the return holds the owner key, which matched the public owner for tokens 1385 and 1283. Still to do: the status field, from the module schema.
1. Contract design spec, then Rust tests for every rule, including adversarial cases.
2. Owner approves the deploy budget, then the deploy and deploy check.
3. App changes: the judge process per clause, panel draws, the information route, and fee receipts.
4. Live testnet runs with synthetic content only: the Phase A path (one judge, per-clause rulings, slash for a miss); the Phase B path (panel, median, redraw, split); an appeal with a fresh panel; information submission and ruling; bond withdrawal after revocation; a revoked badge stopping rulings.
5. Energy and cost per clause, per panel, and per registry read, measured on a fresh deploy.

### Verification

- Each rule gets a test that fails when the rule breaks: all-clauses payout, redraw, split, slash only for a drawn judge that missed, no slash for Undetermined, no judging by the payee or the information sender, appeal panel excludes the first panel's operators, bond locked, withdrawal after revocation, information attribution, outcome from scores, the appeal ruling governing the payout, a revoked badge stopping rulings, and the owner read from the registry.
- Mutation checks, as in v3: remove each rule in turn and confirm the matching tests fail.
- Live runs on testnet, recorded in docs/e2e-results.md.

### Relation to other work

- The phase 1 Business API covers owner, payee, and release calls. Judge and information calls are not in it.
- The Judgment API and clause support are not in the approved phase 1 plan. A decision on them comes after this design.
- The v3 contract keeps its server-side badge check. The network contract reads the registry itself.
