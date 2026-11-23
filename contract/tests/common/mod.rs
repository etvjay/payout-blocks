//! Shared harness for the payout blocks v3 contract tests.
#![allow(dead_code)]

use concordium_smart_contract_testing::*;
use concordium_std::SignatureEd25519;
use payout_blocks::{AcceptParams, Attestation, CreateBlockParams, DenyReason, Error, Event, InitParams, Outcome, State, Status, SubmitDecisionParams, SubmitDeliveryParams};
use serde_json::Value;
use std::collections::BTreeMap;

pub const MODULE_PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/concordium-out/module.wasm.v3");
pub const ADMIN: AccountAddress = AccountAddress([1; 32]);
pub const PAYEE: AccountAddress = AccountAddress([3; 32]);
pub const OTHER: AccountAddress = AccountAddress([4; 32]);
pub const JUDGE: AccountAddress = AccountAddress([5; 32]);
pub const JUDGE_B: AccountAddress = AccountAddress([6; 32]);
pub const BRIEF_A: [u8; 32] = [0x11; 32];
pub const POLICY_VERSION: u32 = 3;
pub const START_MS: u64 = 1_800_000_000_000;
pub const DAY_MS: u64 = 86_400_000;
pub const DELIVERY_A: [u8; 32] = [0x22; 32];
pub const DELIVERY_B: [u8; 32] = [0x33; 32];
pub const EVIDENCE: [u8; 32] = [0x77; 32];
/// The verifier public key of the test vectors. Its signing seed is fixed in make_attestation.py.
pub const VERIFIER_KEY: [u8; 32] = [
    0x21, 0x52, 0xf8, 0xd1, 0x9b, 0x79, 0x1d, 0x24,
    0x45, 0x32, 0x42, 0xe1, 0x5f, 0x2e, 0xab, 0x6c,
    0xb7, 0xcf, 0xfa, 0x7b, 0x6a, 0x5e, 0xd3, 0x00,
    0x97, 0x96, 0x0e, 0x06, 0x98, 0x81, 0xdb, 0x12,
];

/// What a call returns: the success, or the contract's own refusal.
pub type CallResult = Result<ContractInvokeSuccess, Error>;

/// Turns a chain result into a success, or the contract's own refusal.
pub fn outcome(result: Result<ContractInvokeSuccess, ContractInvokeError>) -> CallResult {
    match result {
        Ok(success) => Ok(success),
        Err(error) => {
            let bytes = error.return_value().expect("the contract trapped instead of rejecting");
            Err(from_bytes(bytes).expect("the rejection holds an Error"))
        }
    }
}

/// Every event a call logged, decoded.
pub fn events(success: &ContractInvokeSuccess) -> Vec<Event> {
    success
        .events()
        .flat_map(|(_, events)| events.iter())
        .map(|event| event.parse::<Event>().expect("the event decodes"))
        .collect()
}

pub fn assert_reverted(result: &CallResult, expected: Error) {
    assert_eq!(result.as_ref().err(), Some(&expected));
}

/// Checks that a refusal completes the call and logs exactly one `Denied` with this reason.
pub fn assert_denied(result: &CallResult, reason: DenyReason) {
    let success = result.as_ref().expect("a refusal completes the call");
    let reasons: Vec<DenyReason> = events(success)
        .iter()
        .filter_map(|event| match event {
            Event::Denied { reason, .. } => Some(*reason),
            _ => None,
        })
        .collect();
    assert_eq!(reasons, vec![reason]);
}

/// A block's default review window: 48 hours. Its default decision time, counted from delivery: 72 hours.
pub const WINDOW_MS: u64 = 172_800_000;
pub const DECISION_MS: u64 = 259_200_000;

/// The time `ms` milliseconds after `t`.
pub fn after(t: Timestamp, ms: u64) -> Timestamp {
    Timestamp::from_timestamp_millis(t.timestamp_millis() + ms)
}

/// The default due time of a block: one day after the start of the chain.
pub fn due() -> Timestamp {
    after(Timestamp::from_timestamp_millis(START_MS), DAY_MS)
}

/// The id of the block that a successful create call logged.
pub fn created_id(result: &CallResult) -> u64 {
    let success = result.as_ref().expect("the block is created");
    events(success)
        .iter()
        .find_map(|event| match event {
            Event::BlockCreated { id, .. } => Some(*id),
            _ => None,
        })
        .expect("BlockCreated is logged")
}

