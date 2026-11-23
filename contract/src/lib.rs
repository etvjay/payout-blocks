//! Payout blocks v3. A project's testnet CCD sits in blocks. The contract pays a block only when a
//! rule allows it, and it records every refusal as a `Denied` event.
#![no_std]

use concordium_std::collections::{BTreeMap, BTreeSet};
use concordium_std::*;

/// A block's window and decision time are one minute to seven days on testnet.
const MIN_TERM_MS: u64 = 60_000;
const MAX_TERM_MS: u64 = 604_800_000;
/// A pause lasts at most 72 hours, and then it ends by itself.
const PAUSE_MS: u64 = 259_200_000;

/// Starts every badge attestation message.
const ATTESTATION_TAG: &[u8] = b"payout-blocks/badge/v3";
/// Longest badge id, in bytes.
const MAX_BADGE_ID_BYTES: usize = 64;
/// An attestation expires at most 15 minutes after the call.
const MAX_ATTESTATION_AHEAD_MS: u64 = 900_000;
/// A decision expires at most one hour after the call.
const MAX_DECISION_EXPIRY_MS: u64 = 3_600_000;
/// A judgment payout counts against the daily cap for this long.
const DAILY_WINDOW_MS: u64 = 86_400_000;
/// SHA-256 of zero bytes, the hash of an empty file. A delivery with this hash is refused.
const EMPTY_FILE_SHA256: [u8; 32] = [
    0xe3, 0xb0, 0xc4, 0x42, 0x98, 0xfc, 0x1c, 0x14, 0x9a, 0xfb, 0xf4, 0xc8, 0x99, 0x6f, 0xb9, 0x24,
    0x27, 0xae, 0x41, 0xe4, 0x64, 0x9b, 0x93, 0x4c, 0xa4, 0x95, 0x99, 0x1b, 0x78, 0x52, 0xb8, 0x55,
];

/// Where a block is in its life. Each step moves forward once. Tags follow this order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub enum Status {
    Created,
    Accepted,
    Delivered,
    Approved,
    Released,
    Refunded,
    Split,
}

/// The result of a judgment. `Undetermined` changes nothing except that its decision id is used.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub enum Outcome {
    Accepted,
    Rejected,
    Undetermined,
}

/// What a judge found about the delivery.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub enum Verdict {
    Delivered,
    NotDelivered,
    Unclear,
}

/// How sure a judge is. Only high confidence can accept or reject.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub enum Confidence {
    High,
    Low,
}

/// How a block reached its payee.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub enum ReleasePath {
    Approval,
    Judgment,
    Appeal,
}

/// Why an unpaid block went back to the owner.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub enum RefundReason {
    Cancelled,
    Expired,
    Rejected,
}

/// Why a block was split between the payee and the owner.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub enum SplitReason {
    NoRuling,
    NoAppealRuling,
}

/// Whether a decision is the first ruling or the appeal ruling.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub enum Role {
    First,
    Appeal,
}

/// Why a call was refused. Each refusal is logged as `Denied`, and the call completes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub enum DenyReason {
    PerBlockMax,
    DailyCap,
    Paused,
    WindowOpen,
    WindowClosed,
    AppealOpen,
    NotFinal,
    NotDelivered,
    Replay,
    Expired,
    StaleBinding,
    PolicyVersion,
    AlreadyDecided,
    AlreadyApproved,
    AlreadyAppealed,
    SameJudge,
    JudgeIsPayee,
    PastDeadline,
    NoSecondJudge,
    DuePassed,
}

/// The first judgment on a block. Its window runs from the judgment to `window_end`.
#[derive(Debug, Clone, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub struct Ruling {
    pub decision_id: [u8; 32],
    pub adjudicator: AccountAddress,
    /// Accepted or Rejected. A ruling is never Undetermined.
    pub outcome: Outcome,
    pub window_end: Timestamp,
}

/// The one appeal a block can have. The other party files it, and a different judge decides it.
#[derive(Debug, Clone, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub struct Appeal {
    /// True when the payee appealed a rejection, false when the owner appealed an acceptance.
    pub by_payee: bool,
    pub deadline: Timestamp,
    pub decision_id: Option<[u8; 32]>,
    pub outcome: Option<Outcome>,
    pub adjudicator: Option<AccountAddress>,
}

/// One payment owed to a payee, with its own review windows.
#[derive(Debug, Clone, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub struct Block {
    pub payee: AccountAddress,
    pub amount: Amount,
    pub due: Timestamp,
    pub status: Status,
    pub brief_hash: [u8; 32],
    pub delivery_hash: Option<[u8; 32]>,
    pub delivered_at: Option<Timestamp>,
    pub decision_deadline: Option<Timestamp>,
    pub window_ms: u64,
    pub decision_ms: u64,
    pub ruling: Option<Ruling>,
    pub appeal: Option<Appeal>,
}

