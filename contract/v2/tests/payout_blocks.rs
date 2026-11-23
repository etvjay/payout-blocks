//! Integration tests for payout blocks v2. Each test deploys the module built by
//! `cargo concordium build --out concordium-out/module.wasm.v2` onto a simulated chain.
mod common;

use common::*;
use concordium_smart_contract_testing::*;
use payout_blocks::{Confidence, DenyReason, Error, Event, Judgment, Outcome as DecisionOutcome, ReleasePath, Status, Verdict};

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
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.tick_to(due());
    assert_denied(&h.accept(PAYEE, id), DenyReason::DuePassed);
    assert_eq!(h.status(id), Status::Created);
}

#[test]
fn delivery_only_after_accept() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    assert_reverted(&h.deliver(PAYEE, id, DELIVERY_A), Error::WrongStatus);
    assert_eq!(h.status(id), Status::Created);
}

#[test]
fn delivery_refused_at_due() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.accept(PAYEE, id).expect("accept before due");
    h.tick_to(due());
    assert_denied(&h.deliver(PAYEE, id, DELIVERY_A), DenyReason::DuePassed);
    assert_eq!(h.status(id), Status::Accepted);
    h.cancel(ADMIN, id).expect("the admin cancels after a refused delivery");
    assert_eq!(h.status(id), Status::Cancelled);
}

#[test]
fn delivery_resubmission_after_approval_refused() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.accept(PAYEE, id).expect("accept");
    h.deliver(PAYEE, id, DELIVERY_A).expect("deliver");
    h.approve(ADMIN, id).expect("approve");
    assert_reverted(&h.deliver(PAYEE, id, DELIVERY_B), Error::WrongStatus);
    assert_eq!(h.state().blocks[&id].delivery_hash, Some(DELIVERY_A));
}

#[test]
fn approve_only_after_delivery() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.accept(PAYEE, id).expect("accept");
    assert_reverted(&h.approve(ADMIN, id), Error::WrongStatus);
    assert_eq!(h.status(id), Status::Accepted);
}

#[test]
fn approve_only_by_admin() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.accept(PAYEE, id).expect("accept");
    h.deliver(PAYEE, id, DELIVERY_A).expect("deliver");
    assert_reverted(&h.approve(PAYEE, id), Error::NotAdmin);
}

#[test]
fn cancel_refused_after_approval() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.accept(PAYEE, id).expect("accept");
    h.deliver(PAYEE, id, DELIVERY_A).expect("deliver");
    h.approve(ADMIN, id).expect("approve");
    assert_reverted(&h.cancel(ADMIN, id), Error::WrongStatus);
}

#[test]
fn accepted_block_can_be_cancelled_after_due() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.accept(PAYEE, id).expect("accept");
    h.tick_to(due());
    h.cancel(ADMIN, id).expect("the admin cancels an accepted block after its due time");
    assert_eq!(h.status(id), Status::Cancelled);
}

#[test]
fn release_refused_before_approval() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.accept(PAYEE, id).expect("accept");
    assert_reverted(&h.release(ADMIN, id), Error::WrongStatus);
    assert_eq!(h.status(id), Status::Accepted);
}

#[test]
fn release_pays_once() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = h.approved_block(Amount::from_ccd(10));
    let before = h.balance(PAYEE);
    assert_released(&h.release(ADMIN, id), ReleasePath::Approval);
    assert_eq!(h.received(PAYEE, before), Amount::from_ccd(10).micro_ccd);
    assert_eq!(h.status(id), Status::Released);
    assert_reverted(&h.release(ADMIN, id), Error::WrongStatus);
    assert_eq!(h.received(PAYEE, before), Amount::from_ccd(10).micro_ccd);
}

#[test]
fn release_only_by_agent_or_admin() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = h.approved_block(Amount::from_ccd(10));
    assert_reverted(&h.release(PAYEE, id), Error::NotAgentOrAdmin);
    assert_reverted(&h.release(OTHER, id), Error::NotAgentOrAdmin);
    assert_eq!(h.status(id), Status::Approved);
}