/// Init parameters for the test contract: a 10 CCD per-block maximum and a 20 CCD daily cap.
pub fn default_params() -> InitParams {
    InitParams {
        admin: ADMIN,
        policy_version: POLICY_VERSION,
        per_block_max: Amount::from_ccd(10),
        daily_cap: Amount::from_ccd(20),
        verifier_key: VERIFIER_KEY,
    }
}

/// The attestation vectors that `tests/vectors/make_attestation.py` wrote. Each case is signed
/// outside the contract, so the tests check the contract against an independent signer.
const VECTORS: &str = include_str!("../vectors/v3-attestation.json");

/// One case of the attestation vectors, by its id.
pub fn vector_case(name: &str) -> Value {
    let vectors: Value = serde_json::from_str(VECTORS).expect("the attestation vectors parse");
    vectors["cases"]
        .as_array()
        .expect("cases is an array")
        .iter()
        .find(|c| c["id"] == name)
        .unwrap_or_else(|| panic!("no attestation case named {name}"))
        .clone()
}

/// The verifier public key that the vectors were signed with.
pub fn vector_public_key() -> [u8; 32] {
    let vectors: Value = serde_json::from_str(VECTORS).expect("the attestation vectors parse");
    unhex(vectors["public_key"].as_str().expect("public_key is a string")).try_into().expect("32 bytes")
}

/// The attestation that a vector case carries.
pub fn vector_attestation(name: &str) -> Attestation {
    let case = vector_case(name);
    Attestation {
        badge_id: case["badge_id"].as_str().expect("badge_id is a string").to_string(),
        expiry: Timestamp::from_timestamp_millis(case["expiry_ms"].as_u64().expect("expiry_ms is a number")),
        signature: SignatureEd25519(
            unhex(case["signature"].as_str().expect("signature is a string")).try_into().expect("64 bytes"),
        ),
    }
}

/// Decodes a lowercase hex string from the vectors.
pub fn unhex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).expect("the vector is hex"))
        .collect()
}

/// Checks that a decision completed and logged `DecisionRecorded` with this outcome.
pub fn assert_recorded(result: &CallResult, expected: Outcome) {
    let success = result.as_ref().expect("the decision completes");
    let outcomes: Vec<Outcome> = events(success)
        .iter()
        .filter_map(|event| match event {
            Event::DecisionRecorded { outcome, .. } => Some(*outcome),
            _ => None,
        })
        .collect();
    assert_eq!(outcomes, vec![expected]);
}

/// The reason a refused init gave. Init returns no value, so a refusal carries only the derived
/// code, which is -1 for the first variant of `Error`. Init refuses only with `ParseParams`.
/// Any other init failure is a test bug, so it panics.
fn init_refusal(error: ContractInitError) -> Error {
    match error.kind {
        ContractInitErrorKind::ExecutionError {
            error: InitExecutionError::Reject { reason: -1, .. },
            ..
        } => Error::ParseParams,
        other => panic!("init failed without a ParseParams refusal: {other:?}"),
    }
}

/// True for the statuses that a block never leaves: released, refunded, or split.
pub fn is_final(status: Status) -> bool {
    matches!(status, Status::Released | Status::Refunded | Status::Split)
}

/// A simulated chain with the contract deployed. `finals` records each block's status once it became
/// final, so `assert_invariants` can check that the status never changes afterwards.
pub struct Harness {
    chain: Chain,
    contract: ContractAddress,
    finals: BTreeMap<u64, Status>,
}

impl Harness {
    /// A harness whose contract is initialised with `default_params`.
    pub fn new() -> Self {
        Self::deploy(default_params()).expect("the contract initialises")
    }