#[derive(Debug, Clone, Serial, Deserial, SchemaType)]
pub struct State {
    pub admin: AccountAddress,
    pub policy_version: u32,
    /// The pause ends by itself at this time. `None` when no pause is set.
    pub paused_until: Option<Timestamp>,
    pub per_block_max: Amount,
    pub daily_cap: Amount,
    pub verifier_key: [u8; 32],
    /// Judge accounts. `true` is active; a revoked account stays with `false`.
    pub adjudicators: BTreeMap<AccountAddress, bool>,
    pub next_id: u64,
    /// Amount held for blocks that are not yet final.
    pub reserved: Amount,
    /// Judgment payouts in the last 24 hours, for the rolling daily cap.
    pub ledger: Vec<(Timestamp, Amount)>,
    /// Decision ids already used. An id works once, even when its decision is refused.
    pub replay_ids: BTreeSet<[u8; 32]>,
    pub blocks: BTreeMap<u64, Block>,
}

#[derive(Debug, PartialEq, Eq, Reject, Serial, Deserial, SchemaType)]
pub enum Error {
    ParseParams,
    NotAdmin,
    NotPayee,
    NotAdjudicator,
    NotParty,
    UnknownBlock,
    WrongStatus,
    InsufficientFreeBalance,
    AttestationInvalid,
    TransferFailed,
    LogFull,
    /// The contract's own books disagree. Unreachable while the reserve rules hold.
    Accounting,
    /// The admin, a payee, and a judge are separate roles, and one account cannot hold two.
    RoleConflict,
    /// A block's window or decision time is outside the allowed range, or its amount is not allowed.
    BadTerms,
    /// The delivery hash is the hash of an empty file. Nothing is delivered.
    EmptyDelivery,
}

impl From<ParseError> for Error {
    fn from(_: ParseError) -> Self {
        Error::ParseParams
    }
}

impl From<LogError> for Error {
    fn from(_: LogError) -> Self {
        Error::LogFull
    }
}

/// Every state change logs one event. Receipts and the decision log are built from these.
#[derive(Debug, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub enum Event {
    Deposited { amount: Amount },
    BlockCreated { id: u64, payee: AccountAddress, amount: Amount, due: Timestamp, window_ms: u64, decision_ms: u64 },
    BlockAccepted { id: u64 },
    DeliverySubmitted { id: u64, hash: [u8; 32], decision_deadline: Timestamp },
    ReleaseApproved { id: u64 },
    Released {
        id: u64,
        payee: AccountAddress,
        amount: Amount,
        delivery_hash: [u8; 32],
        path: ReleasePath,
        decision_id: Option<[u8; 32]>,
    },
    Refunded { id: u64, amount: Amount, reason: RefundReason },
    Split { id: u64, worker_amount: Amount, owner_amount: Amount, reason: SplitReason },
    PausedChanged { paused: bool, until: Option<Timestamp> },
    Withdrawn { amount: Amount },
    Denied { block: Option<u64>, reason: DenyReason },
    DecisionRecorded { block: u64, role: Role, decision_id: [u8; 32], outcome: Outcome, evidence_hash: [u8; 32] },
    WindowOpened { block: u64, window_end: Timestamp },
    AppealOpened { block: u64, by_payee: bool, deadline: Timestamp },
    AdjudicatorRegistered { adjudicator: AccountAddress },
    AdjudicatorRevoked { adjudicator: AccountAddress },
}

#[derive(Serial, Deserial, SchemaType)]
pub struct InitParams {
    pub admin: AccountAddress,
    pub policy_version: u32,
    pub per_block_max: Amount,
    pub daily_cap: Amount,
    pub verifier_key: [u8; 32],
}

/// Creation terms of a block. Its payee, amount, due time, and review windows are fixed here.
#[derive(Serial, Deserial, SchemaType)]
pub struct CreateBlockParams {
    pub payee: AccountAddress,
    pub amount: Amount,
    pub due: Timestamp,
    pub brief_hash: [u8; 32],
    pub window_ms: u64,
    pub decision_ms: u64,
}

/// Accept terms. The attestation proves that the payee holds the badge for this block.
#[derive(Serial, Deserial, SchemaType)]
pub struct AcceptParams {
    pub id: u64,
    pub attestation: Option<Attestation>,
}

/// The verifier's signed proof that a payee holds a badge.
#[derive(Serial, Deserial, SchemaType)]
pub struct Attestation {
    pub badge_id: String,
    pub expiry: Timestamp,
    pub signature: SignatureEd25519,
}