#[test]
fn release_frees_its_reserve() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = h.approved_block(Amount::from_ccd(60));
    h.set_envelope(ADMIN, Amount::from_ccd(60), Amount::from_ccd(60)).expect("set envelope");
    assert_released(&h.release(AGENT, id), ReleasePath::Approval);
    assert_eq!(h.state().reserved, Amount::zero());
    assert_eq!(h.contract_balance(), Amount::from_ccd(40));
}

#[test]
fn release_paused_denied() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = h.approved_block(Amount::from_ccd(10));
    h.set_envelope(ADMIN, Amount::from_ccd(10), Amount::from_ccd(15)).expect("set envelope");
    h.pause(ADMIN, true).expect("pause");
    assert_denied(&h.release(AGENT, id), DenyReason::Paused);
    assert_denied(&h.release(ADMIN, id), DenyReason::Paused);
    assert_eq!(h.status(id), Status::Approved);
    h.pause(ADMIN, false).expect("unpause");
    assert_released(&h.release(AGENT, id), ReleasePath::Approval);
}

#[test]
fn envelope_not_set_denies_agent() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = h.approved_block(Amount::from_ccd(10));
    assert_denied(&h.release(AGENT, id), DenyReason::EnvelopeNotSet);
    assert_eq!(h.status(id), Status::Approved);
    assert_released(&h.release(ADMIN, id), ReleasePath::Approval);
}

#[test]
fn envelope_zero_turns_off() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = h.approved_block(Amount::from_ccd(10));
    h.set_envelope(ADMIN, Amount::from_ccd(10), Amount::from_ccd(15)).expect("set envelope");
    h.set_envelope(ADMIN, Amount::zero(), Amount::from_ccd(15)).expect("zero per block");
    assert_denied(&h.release(AGENT, id), DenyReason::EnvelopeNotSet);
    h.set_envelope(ADMIN, Amount::from_ccd(10), Amount::zero()).expect("zero daily");
    assert_denied(&h.release(AGENT, id), DenyReason::EnvelopeNotSet);
    assert!(h.state().envelope.is_none());
}

#[test]
fn set_envelope_only_by_admin() {
    let mut h = Harness::new();
    assert_reverted(&h.set_envelope(AGENT, Amount::from_ccd(10), Amount::from_ccd(15)), Error::NotAdmin);
    assert!(h.state().envelope.is_none());
}

#[test]
fn owner_release_uncapped() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = h.approved_block(Amount::from_ccd(50));
    assert_released(&h.release(ADMIN, id), ReleasePath::Approval);
    assert!(h.state().ledger.is_empty());
}

#[test]
fn per_block_max() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = h.approved_block(Amount::from_ccd(11));
    h.set_envelope(ADMIN, Amount::from_ccd(10), Amount::from_ccd(100)).expect("set envelope");
    assert_denied(&h.release(AGENT, id), DenyReason::PerBlockMax);
    assert_eq!(h.status(id), Status::Approved);
}

#[test]
fn daily_cap_rolls_at_24h() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let a = h.approved_block(Amount::from_ccd(10));
    let b = h.approved_block(Amount::from_ccd(10));
    h.set_envelope(ADMIN, Amount::from_ccd(10), Amount::from_ccd(15)).expect("set envelope");
    let t0 = h.now();
    assert_released(&h.release(AGENT, a), ReleasePath::Approval);
    h.tick_to(after(t0, 3_600_000));
    assert_denied(&h.release(AGENT, b), DenyReason::DailyCap);
    h.tick_to(after(t0, DAY_MS - 1));
    assert_denied(&h.release(AGENT, b), DenyReason::DailyCap);
    h.tick_to(after(t0, DAY_MS));
    assert_released(&h.release(AGENT, b), ReleasePath::Approval);
}

