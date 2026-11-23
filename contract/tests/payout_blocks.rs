//! Integration tests for payout blocks v3. Each test deploys the module built by
//! `cargo concordium build --out concordium-out/module.wasm.v3` onto a simulated chain.
mod common;

use common::*;
use concordium_smart_contract_testing::*;
use payout_blocks::{cap_refusal, Confidence, DenyReason, Error, Event, Outcome, RefundReason, ReleasePath, SplitReason, State, Status, SubmitDecisionParams, Verdict};

#[test]
fn init_refuses_zero_max_and_low_daily_cap() {
    let mut zero_max = default_params();
    zero_max.per_block_max = Amount::zero();
    assert_eq!(Harness::deploy(zero_max).err(), Some(Error::ParseParams));

    let mut low_cap = default_params();
    low_cap.daily_cap = Amount::from_micro_ccd(Amount::from_ccd(10).micro_ccd - 1);
    assert_eq!(Harness::deploy(low_cap).err(), Some(Error::ParseParams));

    let mut equal_cap = default_params();
    equal_cap.daily_cap = Amount::from_ccd(10);
    assert!(Harness::deploy(equal_cap).is_ok(), "a daily cap equal to the per-block maximum is allowed");
}

#[test]
fn init_refuses_zero_key() {
    let mut params = default_params();
    params.verifier_key = [0; 32];
    assert_eq!(Harness::deploy(params).err(), Some(Error::ParseParams));
}

#[test]
fn view_returns_init_defaults() {
    let mut h = Harness::new();
    let state = h.state();
    assert_eq!(state.admin, ADMIN);
    assert_eq!(state.policy_version, POLICY_VERSION);
    assert_eq!(state.paused_until, None);
    assert_eq!(state.per_block_max, Amount::from_ccd(10));
    assert_eq!(state.daily_cap, Amount::from_ccd(20));
    assert_eq!(state.verifier_key, VERIFIER_KEY);
    assert!(state.adjudicators.is_empty());
    assert_eq!(state.next_id, 0);
    assert_eq!(state.reserved, Amount::zero());
    assert!(state.ledger.is_empty());
    assert!(state.replay_ids.is_empty());
    assert!(state.blocks.is_empty());
}

#[test]
fn deposit_logs_amount_and_adds_free_balance() {
    let mut h = Harness::new();
    let success = h.deposit(OTHER, Amount::from_ccd(100)).expect("the deposit succeeds");
    assert!(events(&success).contains(&Event::Deposited { amount: Amount::from_ccd(100) }));
    assert_eq!(h.contract_balance(), Amount::from_ccd(100));
}

#[test]
fn withdraw_only_free_balance() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    assert_reverted(&h.withdraw(ADMIN, Amount::zero()), Error::ParseParams);
    let one_more = Amount::from_micro_ccd(Amount::from_ccd(100).micro_ccd + 1);
    assert_reverted(&h.withdraw(ADMIN, one_more), Error::InsufficientFreeBalance);
    let success = h.withdraw(ADMIN, Amount::from_ccd(100)).expect("the free balance withdraws");
    assert!(events(&success).contains(&Event::Withdrawn { amount: Amount::from_ccd(100) }));
    assert_eq!(h.contract_balance(), Amount::zero());
}

#[test]
fn withdraw_only_by_admin() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    for sender in [PAYEE, OTHER, JUDGE] {
        assert_reverted(&h.withdraw(sender, Amount::from_ccd(1)), Error::NotAdmin);
    }
    h.withdraw(ADMIN, Amount::from_ccd(1)).expect("the admin withdraws");
}

#[test]
fn register_and_revoke_are_admin_only() {
    let mut h = Harness::new();
    assert_reverted(&h.register_adjudicator(PAYEE, JUDGE), Error::NotAdmin);
    assert_reverted(&h.revoke_adjudicator(OTHER, JUDGE), Error::NotAdmin);
    assert_reverted(&h.register_adjudicator(ADMIN, ADMIN), Error::RoleConflict);
    h.register_adjudicator(ADMIN, JUDGE).expect("the admin registers a judge");
    assert_eq!(h.state().adjudicators.get(&JUDGE), Some(&true));
    h.revoke_adjudicator(ADMIN, JUDGE).expect("the admin revokes a judge");
    h.revoke_adjudicator(ADMIN, JUDGE).expect("revoking again is idempotent");
    assert_eq!(h.state().adjudicators.get(&JUDGE), Some(&false));
    h.register_adjudicator(ADMIN, JUDGE).expect("a revoked judge can be registered again");
    assert_eq!(h.state().adjudicators.get(&JUDGE), Some(&true));
}

#[test]
fn create_requires_admin() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    for sender in [PAYEE, OTHER, JUDGE] {
        assert_reverted(&h.create(sender, PAYEE, Amount::from_ccd(1)), Error::NotAdmin);
    }
    assert_eq!(h.state().next_id, 0);
}

#[test]
fn create_rejects_payee_that_is_admin_or_judge() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.register_adjudicator(ADMIN, JUDGE).expect("register");
    h.register_adjudicator(ADMIN, JUDGE_B).expect("register");
    h.revoke_adjudicator(ADMIN, JUDGE_B).expect("revoke");
    assert_reverted(&h.create(ADMIN, ADMIN, Amount::from_ccd(1)), Error::RoleConflict);
    assert_reverted(&h.create(ADMIN, JUDGE, Amount::from_ccd(1)), Error::RoleConflict);
    assert_reverted(&h.create(ADMIN, JUDGE_B, Amount::from_ccd(1)), Error::RoleConflict);
    assert_eq!(h.state().next_id, 0);
}

#[test]
fn create_rejects_bad_terms() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let ten = Amount::from_ccd(10);
    let over = Amount::from_micro_ccd(ten.micro_ccd + 1);
    assert_reverted(&h.create_terms(ADMIN, PAYEE, ten, due(), 59_999, DECISION_MS), Error::BadTerms);
    assert_reverted(&h.create_terms(ADMIN, PAYEE, ten, due(), 604_800_001, DECISION_MS), Error::BadTerms);
    assert_reverted(&h.create_terms(ADMIN, PAYEE, ten, due(), WINDOW_MS, 59_999), Error::BadTerms);
    assert_reverted(&h.create_terms(ADMIN, PAYEE, ten, due(), WINDOW_MS, 604_800_001), Error::BadTerms);
    assert_reverted(&h.create(ADMIN, PAYEE, Amount::zero()), Error::BadTerms);
    assert_reverted(&h.create(ADMIN, PAYEE, over), Error::BadTerms);
    let now = h.now();
    assert_reverted(&h.create_terms(ADMIN, PAYEE, ten, now, WINDOW_MS, DECISION_MS), Error::BadTerms);
    assert_eq!(h.state().next_id, 0);
}

#[test]
fn create_accepts_term_bounds() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.create_terms(ADMIN, PAYEE, Amount::from_ccd(1), due(), 60_000, 604_800_000)
        .expect("the shortest window and the longest decision time are allowed");
    h.create_terms(ADMIN, PAYEE, Amount::from_ccd(10), due(), 604_800_000, 60_000)
        .expect("the longest window and the shortest decision time are allowed");
}

#[test]
fn create_refused_while_paused() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.pause(ADMIN, true).expect("pause");
    let before = h.state();
    assert_denied(&h.create(ADMIN, PAYEE, Amount::from_ccd(5)), DenyReason::Paused);
    let after_refusal = h.state();
    assert_eq!(after_refusal.reserved, before.reserved);
    assert_eq!(after_refusal.next_id, before.next_id);
    assert!(after_refusal.blocks.is_empty());
}

#[test]
fn create_refused_above_free_balance() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(5)).expect("deposit");
    assert_reverted(&h.create(ADMIN, PAYEE, Amount::from_ccd(6)), Error::InsufficientFreeBalance);
    assert_eq!(h.state().reserved, Amount::zero());
    h.create(ADMIN, PAYEE, Amount::from_ccd(5)).expect("exactly the free balance is reserved");
    assert_eq!(h.state().reserved, Amount::from_ccd(5));
}

#[test]
fn cancel_releases_reserve() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    assert_eq!(h.state().reserved, Amount::from_ccd(10));
    let balance = h.contract_balance();
    let success = h.cancel(ADMIN, id).expect("the owner cancels a created block");
    assert!(events(&success).contains(&Event::Refunded { id, amount: Amount::from_ccd(10), reason: RefundReason::Cancelled }));
    assert_eq!(h.state().reserved, Amount::zero());
    assert_eq!(h.status(id), Status::Refunded);
    assert_eq!(h.contract_balance(), balance, "a refund makes no transfer");
}

#[test]
fn owner_cancels_created_any_time() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.tick_to(after(due(), DAY_MS));
    let success = h.cancel(ADMIN, id).expect("the owner cancels after the due time");
    assert!(events(&success).contains(&Event::Refunded { id, amount: Amount::from_ccd(10), reason: RefundReason::Cancelled }));
}