    /// Deploys the module and runs init with `params`. A refused init returns the contract's reason.
    pub fn deploy(params: InitParams) -> Result<Self, Error> {
        let mut chain = Chain::builder()
            .block_time(Timestamp::from_timestamp_millis(START_MS))
            .build()
            .expect("the chain builds");
        for address in [ADMIN, PAYEE, OTHER, JUDGE, JUDGE_B] {
            chain.create_account(Account::new(address, Amount::from_ccd(1_000)));
        }
        let module = module_load_v1(MODULE_PATH).expect("build the module first with `cargo concordium build`");
        let deployed = chain
            .module_deploy_v1(Signer::with_one_key(), ADMIN, module)
            .expect("the module deploys");
        let init = chain.contract_init(
            Signer::with_one_key(),
            ADMIN,
            Energy::from(100_000),
            InitContractPayload {
                amount: Amount::zero(),
                mod_ref: deployed.module_reference,
                init_name: OwnedContractName::new_unchecked("init_payout_blocks".to_string()),
                param: OwnedParameter::try_from(to_bytes(&params)).expect("the parameter fits"),
            },
        );
        match init {
            Ok(init) => Ok(Self { chain, contract: init.contract_address, finals: BTreeMap::new() }),
            Err(error) => Err(init_refusal(error)),
        }
    }