/// A delivery: the hash of the files the payee submits for a block.
#[derive(Serial, Deserial, SchemaType)]
pub struct SubmitDeliveryParams {
    pub id: u64,
    pub hash: [u8; 32],
}

/// A judge's decision on a delivered block. The hashes must match the block, and the policy version
/// must match the contract's.
#[derive(Serial, Deserial, SchemaType)]
pub struct SubmitDecisionParams {
    pub block: u64,
    pub decision_id: [u8; 32],
    pub delivery_hash: [u8; 32],
    pub brief_hash: [u8; 32],
    pub policy_version: u32,
    pub satisfied: bool,
    pub verdict: Verdict,
    pub confidence: Confidence,
    pub evidence_hash: [u8; 32],
    pub expiry: Timestamp,
}

/// The time `ms` milliseconds after `t`.
fn add_millis(t: Timestamp, ms: u64) -> Timestamp {
    Timestamp::from_timestamp_millis(t.timestamp_millis() + ms)
}

/// True while a pause is in force, from the moment it is set until `paused_until`.
fn is_paused(state: &State, now: Timestamp) -> bool {
    state.paused_until.is_some_and(|until| now < until)
}

/// Money the contract holds beyond what open blocks have reserved.
fn free_balance(host: &Host<State>) -> Amount {
    host.self_balance().checked_sub(host.state().reserved).unwrap_or_else(Amount::zero)
}

/// The bytes a badge verifier signs: the domain tag, this contract's address, the block, its payee,
/// the badge id with a length prefix, and the expiry. Integers are little-endian.
pub fn attestation_message(
    contract: ContractAddress,
    id: u64,
    payee: AccountAddress,
    badge_id: &[u8],
    expiry: Timestamp,
) -> Vec<u8> {
    let mut message = Vec::new();
    message.extend_from_slice(ATTESTATION_TAG);
    message.extend_from_slice(&to_bytes(&contract));
    message.extend_from_slice(&id.to_le_bytes());
    message.extend_from_slice(&payee.0);
    message.extend_from_slice(&(badge_id.len() as u32).to_le_bytes());
    message.extend_from_slice(badge_id);
    message.extend_from_slice(&expiry.timestamp_millis().to_le_bytes());
    message
}

/// Logs a refusal against a block. The call completes, so the state changes made before the
/// refusal stay, such as a decision id that is now used up.
fn deny(logger: &mut Logger, block: u64, reason: DenyReason) -> Result<(), Error> {
    logger.log(&Event::Denied { block: Some(block), reason })?;
    Ok(())
}

/// Refuses every sender except the owner's account.
fn ensure_admin(state: &State, sender: Address) -> Result<(), Error> {
    if sender == Address::Account(state.admin) {
        Ok(())
    } else {
        Err(Error::NotAdmin)
    }
}

/// Deploys with the caps and the verifier key fixed. A zero maximum, a daily cap below the maximum,
/// or an all-zero key is refused, so no deployment starts with a broken policy.
#[init(contract = "payout_blocks")]
fn init(ctx: &InitContext, _state_builder: &mut StateBuilder) -> Result<State, Error> {
    let params: InitParams = ctx.parameter_cursor().get()?;
    if params.per_block_max == Amount::zero()
        || params.daily_cap < params.per_block_max
        || params.verifier_key == [0; 32]
    {
        return Err(Error::ParseParams);
    }
    Ok(State {
        admin: params.admin,
        policy_version: params.policy_version,
        paused_until: None,
        per_block_max: params.per_block_max,
        daily_cap: params.daily_cap,
        verifier_key: params.verifier_key,
        adjudicators: BTreeMap::new(),
        next_id: 0,
        reserved: Amount::zero(),
        ledger: Vec::new(),
        replay_ids: BTreeSet::new(),
        blocks: BTreeMap::new(),
    })
}

/// Adds CCD to the contract. It is free balance until a block reserves it.
#[receive(contract = "payout_blocks", name = "deposit", payable, mutable, enable_logger)]
fn deposit(_ctx: &ReceiveContext, _host: &mut Host<State>, amount: Amount, logger: &mut Logger) -> Result<(), Error> {
    logger.log(&Event::Deposited { amount })?;
    Ok(())
}

/// Sends free balance back to the owner. Works while paused, so funds are never stuck.
#[receive(contract = "payout_blocks", name = "withdraw", parameter = "Amount", mutable, enable_logger)]
fn withdraw(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let amount: Amount = ctx.parameter_cursor().get()?;
    ensure_admin(host.state(), ctx.sender())?;
    if amount == Amount::zero() {
        return Err(Error::ParseParams);
    }
    if amount > free_balance(host) {
        return Err(Error::InsufficientFreeBalance);
    }
    let admin = host.state().admin;
    host.invoke_transfer(&admin, amount).map_err(|_| Error::TransferFailed)?;
    logger.log(&Event::Withdrawn { amount })?;
    Ok(())
}