#[test]
fn denied_release_stays_approved() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = h.approved_block(Amount::from_ccd(10));
    let payee_before = h.balance(PAYEE);
    let contract_before = h.contract_balance();
    assert_denied(&h.release(AGENT, id), DenyReason::EnvelopeNotSet);
    assert_eq!(h.status(id), Status::Approved);
    assert_eq!(h.received(PAYEE, payee_before), 0);
    assert_eq!(h.contract_balance(), contract_before);
    assert_eq!(h.state().reserved, Amount::from_ccd(10));
}

#[test]
fn adjudicator_only() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.register_adjudicator(ADMIN, JUDGE).expect("register");
    let id = h.delivered_block(Amount::from_ccd(10));
    for sender in [ADMIN, AGENT, PAYEE, OTHER] {
        assert_reverted(&h.decide(sender, id, id_n(1), true, Verdict::Delivered, Confidence::High), Error::NotAdjudicator);
    }
    assert_recorded(&h.decide(JUDGE, id, id_n(2), true, Verdict::Delivered, Confidence::High), DecisionOutcome::Accepted);
}

#[test]
fn revoked_adjudicator_cannot_submit() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.register_adjudicator(ADMIN, JUDGE).expect("register");
    h.revoke_adjudicator(ADMIN, JUDGE).expect("revoke");
    let id = h.delivered_block(Amount::from_ccd(10));
    assert_reverted(&h.decide(JUDGE, id, id_n(1), true, Verdict::Delivered, Confidence::High), Error::NotAdjudicator);
    assert_eq!(h.state().adjudicators.get(&JUDGE), Some(&false));
}

#[test]
fn register_rejects_admin_and_agent() {
    let mut h = Harness::new();
    assert_reverted(&h.register_adjudicator(ADMIN, ADMIN), Error::RoleConflict);
    assert_reverted(&h.register_adjudicator(ADMIN, AGENT), Error::RoleConflict);
    assert_reverted(&h.register_adjudicator(AGENT, JUDGE), Error::NotAdmin);
    assert!(h.state().adjudicators.is_empty());
}

#[test]
fn set_window_limits() {
    let mut h = Harness::new();
    assert_reverted(&h.set_window(ADMIN, 59_999), Error::ParseParams);
    assert_reverted(&h.set_window(ADMIN, 604_800_001), Error::ParseParams);
    assert_reverted(&h.set_window(AGENT, 60_000), Error::NotAdmin);
    h.set_window(ADMIN, 60_000).expect("the minimum");
    h.set_window(ADMIN, 604_800_000).expect("the maximum");
    assert_eq!(h.state().window_ms, 604_800_000);
}

#[test]
fn accepted_opens_window() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.register_adjudicator(ADMIN, JUDGE).expect("register");
    let id = h.delivered_block(Amount::from_ccd(10));
    let t = h.now();
    let result = h.decide(JUDGE, id, id_n(1), true, Verdict::Delivered, Confidence::High);
    assert_recorded(&result, DecisionOutcome::Accepted);
    let window_end = after(t, 172_800_000);
    assert!(events(result.as_ref().expect("the decision completes")).contains(&Event::WindowOpened { block: id, window_end }));
    assert_eq!(
        h.state().blocks[&id].judgment,
        Some(Judgment::Accepted { decision_id: id_n(1), adjudicator: JUDGE, window_end })
    );
}

#[test]
fn undetermined_records_and_uses_id() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.register_adjudicator(ADMIN, JUDGE).expect("register");
    let id = h.delivered_block(Amount::from_ccd(10));
    assert_recorded(&h.decide(JUDGE, id, id_n(1), false, Verdict::Unclear, Confidence::Low), DecisionOutcome::Undetermined);
    assert_eq!(h.state().blocks[&id].judgment, None);
    assert_eq!(h.status(id), Status::Delivered);
    assert_denied(&h.decide(JUDGE, id, id_n(1), true, Verdict::Delivered, Confidence::High), DenyReason::Replay);
}

