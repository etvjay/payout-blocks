//! Replays the v2 policy vectors on fresh harnesses and checks the serialized fixtures that the
//! app decodes. Rewrite the fixtures with
//! `PAYOUT_WRITE_FIXTURES=1 cargo test --test vectors regenerate_fixtures`.
mod common;

use common::*;
use concordium_smart_contract_testing::*;
use payout_blocks::{
    AcceptParams, Attestation, Confidence, CreateBlockParams, DenyReason, EnvelopeParams, Event,
    InitParams, Judgment, Outcome as DecisionOutcome, ReleasePath, SetHoldParams, SetVerifierKeyParams,
    State, SubmitDecisionParams, SubmitDeliveryParams, Verdict,
};
use concordium_std::SignatureEd25519;
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;

const POLICY: &str = include_str!("vectors/v2-policy.json");

/// Every reason the contract refuses with. Each one needs a scenario.
const ALL_DENY_REASONS: [&str; 16] = [
    "EnvelopeNotSet",
    "PerBlockMax",
    "DailyCap",
    "Paused",
    "Held",
    "WindowOpen",
    "NoAcceptedDecision",
    "AutoReleaseOff",
    "DuePassed",
    "NotDelivered",
    "Replay",
    "Expired",
    "StaleBinding",
    "PolicyVersion",
    "AlreadyDecided",
    "AdjudicatorRevoked",
];

#[test]
fn mapping_rows_match_the_design() {
    let doc = policy();
    let mut failures = Vec::new();
    for row in rows(&doc, "mapping") {
        let mut h = base();
        let id = h.delivered_block(Amount::from_ccd(5));
        let result = h.decide(
            JUDGE,
            id,
            id_n(1),
            row["satisfied"].as_bool().expect("satisfied is a bool"),
            verdict(text(row, "verdict")),
            confidence(text(row, "confidence")),
        );
        let observed = observe(&result);
        let judgment = h.state().blocks[&id].judgment.clone();
        let expect = text(row, "expect");
        let judged = matches!(
            (expect, &judgment),
            ("Recorded:Accepted", Some(Judgment::Accepted { .. }))
                | ("Recorded:Rejected", Some(Judgment::Rejected { .. }))
                | ("Recorded:Undetermined", None)
        );
        if observed != expect || !judged {
            failures.push(format!(
                "{}: expected {expect}, observed {observed}, judgment {judgment:?}",
                text(row, "id")
            ));
        }
    }
    assert!(failures.is_empty(), "mapping rows disagree:\n{}", failures.join("\n"));
}

#[test]
fn scenarios_and_boundaries_match_the_design() {
    let doc = policy();
    let mut failures = Vec::new();
    for row in rows(&doc, "scenarios").iter().chain(rows(&doc, "boundaries")) {
        let observed = observe(&run_scenario(text(row, "scenario")));
        let expect = text(row, "expect");
        if observed != expect {
            failures.push(format!("{}: expected {expect}, observed {observed}", text(row, "id")));
        }
    }
    assert!(failures.is_empty(), "scenarios disagree:\n{}", failures.join("\n"));
}

#[test]
fn every_denial_reason_has_a_scenario() {
    let doc = policy();
    let expects: Vec<&str> = rows(&doc, "scenarios")
        .iter()
        .chain(rows(&doc, "boundaries"))
        .map(|row| text(row, "expect"))
        .collect();
    let missing: Vec<&str> = ALL_DENY_REASONS
        .into_iter()
        .filter(|reason| !expects.contains(&format!("Denied:{reason}").as_str()))
        .collect();
    assert!(missing.is_empty(), "no scenario is refused with: {missing:?}");
}

#[test]
fn fixtures_are_current() {
    let mut stale = Vec::new();
    for (name, content) in fixture_files() {
        match fs::read_to_string(fixture_dir().join(name)) {
            Ok(on_disk) if on_disk == content => {}
            Ok(_) => stale.push(format!("{name} differs")),
            Err(error) => stale.push(format!("{name} is unreadable: {error}")),
        }
    }
    assert!(
        stale.is_empty(),
        "fixtures are stale. Run PAYOUT_WRITE_FIXTURES=1 cargo test --test vectors regenerate_fixtures: {stale:?}"
    );
}

#[test]
fn regenerate_fixtures() {
    if std::env::var("PAYOUT_WRITE_FIXTURES").as_deref() != Ok("1") {
        return;
    }
    fs::create_dir_all(fixture_dir()).expect("the fixtures directory exists");
    for (name, content) in fixture_files() {
        fs::write(fixture_dir().join(name), content).expect("the fixture is written");
    }
}