/// Creates a block that reserves its amount. The payee cannot be the admin or a judge. A refusal
/// while paused is logged, not reverted.
#[receive(contract = "payout_blocks", name = "create_block", parameter = "CreateBlockParams", mutable, enable_logger)]
fn create_block(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let params: CreateBlockParams = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();
    ensure_admin(host.state(), ctx.sender())?;
    let state = host.state();
    if params.payee == state.admin || state.adjudicators.contains_key(&params.payee) {
        return Err(Error::RoleConflict);
    }
    let terms_ok = (MIN_TERM_MS..=MAX_TERM_MS).contains(&params.window_ms)
        && (MIN_TERM_MS..=MAX_TERM_MS).contains(&params.decision_ms);
    if !terms_ok || params.amount == Amount::zero() || params.amount > state.per_block_max || params.due <= now {
        return Err(Error::BadTerms);
    }
    if is_paused(state, now) {
        logger.log(&Event::Denied { block: None, reason: DenyReason::Paused })?;
        return Ok(());
    }
    if params.amount > free_balance(host) {
        return Err(Error::InsufficientFreeBalance);
    }
    let state = host.state_mut();
    let id = state.next_id;
    state.next_id += 1;
    state.reserved = state.reserved.checked_add(params.amount).ok_or(Error::Accounting)?;
    state.blocks.insert(
        id,
        Block {
            payee: params.payee,
            amount: params.amount,
            due: params.due,
            status: Status::Created,
            brief_hash: params.brief_hash,
            delivery_hash: None,
            delivered_at: None,
            decision_deadline: None,
            window_ms: params.window_ms,
            decision_ms: params.decision_ms,
            ruling: None,
            appeal: None,
        },
    );
    logger.log(&Event::BlockCreated {
        id,
        payee: params.payee,
        amount: params.amount,
        due: params.due,
        window_ms: params.window_ms,
        decision_ms: params.decision_ms,
    })?;
    Ok(())
}

/// Starts a pause of 72 hours from now, or ends the pause. A pause stops creates, releases, and
/// settlements. Withdrawals, refunds, decisions, and appeals still work, and deadlines keep running.
#[receive(contract = "payout_blocks", name = "set_paused", parameter = "bool", mutable, enable_logger)]
fn set_paused(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let paused: bool = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();
    let state = host.state_mut();
    ensure_admin(state, ctx.sender())?;
    state.paused_until = paused.then(|| add_millis(now, PAUSE_MS));
    logger.log(&Event::PausedChanged { paused, until: state.paused_until })?;
    Ok(())
}

/// Refunds a block that will not be delivered. The owner can cancel a created block at any time.
/// Anyone can refund a created block, or an accepted one with no delivery, once it is due.
#[receive(contract = "payout_blocks", name = "cancel_block", parameter = "u64", mutable, enable_logger)]
fn cancel_block(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let id: u64 = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();
    let is_admin = ctx.sender() == Address::Account(host.state().admin);
    let state = host.state_mut();
    let block = state.blocks.get_mut(&id).ok_or(Error::UnknownBlock)?;
    let reason = match block.status {
        Status::Created if is_admin => RefundReason::Cancelled,
        Status::Created | Status::Accepted if now >= block.due => RefundReason::Expired,
        _ => return Err(Error::WrongStatus),
    };
    let amount = block.amount;
    block.status = Status::Refunded;
    state.reserved = state.reserved.checked_sub(amount).ok_or(Error::Accounting)?;
    logger.log(&Event::Refunded { id, amount, reason })?;
    Ok(())
}

/// The payee accepts a block before it is due. The attestation must prove the payee's badge.
/// At or after the due time the call completes as a `Denied` event, and the block stays Created.
#[receive(contract = "payout_blocks", name = "accept_block", parameter = "AcceptParams", mutable, enable_logger)]
fn accept_block(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let params: AcceptParams = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();
    let block = host.state().blocks.get(&params.id).ok_or(Error::UnknownBlock)?;
    if ctx.sender() != Address::Account(block.payee) {
        return Err(Error::NotPayee);
    }
    if block.status != Status::Created {
        return Err(Error::WrongStatus);
    }
    if now >= block.due {
        logger.log(&Event::Denied { block: Some(params.id), reason: DenyReason::DuePassed })?;
        return Ok(());
    }
    check_attestation(host.state().verifier_key, params.attestation.as_ref(), ctx.self_address(), params.id, block.payee, now)?;
    let block = host.state_mut().blocks.get_mut(&params.id).ok_or(Error::UnknownBlock)?;
    block.status = Status::Accepted;
    logger.log(&Event::BlockAccepted { id: params.id })?;
    Ok(())
}