#[test]
fn rejected_moves_no_money() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.register_adjudicator(ADMIN, JUDGE).expect("register");
    let id = h.delivered_block(Amount::from_ccd(10));
    let reserved_before = h.state().reserved;
    let contract_before = h.contract_balance();
    assert_recorded(&h.decide(JUDGE, id, id_n(1), false, Verdict::NotDelivered, Confidence::High), DecisionOutcome::Rejected);
    assert_eq!(h.state().blocks[&id].judgment, Some(Judgment::Rejected { decision_id: id_n(1), adjudicator: JUDGE }));
    assert_eq!(h.status(id), Status::Delivered);
    assert_eq!(h.state().reserved, reserved_before);
    assert_eq!(h.contract_balance(), contract_before);
}

#[test]
fn replayed_decision_id_denied() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.register_adjudicator(ADMIN, JUDGE).expect("register");
    let delivered = h.delivered_block(Amount::from_ccd(10));
    let created = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    assert_recorded(&h.decide(JUDGE, delivered, id_n(1), false, Verdict::Unclear, Confidence::Low), DecisionOutcome::Undetermined);
    assert_denied(&h.decide(JUDGE, delivered, id_n(1), true, Verdict::Delivered, Confidence::High), DenyReason::Replay);
    // Replay is checked before the status, so the id on a block that is not delivered is still a replay.
    assert_denied(&h.decide(JUDGE, created, id_n(1), true, Verdict::Delivered, Confidence::High), DenyReason::Replay);
}

#[test]
fn stale_delivery_hash_denied() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.register_adjudicator(ADMIN, JUDGE).expect("register");
    let id = h.delivered_block(Amount::from_ccd(10));
    let mut params = h.decision(id, id_n(1), true, Verdict::Delivered, Confidence::High);
    params.delivery_hash = [0xAA; 32];
    assert_denied(&h.submit(JUDGE, &params), DenyReason::StaleBinding);
    assert_eq!(h.state().blocks[&id].judgment, None);
}

#[test]
fn stale_brief_hash_denied() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.register_adjudicator(ADMIN, JUDGE).expect("register");
    let id = h.delivered_block(Amount::from_ccd(10));
    let mut params = h.decision(id, id_n(1), true, Verdict::Delivered, Confidence::High);
    params.brief_hash = [0xBB; 32];
    assert_denied(&h.submit(JUDGE, &params), DenyReason::StaleBinding);
    assert_eq!(h.state().blocks[&id].judgment, None);
}

#[test]
fn expiry_bounds() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.register_adjudicator(ADMIN, JUDGE).expect("register");
    let id = h.delivered_block(Amount::from_ccd(10));
    let now = h.now();
    let mut params = h.decision(id, id_n(1), false, Verdict::Unclear, Confidence::Low);
    params.expiry = now;
    assert_denied(&h.submit(JUDGE, &params), DenyReason::Expired);
    params.decision_id = id_n(2);
    params.expiry = after(now, 3_600_001);
    assert_denied(&h.submit(JUDGE, &params), DenyReason::Expired);
    params.decision_id = id_n(3);
    params.expiry = after(now, 3_600_000);
    assert_recorded(&h.submit(JUDGE, &params), DecisionOutcome::Undetermined);
}

#[test]
fn not_delivered_denied() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.register_adjudicator(ADMIN, JUDGE).expect("register");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    h.accept(PAYEE, id).expect("accept");
    assert_denied(&h.decide(JUDGE, id, id_n(1), true, Verdict::Delivered, Confidence::High), DenyReason::NotDelivered);
}

#[test]
fn policy_version_mismatch_denied() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.register_adjudicator(ADMIN, JUDGE).expect("register");
    let id = h.delivered_block(Amount::from_ccd(10));
    let mut params = h.decision(id, id_n(1), true, Verdict::Delivered, Confidence::High);
    params.policy_version = 1;
    assert_denied(&h.submit(JUDGE, &params), DenyReason::PolicyVersion);
}