#[test]
fn anyone_refunds_created_after_due() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    assert_reverted(&h.cancel(OTHER, id), Error::WrongStatus);
    h.tick_to(Timestamp::from_timestamp_millis(due().timestamp_millis() - 1));
    assert_reverted(&h.cancel(OTHER, id), Error::WrongStatus);
    h.tick_to(due());
    let success = h.cancel(OTHER, id).expect("anyone refunds a created block once it is due");
    assert!(events(&success).contains(&Event::Refunded { id, amount: Amount::from_ccd(10), reason: RefundReason::Expired }));
    assert_eq!(h.state().reserved, Amount::zero());
    assert_reverted(&h.cancel(ADMIN, 99), Error::UnknownBlock);
}

#[test]
fn pause_lasts_72_hours() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.pause(ADMIN, true).expect("pause");
    let until = after(h.now(), 259_200_000);
    assert_eq!(h.state().paused_until, Some(until));
    h.tick_to(Timestamp::from_timestamp_millis(until.timestamp_millis() - 1));
    assert_denied(&h.create_terms(ADMIN, PAYEE, Amount::from_ccd(1), after(h.now(), DAY_MS), WINDOW_MS, DECISION_MS), DenyReason::Paused);
    h.tick_to(until);
    h.create_terms(ADMIN, PAYEE, Amount::from_ccd(1), after(h.now(), DAY_MS), WINDOW_MS, DECISION_MS)
        .expect("the pause has ended");
}

#[test]
fn set_paused_false_clears_pause() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    assert_reverted(&h.pause(PAYEE, true), Error::NotAdmin);
    h.pause(ADMIN, true).expect("pause");
    let success = h.pause(ADMIN, false).expect("the admin lifts the pause");
    assert!(events(&success).contains(&Event::PausedChanged { paused: false, until: None }));
    assert_eq!(h.state().paused_until, None);
    h.create(ADMIN, PAYEE, Amount::from_ccd(1)).expect("creates resume");
}

#[test]
fn withdraw_works_while_paused() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.pause(ADMIN, true).expect("pause");
    h.withdraw(ADMIN, Amount::from_ccd(10)).expect("withdraw works while paused");
    assert_eq!(h.contract_balance(), Amount::from_ccd(90));
}

#[test]
fn accept_only_by_payee() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    assert_reverted(&h.accept(OTHER, id), Error::NotPayee);
    assert_reverted(&h.accept(ADMIN, id), Error::NotPayee);
    h.accept(PAYEE, id).expect("the payee accepts");
    assert_eq!(h.status(id), Status::Accepted);
}

#[test]
fn accept_refused_at_due() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let early = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(1)));
    let late = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(1)));
    h.tick_to(Timestamp::from_timestamp_millis(due().timestamp_millis() - 1));
    h.accept_with(PAYEE, early, Some(vector_attestation("due_edge"))).expect("one millisecond before the due time, the payee accepts");
    h.tick_to(due());
    assert_denied(&h.accept(PAYEE, late), DenyReason::DuePassed);
    assert_eq!(h.status(late), Status::Created);
    assert_eq!(h.status(early), Status::Accepted);
}

#[test]
fn accept_twice_refused() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.accept(PAYEE, id).expect("accept");
    assert_reverted(&h.accept(PAYEE, id), Error::WrongStatus);
}

#[test]
fn delivery_only_by_payee_after_accept() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    assert_reverted(&h.deliver(PAYEE, id, DELIVERY_A), Error::WrongStatus);
    h.accept(PAYEE, id).expect("accept");
    assert_reverted(&h.deliver(OTHER, id, DELIVERY_A), Error::NotPayee);
    assert_reverted(&h.deliver(ADMIN, id, DELIVERY_A), Error::NotPayee);
    assert_eq!(h.status(id), Status::Accepted);
}

#[test]
fn delivery_refused_at_due_and_owner_can_refund() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.accept(PAYEE, id).expect("accept before due");
    h.tick_to(due());
    assert_denied(&h.deliver(PAYEE, id, DELIVERY_A), DenyReason::DuePassed);
    assert_eq!(h.status(id), Status::Accepted);
    let success = h.cancel(ADMIN, id).expect("the owner refunds an accepted block with no delivery");
    assert!(events(&success).contains(&Event::Refunded { id, amount: Amount::from_ccd(10), reason: RefundReason::Expired }));
}

#[test]
fn delivery_allowed_one_ms_before_due() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.accept(PAYEE, id).expect("accept");
    h.tick_to(Timestamp::from_timestamp_millis(due().timestamp_millis() - 1));
    h.deliver(PAYEE, id, DELIVERY_A).expect("one millisecond before the due time, the delivery is recorded");
    assert_eq!(h.status(id), Status::Delivered);
}

#[test]
fn delivery_sets_decision_deadline() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.accept(PAYEE, id).expect("accept");
    h.tick_to(after(h.now(), 3_600_000));
    let delivered_at = h.now();
    let success = h.deliver(PAYEE, id, DELIVERY_A).expect("the delivery is recorded");
    let deadline = after(delivered_at, DECISION_MS);
    let state = h.state();
    let block = &state.blocks[&id];
    assert_eq!(block.delivery_hash, Some(DELIVERY_A));
    assert_eq!(block.delivered_at, Some(delivered_at));
    assert_eq!(block.decision_deadline, Some(deadline));
    assert!(events(&success).contains(&Event::DeliverySubmitted { id, hash: DELIVERY_A, decision_deadline: deadline }));
}

#[test]
fn owner_cannot_cancel_accepted_before_due() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.accept(PAYEE, id).expect("accept");
    assert_reverted(&h.cancel(ADMIN, id), Error::WrongStatus);
    assert_reverted(&h.cancel(OTHER, id), Error::WrongStatus);
    assert_eq!(h.status(id), Status::Accepted);
}

#[test]
fn anyone_refunds_accepted_without_delivery_after_due() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.accept(PAYEE, id).expect("accept");
    h.tick_to(due());
    let success = h.cancel(OTHER, id).expect("anyone refunds an accepted block with no delivery once due");
    assert!(events(&success).contains(&Event::Refunded { id, amount: Amount::from_ccd(10), reason: RefundReason::Expired }));
    assert_eq!(h.status(id), Status::Refunded);
}

#[test]
fn cancel_refused_after_delivery() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.accept(PAYEE, id).expect("accept");
    h.deliver(PAYEE, id, DELIVERY_A).expect("deliver");
    assert_reverted(&h.cancel(ADMIN, id), Error::WrongStatus);
    assert_reverted(&h.cancel(OTHER, id), Error::WrongStatus);
    h.tick_to(due());
    assert_reverted(&h.cancel(OTHER, id), Error::WrongStatus);
    assert_eq!(h.status(id), Status::Delivered);
}

#[test]
fn delivery_twice_refused() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.accept(PAYEE, id).expect("accept");
    h.deliver(PAYEE, id, DELIVERY_A).expect("first delivery");
    assert_reverted(&h.deliver(PAYEE, id, DELIVERY_B), Error::WrongStatus);
    assert_eq!(h.state().blocks[&id].delivery_hash, Some(DELIVERY_A));
}

/// SHA-256 of zero bytes, the hash of an empty file. A delivery with this hash is refused.
const EMPTY_FILE_SHA256: [u8; 32] = [
    0xe3, 0xb0, 0xc4, 0x42, 0x98, 0xfc, 0x1c, 0x14, 0x9a, 0xfb, 0xf4, 0xc8, 0x99, 0x6f, 0xb9, 0x24,
    0x27, 0xae, 0x41, 0xe4, 0x64, 0x9b, 0x93, 0x4c, 0xa4, 0x95, 0x99, 0x1b, 0x78, 0x52, 0xb8, 0x55,
];

#[test]
fn empty_delivery_hash_is_refused() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.accept(PAYEE, id).expect("accept");
    assert_reverted(&h.deliver(PAYEE, id, EMPTY_FILE_SHA256), Error::EmptyDelivery);
    assert_eq!(h.status(id), Status::Accepted, "a refused delivery changes nothing");
    h.deliver(PAYEE, id, DELIVERY_A).expect("a real delivery is still accepted after the refusal");
    assert_eq!(h.state().blocks[&id].delivery_hash, Some(DELIVERY_A));
}

/// The decision terms for a block: its own hashes, the current policy, and the given expiry.
fn decision(block: u64, decision_id: [u8; 32], expiry: Timestamp) -> SubmitDecisionParams {
    SubmitDecisionParams {
        block,
        decision_id,
        delivery_hash: DELIVERY_A,
        brief_hash: BRIEF_A,
        policy_version: POLICY_VERSION,
        satisfied: true,
        verdict: Verdict::Delivered,
        confidence: Confidence::High,
        evidence_hash: EVIDENCE,
        expiry,
    }
}