/// Runs one named scenario on a fresh chain and returns the outcome of its last call.
fn run_scenario(name: &str) -> Outcome {
    match name {
        "owner_release_settles_without_envelope" => {
            let mut h = Harness::new();
            h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
            let id = h.approved_block(Amount::from_ccd(5));
            h.release(ADMIN, id)
        }
        "no_decision_fails_closed" => {
            let mut h = base();
            h.set_auto_release(ADMIN, true).expect("automatic release on");
            let id = h.delivered_block(Amount::from_ccd(5));
            h.release(AGENT, id)
        }
        "accepted_decision_opens_window" => {
            let mut h = base();
            let id = h.delivered_block(Amount::from_ccd(5));
            h.decide(JUDGE, id, id_n(1), true, Verdict::Delivered, Confidence::High)
        }
        "expired_decision_refused" => {
            let mut h = base();
            let id = h.delivered_block(Amount::from_ccd(5));
            let mut params = h.decision(id, id_n(1), true, Verdict::Delivered, Confidence::High);
            params.expiry = h.now();
            h.submit(JUDGE, &params)
        }
        "revoked_adjudicator_cannot_submit" => {
            let mut h = base();
            let id = h.delivered_block(Amount::from_ccd(5));
            h.revoke_adjudicator(ADMIN, JUDGE).expect("revoke");
            h.decide(JUDGE, id, id_n(1), true, Verdict::Delivered, Confidence::High)
        }
        "revoked_adjudicator_stops_open_window" => {
            let mut h = envelope_harness();
            h.set_auto_release(ADMIN, true).expect("automatic release on");
            let id = h.delivered_block(Amount::from_ccd(5));
            h.decide(JUDGE, id, id_n(1), true, Verdict::Delivered, Confidence::High).expect("accepted");
            h.revoke_adjudicator(ADMIN, JUDGE).expect("revoke");
            let end = h.window_end(id);
            h.tick_to(end);
            h.release(AGENT, id)
        }
        "policy_version_mismatch_refused" => {
            let mut h = base();
            let id = h.delivered_block(Amount::from_ccd(5));
            let mut params = h.decision(id, id_n(1), true, Verdict::Delivered, Confidence::High);
            params.policy_version = POLICY_VERSION - 1;
            h.submit(JUDGE, &params)
        }
        "second_judgment_refused_original_kept" => {
            let mut h = base();
            let id = h.delivered_block(Amount::from_ccd(5));
            h.decide(JUDGE, id, id_n(1), true, Verdict::Delivered, Confidence::High).expect("first");
            let second = h.decide(JUDGE, id, id_n(2), true, Verdict::Delivered, Confidence::High);
            match h.state().blocks[&id].judgment.clone() {
                Some(Judgment::Accepted { decision_id, .. }) => assert_eq!(decision_id, id_n(1)),
                other => panic!("the first judgment was replaced: {other:?}"),
            }
            second
        }
        "replayed_decision_id_refused" => {
            let mut h = base();
            let first = h.delivered_block(Amount::from_ccd(5));
            let second = h.delivered_block(Amount::from_ccd(5));
            h.decide(JUDGE, first, id_n(1), true, Verdict::Delivered, Confidence::High).expect("first");
            h.decide(JUDGE, second, id_n(1), true, Verdict::Delivered, Confidence::High)
        }
        "refused_decision_id_stays_used" => {
            let mut h = base();
            let id = h.delivered_block(Amount::from_ccd(5));
            let mut params = h.decision(id, id_n(1), true, Verdict::Delivered, Confidence::High);
            params.policy_version = POLICY_VERSION - 1;
            assert_eq!(observe(&h.submit(JUDGE, &params)), "Denied:PolicyVersion");
            h.decide(JUDGE, id, id_n(1), true, Verdict::Delivered, Confidence::High)
        }
        "stale_brief_binding_refused" => {
            let mut h = base();
            let id = h.delivered_block(Amount::from_ccd(5));
            let mut params = h.decision(id, id_n(1), true, Verdict::Delivered, Confidence::High);
            params.brief_hash = [0x99; 32];
            h.submit(JUDGE, &params)
        }
        "decision_on_undelivered_block_refused" => {
            let mut h = base();
            let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(5)));
            h.accept(PAYEE, id).expect("accept");
            h.decide(JUDGE, id, id_n(1), true, Verdict::Delivered, Confidence::High)
        }
        "release_above_per_block_cap_refused" => {
            let mut h = base();
            h.set_envelope(ADMIN, Amount::from_ccd(10), Amount::from_ccd(50)).expect("envelope");
            let id = h.approved_block(Amount::from_ccd(11));
            h.release(AGENT, id)
        }
        "release_over_daily_cap_refused" => {
            let mut h = envelope_harness();
            let first = h.approved_block(Amount::from_ccd(10));
            let second = h.approved_block(Amount::from_ccd(10));
            h.release(AGENT, first).expect("the first release fits the cap");
            h.release(AGENT, second)
        }
        "envelope_unset_refused" => {
            let mut h = base();
            let id = h.approved_block(Amount::from_ccd(5));
            h.release(AGENT, id)
        }
        "release_while_paused_refused" => {
            let mut h = envelope_harness();
            let id = h.approved_block(Amount::from_ccd(5));
            h.pause(ADMIN, true).expect("pause");
            h.release(AGENT, id)
        }
        "held_block_refused" => {
            let mut h = envelope_harness();
            h.set_auto_release(ADMIN, true).expect("automatic release on");
            let id = h.delivered_block(Amount::from_ccd(5));
            h.decide(JUDGE, id, id_n(1), true, Verdict::Delivered, Confidence::High).expect("accepted");
            h.set_hold(ADMIN, id, true).expect("hold");
            let end = h.window_end(id);
            h.tick_to(end);
            h.release(AGENT, id)
        }
        "window_open_refused" => {
            let (mut h, id) = auto_ready();
            h.release(AGENT, id)
        }
        "auto_release_off_refused" => {
            let mut h = envelope_harness();
            let id = h.delivered_block(Amount::from_ccd(5));
            h.decide(JUDGE, id, id_n(1), true, Verdict::Delivered, Confidence::High).expect("accepted");
            let end = h.window_end(id);
            h.tick_to(end);
            h.release(AGENT, id)
        }
        "due_passed_accept_refused" => {
            let mut h = base();
            let due = after(h.now(), 1_000);
            let id = created_id(&h.create_with(ADMIN, PAYEE, Amount::from_ccd(5), due));
            h.tick_to(due);
            h.accept(PAYEE, id)
        }
        "set_window_min" => Harness::new().set_window(ADMIN, 60_000),
        "set_window_below_min" => Harness::new().set_window(ADMIN, 59_999),
        "set_window_max" => Harness::new().set_window(ADMIN, 604_800_000),
        "set_window_above_max" => Harness::new().set_window(ADMIN, 604_800_001),
        "window_edge_one_ms_early" => {
            let (mut h, id) = auto_ready();
            let end = h.window_end(id);
            h.tick_to(Timestamp::from_timestamp_millis(end.timestamp_millis() - 1));
            h.release(AGENT, id)
        }
        "window_edge_at_end" => {
            let (mut h, id) = auto_ready();
            let end = h.window_end(id);
            h.tick_to(end);
            h.release(AGENT, id)
        }
        "daily_cap_one_ms_before_rollover" => {
            let (mut h, _, second, spent_at) = spent_once();
            h.tick_to(after(spent_at, DAY_MS - 1));
            h.release(AGENT, second)
        }
        "daily_cap_at_rollover" => {
            let (mut h, _, second, spent_at) = spent_once();
            h.tick_to(after(spent_at, DAY_MS));
            h.release(AGENT, second)
        }
        "expiry_now" => {
            let mut h = base();
            let id = h.delivered_block(Amount::from_ccd(5));
            let mut params = h.decision(id, id_n(1), true, Verdict::Delivered, Confidence::High);
            params.expiry = h.now();
            h.submit(JUDGE, &params)
        }
        "expiry_one_hour" => {
            let mut h = base();
            let id = h.delivered_block(Amount::from_ccd(5));
            let mut params = h.decision(id, id_n(1), true, Verdict::Delivered, Confidence::High);
            params.expiry = after(h.now(), 3_600_000);
            h.submit(JUDGE, &params)
        }
        "expiry_one_hour_plus_one_ms" => {
            let mut h = base();
            let id = h.delivered_block(Amount::from_ccd(5));
            let mut params = h.decision(id, id_n(1), true, Verdict::Delivered, Confidence::High);
            params.expiry = after(h.now(), 3_600_001);
            h.submit(JUDGE, &params)
        }
        other => panic!("no scenario named {other}"),
    }
}