#[test]
fn already_decided_denied() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.register_adjudicator(ADMIN, JUDGE).expect("register");
    let accepted = h.delivered_block(Amount::from_ccd(10));
    let rejected = h.delivered_block(Amount::from_ccd(10));
    assert_recorded(&h.decide(JUDGE, accepted, id_n(1), true, Verdict::Delivered, Confidence::High), DecisionOutcome::Accepted);
    assert_recorded(&h.decide(JUDGE, rejected, id_n(2), false, Verdict::NotDelivered, Confidence::High), DecisionOutcome::Rejected);
    assert_denied(&h.decide(JUDGE, accepted, id_n(3), false, Verdict::NotDelivered, Confidence::High), DenyReason::AlreadyDecided);
    assert_denied(&h.decide(JUDGE, rejected, id_n(4), true, Verdict::Delivered, Confidence::High), DenyReason::AlreadyDecided);
}

#[test]
fn window_change_applies_only_to_later_decisions() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.register_adjudicator(ADMIN, JUDGE).expect("register");
    let first = h.delivered_block(Amount::from_ccd(10));
    let second = h.delivered_block(Amount::from_ccd(10));
    let t = h.now();
    h.decide(JUDGE, first, id_n(1), true, Verdict::Delivered, Confidence::High).expect("accept the first");
    h.set_window(ADMIN, 60_000).expect("shorten the window");
    h.decide(JUDGE, second, id_n(2), true, Verdict::Delivered, Confidence::High).expect("accept the second");
    assert_eq!(
        h.state().blocks[&first].judgment,
        Some(Judgment::Accepted { decision_id: id_n(1), adjudicator: JUDGE, window_end: after(t, 172_800_000) })
    );
    assert_eq!(
        h.state().blocks[&second].judgment,
        Some(Judgment::Accepted { decision_id: id_n(2), adjudicator: JUDGE, window_end: after(t, 60_000) })
    );
}

#[test]
fn hold_only_on_delivered() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let created = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(5)));
    assert_reverted(&h.set_hold(ADMIN, created, true), Error::WrongStatus);
    h.accept(PAYEE, created).expect("accept");
    assert_reverted(&h.set_hold(ADMIN, created, true), Error::WrongStatus);
    let delivered = h.delivered_block(Amount::from_ccd(5));
    h.set_hold(ADMIN, delivered, true).expect("hold a delivered block");
    assert!(h.state().blocks[&delivered].held);
    assert_reverted(&h.set_hold(AGENT, delivered, false), Error::NotAdmin);
}

#[test]
fn held_block_refused() {
    let (mut h, id) = auto_ready();
    h.set_hold(ADMIN, id, true).expect("hold");
    let end = h.window_end(id);
    h.tick_to(end);
    assert_denied(&h.release(AGENT, id), DenyReason::Held);
    assert_eq!(h.status(id), Status::Delivered);
}

#[test]
fn auto_off_by_default_refused() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.register_adjudicator(ADMIN, JUDGE).expect("register");
    h.set_window(ADMIN, 60_000).expect("window");
    h.set_envelope(ADMIN, Amount::from_ccd(10), Amount::from_ccd(15)).expect("envelope");
    let id = h.delivered_block(Amount::from_ccd(5));
    h.decide(JUDGE, id, id_n(1), true, Verdict::Delivered, Confidence::High).expect("accept");
    let end = h.window_end(id);
    h.tick_to(end);
    assert!(!h.state().auto_release);
    assert_denied(&h.release(AGENT, id), DenyReason::AutoReleaseOff);
}

#[test]
fn auto_release_needs_accepted_decision() {
    let (mut h, _) = auto_ready();
    let undecided = h.delivered_block(Amount::from_ccd(5));
    let rejected = h.delivered_block(Amount::from_ccd(5));
    h.decide(JUDGE, rejected, id_n(2), false, Verdict::NotDelivered, Confidence::High).expect("reject");
    let later = after(h.now(), 60_000);
    h.tick_to(later);
    assert_denied(&h.release(AGENT, undecided), DenyReason::NoAcceptedDecision);
    assert_denied(&h.release(AGENT, rejected), DenyReason::NoAcceptedDecision);
}