/// A harness with 100 CCD deposited and JUDGE registered.
fn judged() -> Harness {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.register_adjudicator(ADMIN, JUDGE).expect("the judge registers");
    h
}

/// Creates a block to PAYEE, accepts it, and delivers DELIVERY_A. Returns the block id.
fn delivered(h: &mut Harness) -> u64 {
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.accept(PAYEE, id).expect("accept");
    h.deliver(PAYEE, id, DELIVERY_A).expect("deliver");
    id
}

#[test]
fn adjudicator_only() {
    let mut h = judged();
    let id = delivered(&mut h);
    for sender in [ADMIN, PAYEE, OTHER] {
        let params = decision(id, [0x01; 32], after(h.now(), 1_800_000));
        assert_reverted(&h.decide_with(sender, params), Error::NotAdjudicator);
    }
    assert_eq!(h.state().blocks[&id].ruling, None);
}

#[test]
fn revoked_adjudicator_cannot_submit() {
    let mut h = judged();
    let id = delivered(&mut h);
    h.revoke_adjudicator(ADMIN, JUDGE).expect("revoke");
    let params = decision(id, [0x02; 32], after(h.now(), 1_800_000));
    assert_reverted(&h.decide_with(JUDGE, params), Error::NotAdjudicator);
}

#[test]
fn accepted_opens_window() {
    let mut h = judged();
    let id = delivered(&mut h);
    let params = decision(id, [0x03; 32], after(h.now(), 1_800_000));
    let success = h.decide_with(JUDGE, params).expect("the decision is recorded");
    let window_end = after(h.now(), WINDOW_MS);
    assert!(events(&success).contains(&Event::WindowOpened { block: id, window_end }));
    let ruling = h.state().blocks[&id].ruling.clone().expect("the ruling is set");
    assert_eq!(ruling.outcome, Outcome::Accepted);
    assert_eq!(ruling.window_end, window_end);
    assert_eq!(h.status(id), Status::Delivered, "a ruling does not change the status");
}

#[test]
fn rejected_opens_window() {
    let mut h = judged();
    let id = delivered(&mut h);
    let mut params = decision(id, [0x04; 32], after(h.now(), 1_800_000));
    params.satisfied = false;
    params.verdict = Verdict::NotDelivered;
    let success = h.decide_with(JUDGE, params).expect("the decision is recorded");
    let window_end = after(h.now(), WINDOW_MS);
    assert!(events(&success).contains(&Event::WindowOpened { block: id, window_end }));
    let ruling = h.state().blocks[&id].ruling.clone().expect("the ruling is set");
    assert_eq!(ruling.outcome, Outcome::Rejected);
}

#[test]
fn undetermined_records_nothing_but_uses_id() {
    let mut h = judged();
    let id = delivered(&mut h);
    let mut unclear = decision(id, [0x05; 32], after(h.now(), 1_800_000));
    unclear.satisfied = false;
    unclear.verdict = Verdict::Unclear;
    unclear.confidence = Confidence::Low;
    assert_recorded(&h.decide_with(JUDGE, unclear), Outcome::Undetermined);
    assert_eq!(h.state().blocks[&id].ruling, None);
    assert!(h.state().replay_ids.contains(&[0x05; 32]), "the id is used up");
    let clear = decision(id, [0x06; 32], after(h.now(), 1_800_000));
    assert_recorded(&h.decide_with(JUDGE, clear), Outcome::Accepted);
    assert_eq!(h.state().blocks[&id].ruling.clone().expect("the ruling is set").outcome, Outcome::Accepted);
}

#[test]
fn replayed_decision_id_denied() {
    let mut h = judged();
    let first = delivered(&mut h);
    let second = delivered(&mut h);
    let x = [0x07; 32];
    let mut unclear = decision(first, x, after(h.now(), 1_800_000));
    unclear.satisfied = false;
    unclear.verdict = Verdict::Unclear;
    unclear.confidence = Confidence::Low;
    assert_recorded(&h.decide_with(JUDGE, unclear), Outcome::Undetermined);
    assert_denied(&h.decide_with(JUDGE, decision(first, x, after(h.now(), 1_800_000))), DenyReason::Replay);
    // The replay check comes before the status check, so the same id is a replay on another block too.
    assert_denied(&h.decide_with(JUDGE, decision(second, x, after(h.now(), 1_800_000))), DenyReason::Replay);
    assert_eq!(h.state().blocks[&second].ruling, None);
}

#[test]
fn first_ruling_at_deadline_edge() {
    let mut h = judged();
    let early = delivered(&mut h);
    let late = delivered(&mut h);
    let deadline = h.state().blocks[&late].decision_deadline.expect("the deadline is set at delivery");
    h.tick_to(Timestamp::from_timestamp_millis(deadline.timestamp_millis() - 1));
    let before_edge = decision(early, [0x08; 32], after(h.now(), 1_800_000));
    h.decide_with(JUDGE, before_edge).expect("one millisecond before the deadline, the ruling counts");
    h.tick_to(deadline);
    let at_edge = decision(late, [0x09; 32], after(h.now(), 1_800_000));
    assert_denied(&h.decide_with(JUDGE, at_edge), DenyReason::PastDeadline);
    assert_eq!(h.state().blocks[&late].ruling, None);
}

#[test]
fn expiry_bounds() {
    let mut h = judged();
    let id = delivered(&mut h);
    let now = h.now();
    assert_denied(&h.decide_with(JUDGE, decision(id, [0x0b; 32], now)), DenyReason::Expired);
    assert_denied(&h.decide_with(JUDGE, decision(id, [0x0c; 32], after(now, 3_600_001))), DenyReason::Expired);
    assert_recorded(&h.decide_with(JUDGE, decision(id, [0x0d; 32], after(now, 3_600_000))), Outcome::Accepted);
}

#[test]
fn stale_delivery_hash_denied() {
    let mut h = judged();
    let id = delivered(&mut h);
    let mut params = decision(id, [0x0e; 32], after(h.now(), 1_800_000));
    params.delivery_hash = DELIVERY_B;
    assert_denied(&h.decide_with(JUDGE, params), DenyReason::StaleBinding);
    assert_eq!(h.state().blocks[&id].ruling, None);
}

#[test]
fn stale_brief_hash_denied() {
    let mut h = judged();
    let id = delivered(&mut h);
    let mut params = decision(id, [0x0f; 32], after(h.now(), 1_800_000));
    params.brief_hash = [0x99; 32];
    assert_denied(&h.decide_with(JUDGE, params), DenyReason::StaleBinding);
}

#[test]
fn not_delivered_denied() {
    let mut h = judged();
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.accept(PAYEE, id).expect("accept");
    let params = decision(id, [0x10; 32], after(h.now(), 1_800_000));
    assert_denied(&h.decide_with(JUDGE, params), DenyReason::NotDelivered);
}

#[test]
fn policy_version_mismatch_denied() {
    let mut h = judged();
    let id = delivered(&mut h);
    let mut params = decision(id, [0x11; 32], after(h.now(), 1_800_000));
    params.policy_version = POLICY_VERSION - 1;
    assert_denied(&h.decide_with(JUDGE, params), DenyReason::PolicyVersion);
}

#[test]
fn judge_as_payee_denied() {
    let mut h = judged();
    let id = delivered(&mut h);
    h.register_adjudicator(ADMIN, PAYEE).expect("the payee can be registered after the block exists");
    let params = decision(id, [0x12; 32], after(h.now(), 1_800_000));
    assert_denied(&h.decide_with(PAYEE, params), DenyReason::JudgeIsPayee);
}

#[test]
fn already_decided_denied() {
    let mut h = judged();
    let id = delivered(&mut h);
    assert_recorded(&h.decide_with(JUDGE, decision(id, [0x13; 32], after(h.now(), 1_800_000))), Outcome::Accepted);
    let mut rejection = decision(id, [0x14; 32], after(h.now(), 1_800_000));
    rejection.satisfied = false;
    rejection.verdict = Verdict::NotDelivered;
    assert_denied(&h.decide_with(JUDGE, rejection), DenyReason::AlreadyDecided);
    assert_eq!(h.state().blocks[&id].ruling.clone().expect("the ruling is set").outcome, Outcome::Accepted);
}

#[test]
fn approve_only_by_admin() {
    let mut h = judged();
    let id = delivered(&mut h);
    for sender in [PAYEE, OTHER, JUDGE] {
        assert_reverted(&h.approve(sender, id), Error::NotAdmin);
    }
    assert_eq!(h.status(id), Status::Delivered);
    h.approve(ADMIN, id).expect("the owner approves");
    assert_eq!(h.status(id), Status::Approved);
}

#[test]
fn approve_only_after_delivery() {
    let mut h = judged();
    let created = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    assert_reverted(&h.approve(ADMIN, created), Error::WrongStatus);
    h.accept(PAYEE, created).expect("accept");
    assert_reverted(&h.approve(ADMIN, created), Error::WrongStatus);
    assert_eq!(h.status(created), Status::Accepted);
}