/// A harness with a 10 CCD per-block and 15 CCD daily envelope, and no automatic release.
fn envelope_harness() -> Harness {
    let mut h = base();
    h.set_envelope(ADMIN, Amount::from_ccd(10), Amount::from_ccd(15)).expect("envelope");
    h
}

/// Spends 10 CCD through the agent's release. Returns the harness, the spent block, the next
/// block, and the time of the spend.
fn spent_once() -> (Harness, u64, u64, Timestamp) {
    let mut h = envelope_harness();
    let first = h.approved_block(Amount::from_ccd(10));
    let second = h.approved_block(Amount::from_ccd(10));
    h.release(AGENT, first).expect("the first release fits the cap");
    let spent_at = h.now();
    (h, first, second, spent_at)
}

fn policy() -> Value {
    serde_json::from_str(POLICY).expect("the policy vectors parse")
}

fn rows<'a>(doc: &'a Value, key: &str) -> &'a [Value] {
    doc[key].as_array().unwrap_or_else(|| panic!("{key} is an array"))
}

fn text<'a>(row: &'a Value, key: &str) -> &'a str {
    row[key].as_str().unwrap_or_else(|| panic!("{key} is a string in {row}"))
}

fn verdict(name: &str) -> Verdict {
    match name {
        "Delivered" => Verdict::Delivered,
        "NotDelivered" => Verdict::NotDelivered,
        "Unclear" => Verdict::Unclear,
        other => panic!("unknown verdict {other}"),
    }
}

