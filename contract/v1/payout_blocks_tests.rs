//! Integration tests for the payout blocks contract. Each test deploys the module built by
//! `cargo concordium build` onto a simulated Concordium chain and calls its entrypoints.
use concordium_smart_contract_testing::*;
use payout_blocks::{CreateBlockParams, Error, Event, InitParams, SubmitDeliveryParams};

const MODULE_PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/concordium-out/module.wasm.v1");
const ADMIN: AccountAddress = AccountAddress([1; 32]);
const AGENT: AccountAddress = AccountAddress([2; 32]);
const PAYEE: AccountAddress = AccountAddress([3; 32]);
const OTHER: AccountAddress = AccountAddress([4; 32]);
const HASH_A: [u8; 32] = [0xaa; 32];
const HASH_B: [u8; 32] = [0xbb; 32];
/// Ten CCD in micro CCD, the value of the test blocks.
const TEN_CCD: u64 = 10_000_000;

type Outcome = Result<ContractInvokeSuccess, Error>;

fn due() -> Timestamp {
    Timestamp::from_timestamp_millis(1_800_000_000_000)
}

/// Turns a chain result into a success, or the contract's own rejection.
fn outcome(result: Result<ContractInvokeSuccess, ContractInvokeError>) -> Outcome {
    match result {
        Ok(success) => Ok(success),
        Err(error) => {
            let bytes = error.return_value().expect("the contract trapped instead of rejecting");
            Err(from_bytes(bytes).expect("the rejection holds an Error"))
        }
    }
}

fn events(success: &ContractInvokeSuccess) -> Vec<Event> {
    success
        .events()
        .flat_map(|(_, events)| events.iter())
        .map(|event| event.parse::<Event>().expect("the event decodes"))
        .collect()
}

struct Harness {
    chain: Chain,
    contract: ContractAddress,
}

impl Harness {
    fn new() -> Self {
        let mut chain = Chain::new();
        for address in [ADMIN, AGENT, PAYEE, OTHER] {
            chain.create_account(Account::new(address, Amount::from_ccd(1_000)));
        }
        let module = module_load_v1(MODULE_PATH)
            .expect("build the module first with `cargo concordium build`");
        let deployed = chain
            .module_deploy_v1(Signer::with_one_key(), ADMIN, module)
            .expect("the module deploys");
        let params = InitParams { admin: ADMIN, agent: AGENT };
        let init = chain
            .contract_init(
                Signer::with_one_key(),
                ADMIN,
                Energy::from(100_000),
                InitContractPayload {
                    amount: Amount::zero(),
                    mod_ref: deployed.module_reference,
                    init_name: OwnedContractName::new_unchecked("init_payout_blocks".to_string()),
                    param: OwnedParameter::try_from(to_bytes(&params)).expect("the parameter fits"),
                },
            )
            .expect("the contract initialises");
        Self { chain, contract: init.contract_address }
    }

    fn call(&mut self, sender: AccountAddress, amount: Amount, entrypoint: &str, message: Vec<u8>) -> Outcome {
        outcome(self.chain.contract_update(
            Signer::with_one_key(),
            sender,
            Address::Account(sender),
            Energy::from(100_000),
            UpdateContractPayload {
                amount,
                address: self.contract,
                receive_name: OwnedReceiveName::new_unchecked(format!("payout_blocks.{entrypoint}")),
                message: OwnedParameter::try_from(message).expect("the parameter fits"),
            },
        ))
    }

    fn balance(&self, address: AccountAddress) -> Amount {
        self.chain.account_balance(address).expect("the account exists").total
    }

    /// Micro CCD the account gained since `before`. Take `before` just before the call under
    /// test: an account pays the fees of its own calls, and those are not part of a payout.
    fn received(&self, address: AccountAddress, before: Amount) -> u64 {
        self.balance(address).micro_ccd - before.micro_ccd
    }

    fn deposit(&mut self, sender: AccountAddress, amount: Amount) -> Outcome {
        self.call(sender, amount, "deposit", to_bytes(&()))
    }

    fn create(&mut self, sender: AccountAddress, payee: AccountAddress, amount: Amount) -> Result<u64, Error> {
        let params = CreateBlockParams { payee, amount, due: due() };
        let success = self.call(sender, Amount::zero(), "create_block", to_bytes(&params))?;
        Ok(success.parse_return_value::<u64>().expect("create_block returns the block id"))
    }

    fn accept(&mut self, sender: AccountAddress, id: u64) -> Outcome {
        self.call(sender, Amount::zero(), "accept_block", to_bytes(&id))
    }

    fn deliver(&mut self, sender: AccountAddress, id: u64, hash: [u8; 32]) -> Outcome {
        let params = SubmitDeliveryParams { id, hash };
        self.call(sender, Amount::zero(), "submit_delivery", to_bytes(&params))
    }

    fn approve(&mut self, sender: AccountAddress, id: u64) -> Outcome {
        self.call(sender, Amount::zero(), "approve_release", to_bytes(&id))
    }

    fn release(&mut self, sender: AccountAddress, id: u64) -> Outcome {
        self.call(sender, Amount::zero(), "release", to_bytes(&id))
    }

    fn cancel(&mut self, sender: AccountAddress, id: u64) -> Outcome {
        self.call(sender, Amount::zero(), "cancel_block", to_bytes(&id))
    }

    fn pause(&mut self, sender: AccountAddress, paused: bool) -> Outcome {
        self.call(sender, Amount::zero(), "set_paused", to_bytes(&paused))
    }

    /// A block that has been accepted, delivered with HASH_A, and approved.
    fn approved_block(&mut self, amount: Amount) -> u64 {
        let id = self.create(ADMIN, PAYEE, amount).expect("create the block");
        self.accept(PAYEE, id).expect("the payee accepts");
        self.deliver(PAYEE, id, HASH_A).expect("the payee delivers");
        self.approve(ADMIN, id).expect("the admin approves");
        id
    }
}