#[test]
fn approve_refused_after_ruling() {
    let mut h = judged();
    let id = delivered(&mut h);
    let params = decision(id, [0x20; 32], after(h.now(), 1_800_000));
    assert_recorded(&h.decide_with(JUDGE, params), Outcome::Accepted);
    assert_denied(&h.approve(ADMIN, id), DenyReason::AlreadyDecided);
    assert_eq!(h.status(id), Status::Delivered);
    assert!(h.state().blocks[&id].ruling.is_some(), "the ruling stands");
}

#[test]
fn ruling_after_approval_refused() {
    let mut h = judged();
    let id = delivered(&mut h);
    h.approve(ADMIN, id).expect("the owner approves before any ruling");
    let params = decision(id, [0x21; 32], after(h.now(), 1_800_000));
    assert_denied(&h.decide_with(JUDGE, params), DenyReason::AlreadyApproved);
    assert_eq!(h.status(id), Status::Approved);
    assert_eq!(h.state().blocks[&id].ruling, None);
}

#[test]
fn approved_block_paid_by_anyone() {
    let mut h = judged();
    let id = delivered(&mut h);
    h.approve(ADMIN, id).expect("approve");
    let before = h.balance(PAYEE);
    let success = h.release(OTHER, id).expect("anyone releases an approved block");
    assert_eq!(h.received(PAYEE, before), Amount::from_ccd(10).micro_ccd);
    assert!(events(&success).contains(&Event::Released {
        id,
        payee: PAYEE,
        amount: Amount::from_ccd(10),
        delivery_hash: DELIVERY_A,
        path: ReleasePath::Approval,
        decision_id: None,
    }));
    assert_eq!(h.status(id), Status::Released);
}

#[test]
fn release_pays_once() {
    let mut h = judged();
    let id = delivered(&mut h);
    h.approve(ADMIN, id).expect("approve");
    h.release(OTHER, id).expect("the first release pays");
    assert_reverted(&h.release(OTHER, id), Error::WrongStatus);
    assert_reverted(&h.release(ADMIN, id), Error::WrongStatus);
}

#[test]
fn release_frees_reserve() {
    let mut h = judged();
    let id = delivered(&mut h);
    h.approve(ADMIN, id).expect("approve");
    assert_eq!(h.state().reserved, Amount::from_ccd(10));
    h.release(OTHER, id).expect("release");
    assert_eq!(h.state().reserved, Amount::zero());
    assert_eq!(h.contract_balance(), Amount::from_ccd(90));
}

#[test]
fn release_refused_before_approval() {
    let mut h = judged();
    let id = delivered(&mut h);
    assert_reverted(&h.release(OTHER, id), Error::WrongStatus);
    assert_eq!(h.status(id), Status::Delivered);
}

#[test]
fn release_denied_while_paused() {
    let mut h = judged();
    let id = delivered(&mut h);
    h.approve(ADMIN, id).expect("approve");
    h.pause(ADMIN, true).expect("pause");
    assert_denied(&h.release(OTHER, id), DenyReason::Paused);
    assert_eq!(h.status(id), Status::Approved);
    h.pause(ADMIN, false).expect("the admin lifts the pause");
    h.release(OTHER, id).expect("the release pays once the pause ends");
    assert_eq!(h.status(id), Status::Released);
}

#[test]
fn approve_allowed_during_pause() {
    let mut h = judged();
    let id = delivered(&mut h);
    h.pause(ADMIN, true).expect("pause");
    h.approve(ADMIN, id).expect("approval is recorded during a pause");
    assert_eq!(h.status(id), Status::Approved);
    assert_denied(&h.release(OTHER, id), DenyReason::Paused);
    assert_eq!(h.status(id), Status::Approved);
}

#[test]
fn cancel_refused_after_approval() {
    let mut h = judged();
    let id = delivered(&mut h);
    h.approve(ADMIN, id).expect("approve");
    assert_reverted(&h.cancel(ADMIN, id), Error::WrongStatus);
    h.tick_to(due());
    assert_reverted(&h.cancel(OTHER, id), Error::WrongStatus);
    assert_eq!(h.status(id), Status::Approved);
}

/// Judges a delivered block as Accepted with the given decision id.
fn accept_ruling(h: &mut Harness, id: u64, decision_id: [u8; 32]) {
    let params = decision(id, decision_id, after(h.now(), 1_800_000));
    assert_recorded(&h.decide_with(JUDGE, params), Outcome::Accepted);
}

/// The time at which a block's first ruling opened its window to an appeal or a release.
fn window_end_of(h: &mut Harness, id: u64) -> Timestamp {
    h.state().blocks[&id].ruling.clone().expect("the ruling is set").window_end
}

#[test]
fn judgment_release_at_window_end() {
    let mut h = judged();
    let id = delivered(&mut h);
    accept_ruling(&mut h, id, [0x30; 32]);
    let end = window_end_of(&mut h, id);
    h.tick_to(Timestamp::from_timestamp_millis(end.timestamp_millis() - 1));
    assert_denied(&h.release(OTHER, id), DenyReason::WindowOpen);
    assert_eq!(h.status(id), Status::Delivered);
    h.tick_to(end);
    let before = h.balance(PAYEE);
    let success = h.release(OTHER, id).expect("at the window end the accepted block pays");
    assert_eq!(h.received(PAYEE, before), Amount::from_ccd(10).micro_ccd);
    assert!(events(&success).contains(&Event::Released {
        id,
        payee: PAYEE,
        amount: Amount::from_ccd(10),
        delivery_hash: DELIVERY_A,
        path: ReleasePath::Judgment,
        decision_id: Some([0x30; 32]),
    }));
    assert_eq!(h.status(id), Status::Released);
}

#[test]
fn rejected_result_never_released() {
    let mut h = judged();
    let id = delivered(&mut h);
    let mut params = decision(id, [0x31; 32], after(h.now(), 1_800_000));
    params.satisfied = false;
    params.verdict = Verdict::NotDelivered;
    assert_recorded(&h.decide_with(JUDGE, params), Outcome::Rejected);
    let end = window_end_of(&mut h, id);
    h.tick_to(end);
    assert_reverted(&h.release(OTHER, id), Error::WrongStatus);
    assert_eq!(h.status(id), Status::Delivered);
}

#[test]
fn daily_cap_refuses_third_payout() {
    let mut h = judged();
    let ids: Vec<u64> = (0..3).map(|_| delivered(&mut h)).collect();
    for (n, id) in ids.iter().enumerate() {
        accept_ruling(&mut h, *id, [0x40 + n as u8; 32]);
    }
    let end = window_end_of(&mut h, ids[0]);
    h.tick_to(end);
    h.release(OTHER, ids[0]).expect("the first payout");
    h.release(OTHER, ids[1]).expect("the second payout brings the day to 20 CCD");
    assert_denied(&h.release(OTHER, ids[2]), DenyReason::DailyCap);
    assert_eq!(h.status(ids[2]), Status::Delivered, "a refused payout keeps the block Delivered");
    assert_eq!(h.state().ledger.len(), 2);
    assert_eq!(h.state().reserved, Amount::from_ccd(10), "only the refused block stays reserved");
}

#[test]
fn capped_release_retry_after_roll() {
    let mut h = judged();
    let ids: Vec<u64> = (0..3).map(|_| delivered(&mut h)).collect();
    for (n, id) in ids.iter().enumerate() {
        accept_ruling(&mut h, *id, [0x50 + n as u8; 32]);
    }
    let t0 = window_end_of(&mut h, ids[0]);
    h.tick_to(t0);
    h.release(OTHER, ids[0]).expect("A pays at t0");
    h.release(OTHER, ids[1]).expect("B pays at t0, so the day is at 20 CCD");
    assert_denied(&h.release(OTHER, ids[2]), DenyReason::DailyCap);
    h.tick_to(Timestamp::from_timestamp_millis(t0.timestamp_millis() + DAY_MS - 1));
    assert_denied(&h.release(OTHER, ids[2]), DenyReason::DailyCap);
    h.tick_to(after(t0, DAY_MS));
    h.release(OTHER, ids[2]).expect("C pays once the two payouts are 24 hours old");
    assert_eq!(h.status(ids[2]), Status::Released);
}

#[test]
fn approved_release_ignores_cap() {
    let mut h = judged();
    let ids: Vec<u64> = (0..3).map(|_| delivered(&mut h)).collect();
    for (n, id) in ids.iter().enumerate().take(2) {
        accept_ruling(&mut h, *id, [0x60 + n as u8; 32]);
    }
    let end = window_end_of(&mut h, ids[0]);
    h.tick_to(end);
    h.release(OTHER, ids[0]).expect("the first payout");
    h.release(OTHER, ids[1]).expect("the second payout fills the daily cap");
    h.approve(ADMIN, ids[2]).expect("the owner approves the third block");
    h.release(OTHER, ids[2]).expect("an approved release is not capped");
    assert_eq!(h.status(ids[2]), Status::Released);
    assert_eq!(h.state().ledger.len(), 2, "approved payouts stay out of the ledger");
}