fn confidence(name: &str) -> Confidence {
    match name {
        "High" => Confidence::High,
        "Low" => Confidence::Low,
        other => panic!("unknown confidence {other}"),
    }
}

/// A harness with a deposit, one active adjudicator, and a 60-second window.
fn base() -> Harness {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.register_adjudicator(ADMIN, JUDGE).expect("register");
    h.set_window(ADMIN, 60_000).expect("window");
    h
}

/// Names what a call did: its refusal, release path, recorded outcome, window change, or revert.
fn observe(result: &Outcome) -> String {
    match result {
        Err(error) => format!("Reverted:{error:?}"),
        Ok(success) => {
            for event in events(success) {
                match event {
                    Event::Denied { reason, .. } => return format!("Denied:{reason:?}"),
                    Event::Released { path, .. } => return format!("Released:{path:?}"),
                    Event::DecisionRecorded { outcome, .. } => return format!("Recorded:{outcome:?}"),
                    Event::WindowSet { window_ms } => return format!("WindowSet:{window_ms}"),
                    _ => {}
                }
            }
            "Ok".to_string()
        }
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn fixture_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// The four fixture files, as they must read on disk.
fn fixture_files() -> Vec<(&'static str, String)> {
    let state = scripted_state();
    let events: Vec<Value> = event_examples()
        .into_iter()
        .map(|(variant, event)| json!({ "variant": variant, "hex": hex(&to_bytes(&event)) }))
        .collect();
    let params: Vec<Value> = param_examples()
        .into_iter()
        .map(|(kind, bytes)| json!({ "type": kind, "hex": hex(&bytes) }))
        .collect();
    vec![
        ("state-v2.hex", format!("{}\n", hex(&to_bytes(&state)))),
        ("state-v2.json", format!("{}\n", serde_json::to_string_pretty(&state_json(&state)).expect("json"))),
        ("events-v2.json", format!("{}\n", serde_json::to_string_pretty(&events).expect("json"))),
        ("params-v2.json", format!("{}\n", serde_json::to_string_pretty(&params).expect("json"))),
    ]
}

/// A run that reaches every block status, both judgments, an open window, a hold, ledger entries,
/// an envelope, active and revoked adjudicators, used decision ids, and a window change.
fn scripted_state() -> State {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h.register_adjudicator(ADMIN, JUDGE).expect("register the judge");
    h.register_adjudicator(ADMIN, OTHER).expect("register a second adjudicator");
    h.revoke_adjudicator(ADMIN, OTHER).expect("revoke the second adjudicator");
    h.set_window(ADMIN, 120_000).expect("set the window");
    h.set_auto_release(ADMIN, true).expect("automatic release on");
    h.set_envelope(ADMIN, Amount::from_ccd(10), Amount::from_ccd(15)).expect("envelope");

    created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(2)));
    let accepted = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(2)));
    h.accept(PAYEE, accepted).expect("accept");
    let open = h.delivered_block(Amount::from_ccd(5));
    h.decide(JUDGE, open, id_n(3), true, Verdict::Delivered, Confidence::High).expect("accepted judgment");
    let held = h.delivered_block(Amount::from_ccd(4));
    h.decide(JUDGE, held, id_n(4), false, Verdict::NotDelivered, Confidence::High).expect("rejected judgment");
    h.set_hold(ADMIN, held, true).expect("hold");
    let unclear = h.delivered_block(Amount::from_ccd(1));
    h.decide(JUDGE, unclear, id_n(5), true, Verdict::Unclear, Confidence::Low).expect("undetermined");
    let mut refused = h.decision(unclear, id_n(6), true, Verdict::Delivered, Confidence::High);
    refused.policy_version = POLICY_VERSION - 1;
    h.submit(JUDGE, &refused).expect("the refusal completes");
    let owner_paid = h.approved_block(Amount::from_ccd(2));
    h.release(ADMIN, owner_paid).expect("owner release");
    let agent_paid = h.approved_block(Amount::from_ccd(3));
    h.release(AGENT, agent_paid).expect("agent release");
    h.approved_block(Amount::from_ccd(1));
    let cancelled = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(1)));
    h.cancel(ADMIN, cancelled).expect("cancel");
    h.call(ADMIN, Amount::zero(), "set_verifier_key", to_bytes(&SetVerifierKeyParams { key: Some(id_n(9)) }))
        .expect("the verifier key is set last, so the accepts above need no attestation");
    h.state()
}