/// Checks a payee's badge attestation for a block. The attestation must be present, carry a badge id
/// of at most 64 bytes, expire after now and at most 15 minutes ahead, and carry a signature from the
/// verifier key over this contract, block, payee, and badge.
fn check_attestation(
    key: [u8; 32],
    attestation: Option<&Attestation>,
    contract: ContractAddress,
    id: u64,
    payee: AccountAddress,
    now: Timestamp,
) -> Result<(), Error> {
    let attestation = attestation.ok_or(Error::AttestationInvalid)?;
    let badge_id = attestation.badge_id.as_bytes();
    if badge_id.len() > MAX_BADGE_ID_BYTES {
        return Err(Error::AttestationInvalid);
    }
    let now_ms = now.timestamp_millis();
    let expiry_ms = attestation.expiry.timestamp_millis();
    if expiry_ms <= now_ms || expiry_ms > now_ms + MAX_ATTESTATION_AHEAD_MS {
        return Err(Error::AttestationInvalid);
    }
    let message = attestation_message(contract, id, payee, badge_id, attestation.expiry);
    let crypto = CryptoPrimitives {};
    if crypto.verify_ed25519_signature(PublicKeyEd25519(key), attestation.signature, &message) {
        Ok(())
    } else {
        Err(Error::AttestationInvalid)
    }
}

/// The payee submits its delivery once, before the due time. The hash of an empty file is refused.
/// The decision clock starts now.
#[receive(contract = "payout_blocks", name = "submit_delivery", parameter = "SubmitDeliveryParams", mutable, enable_logger)]
fn submit_delivery(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let params: SubmitDeliveryParams = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();
    let block = host.state_mut().blocks.get_mut(&params.id).ok_or(Error::UnknownBlock)?;
    if ctx.sender() != Address::Account(block.payee) {
        return Err(Error::NotPayee);
    }
    if block.status != Status::Accepted {
        return Err(Error::WrongStatus);
    }
    if params.hash == EMPTY_FILE_SHA256 {
        return Err(Error::EmptyDelivery);
    }
    if now >= block.due {
        logger.log(&Event::Denied { block: Some(params.id), reason: DenyReason::DuePassed })?;
        return Ok(());
    }
    let decision_deadline = add_millis(now, block.decision_ms);
    block.status = Status::Delivered;
    block.delivery_hash = Some(params.hash);
    block.delivered_at = Some(now);
    block.decision_deadline = Some(decision_deadline);
    logger.log(&Event::DeliverySubmitted { id: params.id, hash: params.hash, decision_deadline })?;
    Ok(())
}

/// A judge's first ruling on a delivered block. The decision id is used up on its first use, even
/// when the decision is then refused. Only a high-confidence Accepted or Rejected outcome sets the
/// ruling and opens its window. An Undetermined decision records nothing but its id.
#[receive(contract = "payout_blocks", name = "submit_decision", parameter = "SubmitDecisionParams", mutable, enable_logger)]
fn submit_decision(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let params: SubmitDecisionParams = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();
    let judge = match ctx.sender() {
        Address::Account(account) => account,
        Address::Contract(_) => return Err(Error::NotAdjudicator),
    };
    let state = host.state_mut();
    if state.adjudicators.get(&judge) != Some(&true) {
        return Err(Error::NotAdjudicator);
    }
    if !state.blocks.contains_key(&params.block) {
        return Err(Error::UnknownBlock);
    }
    if !state.replay_ids.insert(params.decision_id) {
        return deny(logger, params.block, DenyReason::Replay);
    }
    if params.expiry <= now || params.expiry > add_millis(now, MAX_DECISION_EXPIRY_MS) {
        return deny(logger, params.block, DenyReason::Expired);
    }
    let policy_version = state.policy_version;
    let block = state.blocks.get_mut(&params.block).ok_or(Error::UnknownBlock)?;
    if block.status == Status::Approved {
        return deny(logger, params.block, DenyReason::AlreadyApproved);
    }
    if block.status != Status::Delivered {
        return deny(logger, params.block, DenyReason::NotDelivered);
    }
    if block.delivery_hash != Some(params.delivery_hash) || block.brief_hash != params.brief_hash {
        return deny(logger, params.block, DenyReason::StaleBinding);
    }
    if params.policy_version != policy_version {
        return deny(logger, params.block, DenyReason::PolicyVersion);
    }
    let outcome = match (params.satisfied, params.verdict, params.confidence) {
        (true, Verdict::Delivered, Confidence::High) => Outcome::Accepted,
        (false, Verdict::NotDelivered, Confidence::High) => Outcome::Rejected,
        _ => Outcome::Undetermined,
    };
    if block.ruling.is_some() {
        return decide_appeal(block, judge, &params, outcome, now, logger);
    }
    if judge == block.payee {
        return deny(logger, params.block, DenyReason::JudgeIsPayee);
    }
    let deadline = block.decision_deadline.ok_or(Error::Accounting)?;
    if now >= deadline {
        return deny(logger, params.block, DenyReason::PastDeadline);
    }
    if outcome != Outcome::Undetermined {
        let window_end = add_millis(now, block.window_ms);
        block.ruling = Some(Ruling { decision_id: params.decision_id, adjudicator: judge, outcome, window_end });
        logger.log(&Event::WindowOpened { block: params.block, window_end })?;
    }
    logger.log(&Event::DecisionRecorded {
        block: params.block,
        role: Role::First,
        decision_id: params.decision_id,
        outcome,
        evidence_hash: params.evidence_hash,
    })?;
    Ok(())
}