#[test]
fn denied_release_keeps_block_delivered() {
    let mut h = judged();
    let ids: Vec<u64> = (0..3).map(|_| delivered(&mut h)).collect();
    for (n, id) in ids.iter().enumerate() {
        accept_ruling(&mut h, *id, [0xa0 + n as u8; 32]);
    }
    let end = window_end_of(&mut h, ids[0]);
    assert_denied(&h.release(OTHER, ids[0]), DenyReason::WindowOpen);
    assert_eq!(h.status(ids[0]), Status::Delivered);
    h.tick_to(end);
    h.release(OTHER, ids[0]).expect("the first payout");
    h.release(OTHER, ids[1]).expect("the second payout");
    assert_denied(&h.release(OTHER, ids[2]), DenyReason::DailyCap);
    assert_eq!(h.status(ids[2]), Status::Delivered);
    assert_eq!(h.state().blocks[&ids[2]].ruling.as_ref().map(|r| r.outcome), Some(Outcome::Accepted));
}

#[test]
fn pause_during_window_keeps_deadlines() {
    let mut h = judged();
    let first = delivered(&mut h);
    let second = delivered(&mut h);
    accept_ruling(&mut h, first, [0x80; 32]);
    h.pause(ADMIN, true).expect("pause");
    let end = window_end_of(&mut h, first);
    h.tick_to(end);
    assert_denied(&h.release(OTHER, first), DenyReason::Paused);
    assert_eq!(h.status(first), Status::Delivered);
    accept_ruling(&mut h, second, [0x81; 32]);
    assert!(h.state().blocks[&second].ruling.is_some(), "a ruling still records during a pause");
}

#[test]
fn release_works_after_pause_expires() {
    let mut h = judged();
    let id = delivered(&mut h);
    accept_ruling(&mut h, id, [0x90; 32]);
    h.pause(ADMIN, true).expect("pause");
    h.tick_to(after(h.now(), 259_200_000));
    h.release(OTHER, id).expect("the pause has ended by itself, with no unpause call");
    assert_eq!(h.status(id), Status::Released);
}

#[test]
fn per_block_max_checked_by_cap_function() {
    let mut h = judged();
    let mut state = h.state();
    state.per_block_max = Amount::from_ccd(5);
    assert_eq!(cap_refusal(&state, Amount::from_ccd(10)), Some(DenyReason::PerBlockMax));
    assert_eq!(cap_refusal(&state, Amount::from_ccd(5)), None);
    state.per_block_max = Amount::from_ccd(10);
    state.ledger = vec![(h.now(), Amount::from_ccd(10)), (h.now(), Amount::from_ccd(5))];
    assert_eq!(cap_refusal(&state, Amount::from_ccd(6)), Some(DenyReason::DailyCap), "15 paid plus 6 is above 20");
    assert_eq!(cap_refusal(&state, Amount::from_ccd(5)), None, "15 paid plus 5 is exactly 20");
}

/// Judges a delivered block as Rejected, with the given decision id.
fn reject_ruling(h: &mut Harness, id: u64, decision_id: [u8; 32]) {
    let mut params = decision(id, decision_id, after(h.now(), 1_800_000));
    params.satisfied = false;
    params.verdict = Verdict::NotDelivered;
    assert_recorded(&h.decide_with(JUDGE, params), Outcome::Rejected);
}

/// A decision by `judge` on an appeal. `accept` gives a high-confidence acceptance. Otherwise the
/// delivery is refused with high confidence.
fn appeal_ruling(h: &mut Harness, judge: AccountAddress, id: u64, decision_id: [u8; 32], accept: bool) -> CallResult {
    let mut params = decision(id, decision_id, after(h.now(), 1_800_000));
    if !accept {
        params.satisfied = false;
        params.verdict = Verdict::NotDelivered;
    }
    h.decide_with(judge, params)
}

/// Two accepted blocks, ruled at the same time, so their windows close together.
fn two_accepted(h: &mut Harness) -> (u64, u64) {
    let a = delivered(h);
    let b = delivered(h);
    accept_ruling(h, a, [0x60; 32]);
    accept_ruling(h, b, [0x61; 32]);
    (a, b)
}

#[test]
fn appeal_refused_before_ruling() {
    let mut h = judged();
    h.register_adjudicator(ADMIN, JUDGE_B).expect("the second judge registers");
    let id = delivered(&mut h);
    assert_reverted(&h.appeal(ADMIN, id), Error::WrongStatus);
    assert_reverted(&h.appeal(PAYEE, id), Error::WrongStatus);
}

#[test]
fn owner_appeals_accepted_only() {
    let mut h = judged();
    h.register_adjudicator(ADMIN, JUDGE_B).expect("the second judge registers");
    let accepted = delivered(&mut h);
    accept_ruling(&mut h, accepted, [0x50; 32]);
    let rejected = delivered(&mut h);
    reject_ruling(&mut h, rejected, [0x51; 32]);
    assert_reverted(&h.appeal(ADMIN, rejected), Error::NotParty);
    assert_reverted(&h.appeal(PAYEE, accepted), Error::NotParty);
    let deadline = after(h.now(), DECISION_MS);
    let success = h.appeal(ADMIN, accepted).expect("the owner appeals an accepted block");
    assert!(events(&success).contains(&Event::AppealOpened { block: accepted, by_payee: false, deadline }));
}

#[test]
fn payee_appeals_rejected_only() {
    let mut h = judged();
    h.register_adjudicator(ADMIN, JUDGE_B).expect("the second judge registers");
    let accepted = delivered(&mut h);
    accept_ruling(&mut h, accepted, [0x52; 32]);
    let rejected = delivered(&mut h);
    reject_ruling(&mut h, rejected, [0x53; 32]);
    assert_reverted(&h.appeal(PAYEE, accepted), Error::NotParty);
    assert_reverted(&h.appeal(ADMIN, rejected), Error::NotParty);
    let deadline = after(h.now(), DECISION_MS);
    let success = h.appeal(PAYEE, rejected).expect("the payee appeals a rejected block");
    assert!(events(&success).contains(&Event::AppealOpened { block: rejected, by_payee: true, deadline }));
}

#[test]
fn stranger_cannot_appeal() {
    let mut h = judged();
    h.register_adjudicator(ADMIN, JUDGE_B).expect("the second judge registers");
    let accepted = delivered(&mut h);
    accept_ruling(&mut h, accepted, [0x54; 32]);
    let rejected = delivered(&mut h);
    reject_ruling(&mut h, rejected, [0x55; 32]);
    assert_reverted(&h.appeal(OTHER, accepted), Error::NotParty);
    assert_reverted(&h.appeal(OTHER, rejected), Error::NotParty);
    assert_eq!(h.state().blocks[&accepted].appeal, None);
    assert_eq!(h.state().blocks[&rejected].appeal, None);
}

#[test]
fn appeal_at_window_edge() {
    let mut h = judged();
    h.register_adjudicator(ADMIN, JUDGE_B).expect("the second judge registers");
    let (a, b) = two_accepted(&mut h);
    let end = window_end_of(&mut h, a);
    assert_eq!(window_end_of(&mut h, b), end);
    h.tick_to(Timestamp::from_timestamp_millis(end.timestamp_millis() - 1));
    h.appeal(ADMIN, a).expect("an appeal in the last millisecond of the window works");
    h.tick_to(end);
    assert_denied(&h.appeal(ADMIN, b), DenyReason::WindowClosed);
    assert_eq!(h.state().blocks[&b].appeal, None);
}

#[test]
fn appeal_refused_twice() {
    let mut h = judged();
    h.register_adjudicator(ADMIN, JUDGE_B).expect("the second judge registers");
    let id = delivered(&mut h);
    accept_ruling(&mut h, id, [0x56; 32]);
    h.appeal(ADMIN, id).expect("the first appeal opens");
    assert_denied(&h.appeal(ADMIN, id), DenyReason::AlreadyAppealed);
}

#[test]
fn appeal_refused_without_second_judge() {
    let mut h = judged();
    let id = delivered(&mut h);
    accept_ruling(&mut h, id, [0x57; 32]);
    assert_denied(&h.appeal(ADMIN, id), DenyReason::NoSecondJudge);
    assert_eq!(h.state().blocks[&id].appeal, None);
}

#[test]
fn payee_judge_is_not_a_second_judge() {
    let mut h = judged();
    let id = delivered(&mut h);
    h.register_adjudicator(ADMIN, PAYEE).expect("the payee registers as a judge");
    accept_ruling(&mut h, id, [0x58; 32]);
    assert_denied(&h.appeal(ADMIN, id), DenyReason::NoSecondJudge);
}