fn state_json(state: &State) -> Value {
    json!({
        "admin": hex(&state.admin.0),
        "agent": hex(&state.agent.0),
        "policy_version": state.policy_version,
        "paused": state.paused,
        "auto_release": state.auto_release,
        "window_ms": state.window_ms,
        "envelope": state.envelope.map(|e| json!({ "per_block": e.per_block.micro_ccd, "daily": e.daily.micro_ccd })),
        "verifier_key": state.verifier_key.map(|key| hex(&key)),
        "adjudicators": state
            .adjudicators
            .iter()
            .map(|(account, active)| json!({ "account": hex(&account.0), "active": active }))
            .collect::<Vec<_>>(),
        "next_id": state.next_id,
        "reserved": state.reserved.micro_ccd,
        "ledger": state
            .ledger
            .iter()
            .map(|(at, amount)| json!({ "at_ms": at.timestamp_millis(), "amount": amount.micro_ccd }))
            .collect::<Vec<_>>(),
        "replay_ids": state.replay_ids.iter().map(|id| hex(id)).collect::<Vec<_>>(),
        "blocks": state
            .blocks
            .iter()
            .map(|(id, block)| {
                json!({
                    "id": id,
                    "payee": hex(&block.payee.0),
                    "amount": block.amount.micro_ccd,
                    "due_ms": block.due.timestamp_millis(),
                    "status": format!("{:?}", block.status),
                    "delivery_hash": block.delivery_hash.map(|hash| hex(&hash)),
                    "brief_hash": hex(&block.brief_hash),
                    "held": block.held,
                    "judgment": block.judgment.as_ref().map(judgment_json),
                })
            })
            .collect::<Vec<_>>(),
    })
}

fn judgment_json(judgment: &Judgment) -> Value {
    match judgment {
        Judgment::Accepted { decision_id, adjudicator, window_end } => json!({
            "kind": "Accepted",
            "decision_id": hex(decision_id),
            "adjudicator": hex(&adjudicator.0),
            "window_end_ms": window_end.timestamp_millis(),
        }),
        Judgment::Rejected { decision_id, adjudicator } => json!({
            "kind": "Rejected",
            "decision_id": hex(decision_id),
            "adjudicator": hex(&adjudicator.0),
        }),
    }
}

