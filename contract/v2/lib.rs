//! Payout blocks v2. A project's testnet CCD sits in blocks. The contract pays a block only when
//! a rule allows it, and it records every refusal as a `Denied` event.
#![no_std]

use concordium_std::collections::{BTreeMap, BTreeSet};
use concordium_std::*;

/// Default time a judged delivery waits before automatic release: 48 hours.
const DEFAULT_WINDOW_MS: u64 = 172_800_000;

/// Rolling window for the daily cap: 24 hours.
const DAY_MS: u64 = 86_400_000;

/// A decision's expiry may be at most one hour ahead.
const MAX_DECISION_EXPIRY_MS: u64 = 3_600_000;
/// Owner window bounds: one minute to seven days.
const MIN_WINDOW_MS: u64 = 60_000;
const MAX_WINDOW_MS: u64 = 604_800_000;
/// A badge id is at most 64 bytes. An attestation expires at most 15 minutes ahead.
const MAX_BADGE_ID_BYTES: usize = 64;
const MAX_ATTESTATION_EXPIRY_MS: u64 = 900_000;
/// Domain tag that a badge verifier signs with the rest of the message.
const ATTESTATION_TAG: &[u8] = b"payout-blocks/badge/v2";

/// Where a block is in its life. Each step moves forward once.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub enum Status {
    Created,
    Accepted,
    Delivered,
    Approved,
    Released,
    Cancelled,
}

/// Caps on releases by the agent and by adjudicators. The owner's releases are not capped.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub struct Envelope {
    pub per_block: Amount,
    pub daily: Amount,
}

/// The judgment on a block: an accepted delivery opens a window, a rejection ends the path.
#[derive(Debug, Clone, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub enum Judgment {
    Accepted { decision_id: [u8; 32], adjudicator: AccountAddress, window_end: Timestamp },
    Rejected { decision_id: [u8; 32], adjudicator: AccountAddress },
}

/// One payment owed to a payee.
#[derive(Debug, Clone, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub struct Block {
    pub payee: AccountAddress,
    pub amount: Amount,
    pub due: Timestamp,
    pub status: Status,
    pub delivery_hash: Option<[u8; 32]>,
    pub brief_hash: [u8; 32],
    pub held: bool,
    pub judgment: Option<Judgment>,
}