/// A decision on a block that already has a first ruling. It counts only as the appeal ruling, and only
/// while an appeal is open. The judge must differ from the first judge and from the payee, and must rule
/// before the appeal deadline. An Undetermined result changes nothing except that its decision id is used.
fn decide_appeal(
    block: &mut Block,
    judge: AccountAddress,
    params: &SubmitDecisionParams,
    outcome: Outcome,
    now: Timestamp,
    logger: &mut Logger,
) -> Result<(), Error> {
    let first_judge = block.ruling.as_ref().ok_or(Error::Accounting)?.adjudicator;
    let payee = block.payee;
    let appeal = match block.appeal.as_mut() {
        Some(appeal) if appeal.outcome.is_none() => appeal,
        _ => return deny(logger, params.block, DenyReason::AlreadyDecided),
    };
    if judge == first_judge {
        return deny(logger, params.block, DenyReason::SameJudge);
    }
    if judge == payee {
        return deny(logger, params.block, DenyReason::JudgeIsPayee);
    }
    if now >= appeal.deadline {
        return deny(logger, params.block, DenyReason::PastDeadline);
    }
    if outcome != Outcome::Undetermined {
        appeal.outcome = Some(outcome);
        appeal.decision_id = Some(params.decision_id);
        appeal.adjudicator = Some(judge);
    }
    logger.log(&Event::DecisionRecorded {
        block: params.block,
        role: Role::Appeal,
        decision_id: params.decision_id,
        outcome,
        evidence_hash: params.evidence_hash,
    })?;
    Ok(())
}

/// The owner appeals an Accepted first ruling, and the payee appeals a Rejected one. Each block has one
/// appeal, filed before its window closes. A judge other than the first judge and the payee decides it.
#[receive(contract = "payout_blocks", name = "appeal", parameter = "u64", mutable, enable_logger)]
fn appeal(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let id: u64 = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();
    let sender = match ctx.sender() {
        Address::Account(account) => account,
        Address::Contract(_) => return Err(Error::NotParty),
    };
    let state = host.state();
    let block = state.blocks.get(&id).ok_or(Error::UnknownBlock)?;
    if block.status != Status::Delivered {
        return Err(Error::WrongStatus);
    }
    let ruling = block.ruling.as_ref().ok_or(Error::WrongStatus)?;
    let by_payee = match ruling.outcome {
        Outcome::Accepted if sender == state.admin => false,
        Outcome::Rejected if sender == block.payee => true,
        _ => return Err(Error::NotParty),
    };
    if now >= ruling.window_end {
        return deny(logger, id, DenyReason::WindowClosed);
    }
    if block.appeal.is_some() {
        return deny(logger, id, DenyReason::AlreadyAppealed);
    }
    let first_judge = ruling.adjudicator;
    let payee = block.payee;
    let decision_ms = block.decision_ms;
    let second_judge = state
        .adjudicators
        .iter()
        .any(|(judge, active)| *active && *judge != first_judge && *judge != payee);
    if !second_judge {
        return deny(logger, id, DenyReason::NoSecondJudge);
    }
    let deadline = add_millis(now, decision_ms);
    let block = host.state_mut().blocks.get_mut(&id).ok_or(Error::UnknownBlock)?;
    block.appeal = Some(Appeal { by_payee, deadline, decision_id: None, outcome: None, adjudicator: None });
    logger.log(&Event::AppealOpened { block: id, by_payee, deadline })?;
    Ok(())
}