/// One example of every event variant, in the order of the `Event` enum.
fn event_examples() -> Vec<(&'static str, Event)> {
    let due = Timestamp::from_timestamp_millis(START_MS + DAY_MS);
    vec![
        ("Deposited", Event::Deposited { amount: Amount::from_ccd(10) }),
        ("BlockCreated", Event::BlockCreated { id: 1, payee: PAYEE, amount: Amount::from_ccd(2), due }),
        ("BlockAccepted", Event::BlockAccepted { id: 1 }),
        ("DeliverySubmitted", Event::DeliverySubmitted { id: 1, hash: DELIVERY_A }),
        ("ReleaseApproved", Event::ReleaseApproved { id: 1 }),
        (
            "Released",
            Event::Released {
                id: 1,
                payee: PAYEE,
                amount: Amount::from_ccd(2),
                delivery_hash: DELIVERY_A,
                path: ReleasePath::Judgment,
                decision_id: Some(id_n(3)),
            },
        ),
        ("BlockCancelled", Event::BlockCancelled { id: 2 }),
        ("PausedChanged", Event::PausedChanged { paused: true }),
        ("Withdrawn", Event::Withdrawn { amount: Amount::from_ccd(1) }),
        ("Denied", Event::Denied { block: Some(1), reason: DenyReason::Held }),
        ("Denied", Event::Denied { block: None, reason: DenyReason::Paused }),
        (
            "DecisionRecorded",
            Event::DecisionRecorded {
                block: 1,
                decision_id: id_n(3),
                outcome: DecisionOutcome::Accepted,
                evidence_hash: EVIDENCE,
            },
        ),
        (
            "WindowOpened",
            Event::WindowOpened { block: 1, window_end: Timestamp::from_timestamp_millis(START_MS + 172_800_000) },
        ),
        ("Held", Event::Held { block: 1, held: true }),
        ("AdjudicatorRegistered", Event::AdjudicatorRegistered { adjudicator: JUDGE }),
        ("AdjudicatorRevoked", Event::AdjudicatorRevoked { adjudicator: JUDGE }),
        ("EnvelopeSet", Event::EnvelopeSet { per_block: Amount::from_ccd(10), daily: Amount::from_ccd(15) }),
        ("AutoReleaseSet", Event::AutoReleaseSet { on: true }),
        ("VerifierKeySet", Event::VerifierKeySet { key: Some(id_n(9)) }),
        ("VerifierKeySet", Event::VerifierKeySet { key: None }),
        ("WindowSet", Event::WindowSet { window_ms: 120_000 }),
    ]
}

/// A badge attestation with fixed bytes. The signature is not a real one: it only pins the layout.
fn sample_attestation() -> Attestation {
    Attestation {
        badge_id: "JyP9VsLzkvyGx1Ti9UY4V".to_string(),
        expiry: Timestamp::from_timestamp_millis(START_MS + 600_000),
        signature: SignatureEd25519([0x5a; 64]),
    }
}

/// One example of every parameter type so far, serialized as the app will send them.
fn param_examples() -> Vec<(&'static str, Vec<u8>)> {
    vec![
        ("InitParams", to_bytes(&InitParams { admin: ADMIN, agent: AGENT, policy_version: POLICY_VERSION })),
        (
            "CreateBlockParams",
            to_bytes(&CreateBlockParams {
                payee: PAYEE,
                amount: Amount::from_ccd(2),
                due: Timestamp::from_timestamp_millis(START_MS + DAY_MS),
                brief_hash: BRIEF_A,
            }),
        ),
        ("AcceptParams", to_bytes(&AcceptParams { id: 1, attestation: None })),
        ("SubmitDeliveryParams", to_bytes(&SubmitDeliveryParams { id: 1, hash: DELIVERY_A })),
        (
            "EnvelopeParams",
            to_bytes(&EnvelopeParams { per_block: Amount::from_ccd(10), daily: Amount::from_ccd(15) }),
        ),
        (
            "SubmitDecisionParams",
            to_bytes(&SubmitDecisionParams {
                block: 1,
                decision_id: id_n(3),
                delivery_hash: DELIVERY_A,
                brief_hash: BRIEF_A,
                policy_version: POLICY_VERSION,
                satisfied: true,
                verdict: Verdict::Delivered,
                confidence: Confidence::High,
                evidence_hash: EVIDENCE,
                expiry: Timestamp::from_timestamp_millis(START_MS + 1_800_000),
            }),
        ),
        ("SetHoldParams", to_bytes(&SetHoldParams { id: 1, held: true })),
        ("SetVerifierKeyParams", to_bytes(&SetVerifierKeyParams { key: Some(id_n(9)) })),
        ("Attestation", to_bytes(&sample_attestation())),
        (
            "AcceptParams with attestation",
            to_bytes(&AcceptParams { id: 1, attestation: Some(sample_attestation()) }),
        ),
        ("AccountAddress", to_bytes(&PAYEE)),
        ("u64", to_bytes(&7u64)),
        ("bool", to_bytes(&true)),
        ("Amount", to_bytes(&Amount::from_ccd(1))),
    ]
}
