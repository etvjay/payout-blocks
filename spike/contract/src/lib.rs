//! Task 1 throwaway spike: can a contract hold CCD and pay it to an account?
#![no_std]
use concordium_std::*;

#[derive(Serial, Deserial, SchemaType)]
pub struct State {
    admin: AccountAddress,
}

#[derive(Debug, PartialEq, Eq, Reject, Serial, SchemaType)]
pub enum Error {
    ParseParams,
    Unauthorized,
    TransferFailed,
}

impl From<ParseError> for Error {
    fn from(_: ParseError) -> Self {
        Error::ParseParams
    }
}

#[derive(Serial, Deserial, SchemaType)]
pub struct PayParam {
    to: AccountAddress,
    amount: Amount,
}

#[init(contract = "payout_spike")]
fn init(ctx: &InitContext, _state_builder: &mut StateBuilder) -> InitResult<State> {
    Ok(State { admin: ctx.init_origin() })
}

#[receive(contract = "payout_spike", name = "deposit", payable)]
fn deposit(_ctx: &ReceiveContext, _host: &Host<State>, _amount: Amount) -> ReceiveResult<()> {
    Ok(())
}

#[receive(contract = "payout_spike", name = "pay", parameter = "PayParam", mutable)]
fn pay(ctx: &ReceiveContext, host: &mut Host<State>) -> Result<(), Error> {
    ensure!(ctx.sender().matches_account(&host.state().admin), Error::Unauthorized);
    let param: PayParam = ctx.parameter_cursor().get()?;
    host.invoke_transfer(&param.to, param.amount).map_err(|_| Error::TransferFailed)?;
    Ok(())
}