#[derive(Debug, Clone, Serial, Deserial, SchemaType)]
pub struct State {
    pub admin: AccountAddress,
    pub agent: AccountAddress,
    pub policy_version: u32,
    pub paused: bool,
    pub auto_release: bool,
    pub window_ms: u64,
    pub envelope: Option<Envelope>,
    pub verifier_key: Option<[u8; 32]>,
    /// Adjudicator accounts. `true` is active; a revoked account stays with `false`.
    pub adjudicators: BTreeMap<AccountAddress, bool>,
    pub next_id: u64,
    /// Amount held for blocks that are not yet released or cancelled.
    pub reserved: Amount,
    /// Payouts by agent or adjudicator, used for the rolling daily cap.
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
    NotAgentOrAdmin,
    NotAdjudicator,
    UnknownBlock,
    WrongStatus,
    InsufficientFreeBalance,
    AttestationInvalid,
    TransferFailed,
    LogFull,
    /// The contract's own books disagree. Unreachable while the reserve rules hold.
    Accounting,
    /// The admin or the agent cannot also be an adjudicator.
    RoleConflict,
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub enum ReleasePath {
    Approval,
    Judgment,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub enum Verdict {
    Delivered,
    NotDelivered,
    Unclear,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub enum Confidence {
    High,
    Low,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub enum Outcome {
    Accepted,
    Rejected,
    Undetermined,
}

/// Why a release or a decision was refused. Each refusal is logged as `Denied`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub enum DenyReason {
    EnvelopeNotSet,
    PerBlockMax,
    DailyCap,
    Paused,
    Held,
    WindowOpen,
    NoAcceptedDecision,
    AutoReleaseOff,
    DuePassed,
    NotDelivered,
    Replay,
    Expired,
    StaleBinding,
    PolicyVersion,
    AlreadyDecided,
    AdjudicatorRevoked,
}

/// Every state change logs one event. Receipts and the decision log are built from these.
#[derive(Debug, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub enum Event {
    Deposited { amount: Amount },
    BlockCreated { id: u64, payee: AccountAddress, amount: Amount, due: Timestamp },
    BlockAccepted { id: u64 },
    DeliverySubmitted { id: u64, hash: [u8; 32] },
    ReleaseApproved { id: u64 },
    Released {
        id: u64,
        payee: AccountAddress,
        amount: Amount,
        delivery_hash: [u8; 32],
        path: ReleasePath,
        decision_id: Option<[u8; 32]>,
    },
    BlockCancelled { id: u64 },
    PausedChanged { paused: bool },
    Withdrawn { amount: Amount },
    Denied { block: Option<u64>, reason: DenyReason },
    DecisionRecorded { block: u64, decision_id: [u8; 32], outcome: Outcome, evidence_hash: [u8; 32] },
    WindowOpened { block: u64, window_end: Timestamp },
    Held { block: u64, held: bool },
    AdjudicatorRegistered { adjudicator: AccountAddress },
    AdjudicatorRevoked { adjudicator: AccountAddress },
    EnvelopeSet { per_block: Amount, daily: Amount },
    AutoReleaseSet { on: bool },
    VerifierKeySet { key: Option<[u8; 32]> },
    WindowSet { window_ms: u64 },
}

#[derive(Serial, Deserial, SchemaType)]
pub struct InitParams {
    pub admin: AccountAddress,
    pub agent: AccountAddress,
    pub policy_version: u32,
}

#[derive(Serial, Deserial, SchemaType)]
pub struct CreateBlockParams {
    pub payee: AccountAddress,
    pub amount: Amount,
    pub due: Timestamp,
    pub brief_hash: [u8; 32],
}

/// A badge attestation from the verifier. It is checked only once a verifier key is set.
#[derive(Serial, Deserial, SchemaType)]
pub struct Attestation {
    pub badge_id: String,
    pub expiry: Timestamp,
    pub signature: SignatureEd25519,
}

#[derive(Serial, Deserial, SchemaType)]
pub struct AcceptParams {
    pub id: u64,
    pub attestation: Option<Attestation>,
}

#[derive(Serial, Deserial, SchemaType)]
pub struct SubmitDeliveryParams {
    pub id: u64,
    pub hash: [u8; 32],
}

#[derive(Serial, Deserial, SchemaType)]
pub struct EnvelopeParams {
    pub per_block: Amount,
    pub daily: Amount,
}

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

#[derive(Serial, Deserial, SchemaType)]
pub struct SetHoldParams {
    pub id: u64,
    pub held: bool,
}

#[derive(Serial, Deserial, SchemaType)]
pub struct SetVerifierKeyParams {
    pub key: Option<[u8; 32]>,
}
/// Money the contract holds beyond what open blocks have reserved.
fn free_balance(host: &Host<State>) -> Amount {
    host.self_balance().checked_sub(host.state().reserved).unwrap_or_else(Amount::zero)
}

/// Refuses every sender except the owner's account.
fn ensure_admin(state: &State, sender: Address) -> Result<(), Error> {
    if sender == Address::Account(state.admin) {
        Ok(())
    } else {
        Err(Error::NotAdmin)
    }
}

/// Drops payouts older than the daily window, so the ledger holds only the last 24 hours.
fn prune_ledger(state: &mut State, now: Timestamp) {
    let now_ms = now.timestamp_millis();
    state.ledger.retain(|(at, _)| now_ms.saturating_sub(at.timestamp_millis()) < DAY_MS);
}

/// Total paid by agent and adjudicator releases in the last 24 hours.
fn spent_today(state: &State) -> Result<Amount, Error> {
    state
        .ledger
        .iter()
        .try_fold(Amount::zero(), |sum, (_, amount)| sum.checked_add(*amount))
        .ok_or(Error::Accounting)
}

/// The reason an agent or adjudicator release of `amount` is refused, if any.
fn cap_refusal(state: &State, amount: Amount) -> Result<Option<DenyReason>, Error> {
    let envelope = match state.envelope {
        Some(envelope) => envelope,
        None => return Ok(Some(DenyReason::EnvelopeNotSet)),
    };
    if amount > envelope.per_block {
        return Ok(Some(DenyReason::PerBlockMax));
    }
    let spent = spent_today(state)?;
    if spent.checked_add(amount).ok_or(Error::Accounting)? > envelope.daily {
        return Ok(Some(DenyReason::DailyCap));
    }
    Ok(None)
}
/// The time `ms` milliseconds after `t`.
fn add_millis(t: Timestamp, ms: u64) -> Timestamp {
    Timestamp::from_timestamp_millis(t.timestamp_millis() + ms)
}
/// Logs a refusal and completes the call, so the refusal is on chain.
fn deny(logger: &mut Logger, block: u64, reason: DenyReason) -> Result<(), Error> {
    logger.log(&Event::Denied { block: Some(block), reason })?;
    Ok(())
}
/// The bytes a badge verifier signs: a domain tag, this contract's address, the block, its payee
/// and agent, the badge id with a length prefix, and the expiry. Integers are little-endian.
pub fn attestation_message(
    contract: ContractAddress,
    block: u64,
    payee: AccountAddress,
    agent: AccountAddress,
    badge_id: &[u8],
    expiry: Timestamp,
) -> Vec<u8> {
    let mut message = Vec::new();
    message.extend_from_slice(ATTESTATION_TAG);
    message.extend_from_slice(&to_bytes(&contract));
    message.extend_from_slice(&block.to_le_bytes());
    message.extend_from_slice(&payee.0);
    message.extend_from_slice(&agent.0);
    message.extend_from_slice(&(badge_id.len() as u32).to_le_bytes());
    message.extend_from_slice(badge_id);
    message.extend_from_slice(&expiry.timestamp_millis().to_le_bytes());
    message
}

/// Refuses a badge attestation unless it is fresh, binds this block, payee, agent, and contract, and
/// carries a signature from the verifier key. This is a revert, so nothing is recorded and the payee
/// can retry with a new attestation.
fn verify_attestation(
    key: [u8; 32],
    attestation: Option<&Attestation>,
    contract: ContractAddress,
    block: u64,
    payee: AccountAddress,
    agent: AccountAddress,
    now: Timestamp,
) -> Result<(), Error> {
    let attestation = attestation.ok_or(Error::AttestationInvalid)?;
    let badge_id = attestation.badge_id.as_bytes();
    if badge_id.len() > MAX_BADGE_ID_BYTES {
        return Err(Error::AttestationInvalid);
    }
    let now_ms = now.timestamp_millis();
    let expiry_ms = attestation.expiry.timestamp_millis();
    if expiry_ms <= now_ms || expiry_ms > now_ms + MAX_ATTESTATION_EXPIRY_MS {
        return Err(Error::AttestationInvalid);
    }
    let message = attestation_message(contract, block, payee, agent, badge_id, attestation.expiry);
    let crypto = CryptoPrimitives {};
    if crypto.verify_ed25519_signature(PublicKeyEd25519(key), attestation.signature, &message) {
        Ok(())
    } else {
        Err(Error::AttestationInvalid)
    }
}

#[init(contract = "payout_blocks")]
fn init(ctx: &InitContext, _state_builder: &mut StateBuilder) -> InitResult<State> {
    let params: InitParams = ctx.parameter_cursor().get()?;
    Ok(State {
        admin: params.admin,
        agent: params.agent,
        policy_version: params.policy_version,
        paused: false,
        auto_release: false,
        window_ms: DEFAULT_WINDOW_MS,
        envelope: None,
        verifier_key: None,
        adjudicators: BTreeMap::new(),
        next_id: 0,
        reserved: Amount::zero(),
        ledger: Vec::new(),
        replay_ids: BTreeSet::new(),
        blocks: BTreeMap::new(),
    })
}

#[receive(contract = "payout_blocks", name = "deposit", payable, mutable, enable_logger)]
fn deposit(_ctx: &ReceiveContext, _host: &mut Host<State>, amount: Amount, logger: &mut Logger) -> Result<(), Error> {
    logger.log(&Event::Deposited { amount })?;
    Ok(())
}

/// Creates a block that reserves its amount. A refusal while paused is logged, not reverted.
#[receive(contract = "payout_blocks", name = "create_block", parameter = "CreateBlockParams", mutable, enable_logger)]
fn create_block(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let params: CreateBlockParams = ctx.parameter_cursor().get()?;
    ensure_admin(host.state(), ctx.sender())?;
    if host.state().paused {
        logger.log(&Event::Denied { block: None, reason: DenyReason::Paused })?;
        return Ok(());
    }
    if params.amount == Amount::zero() || params.due <= ctx.metadata().slot_time() {
        return Err(Error::ParseParams);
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
            delivery_hash: None,
            brief_hash: params.brief_hash,
            held: false,
            judgment: None,
        },
    );
    logger.log(&Event::BlockCreated { id, payee: params.payee, amount: params.amount, due: params.due })?;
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

/// Cancels a block that has not been approved. Its reserved amount becomes free again.
#[receive(contract = "payout_blocks", name = "cancel_block", parameter = "u64", mutable, enable_logger)]
fn cancel_block(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let id: u64 = ctx.parameter_cursor().get()?;
    let state = host.state_mut();
    ensure_admin(state, ctx.sender())?;
    let block = state.blocks.get_mut(&id).ok_or(Error::UnknownBlock)?;
    if !matches!(block.status, Status::Created | Status::Accepted | Status::Delivered) {
        return Err(Error::WrongStatus);
    }
    let amount = block.amount;
    block.status = Status::Cancelled;
    state.reserved = state.reserved.checked_sub(amount).ok_or(Error::Accounting)?;
    logger.log(&Event::BlockCancelled { id })?;
    Ok(())
}

#[receive(contract = "payout_blocks", name = "set_paused", parameter = "bool", mutable, enable_logger)]
fn set_paused(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let paused: bool = ctx.parameter_cursor().get()?;
    let state = host.state_mut();
    ensure_admin(state, ctx.sender())?;
    state.paused = paused;
    logger.log(&Event::PausedChanged { paused })?;
    Ok(())
}

/// Accepts a block. Only the payee can accept, and only before the due time.
#[receive(contract = "payout_blocks", name = "accept_block", parameter = "AcceptParams", mutable, enable_logger)]
fn accept_block(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let params: AcceptParams = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();
    let contract = ctx.self_address();
    let verifier_key = host.state().verifier_key;
    let agent = host.state().agent;
    let block = host.state_mut().blocks.get_mut(&params.id).ok_or(Error::UnknownBlock)?;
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
    if let Some(key) = verifier_key {
        verify_attestation(key, params.attestation.as_ref(), contract, params.id, block.payee, agent, now)?;
    }
    block.status = Status::Accepted;
    logger.log(&Event::BlockAccepted { id: params.id })?;
    Ok(())
}

/// Records the payee's delivery hash. Only the payee can deliver, and only before the due time.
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
    if now >= block.due {
        logger.log(&Event::Denied { block: Some(params.id), reason: DenyReason::DuePassed })?;
        return Ok(());
    }
    block.status = Status::Delivered;
    block.delivery_hash = Some(params.hash);
    logger.log(&Event::DeliverySubmitted { id: params.id, hash: params.hash })?;
    Ok(())
}

/// The owner approves a delivered block. Approval is not paused, so the owner can always act.
#[receive(contract = "payout_blocks", name = "approve_release", parameter = "u64", mutable, enable_logger)]
fn approve_release(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let id: u64 = ctx.parameter_cursor().get()?;
    let state = host.state_mut();
    ensure_admin(state, ctx.sender())?;
    let block = state.blocks.get_mut(&id).ok_or(Error::UnknownBlock)?;
    if block.status != Status::Delivered {
        return Err(Error::WrongStatus);
    }
    block.status = Status::Approved;
    block.held = false;
    logger.log(&Event::ReleaseApproved { id })?;
    Ok(())
}
/// Sets the envelope for agent and adjudicator releases. A zero per-block or daily amount turns it off.
#[receive(contract = "payout_blocks", name = "set_envelope", parameter = "EnvelopeParams", mutable, enable_logger)]
fn set_envelope(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let params: EnvelopeParams = ctx.parameter_cursor().get()?;
    let state = host.state_mut();
    ensure_admin(state, ctx.sender())?;
    let off = params.per_block == Amount::zero() || params.daily == Amount::zero();
    state.envelope = if off {
        None
    } else {
        Some(Envelope { per_block: params.per_block, daily: params.daily })
    };
    logger.log(&Event::EnvelopeSet { per_block: params.per_block, daily: params.daily })?;
    Ok(())
}

/// Pays a block to its payee. The owner releases an approved block at any time, uncapped. The agent
/// and adjudicators release approved blocks within the envelope. A delivered block with an accepted
/// judgment is released by the agent or an adjudicator once its window has ended, if the block is
/// not held and automatic release is on. A refusal is logged and leaves the block as it was.
#[receive(contract = "payout_blocks", name = "release", parameter = "u64", mutable, enable_logger)]
fn release(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let id: u64 = ctx.parameter_cursor().get()?;
    let sender = ctx.sender();
    let now = ctx.metadata().slot_time();
    let state = host.state_mut();
    let is_admin = sender == Address::Account(state.admin);
    let is_agent = sender == Address::Account(state.agent);
    let adjudicator_active = match sender {
        Address::Account(account) => state.adjudicators.get(&account).copied(),
        Address::Contract(_) => None,
    };
    if adjudicator_active == Some(false) {
        return deny(logger, id, DenyReason::AdjudicatorRevoked);
    }
    let is_adjudicator = adjudicator_active == Some(true);
    if !is_admin && !is_agent && !is_adjudicator {
        return Err(Error::NotAgentOrAdmin);
    }
    prune_ledger(state, now);
    if state.paused {
        return deny(logger, id, DenyReason::Paused);
    }
    let (status, payee, amount, delivery_hash, held, judgment) = {
        let block = state.blocks.get(&id).ok_or(Error::UnknownBlock)?;
        (block.status, block.payee, block.amount, block.delivery_hash, block.held, block.judgment.clone())
    };
    let (path, decision_id) = match status {
        Status::Approved => {
            if !is_admin {
                if let Some(reason) = cap_refusal(state, amount)? {
                    return deny(logger, id, reason);
                }
            }
            (ReleasePath::Approval, None)
        }
        Status::Delivered => {
            if is_admin {
                return Err(Error::WrongStatus);
            }
            if held {
                return deny(logger, id, DenyReason::Held);
            }
            if !state.auto_release {
                return deny(logger, id, DenyReason::AutoReleaseOff);
            }
            let (decision_id, adjudicator, window_end) = match judgment {
                Some(Judgment::Accepted { decision_id, adjudicator, window_end }) => {
                    (decision_id, adjudicator, window_end)
                }
                _ => return deny(logger, id, DenyReason::NoAcceptedDecision),
            };
            if state.adjudicators.get(&adjudicator) != Some(&true) {
                return deny(logger, id, DenyReason::AdjudicatorRevoked);
            }
            if now < window_end {
                return deny(logger, id, DenyReason::WindowOpen);
            }
            if let Some(reason) = cap_refusal(state, amount)? {
                return deny(logger, id, reason);
            }
            (ReleasePath::Judgment, Some(decision_id))
        }
        _ => return Err(Error::WrongStatus),
    };
    let delivery_hash = delivery_hash.ok_or(Error::Accounting)?;
    if !is_admin {
        state.ledger.push((now, amount));
    }
    state.blocks.get_mut(&id).ok_or(Error::UnknownBlock)?.status = Status::Released;
    state.reserved = state.reserved.checked_sub(amount).ok_or(Error::Accounting)?;
    host.invoke_transfer(&payee, amount).map_err(|_| Error::TransferFailed)?;
    logger.log(&Event::Released { id, payee, amount, delivery_hash, path, decision_id })?;
    Ok(())
}
/// Adds an adjudicator. The admin and the agent cannot also judge.
#[receive(contract = "payout_blocks", name = "register_adjudicator", parameter = "AccountAddress", mutable, enable_logger)]
fn register_adjudicator(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let adjudicator: AccountAddress = ctx.parameter_cursor().get()?;
    let state = host.state_mut();
    ensure_admin(state, ctx.sender())?;
    if adjudicator == state.admin || adjudicator == state.agent {
        return Err(Error::RoleConflict);
    }
    state.adjudicators.insert(adjudicator, true);
    logger.log(&Event::AdjudicatorRegistered { adjudicator })?;
    Ok(())
}

/// Revokes an adjudicator. A revoked account cannot submit decisions, and its open windows
/// stop releasing automatically.
#[receive(contract = "payout_blocks", name = "revoke_adjudicator", parameter = "AccountAddress", mutable, enable_logger)]
fn revoke_adjudicator(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let adjudicator: AccountAddress = ctx.parameter_cursor().get()?;
    let state = host.state_mut();
    ensure_admin(state, ctx.sender())?;
    if let Some(active) = state.adjudicators.get_mut(&adjudicator) {
        *active = false;
    }
    logger.log(&Event::AdjudicatorRevoked { adjudicator })?;
    Ok(())
}

/// Sets how long a judged delivery waits before automatic release. Only later decisions use it.
#[receive(contract = "payout_blocks", name = "set_window", parameter = "u64", mutable, enable_logger)]
fn set_window(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let window_ms: u64 = ctx.parameter_cursor().get()?;
    let state = host.state_mut();
    ensure_admin(state, ctx.sender())?;
    if !(MIN_WINDOW_MS..=MAX_WINDOW_MS).contains(&window_ms) {
        return Err(Error::ParseParams);
    }
    state.window_ms = window_ms;
    logger.log(&Event::WindowSet { window_ms })?;
    Ok(())
}

/// Records an adjudicator's decision on a delivered block. A decision id is used up on its first
/// use, even if the decision is then refused. Only an Accepted or Rejected judgment changes the block.
#[receive(contract = "payout_blocks", name = "submit_decision", parameter = "SubmitDecisionParams", mutable, enable_logger)]
fn submit_decision(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let params: SubmitDecisionParams = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();
    let adjudicator = match ctx.sender() {
        Address::Account(account) => account,
        Address::Contract(_) => return Err(Error::NotAdjudicator),
    };
    let state = host.state_mut();
    if state.adjudicators.get(&adjudicator) != Some(&true) {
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
    let window_ms = state.window_ms;
    let policy_version = state.policy_version;
    let block = state.blocks.get_mut(&params.block).ok_or(Error::UnknownBlock)?;
    if block.status != Status::Delivered {
        return deny(logger, params.block, DenyReason::NotDelivered);
    }
    if block.delivery_hash != Some(params.delivery_hash) || block.brief_hash != params.brief_hash {
        return deny(logger, params.block, DenyReason::StaleBinding);
    }
    if params.policy_version != policy_version {
        return deny(logger, params.block, DenyReason::PolicyVersion);
    }
    if block.judgment.is_some() {
        return deny(logger, params.block, DenyReason::AlreadyDecided);
    }
    let outcome = match (params.satisfied, params.verdict, params.confidence) {
        (true, Verdict::Delivered, Confidence::High) => Outcome::Accepted,
        (false, Verdict::NotDelivered, Confidence::High) => Outcome::Rejected,
        _ => Outcome::Undetermined,
    };
    match outcome {
        Outcome::Accepted => {
            let window_end = add_millis(now, window_ms);
            block.judgment = Some(Judgment::Accepted { decision_id: params.decision_id, adjudicator, window_end });
            logger.log(&Event::WindowOpened { block: params.block, window_end })?;
        }
        Outcome::Rejected => {
            block.judgment = Some(Judgment::Rejected { decision_id: params.decision_id, adjudicator });
        }
        Outcome::Undetermined => {}
    }
    logger.log(&Event::DecisionRecorded {
        block: params.block,
        decision_id: params.decision_id,
        outcome,
        evidence_hash: params.evidence_hash,
    })?;
    Ok(())
}
/// Holds or releases a delivered block. A held block is not released automatically. Works while paused.
#[receive(contract = "payout_blocks", name = "set_hold", parameter = "SetHoldParams", mutable, enable_logger)]
fn set_hold(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let params: SetHoldParams = ctx.parameter_cursor().get()?;
    let state = host.state_mut();
    ensure_admin(state, ctx.sender())?;
    let block = state.blocks.get_mut(&params.id).ok_or(Error::UnknownBlock)?;
    if block.status != Status::Delivered {
        return Err(Error::WrongStatus);
    }
    block.held = params.held;
    logger.log(&Event::Held { block: params.id, held: params.held })?;
    Ok(())
}

/// Turns automatic release on or off. It is off by default.
#[receive(contract = "payout_blocks", name = "set_auto_release", parameter = "bool", mutable, enable_logger)]
fn set_auto_release(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let on: bool = ctx.parameter_cursor().get()?;
    let state = host.state_mut();
    ensure_admin(state, ctx.sender())?;
    state.auto_release = on;
    logger.log(&Event::AutoReleaseSet { on })?;
    Ok(())
}
/// Sets or clears the badge verifier key. With no key, `accept_block` ignores attestations.
#[receive(contract = "payout_blocks", name = "set_verifier_key", parameter = "SetVerifierKeyParams", mutable, enable_logger)]
fn set_verifier_key(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let params: SetVerifierKeyParams = ctx.parameter_cursor().get()?;
    let state = host.state_mut();
    ensure_admin(state, ctx.sender())?;
    state.verifier_key = params.key;
    logger.log(&Event::VerifierKeySet { key: params.key })?;
    Ok(())
}

/// Read-only view of the whole state. The tests and the app read state through it.
#[receive(contract = "payout_blocks", name = "view", return_value = "State")]
fn view(_ctx: &ReceiveContext, host: &Host<State>) -> Result<State, Error> {
    Ok(host.state().clone())
}