#[test]
fn appeal_deadline_is_decision_time_from_appeal() {
    let mut h = judged();
    h.register_adjudicator(ADMIN, JUDGE_B).expect("the second judge registers");
    let id = delivered(&mut h);
    accept_ruling(&mut h, id, [0x59; 32]);
    let end = window_end_of(&mut h, id);
    h.tick_to(Timestamp::from_timestamp_millis(end.timestamp_millis() - 60_000));
    let at = h.now();
    h.appeal(ADMIN, id).expect("the appeal opens");
    let deadline = h.state().blocks[&id].appeal.clone().expect("the appeal is set").deadline;
    assert_eq!(deadline, after(at, DECISION_MS));
}

#[test]
fn same_judge_cannot_rule_on_appeal() {
    let mut h = judged();
    h.register_adjudicator(ADMIN, JUDGE_B).expect("the second judge registers");
    let id = delivered(&mut h);
    accept_ruling(&mut h, id, [0x5a; 32]);
    h.appeal(ADMIN, id).expect("the appeal opens");
    assert_denied(&appeal_ruling(&mut h, JUDGE, id, [0x5b; 32], false), DenyReason::SameJudge);
    assert_eq!(h.state().blocks[&id].appeal.clone().expect("the appeal is set").outcome, None);
    assert_recorded(&appeal_ruling(&mut h, JUDGE_B, id, [0x5c; 32], false), Outcome::Rejected);
}

#[test]
fn appeal_ruling_at_deadline_edge() {
    let mut h = judged();
    h.register_adjudicator(ADMIN, JUDGE_B).expect("the second judge registers");
    let (a, b) = two_accepted(&mut h);
    h.appeal(ADMIN, a).expect("the appeal on the first block opens");
    h.appeal(ADMIN, b).expect("the appeal on the second block opens");
    let deadline = h.state().blocks[&a].appeal.clone().expect("the appeal is set").deadline;
    h.tick_to(Timestamp::from_timestamp_millis(deadline.timestamp_millis() - 1));
    assert_recorded(&appeal_ruling(&mut h, JUDGE_B, a, [0x5d; 32], true), Outcome::Accepted);
    h.tick_to(deadline);
    assert_denied(&appeal_ruling(&mut h, JUDGE_B, b, [0x5e; 32], true), DenyReason::PastDeadline);
    assert_eq!(h.state().blocks[&b].appeal.clone().expect("the appeal is set").outcome, None);
}

#[test]
fn undetermined_appeal_retried_until_deadline() {
    let mut h = judged();
    h.register_adjudicator(ADMIN, JUDGE_B).expect("the second judge registers");
    let id = delivered(&mut h);
    accept_ruling(&mut h, id, [0x5f; 32]);
    h.appeal(ADMIN, id).expect("the appeal opens");
    let mut unclear = decision(id, [0x61; 32], after(h.now(), 1_800_000));
    unclear.satisfied = false;
    unclear.verdict = Verdict::Unclear;
    unclear.confidence = Confidence::Low;
    assert_recorded(&h.decide_with(JUDGE_B, unclear), Outcome::Undetermined);
    let appeal = h.state().blocks[&id].appeal.clone().expect("the appeal is set");
    assert_eq!((appeal.outcome, appeal.decision_id), (None, None));
    assert!(h.state().replay_ids.contains(&[0x61; 32]), "the id is used up");
    assert_recorded(&appeal_ruling(&mut h, JUDGE_B, id, [0x62; 32], true), Outcome::Accepted);
    assert_eq!(h.state().blocks[&id].appeal.clone().expect("the appeal is set").outcome, Some(Outcome::Accepted));
}

#[test]
fn appeal_accepted_releases_by_appeal_path() {
    let mut h = judged();
    h.register_adjudicator(ADMIN, JUDGE_B).expect("the second judge registers");
    let id = delivered(&mut h);
    reject_ruling(&mut h, id, [0x63; 32]);
    let ruling_before = h.state().blocks[&id].ruling.clone();
    h.appeal(PAYEE, id).expect("the payee appeals the rejection");
    assert_recorded(&appeal_ruling(&mut h, JUDGE_B, id, [0x64; 32], true), Outcome::Accepted);
    assert_eq!(h.state().blocks[&id].ruling, ruling_before, "the first ruling does not change");
    let end = window_end_of(&mut h, id);
    assert!(h.now() < end, "the window is still open");
    let before = h.balance(PAYEE);
    let success = h.release(OTHER, id).expect("an accepted appeal pays at once");
    assert_eq!(h.received(PAYEE, before), Amount::from_ccd(10).micro_ccd);
    assert!(events(&success).contains(&Event::Released {
        id,
        payee: PAYEE,
        amount: Amount::from_ccd(10),
        delivery_hash: DELIVERY_A,
        path: ReleasePath::Appeal,
        decision_id: Some([0x64; 32]),
    }));
    assert_eq!(h.status(id), Status::Released);
}

#[test]
fn judgment_release_refused_during_open_appeal() {
    let mut h = judged();
    h.register_adjudicator(ADMIN, JUDGE_B).expect("the second judge registers");
    let id = delivered(&mut h);
    accept_ruling(&mut h, id, [0x65; 32]);
    h.appeal(ADMIN, id).expect("the owner appeals");
    let end = window_end_of(&mut h, id);
    h.tick_to(end);
    assert_denied(&h.release(OTHER, id), DenyReason::AppealOpen);
    assert_eq!(h.status(id), Status::Delivered);
}

#[test]
fn rejected_appeal_never_released() {
    let mut h = judged();
    h.register_adjudicator(ADMIN, JUDGE_B).expect("the second judge registers");
    let id = delivered(&mut h);
    reject_ruling(&mut h, id, [0x66; 32]);
    h.appeal(PAYEE, id).expect("the payee appeals");
    assert_recorded(&appeal_ruling(&mut h, JUDGE_B, id, [0x67; 32], false), Outcome::Rejected);
    let end = window_end_of(&mut h, id);
    h.tick_to(end);
    assert_reverted(&h.release(OTHER, id), Error::WrongStatus);
    assert_eq!(h.status(id), Status::Delivered);
}

#[test]
fn appeal_payout_counts_toward_daily_cap() {
    let mut h = judged();
    h.register_adjudicator(ADMIN, JUDGE_B).expect("the second judge registers");
    let accepted = delivered(&mut h);
    accept_ruling(&mut h, accepted, [0x68; 32]);
    let appealed = [delivered(&mut h), delivered(&mut h)];
    for (n, id) in appealed.iter().enumerate() {
        reject_ruling(&mut h, *id, [0x69 + n as u8; 32]);
        h.appeal(PAYEE, *id).expect("the payee appeals");
        assert_recorded(&appeal_ruling(&mut h, JUDGE_B, *id, [0x6b + n as u8; 32], true), Outcome::Accepted);
    }
    let end = window_end_of(&mut h, accepted);
    h.tick_to(end);
    h.release(OTHER, accepted).expect("the judgment payout is within the cap");
    h.release(OTHER, appealed[0]).expect("the first appeal payout is within the cap");
    assert_denied(&h.release(OTHER, appealed[1]), DenyReason::DailyCap);
    assert_eq!(h.status(appealed[1]), Status::Delivered);
}

#[test]
fn rejected_refunds_after_window() {
    let mut h = judged();
    let id = delivered(&mut h);
    reject_ruling(&mut h, id, [0x70; 32]);
    let end = window_end_of(&mut h, id);
    h.tick_to(Timestamp::from_timestamp_millis(end.timestamp_millis() - 1));
    assert_denied(&h.settle(OTHER, id), DenyReason::WindowOpen);
    h.tick_to(end);
    let success = h.settle(OTHER, id).expect("the rejection refunds once its window has closed");
    assert!(events(&success).contains(&Event::Refunded {
        id,
        amount: Amount::from_ccd(10),
        reason: RefundReason::Rejected,
    }));
    assert_eq!(h.status(id), Status::Refunded);
    assert_eq!(h.state().reserved, Amount::zero());
}

#[test]
fn rejected_with_open_appeal_waits() {
    let mut h = judged();
    h.register_adjudicator(ADMIN, JUDGE_B).expect("the second judge registers");
    let id = delivered(&mut h);
    reject_ruling(&mut h, id, [0x71; 32]);
    h.appeal(PAYEE, id).expect("the payee appeals");
    let deadline = h.state().blocks[&id].appeal.clone().expect("the appeal is set").deadline;
    h.tick_to(Timestamp::from_timestamp_millis(deadline.timestamp_millis() - 1));
    assert_denied(&h.settle(OTHER, id), DenyReason::NotFinal);
    assert_eq!(h.status(id), Status::Delivered);
}