    /// Sends a call to the contract. A refusal from the contract comes back as `Err`.
    pub fn call(&mut self, sender: AccountAddress, amount: Amount, entrypoint: &str, message: Vec<u8>) -> CallResult {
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

    /// Reads the contract state through the read-only `view` entrypoint.
    pub fn state(&mut self) -> State {
        let payload = UpdateContractPayload {
            amount: Amount::zero(),
            address: self.contract,
            receive_name: OwnedReceiveName::new_unchecked("payout_blocks.view".to_string()),
            message: OwnedParameter::try_from(Vec::new()).expect("an empty parameter fits"),
        };
        let success = outcome(self.chain.contract_invoke(ADMIN, Address::Account(ADMIN), Energy::from(100_000), payload))
            .expect("view succeeds");
        success.parse_return_value::<State>().expect("view returns the state")
    }

    pub fn contract_balance(&self) -> Amount {
        self.chain.get_contract(self.contract).expect("the contract exists").self_balance
    }

    pub fn deposit(&mut self, sender: AccountAddress, amount: Amount) -> CallResult {
        self.call(sender, amount, "deposit", to_bytes(&()))
    }

    pub fn withdraw(&mut self, sender: AccountAddress, amount: Amount) -> CallResult {
        self.call(sender, Amount::zero(), "withdraw", to_bytes(&amount))
    }

    /// Moves the simulated chain clock forward to `at`.
    pub fn tick_to(&mut self, at: Timestamp) {
        let now = self.chain.block_time().timestamp_millis();
        let delta = at.timestamp_millis().checked_sub(now).expect("time only moves forward");
        self.chain.tick_block_time(Duration::from_millis(delta)).expect("the clock ticks");
    }

    pub fn now(&self) -> Timestamp {
        self.chain.block_time()
    }

    /// The address of the deployed contract instance.
    pub fn address(&self) -> ContractAddress {
        self.contract
    }

    pub fn balance(&self, address: AccountAddress) -> Amount {
        self.chain.account_balance(address).expect("the account exists").total
    }

    /// Micro CCD the account gained since `before`. Take `before` just before the call under
    /// test: an account pays the fees of its own calls, and those are not part of a payout.
    pub fn received(&self, address: AccountAddress, before: Amount) -> u64 {
        self.balance(address).micro_ccd - before.micro_ccd
    }

    /// Creates a block with explicit terms.
    pub fn create_terms(
        &mut self,
        sender: AccountAddress,
        payee: AccountAddress,
        amount: Amount,
        due: Timestamp,
        window_ms: u64,
        decision_ms: u64,
    ) -> CallResult {
        let params = CreateBlockParams { payee, amount, due, brief_hash: BRIEF_A, window_ms, decision_ms };
        self.call(sender, Amount::zero(), "create_block", to_bytes(&params))
    }

    /// Creates a block with the default terms: a 48-hour window, a 72-hour decision time, due in one day.
    pub fn create(&mut self, sender: AccountAddress, payee: AccountAddress, amount: Amount) -> CallResult {
        self.create_terms(sender, payee, amount, due(), WINDOW_MS, DECISION_MS)
    }

    pub fn cancel(&mut self, sender: AccountAddress, id: u64) -> CallResult {
        self.call(sender, Amount::zero(), "cancel_block", to_bytes(&id))
    }

    pub fn pause(&mut self, sender: AccountAddress, paused: bool) -> CallResult {
        self.call(sender, Amount::zero(), "set_paused", to_bytes(&paused))
    }

    pub fn register_adjudicator(&mut self, sender: AccountAddress, adjudicator: AccountAddress) -> CallResult {
        self.call(sender, Amount::zero(), "register_adjudicator", to_bytes(&adjudicator))
    }

    pub fn revoke_adjudicator(&mut self, sender: AccountAddress, adjudicator: AccountAddress) -> CallResult {
        self.call(sender, Amount::zero(), "revoke_adjudicator", to_bytes(&adjudicator))
    }

    /// The payee accepts a block with the valid vector for its id, `valid_<id>`. Each attestation
    /// signs its block id, so each block has its own vector.
    pub fn accept(&mut self, sender: AccountAddress, id: u64) -> CallResult {
        self.accept_with(sender, id, Some(vector_attestation(&format!("valid_{id}"))))
    }

    /// The payee accepts a block with the given attestation, or with none.
    pub fn accept_with(&mut self, sender: AccountAddress, id: u64, attestation: Option<Attestation>) -> CallResult {
        let params = AcceptParams { id, attestation };
        self.call(sender, Amount::zero(), "accept_block", to_bytes(&params))
    }

    pub fn deliver(&mut self, sender: AccountAddress, id: u64, hash: [u8; 32]) -> CallResult {
        let params = SubmitDeliveryParams { id, hash };
        self.call(sender, Amount::zero(), "submit_delivery", to_bytes(&params))
    }

    /// Sends a judge's decision. A refusal comes back as `Err`. A decision that the contract records,
    /// or refuses with a `Denied` event, comes back as `Ok`.
    pub fn decide_with(&mut self, sender: AccountAddress, params: SubmitDecisionParams) -> CallResult {
        self.call(sender, Amount::zero(), "submit_decision", to_bytes(&params))
    }

    /// The owner approves a delivered block before any judge rules on it. Only the admin can approve.
    pub fn approve(&mut self, sender: AccountAddress, id: u64) -> CallResult {
        self.call(sender, Amount::zero(), "approve_release", to_bytes(&id))
    }

    /// Appeals a ruling. The owner appeals an Accepted ruling, and the payee appeals a Rejected one.
    pub fn appeal(&mut self, sender: AccountAddress, id: u64) -> CallResult {
        self.call(sender, Amount::zero(), "appeal", to_bytes(&id))
    }

    /// Settles a block: refunds a rejection once it is final, or splits a block that was never ruled on,
    /// or whose appeal went unanswered. Anyone can call it.
    pub fn settle(&mut self, sender: AccountAddress, id: u64) -> CallResult {
        self.call(sender, Amount::zero(), "settle", to_bytes(&id))
    }

    /// Releases a block. Anyone can call it.
    pub fn release(&mut self, sender: AccountAddress, id: u64) -> CallResult {
        self.call(sender, Amount::zero(), "release", to_bytes(&id))
    }

    /// The block's current status.

    pub fn status(&mut self, id: u64) -> Status {
        self.state().blocks[&id].status
    }

    /// Checks the books after a step. The reserve equals the amounts of the blocks that are not final.
    /// The contract holds at least its reserve. The payouts of the last 24 hours fit the daily cap. A
    /// block that became final keeps its status, so a later step that changes it fails here.
    pub fn assert_invariants(&mut self) {
        let state = self.state();
        let open: u64 = state
            .blocks
            .values()
            .filter(|block| !is_final(block.status))
            .map(|block| block.amount.micro_ccd)
            .sum();
        assert_eq!(state.reserved.micro_ccd, open, "the reserve equals the amounts of the open blocks");
        assert!(self.contract_balance().micro_ccd >= state.reserved.micro_ccd, "the contract holds its reserve");
        let now = self.now();
        let paid: u64 = state
            .ledger
            .iter()
            .filter(|(paid_at, _)| now < after(*paid_at, DAY_MS))
            .map(|(_, amount)| amount.micro_ccd)
            .sum();
        assert!(paid <= state.daily_cap.micro_ccd, "the payouts of the last 24 hours fit the daily cap");
        for (id, block) in &state.blocks {
            if let Some(final_status) = self.finals.get(id).copied() {
                assert_eq!(block.status, final_status, "block {id} changed after it became final");
            } else if is_final(block.status) {
                self.finals.insert(*id, block.status);
            }
        }
    }
}
