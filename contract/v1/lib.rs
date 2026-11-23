//! Production payout blocks: a project's testnet CCD is held in blocks, and the contract
//! releases a block only after the owner approves the delivery.
#![no_std]

use concordium_std::collections::BTreeMap;
use concordium_std::*;

/// Where a block is in its life. Each step moves forward once. A block can be
/// cancelled until it is approved.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub enum Status {
    Created,
    Accepted,
    Delivered,
    Approved,
    Released,
    Cancelled,
}

/// One payment owed to a payee.
#[derive(Debug, Clone, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub struct Block {
    pub payee: AccountAddress,
    pub amount: Amount,
    pub due: Timestamp,
    pub status: Status,
    pub delivery_hash: Option<[u8; 32]>,
}

#[derive(Debug, Serial, Deserial, SchemaType)]
pub struct State {
    pub admin: AccountAddress,
    pub agent: AccountAddress,
    pub paused: bool,
    pub next_id: u64,
    /// Amount held for blocks that are not yet released or cancelled.
    pub reserved: Amount,
    pub blocks: BTreeMap<u64, Block>,
}

#[derive(Debug, PartialEq, Eq, Reject, Serial, Deserial, SchemaType)]
pub enum Error {
    ParseParams,
    NotAdmin,
    NotPayee,
    NotAgentOrAdmin,
    UnknownBlock,
    WrongStatus,
    InsufficientFreeBalance,
    Paused,
    TransferFailed,
    LogFull,
    /// The contract's own books disagree. Unreachable while the reserve rules hold.
    Accounting,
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

/// Every state change logs one event. Receipts are built from these events.
#[derive(Debug, PartialEq, Eq, Serial, Deserial, SchemaType)]
pub enum Event {
    Deposited { amount: Amount },
    BlockCreated { id: u64, payee: AccountAddress, amount: Amount, due: Timestamp },
    BlockAccepted { id: u64 },
    DeliverySubmitted { id: u64, hash: [u8; 32] },
    ReleaseApproved { id: u64 },
    Released { id: u64, payee: AccountAddress, amount: Amount, delivery_hash: [u8; 32] },
    BlockCancelled { id: u64 },
    PausedChanged { paused: bool },
}

#[derive(Serial, Deserial, SchemaType)]
pub struct InitParams {
    pub admin: AccountAddress,
    pub agent: AccountAddress,
}

#[derive(Serial, Deserial, SchemaType)]
pub struct CreateBlockParams {
    pub payee: AccountAddress,
    pub amount: Amount,
    pub due: Timestamp,
}

#[derive(Serial, Deserial, SchemaType)]
pub struct SubmitDeliveryParams {
    pub id: u64,
    pub hash: [u8; 32],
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

#[init(contract = "payout_blocks")]
fn init(ctx: &InitContext, _state_builder: &mut StateBuilder) -> InitResult<State> {
    let params: InitParams = ctx.parameter_cursor().get()?;
    Ok(State {
        admin: params.admin,
        agent: params.agent,
        paused: false,
        next_id: 0,
        reserved: Amount::zero(),
        blocks: BTreeMap::new(),
    })
}

#[receive(contract = "payout_blocks", name = "deposit", payable, mutable, enable_logger)]
fn deposit(_ctx: &ReceiveContext, _host: &mut Host<State>, amount: Amount, logger: &mut Logger) -> Result<(), Error> {
    logger.log(&Event::Deposited { amount })?;
    Ok(())
}

#[receive(contract = "payout_blocks", name = "create_block", parameter = "CreateBlockParams", return_value = "u64", mutable, enable_logger)]
fn create_block(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<u64, Error> {
    let params: CreateBlockParams = ctx.parameter_cursor().get()?;
    ensure_admin(host.state(), ctx.sender())?;
    if params.amount > free_balance(host) {
        return Err(Error::InsufficientFreeBalance);
    }
    let state = host.state_mut();
    let id = state.next_id;
    state.next_id += 1;
    state.reserved = state.reserved.checked_add(params.amount).ok_or(Error::Accounting)?;
    state.blocks.insert(
        id,
        Block { payee: params.payee, amount: params.amount, due: params.due, status: Status::Created, delivery_hash: None },
    );
    logger.log(&Event::BlockCreated { id, payee: params.payee, amount: params.amount, due: params.due })?;
    Ok(id)
}

#[receive(contract = "payout_blocks", name = "accept_block", parameter = "u64", mutable, enable_logger)]
fn accept_block(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let id: u64 = ctx.parameter_cursor().get()?;
    let block = host.state_mut().blocks.get_mut(&id).ok_or(Error::UnknownBlock)?;
    if ctx.sender() != Address::Account(block.payee) {
        return Err(Error::NotPayee);
    }
    if block.status != Status::Created {
        return Err(Error::WrongStatus);
    }
    block.status = Status::Accepted;
    logger.log(&Event::BlockAccepted { id })?;
    Ok(())
}

#[receive(contract = "payout_blocks", name = "submit_delivery", parameter = "SubmitDeliveryParams", mutable, enable_logger)]
fn submit_delivery(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let params: SubmitDeliveryParams = ctx.parameter_cursor().get()?;
    let block = host.state_mut().blocks.get_mut(&params.id).ok_or(Error::UnknownBlock)?;
    if ctx.sender() != Address::Account(block.payee) {
        return Err(Error::NotPayee);
    }
    if block.status != Status::Accepted {
        return Err(Error::WrongStatus);
    }
    block.status = Status::Delivered;
    block.delivery_hash = Some(params.hash);
    logger.log(&Event::DeliverySubmitted { id: params.id, hash: params.hash })?;
    Ok(())
}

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
    logger.log(&Event::ReleaseApproved { id })?;
    Ok(())
}

/// Pays an approved block to its payee. Refused while the contract is paused.
#[receive(contract = "payout_blocks", name = "release", parameter = "u64", mutable, enable_logger)]
fn release(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let id: u64 = ctx.parameter_cursor().get()?;
    let sender = ctx.sender();
    let state = host.state_mut();
    if sender != Address::Account(state.agent) && sender != Address::Account(state.admin) {
        return Err(Error::NotAgentOrAdmin);
    }
    if state.paused {
        return Err(Error::Paused);
    }
    let block = state.blocks.get_mut(&id).ok_or(Error::UnknownBlock)?;
    if block.status != Status::Approved {
        return Err(Error::WrongStatus);
    }
    let (payee, amount) = (block.payee, block.amount);
    let delivery_hash = block.delivery_hash.ok_or(Error::Accounting)?;
    block.status = Status::Released;
    state.reserved = state.reserved.checked_sub(amount).ok_or(Error::Accounting)?;
    host.invoke_transfer(&payee, amount).map_err(|_| Error::TransferFailed)?;
    logger.log(&Event::Released { id, payee, amount, delivery_hash })?;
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