#[test]
fn create_block_requires_admin() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    assert_eq!(h.create(AGENT, PAYEE, Amount::from_ccd(10)), Err(Error::NotAdmin));
}

#[test]
fn create_block_refuses_amount_above_free_balance() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.create(ADMIN, PAYEE, Amount::from_ccd(60)).expect("a block within the free balance");
    assert_eq!(h.create(ADMIN, PAYEE, Amount::from_ccd(50)), Err(Error::InsufficientFreeBalance));
    h.create(ADMIN, PAYEE, Amount::from_ccd(40)).expect("a block equal to the free balance");
}

#[test]
fn accept_only_by_payee() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = h.create(ADMIN, PAYEE, Amount::from_ccd(10)).expect("create");
    assert_eq!(h.accept(ADMIN, id).err(), Some(Error::NotPayee));
    assert_eq!(h.accept(AGENT, id).err(), Some(Error::NotPayee));
    h.accept(PAYEE, id).expect("the payee accepts");
}

#[test]
fn delivery_only_after_accept() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = h.create(ADMIN, PAYEE, Amount::from_ccd(10)).expect("create");
    assert_eq!(h.deliver(PAYEE, id, HASH_A).err(), Some(Error::WrongStatus));
    h.accept(PAYEE, id).expect("accept");
    h.deliver(PAYEE, id, HASH_A).expect("delivery after accept");
}

#[test]
fn approve_only_after_delivery() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = h.create(ADMIN, PAYEE, Amount::from_ccd(10)).expect("create");
    h.accept(PAYEE, id).expect("accept");
    assert_eq!(h.approve(ADMIN, id).err(), Some(Error::WrongStatus));
    h.deliver(PAYEE, id, HASH_A).expect("deliver");
    h.approve(ADMIN, id).expect("approve after delivery");
}

#[test]
fn release_refused_before_approval() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = h.create(ADMIN, PAYEE, Amount::from_ccd(10)).expect("create");
    h.accept(PAYEE, id).expect("accept");
    h.deliver(PAYEE, id, HASH_A).expect("deliver");
    let before = h.balance(PAYEE);
    assert_eq!(h.release(AGENT, id).err(), Some(Error::WrongStatus));
    assert_eq!(h.release(ADMIN, id).err(), Some(Error::WrongStatus));
    assert_eq!(h.balance(PAYEE), before);
}

#[test]
fn release_pays_once() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = h.approved_block(Amount::from_ccd(10));
    let before = h.balance(PAYEE);
    let released = h.release(AGENT, id).expect("the agent releases an approved block");
    assert_eq!(h.received(PAYEE, before), TEN_CCD);
    assert_eq!(
        events(&released),
        vec![Event::Released { id, payee: PAYEE, amount: Amount::from_ccd(10), delivery_hash: HASH_A }]
    );
    assert_eq!(h.release(AGENT, id).err(), Some(Error::WrongStatus));
    assert_eq!(h.received(PAYEE, before), TEN_CCD);
}

#[test]
fn release_frees_its_reserve() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = h.approved_block(Amount::from_ccd(60));
    h.release(AGENT, id).expect("the agent releases the approved block");
    h.create(ADMIN, PAYEE, Amount::from_ccd(40)).expect("the 40 CCD left after the release is free");
    assert_eq!(h.create(ADMIN, PAYEE, Amount::from_ccd(1)), Err(Error::InsufficientFreeBalance));
}

#[test]
fn release_only_by_agent_or_admin() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = h.approved_block(Amount::from_ccd(10));
    assert_eq!(h.release(PAYEE, id).err(), Some(Error::NotAgentOrAdmin));
    assert_eq!(h.release(OTHER, id).err(), Some(Error::NotAgentOrAdmin));
    let before = h.balance(PAYEE);
    h.release(ADMIN, id).expect("the admin may release");
    assert_eq!(h.received(PAYEE, before), TEN_CCD);
}

#[test]
fn cancel_refused_after_approval() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let first = h.create(ADMIN, PAYEE, Amount::from_ccd(100)).expect("the whole balance is reserved");
    h.cancel(ADMIN, first).expect("cancel before approval");
    let second = h.create(ADMIN, PAYEE, Amount::from_ccd(100)).expect("the cancelled amount is free again");
    h.accept(PAYEE, second).expect("accept");
    h.deliver(PAYEE, second, HASH_A).expect("deliver");
    h.approve(ADMIN, second).expect("approve");
    assert_eq!(h.cancel(ADMIN, second).err(), Some(Error::WrongStatus));
}

#[test]
fn set_paused_blocks_release() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = h.approved_block(Amount::from_ccd(10));
    assert_eq!(h.pause(AGENT, true).err(), Some(Error::NotAdmin));
    h.pause(ADMIN, true).expect("the admin pauses");
    assert_eq!(h.release(AGENT, id).err(), Some(Error::Paused));
    h.pause(ADMIN, false).expect("the admin unpauses");
    let before = h.balance(PAYEE);
    h.release(AGENT, id).expect("release after unpause");
    assert_eq!(h.received(PAYEE, before), TEN_CCD);
}

#[test]
fn delivery_resubmission_after_approval_refused() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = h.approved_block(Amount::from_ccd(10));
    assert_eq!(h.deliver(PAYEE, id, HASH_B).err(), Some(Error::WrongStatus));
    let released = h.release(AGENT, id).expect("release");
    assert_eq!(
        events(&released),
        vec![Event::Released { id, payee: PAYEE, amount: Amount::from_ccd(10), delivery_hash: HASH_A }]
    );
}