#[test]
fn auto_release_at_window_edge() {
    let (mut h, id) = auto_ready();
    let window_end = h.window_end(id);
    h.tick_to(Timestamp::from_timestamp_millis(window_end.timestamp_millis() - 1));
    assert_denied(&h.release(AGENT, id), DenyReason::WindowOpen);
    h.tick_to(window_end);
    assert_released(&h.release(AGENT, id), ReleasePath::Judgment);
}

#[test]
fn revoked_adjudicator_stops_open_window() {
    let (mut h, id) = auto_ready();
    h.revoke_adjudicator(ADMIN, JUDGE).expect("revoke");
    let end = h.window_end(id);
    h.tick_to(end);
    assert_denied(&h.release(AGENT, id), DenyReason::AdjudicatorRevoked);
    assert_denied(&h.release(JUDGE, id), DenyReason::AdjudicatorRevoked);
    assert_eq!(h.status(id), Status::Delivered);
}

#[test]
fn auto_release_is_capped() {
    let (mut h, _) = auto_ready();
    let big = h.delivered_block(Amount::from_ccd(11));
    h.decide(JUDGE, big, id_n(2), true, Verdict::Delivered, Confidence::High).expect("accept");
    let end = h.window_end(big);
    h.tick_to(end);
    assert_denied(&h.release(AGENT, big), DenyReason::PerBlockMax);
    assert_eq!(h.status(big), Status::Delivered);
}

#[test]
fn auto_release_by_adjudicator_allowed() {
    let (mut h, id) = auto_ready();
    let end = h.window_end(id);
    h.tick_to(end);
    assert_released(&h.release(JUDGE, id), ReleasePath::Judgment);
    assert_eq!(h.status(id), Status::Released);
}

#[test]
fn admin_cannot_auto_release() {
    let (mut h, id) = auto_ready();
    let end = h.window_end(id);
    h.tick_to(end);
    assert_reverted(&h.release(ADMIN, id), Error::WrongStatus);
    assert_eq!(h.status(id), Status::Delivered);
}

#[test]
fn owner_approval_overrides_rejection() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.register_adjudicator(ADMIN, JUDGE).expect("register");
    h.set_auto_release(ADMIN, true).expect("auto on");
    h.set_envelope(ADMIN, Amount::from_ccd(10), Amount::from_ccd(15)).expect("envelope");
    let id = h.delivered_block(Amount::from_ccd(5));
    h.decide(JUDGE, id, id_n(1), false, Verdict::NotDelivered, Confidence::High).expect("reject");
    assert_denied(&h.release(AGENT, id), DenyReason::NoAcceptedDecision);
    h.approve(ADMIN, id).expect("the owner approves a rejected delivery");
    assert_released(&h.release(ADMIN, id), ReleasePath::Approval);
}

#[test]
fn approve_clears_hold() {
    let (mut h, id) = auto_ready();
    h.set_hold(ADMIN, id, true).expect("hold");
    assert!(h.state().blocks[&id].held);
    h.approve(ADMIN, id).expect("approve");
    assert!(!h.state().blocks[&id].held);
    assert_released(&h.release(ADMIN, id), ReleasePath::Approval);
}

#[test]
fn pause_blocks_window_release() {
    let (mut h, id) = auto_ready();
    h.pause(ADMIN, true).expect("pause");
    let end = h.window_end(id);
    h.tick_to(end);
    assert_denied(&h.release(AGENT, id), DenyReason::Paused);
    h.set_hold(ADMIN, id, true).expect("a hold works while paused");
    h.set_hold(ADMIN, id, false).expect("an unhold works while paused");
    h.pause(ADMIN, false).expect("unpause");
    assert_released(&h.release(AGENT, id), ReleasePath::Judgment);
}

#[test]
fn unhold_does_not_release_by_itself() {
    let (mut h, id) = auto_ready();
    h.set_hold(ADMIN, id, true).expect("hold");
    let end = h.window_end(id);
    h.tick_to(end);
    assert_denied(&h.release(AGENT, id), DenyReason::Held);
    h.set_hold(ADMIN, id, false).expect("unhold");
    assert_eq!(h.status(id), Status::Delivered);
    assert_released(&h.release(AGENT, id), ReleasePath::Judgment);
}