#[test]
fn rejected_appeal_refunds_owner() {
    let mut h = judged();
    h.register_adjudicator(ADMIN, JUDGE_B).expect("the second judge registers");
    let id = delivered(&mut h);
    reject_ruling(&mut h, id, [0x72; 32]);
    h.appeal(PAYEE, id).expect("the payee appeals");
    assert_recorded(&appeal_ruling(&mut h, JUDGE_B, id, [0x73; 32], false), Outcome::Rejected);
    let success = h.settle(OTHER, id).expect("a rejected appeal refunds at once");
    assert!(events(&success).contains(&Event::Refunded {
        id,
        amount: Amount::from_ccd(10),
        reason: RefundReason::Rejected,
    }));
    assert_eq!(h.status(id), Status::Refunded);
}

#[test]
fn accepted_block_not_settled() {
    let mut h = judged();
    let id = delivered(&mut h);
    accept_ruling(&mut h, id, [0x74; 32]);
    let end = window_end_of(&mut h, id);
    h.tick_to(end);
    assert_reverted(&h.settle(OTHER, id), Error::WrongStatus);
    assert_eq!(h.status(id), Status::Delivered);
}

#[test]
fn no_ruling_splits_after_deadline() {
    let mut h = judged();
    let id = delivered(&mut h);
    let deadline = h.state().blocks[&id].decision_deadline.expect("the deadline is set");
    h.tick_to(Timestamp::from_timestamp_millis(deadline.timestamp_millis() - 1));
    assert_denied(&h.settle(OTHER, id), DenyReason::NotFinal);
    h.tick_to(deadline);
    let before = h.balance(PAYEE);
    let success = h.settle(OTHER, id).expect("with no ruling, the block splits at the deadline");
    assert_eq!(h.received(PAYEE, before), Amount::from_ccd(5).micro_ccd);
    assert!(events(&success).contains(&Event::Split {
        id,
        worker_amount: Amount::from_ccd(5),
        owner_amount: Amount::from_ccd(5),
        reason: SplitReason::NoRuling,
    }));
    assert_eq!(h.status(id), Status::Split);
}

#[test]
fn split_odd_amount() {
    let mut h = judged();
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_micro_ccd(3)));
    h.accept(PAYEE, id).expect("accept");
    h.deliver(PAYEE, id, DELIVERY_A).expect("deliver");
    let deadline = h.state().blocks[&id].decision_deadline.expect("the deadline is set");
    h.tick_to(deadline);
    let before = h.balance(PAYEE);
    let success = h.settle(OTHER, id).expect("the block splits at the deadline");
    assert_eq!(h.received(PAYEE, before), 1, "the payee gets half, rounded down");
    assert!(events(&success).contains(&Event::Split {
        id,
        worker_amount: Amount::from_micro_ccd(1),
        owner_amount: Amount::from_micro_ccd(2),
        reason: SplitReason::NoRuling,
    }));
    assert_eq!(h.status(id), Status::Split);
}

#[test]
fn split_one_micro_ccd() {
    let mut h = judged();
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_micro_ccd(1)));
    h.accept(PAYEE, id).expect("accept");
    h.deliver(PAYEE, id, DELIVERY_A).expect("deliver");
    let deadline = h.state().blocks[&id].decision_deadline.expect("the deadline is set");
    h.tick_to(deadline);
    let success = h.settle(OTHER, id).expect("a one micro CCD block splits, with no worker share");
    assert!(events(&success).contains(&Event::Split {
        id,
        worker_amount: Amount::zero(),
        owner_amount: Amount::from_micro_ccd(1),
        reason: SplitReason::NoRuling,
    }));
    assert_eq!(h.status(id), Status::Split);
}

#[test]
fn appeal_without_ruling_splits_at_appeal_deadline() {
    let mut h = judged();
    h.register_adjudicator(ADMIN, JUDGE_B).expect("the second judge registers");
    let id = delivered(&mut h);
    reject_ruling(&mut h, id, [0x75; 32]);
    h.appeal(PAYEE, id).expect("the payee appeals");
    let deadline = h.state().blocks[&id].appeal.clone().expect("the appeal is set").deadline;
    h.tick_to(Timestamp::from_timestamp_millis(deadline.timestamp_millis() - 1));
    assert_denied(&h.settle(OTHER, id), DenyReason::NotFinal);
    h.tick_to(deadline);
    let success = h.settle(OTHER, id).expect("with no appeal ruling, the block splits at the appeal deadline");
    assert!(events(&success).contains(&Event::Split {
        id,
        worker_amount: Amount::from_ccd(5),
        owner_amount: Amount::from_ccd(5),
        reason: SplitReason::NoAppealRuling,
    }));
    assert_eq!(h.status(id), Status::Split);
}

#[test]
fn refund_and_split_ignore_cap() {
    let mut h = judged();
    let paid: Vec<u64> = (0..3).map(|_| delivered(&mut h)).collect();
    for (n, id) in paid.iter().enumerate() {
        accept_ruling(&mut h, *id, [0x76 + n as u8; 32]);
    }
    let rejected = delivered(&mut h);
    reject_ruling(&mut h, rejected, [0x79; 32]);
    let unruled = created_id(&h.create_terms(ADMIN, PAYEE, Amount::from_ccd(10), due(), WINDOW_MS, 60_000));
    h.accept(PAYEE, unruled).expect("accept");
    h.deliver(PAYEE, unruled, DELIVERY_A).expect("deliver");
    let end = window_end_of(&mut h, paid[0]);
    h.tick_to(end);
    h.release(OTHER, paid[0]).expect("the first payout is within the cap");
    h.release(OTHER, paid[1]).expect("the second payout fills the cap");
    assert_denied(&h.release(OTHER, paid[2]), DenyReason::DailyCap);
    h.settle(OTHER, rejected).expect("the refund ignores the cap");
    h.settle(OTHER, unruled).expect("the split ignores the cap");
    assert_eq!(h.status(rejected), Status::Refunded);
    assert_eq!(h.status(unruled), Status::Split);
}

#[test]
fn ruling_never_split_by_deadline() {
    let mut h = judged();
    let id = delivered(&mut h);
    let deadline = h.state().blocks[&id].decision_deadline.expect("the deadline is set");
    h.tick_to(Timestamp::from_timestamp_millis(deadline.timestamp_millis() - 1));
    let mut params = decision(id, [0x7a; 32], after(h.now(), 1_800_000));
    params.satisfied = false;
    params.verdict = Verdict::NotDelivered;
    assert_recorded(&h.decide_with(JUDGE, params), Outcome::Rejected);
    h.tick_to(deadline);
    assert_denied(&h.settle(OTHER, id), DenyReason::WindowOpen);
    assert_eq!(h.status(id), Status::Delivered);
}

#[test]
fn release_after_refund_refused() {
    let mut h = judged();
    let id = delivered(&mut h);
    reject_ruling(&mut h, id, [0x7b; 32]);
    let end = window_end_of(&mut h, id);
    h.tick_to(end);
    h.settle(OTHER, id).expect("the rejection refunds");
    assert_reverted(&h.release(OTHER, id), Error::WrongStatus);
    assert_reverted(&h.settle(OTHER, id), Error::WrongStatus);
    assert_eq!(h.status(id), Status::Refunded);
}

#[test]
fn settle_denied_while_paused() {
    let mut h = judged();
    let id = delivered(&mut h);
    let deadline = h.state().blocks[&id].decision_deadline.expect("the deadline is set");
    let soon = after(h.now(), 3_600_000);
    h.tick_to(soon);
    h.pause(ADMIN, true).expect("the owner pauses");
    let until = h.state().paused_until.expect("the pause is set");
    h.tick_to(deadline);
    assert_denied(&h.settle(OTHER, id), DenyReason::Paused);
    assert_eq!(h.status(id), Status::Delivered);
    h.tick_to(until);
    h.settle(OTHER, id).expect("the split runs once the pause ends");
    assert_eq!(h.status(id), Status::Split);
}

#[test]
fn revoke_after_ruling_keeps_payout() {
    let mut h = judged();
    let id = delivered(&mut h);
    accept_ruling(&mut h, id, [0x80; 32]);
    h.revoke_adjudicator(ADMIN, JUDGE).expect("the admin revokes the judge");
    let end = window_end_of(&mut h, id);
    h.tick_to(end);
    let before = h.balance(PAYEE);
    let success = h.release(OTHER, id).expect("a ruling made before the revocation still pays");
    assert_eq!(h.received(PAYEE, before), Amount::from_ccd(10).micro_ccd);
    assert!(events(&success).contains(&Event::Released {
        id,
        payee: PAYEE,
        amount: Amount::from_ccd(10),
        delivery_hash: DELIVERY_A,
        path: ReleasePath::Judgment,
        decision_id: Some([0x80; 32]),
    }));
    assert_eq!(h.status(id), Status::Released);
}