/// The owner approves a delivered block before any judge rules on it. A ruling that already exists
/// refuses the approval, and an approval refuses every later ruling. Approval works during a pause.
#[receive(contract = "payout_blocks", name = "approve_release", parameter = "u64", mutable, enable_logger)]
fn approve_release(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let id: u64 = ctx.parameter_cursor().get()?;
    ensure_admin(host.state(), ctx.sender())?;
    let block = host.state_mut().blocks.get_mut(&id).ok_or(Error::UnknownBlock)?;
    if block.status != Status::Delivered {
        return Err(Error::WrongStatus);
    }
    if block.ruling.is_some() {
        return deny(logger, id, DenyReason::AlreadyDecided);
    }
    block.status = Status::Approved;
    logger.log(&Event::ReleaseApproved { id })?;
    Ok(())
}

/// Pays a block to its payee. Anyone can call it. An approved block is paid with no cap. A block with
/// an Accepted first ruling is paid once its window has closed, within the caps. A pause
/// refuses the call with a `Denied` event, and the block stays where it is.
#[receive(contract = "payout_blocks", name = "release", parameter = "u64", mutable, enable_logger)]
fn release(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let id: u64 = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();
    host.state_mut().ledger.retain(|(paid_at, _)| now < add_millis(*paid_at, DAILY_WINDOW_MS));
    let state = host.state();
    let block = state.blocks.get(&id).ok_or(Error::UnknownBlock)?;
    if is_paused(state, now) {
        return deny(logger, id, DenyReason::Paused);
    }
    let status = block.status;
    match status {
        Status::Approved => pay_block(host, logger, id, ReleasePath::Approval, None),
        Status::Delivered => judgment_release(host, logger, id, now),
        _ => Err(Error::WrongStatus),
    }
}

/// The judgment path of `release`. An open appeal holds the block with `AppealOpen`. An accepted appeal
/// pays at once. Without an appeal, an Accepted first ruling pays once its window has closed. Both paths
/// stay within the per-block maximum and the rolling daily cap. A cap or window refusal is logged, and the
/// block stays Delivered. A rejected appeal, a Rejected first ruling, or a missing ruling is refused with a revert.
fn judgment_release(host: &mut Host<State>, logger: &mut Logger, id: u64, now: Timestamp) -> Result<(), Error> {
    let state = host.state();
    let block = state.blocks.get(&id).ok_or(Error::UnknownBlock)?;
    let ruling = block.ruling.as_ref().ok_or(Error::WrongStatus)?;
    let (path, decision_id) = match &block.appeal {
        Some(appeal) => match appeal.outcome {
            None => return deny(logger, id, DenyReason::AppealOpen),
            Some(Outcome::Accepted) => (ReleasePath::Appeal, appeal.decision_id.ok_or(Error::Accounting)?),
            Some(_) => return Err(Error::WrongStatus),
        },
        None => {
            if ruling.outcome != Outcome::Accepted {
                return Err(Error::WrongStatus);
            }
            if now < ruling.window_end {
                return deny(logger, id, DenyReason::WindowOpen);
            }
            (ReleasePath::Judgment, ruling.decision_id)
        }
    };
    let amount = block.amount;
    if let Some(reason) = cap_refusal(state, amount) {
        return deny(logger, id, reason);
    }
    host.state_mut().ledger.push((now, amount));
    pay_block(host, logger, id, path, Some(decision_id))
}

/// Checks a judgment payout against the per-block maximum and the rolling daily cap. The ledger must
/// already hold only the payouts from the last 24 hours. Returns the refusal, if there is one.
pub fn cap_refusal(state: &State, amount: Amount) -> Option<DenyReason> {
    if amount > state.per_block_max {
        return Some(DenyReason::PerBlockMax);
    }
    let paid: u64 = state.ledger.iter().map(|(_, paid)| paid.micro_ccd).sum();
    if paid.saturating_add(amount.micro_ccd) > state.daily_cap.micro_ccd {
        return Some(DenyReason::DailyCap);
    }
    None
}
/// Pays a block's amount to its payee and frees its reserve. The block becomes Released.
fn pay_block(
    host: &mut Host<State>,
    logger: &mut Logger,
    id: u64,
    path: ReleasePath,
    decision_id: Option<[u8; 32]>,
) -> Result<(), Error> {
    let state = host.state_mut();
    let block = state.blocks.get_mut(&id).ok_or(Error::UnknownBlock)?;
    let payee = block.payee;
    let amount = block.amount;
    let delivery_hash = block.delivery_hash.ok_or(Error::Accounting)?;
    block.status = Status::Released;
    state.reserved = state.reserved.checked_sub(amount).ok_or(Error::Accounting)?;
    host.invoke_transfer(&payee, amount).map_err(|_| Error::TransferFailed)?;
    logger.log(&Event::Released { id, payee, amount, delivery_hash, path, decision_id })?;
    Ok(())
}

/// What `settle` does to a block that no judgment will release.
enum Settlement {
    Refund,
    Split(SplitReason),
}