#[test]
fn unregistered_caller_refused() {
    let (mut h, id) = auto_ready();
    let end = h.window_end(id);
    h.tick_to(end);
    assert_reverted(&h.release(PAYEE, id), Error::NotAgentOrAdmin);
    assert_reverted(&h.release(OTHER, id), Error::NotAgentOrAdmin);
    assert_eq!(h.status(id), Status::Delivered);
}

#[test]
fn create_block_requires_admin() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    assert_reverted(&h.create(AGENT, PAYEE, Amount::from_ccd(10)), Error::NotAdmin);
}

#[test]
fn create_block_refuses_amount_above_free_balance() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.create(ADMIN, PAYEE, Amount::from_ccd(60)).expect("a block within the free balance");
    assert_reverted(&h.create(ADMIN, PAYEE, Amount::from_ccd(50)), Error::InsufficientFreeBalance);
    assert_eq!(h.state().reserved, Amount::from_ccd(60));
    h.create(ADMIN, PAYEE, Amount::from_ccd(40)).expect("a block equal to the free balance");
}

#[test]
fn create_block_refused_while_paused() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.pause(ADMIN, true).expect("the admin pauses");
    let result = h.create(ADMIN, PAYEE, Amount::from_ccd(10)).expect("a refusal completes the call");
    assert_eq!(events(&result), vec![Event::Denied { block: None, reason: DenyReason::Paused }]);
    assert_eq!(h.state().reserved, Amount::zero());
    assert!(h.state().blocks.is_empty());
}

#[test]
fn create_block_rejects_zero_amount_and_past_due() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    assert_reverted(&h.create(ADMIN, PAYEE, Amount::zero()), Error::ParseParams);
    let now = Timestamp::from_timestamp_millis(START_MS);
    assert_reverted(&h.create_with(ADMIN, PAYEE, Amount::from_ccd(10), now), Error::ParseParams);
}

#[test]
fn withdraw_only_free_balance() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.create(ADMIN, PAYEE, Amount::from_ccd(60)).expect("reserve 60 CCD");
    assert_reverted(&h.withdraw(ADMIN, Amount::from_ccd(41)), Error::InsufficientFreeBalance);
    let result = h.withdraw(ADMIN, Amount::from_ccd(40)).expect("withdraw the free 40 CCD");
    assert_eq!(events(&result), vec![Event::Withdrawn { amount: Amount::from_ccd(40) }]);
    assert_eq!(h.contract_balance(), Amount::from_ccd(60));
}

#[test]
fn withdraw_allowed_while_paused() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.pause(ADMIN, true).expect("the admin pauses");
    h.withdraw(ADMIN, Amount::from_ccd(100)).expect("withdraw while paused");
    assert_eq!(h.contract_balance(), Amount::zero());
}

#[test]
fn withdraw_only_by_admin() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    assert_reverted(&h.withdraw(AGENT, Amount::from_ccd(1)), Error::NotAdmin);
}

#[test]
fn cancel_releases_reserve() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(60)));
    assert_eq!(h.state().reserved, Amount::from_ccd(60));
    let result = h.cancel(ADMIN, id).expect("cancel a created block");
    assert_eq!(events(&result), vec![Event::BlockCancelled { id }]);
    assert_eq!(h.state().reserved, Amount::zero());
    h.create(ADMIN, PAYEE, Amount::from_ccd(100)).expect("the cancelled amount is free again");
}

#[test]
fn cancel_only_by_admin() {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(10)));
    assert_reverted(&h.cancel(PAYEE, id), Error::NotAdmin);
}

#[test]
fn view_returns_init_defaults() {
    let mut h = Harness::new();
    let state = h.state();
    assert_eq!(state.admin, ADMIN);
    assert_eq!(state.agent, AGENT);
    assert_eq!(state.policy_version, POLICY_VERSION);
    assert!(!state.paused);
    assert!(!state.auto_release);
    assert_eq!(state.window_ms, 172_800_000);
    assert!(state.envelope.is_none());
    assert_eq!(state.next_id, 0);
}