#[test]
fn revoke_before_ruling_refuses_decision() {
    let mut h = judged();
    let id = delivered(&mut h);
    h.revoke_adjudicator(ADMIN, JUDGE).expect("the admin revokes the judge");
    let params = decision(id, [0x81; 32], after(h.now(), 1_800_000));
    assert_reverted(&h.decide_with(JUDGE, params), Error::NotAdjudicator);
    assert_eq!(h.state().blocks[&id].ruling, None);
    assert!(!h.state().replay_ids.contains(&[0x81; 32]), "a refused judge uses no decision id");
}

#[test]
fn all_judges_revoked_splits_at_deadline() {
    let mut h = judged();
    let id = delivered(&mut h);
    h.revoke_adjudicator(ADMIN, JUDGE).expect("the admin revokes the only judge");
    let deadline = h.state().blocks[&id].decision_deadline.expect("the deadline is set");
    h.tick_to(Timestamp::from_timestamp_millis(deadline.timestamp_millis() - 1));
    assert_denied(&h.settle(OTHER, id), DenyReason::NotFinal);
    h.tick_to(deadline);
    let success = h.settle(OTHER, id).expect("with no judge left, the block splits at its deadline");
    assert!(events(&success).contains(&Event::Split {
        id,
        worker_amount: Amount::from_ccd(5),
        owner_amount: Amount::from_ccd(5),
        reason: SplitReason::NoRuling,
    }));
    assert_eq!(h.status(id), Status::Split);
}

#[test]
fn revoke_does_not_change_appeal_outcome() {
    let mut h = judged();
    h.register_adjudicator(ADMIN, JUDGE_B).expect("the second judge registers");
    let id = delivered(&mut h);
    reject_ruling(&mut h, id, [0x82; 32]);
    h.appeal(PAYEE, id).expect("the payee appeals the rejection");
    assert_recorded(&appeal_ruling(&mut h, JUDGE_B, id, [0x83; 32], true), Outcome::Accepted);
    h.revoke_adjudicator(ADMIN, JUDGE_B).expect("the appeal judge is revoked");
    h.revoke_adjudicator(ADMIN, JUDGE).expect("the first judge is revoked");
    let appeal = h.state().blocks[&id].appeal.clone().expect("the appeal is set");
    assert_eq!(appeal.outcome, Some(Outcome::Accepted));
    assert_eq!(appeal.adjudicator, Some(JUDGE_B));
    let before = h.balance(PAYEE);
    let success = h.release(OTHER, id).expect("the accepted appeal still pays after both judges are revoked");
    assert_eq!(h.received(PAYEE, before), Amount::from_ccd(10).micro_ccd);
    assert!(events(&success).contains(&Event::Released {
        id,
        payee: PAYEE,
        amount: Amount::from_ccd(10),
        delivery_hash: DELIVERY_A,
        path: ReleasePath::Appeal,
        decision_id: Some([0x83; 32]),
    }));
    assert_eq!(h.status(id), Status::Released);
}

#[test]
fn owner_cannot_cancel_or_hold_delivered() {
    let mut h = judged();
    let id = delivered(&mut h);
    assert_reverted(&h.cancel(ADMIN, id), Error::WrongStatus);
    assert_reverted(&h.cancel(OTHER, id), Error::WrongStatus);
    h.tick_to(due());
    assert_reverted(&h.cancel(ADMIN, id), Error::WrongStatus);
    assert_reverted(&h.cancel(OTHER, id), Error::WrongStatus);
    assert_eq!(h.status(id), Status::Delivered);
}

#[test]
fn re_registered_judge_rules_again() {
    let mut h = judged();
    let id = delivered(&mut h);
    h.revoke_adjudicator(ADMIN, JUDGE).expect("the admin revokes the judge");
    let refused = decision(id, [0x84; 32], after(h.now(), 1_800_000));
    assert_reverted(&h.decide_with(JUDGE, refused), Error::NotAdjudicator);
    h.register_adjudicator(ADMIN, JUDGE).expect("the admin registers the judge again");
    accept_ruling(&mut h, id, [0x85; 32]);
    let ruling = h.state().blocks[&id].ruling.clone().expect("the ruling is set");
    assert_eq!(ruling.adjudicator, JUDGE);
    assert_eq!(ruling.decision_id, [0x85; 32]);
}

/// Checks that a ruling or an appeal changed none of the block's terms or the contract's settings.
fn assert_terms_kept(before: &State, after: &State, id: u64) {
    let (old, new) = (&before.blocks[&id], &after.blocks[&id]);
    assert_eq!(
        (new.payee, new.amount, new.due, new.window_ms, new.decision_ms, new.brief_hash),
        (old.payee, old.amount, old.due, old.window_ms, old.decision_ms, old.brief_hash),
        "the block terms stay fixed"
    );
    assert_eq!(
        (after.admin, after.per_block_max, after.daily_cap, after.verifier_key, after.policy_version, after.paused_until),
        (before.admin, before.per_block_max, before.daily_cap, before.verifier_key, before.policy_version, before.paused_until),
        "the contract settings stay fixed"
    );
}

#[test]
fn ruling_and_appeal_leave_terms_unchanged() {
    let mut h = judged();
    h.register_adjudicator(ADMIN, JUDGE_B).expect("the second judge registers");
    let id = delivered(&mut h);
    let start = h.state();
    reject_ruling(&mut h, id, [0x86; 32]);
    let after_ruling = h.state();
    assert!(after_ruling.blocks[&id].ruling.is_some(), "the ruling is set");
    assert_terms_kept(&start, &after_ruling, id);
    h.appeal(PAYEE, id).expect("the payee appeals the rejection");
    let after_appeal = h.state();
    assert!(after_appeal.blocks[&id].appeal.is_some(), "the appeal is set");
    assert_terms_kept(&start, &after_appeal, id);
    assert_recorded(&appeal_ruling(&mut h, JUDGE_B, id, [0x87; 32], true), Outcome::Accepted);
    assert_terms_kept(&start, &h.state(), id);
}

#[test]
fn invariants_hold_after_every_step() {
    let mut h = judged();
    h.register_adjudicator(ADMIN, JUDGE_B).expect("the second judge registers");
    h.assert_invariants();
    let id0 = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(5)));
    h.assert_invariants();
    let id1 = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(3)));
    h.assert_invariants();
    let id2 = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(2)));
    h.assert_invariants();
    let id3 = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(4)));
    h.assert_invariants();
    let id4 = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(6)));
    h.assert_invariants();
    let id5 = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(1)));
    h.assert_invariants();
    h.cancel(ADMIN, id2).expect("the owner cancels a created block");
    h.assert_invariants();
    for id in [id0, id1, id3, id4, id5] {
        h.accept(PAYEE, id).expect("the payee accepts");
        h.assert_invariants();
        h.deliver(PAYEE, id, DELIVERY_A).expect("the payee delivers");
        h.assert_invariants();
    }
    h.approve(ADMIN, id3).expect("the owner approves block 3");
    h.assert_invariants();
    h.release(OTHER, id3).expect("the approved block pays");
    h.assert_invariants();
    accept_ruling(&mut h, id0, [0x90; 32]);
    h.assert_invariants();
    h.appeal(ADMIN, id0).expect("the owner appeals the acceptance");
    h.assert_invariants();
    assert_recorded(&appeal_ruling(&mut h, JUDGE_B, id0, [0x91; 32], false), Outcome::Rejected);
    h.assert_invariants();
    h.settle(OTHER, id0).expect("a rejected appeal refunds the owner");
    h.assert_invariants();
    accept_ruling(&mut h, id4, [0x92; 32]);
    h.assert_invariants();
    reject_ruling(&mut h, id5, [0x93; 32]);
    h.assert_invariants();
    let end = window_end_of(&mut h, id4);
    h.tick_to(end);
    h.release(OTHER, id4).expect("the accepted block pays once its window closes");
    h.assert_invariants();
    h.settle(OTHER, id5).expect("the rejection refunds once its window closes");
    h.assert_invariants();
    let deadline = h.state().blocks[&id1].decision_deadline.expect("the deadline is set");
    h.tick_to(deadline);
    h.settle(OTHER, id1).expect("the unruled block splits at its deadline");
    h.assert_invariants();
    h.pause(ADMIN, true).expect("the owner pauses");
    h.assert_invariants();
    let later = after(h.now(), DAY_MS);
    assert_denied(&h.create_terms(ADMIN, PAYEE, Amount::from_ccd(1), later, WINDOW_MS, DECISION_MS), DenyReason::Paused);
    h.assert_invariants();
    h.pause(ADMIN, false).expect("the owner ends the pause");
    h.assert_invariants();
    assert_eq!(h.status(id0), Status::Refunded);
    assert_eq!(h.status(id1), Status::Split);
    assert_eq!(h.status(id2), Status::Refunded);
    assert_eq!(h.status(id3), Status::Released);
    assert_eq!(h.status(id4), Status::Released);
    assert_eq!(h.status(id5), Status::Refunded);
}