/// Settles a block that no judgment will release. A rejection that is final refunds the owner. A block
/// that was never ruled on splits between the payee and the owner once its time to rule has passed, and
/// an appeal that went unanswered splits the same way. Anyone can call it. Refunds and splits are never
/// capped. A pause refuses the call with a `Denied` event.
#[receive(contract = "payout_blocks", name = "settle", parameter = "u64", mutable, enable_logger)]
fn settle(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let id: u64 = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();
    let state = host.state();
    let block = state.blocks.get(&id).ok_or(Error::UnknownBlock)?;
    if is_paused(state, now) {
        return deny(logger, id, DenyReason::Paused);
    }
    if block.status != Status::Delivered {
        return Err(Error::WrongStatus);
    }
    let settlement = match (&block.appeal, &block.ruling) {
        (Some(appeal), _) => match appeal.outcome {
            None if now < appeal.deadline => return deny(logger, id, DenyReason::NotFinal),
            None => Settlement::Split(SplitReason::NoAppealRuling),
            Some(Outcome::Rejected) => Settlement::Refund,
            Some(_) => return Err(Error::WrongStatus),
        },
        (None, None) => {
            let deadline = block.decision_deadline.ok_or(Error::Accounting)?;
            if now < deadline {
                return deny(logger, id, DenyReason::NotFinal);
            }
            Settlement::Split(SplitReason::NoRuling)
        }
        (None, Some(ruling)) => match ruling.outcome {
            Outcome::Rejected if now < ruling.window_end => return deny(logger, id, DenyReason::WindowOpen),
            Outcome::Rejected => Settlement::Refund,
            _ => return Err(Error::WrongStatus),
        },
    };
    match settlement {
        Settlement::Refund => refund(host, logger, id, RefundReason::Rejected),
        Settlement::Split(reason) => split(host, logger, id, reason),
    }
}

/// Returns a block's amount to the owner's free balance. Nothing is transferred.
fn refund(host: &mut Host<State>, logger: &mut Logger, id: u64, reason: RefundReason) -> Result<(), Error> {
    let state = host.state_mut();
    let block = state.blocks.get_mut(&id).ok_or(Error::UnknownBlock)?;
    let amount = block.amount;
    block.status = Status::Refunded;
    state.reserved = state.reserved.checked_sub(amount).ok_or(Error::Accounting)?;
    logger.log(&Event::Refunded { id, amount, reason })?;
    Ok(())
}

/// Pays the payee half of a block, rounded down. The owner keeps the rest as free balance.
fn split(host: &mut Host<State>, logger: &mut Logger, id: u64, reason: SplitReason) -> Result<(), Error> {
    let state = host.state_mut();
    let block = state.blocks.get_mut(&id).ok_or(Error::UnknownBlock)?;
    let payee = block.payee;
    let amount = block.amount;
    let worker_amount = Amount::from_micro_ccd(amount.micro_ccd / 2);
    let owner_amount = amount.checked_sub(worker_amount).ok_or(Error::Accounting)?;
    block.status = Status::Split;
    state.reserved = state.reserved.checked_sub(amount).ok_or(Error::Accounting)?;
    host.invoke_transfer(&payee, worker_amount).map_err(|_| Error::TransferFailed)?;
    logger.log(&Event::Split { id, worker_amount, owner_amount, reason })?;
    Ok(())
}

/// Registers a judge. The admin cannot judge. A revoked judge can be registered again.
#[receive(contract = "payout_blocks", name = "register_adjudicator", parameter = "AccountAddress", mutable, enable_logger)]
fn register_adjudicator(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let adjudicator: AccountAddress = ctx.parameter_cursor().get()?;
    let state = host.state_mut();
    ensure_admin(state, ctx.sender())?;
    if adjudicator == state.admin {
        return Err(Error::RoleConflict);
    }
    state.adjudicators.insert(adjudicator, true);
    logger.log(&Event::AdjudicatorRegistered { adjudicator })?;
    Ok(())
}

/// Revokes a judge. A revoked judge cannot rule, and it cannot be the payee of a new block.
/// Revoking again changes nothing.
#[receive(contract = "payout_blocks", name = "revoke_adjudicator", parameter = "AccountAddress", mutable, enable_logger)]
fn revoke_adjudicator(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let adjudicator: AccountAddress = ctx.parameter_cursor().get()?;
    let state = host.state_mut();
    ensure_admin(state, ctx.sender())?;
    state.adjudicators.insert(adjudicator, false);
    logger.log(&Event::AdjudicatorRevoked { adjudicator })?;
    Ok(())
}

/// Read-only view of the whole state. The tests and the app read state through it.
#[receive(contract = "payout_blocks", name = "view", return_value = "State")]
fn view(_ctx: &ReceiveContext, host: &Host<State>) -> Result<State, Error> {
    Ok(host.state().clone())
}
