//! Replays the v3 policy vectors on fresh chains, and checks the fixtures that the app decodes.
//! `PAYOUT_WRITE_FIXTURES=1 cargo test --test vectors regenerate_fixtures` rewrites the fixtures.
mod common;

use common::*;
use concordium_smart_contract_testing::*;
use payout_blocks::{
    cap_refusal, AcceptParams, Appeal, Attestation, Block, Confidence, CreateBlockParams, DenyReason, Error, Event,
    InitParams, Outcome, RefundReason, ReleasePath, Role, Ruling, SplitReason, State, SubmitDecisionParams,
    SubmitDeliveryParams, Verdict,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Debug;

const POLICY: &str = include_str!("vectors/v3-policy.json");
const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures");
/// A pause lasts this long, as in the contract.
const PAUSE_MS: u64 = 259_200_000;

const ALL_DENY_REASONS: [DenyReason; 20] = [
    DenyReason::PerBlockMax,
    DenyReason::DailyCap,
    DenyReason::Paused,
    DenyReason::WindowOpen,
    DenyReason::WindowClosed,
    DenyReason::AppealOpen,
    DenyReason::NotFinal,
    DenyReason::NotDelivered,
    DenyReason::Replay,
    DenyReason::Expired,
    DenyReason::StaleBinding,
    DenyReason::PolicyVersion,
    DenyReason::AlreadyDecided,
    DenyReason::AlreadyApproved,
    DenyReason::AlreadyAppealed,
    DenyReason::SameJudge,
    DenyReason::JudgeIsPayee,
    DenyReason::PastDeadline,
    DenyReason::NoSecondJudge,
    DenyReason::DuePassed,
];
const ALL_OUTCOMES: [Outcome; 3] = [Outcome::Accepted, Outcome::Rejected, Outcome::Undetermined];
const ALL_VERDICTS: [Verdict; 3] = [Verdict::Delivered, Verdict::NotDelivered, Verdict::Unclear];
const ALL_CONFIDENCES: [Confidence; 2] = [Confidence::High, Confidence::Low];

/// The value of an enum whose Debug name is `name`.
fn named<T: Copy + Debug>(all: &[T], name: &str) -> T {
    *all.iter().find(|value| format!("{value:?}") == name).unwrap_or_else(|| panic!("no variant named {name}"))
}

fn error_named(name: &str) -> Error {
    match name {
        "ParseParams" => Error::ParseParams,
        "NotAdmin" => Error::NotAdmin,
        "NotPayee" => Error::NotPayee,
        "NotAdjudicator" => Error::NotAdjudicator,
        "NotParty" => Error::NotParty,
        "UnknownBlock" => Error::UnknownBlock,
        "WrongStatus" => Error::WrongStatus,
        "InsufficientFreeBalance" => Error::InsufficientFreeBalance,
        "AttestationInvalid" => Error::AttestationInvalid,
        "TransferFailed" => Error::TransferFailed,
        "LogFull" => Error::LogFull,
        "Accounting" => Error::Accounting,
        "RoleConflict" => Error::RoleConflict,
        "BadTerms" => Error::BadTerms,
        "EmptyDelivery" => Error::EmptyDelivery,
        other => panic!("no error named {other}"),
    }
}

fn account(name: &str) -> AccountAddress {
    match name {
        "admin" => ADMIN,
        "payee" => PAYEE,
        "other" => OTHER,
        "judgeA" => JUDGE,
        "judgeB" => JUDGE_B,
        other => panic!("no account named {other}"),
    }
}

fn delivery_hash(name: &str) -> [u8; 32] {
    match name {
        "A" => DELIVERY_A,
        "B" => DELIVERY_B,
        other => panic!("no delivery named {other}"),
    }
}

fn brief_hash(name: &str) -> [u8; 32] {
    match name {
        "ok" => BRIEF_A,
        "stale" => [0x99; 32],
        other => panic!("no brief named {other}"),
    }
}

/// The text of a step field, or `default` when the step leaves it out.
fn text<'a>(step: &'a Value, key: &str, default: &'a str) -> &'a str {
    step[key].as_str().unwrap_or(default)
}

/// The text of a step field that the step must give.
fn required<'a>(step: &'a Value, key: &str) -> &'a str {
    step[key].as_str().unwrap_or_else(|| panic!("the step needs a {key}"))
}

fn ccd(step: &Value) -> Amount {
    Amount::from_ccd(step["ccd"].as_u64().expect("the step names its amount in CCD"))
}

/// Checks a call against an expectation: `ok`, `denied:<DenyReason>`, `reverted:<Error>`, or `outcome:<Outcome>`.
fn expect_result(result: &CallResult, expect: &str) {
    if expect == "ok" {
        let success = match result {
            Ok(success) => success,
            Err(error) => panic!("expected the call to succeed, but it reverted with {error:?}"),
        };
        assert!(
            !events(success).iter().any(|event| matches!(event, Event::Denied { .. })),
            "expected the call to succeed, but it was refused"
        );
    } else if let Some(reason) = expect.strip_prefix("denied:") {
        assert_denied(result, named(&ALL_DENY_REASONS, reason));
    } else if let Some(error) = expect.strip_prefix("reverted:") {
        assert_reverted(result, error_named(error));
    } else if let Some(decided) = expect.strip_prefix("outcome:") {
        assert_recorded(result, named(&ALL_OUTCOMES, decided));
    } else {
        panic!("no expectation named {expect}");
    }
}

/// The id of the block that a create call logged, or None when the call was refused.
fn created_block(result: &CallResult) -> Option<u64> {
    let success = result.as_ref().ok()?;
    events(success).iter().find_map(|event| match event {
        Event::BlockCreated { id, .. } => Some(*id),
        _ => None,
    })
}

/// A decision built from a step. Its defaults are a satisfied, delivered, high-confidence judgment on delivery A.
fn decision_from(step: &Value, id: u64, now: Timestamp) -> SubmitDecisionParams {
    SubmitDecisionParams {
        block: id,
        decision_id: [step["decision"].as_u64().expect("the step names a decision number") as u8; 32],
        delivery_hash: delivery_hash(text(step, "delivery", "A")),
        brief_hash: brief_hash(text(step, "brief", "ok")),
        policy_version: step["policy"].as_u64().unwrap_or(POLICY_VERSION as u64) as u32,
        satisfied: step["satisfied"].as_bool().unwrap_or(true),
        verdict: named(&ALL_VERDICTS, text(step, "verdict", "Delivered")),
        confidence: named(&ALL_CONFIDENCES, text(step, "confidence", "High")),
        evidence_hash: EVIDENCE,
        expiry: after(now, step["expiry_in_ms"].as_u64().unwrap_or(1_800_000)),
    }
}

/// One scenario on a fresh chain, with the blocks it has created so far, by name.
struct Run {
    h: Harness,
    blocks: BTreeMap<String, u64>,
}

impl Run {
    fn new(judges: &[&str]) -> Self {
        let mut h = Harness::new();
        h.deposit(OTHER, Amount::from_ccd(100)).expect("the deposit succeeds");
        for judge in judges {
            h.register_adjudicator(ADMIN, account(judge)).expect("the judge registers");
        }
        Self { h, blocks: BTreeMap::new() }
    }

    fn block(&self, step: &Value) -> u64 {
        let name = required(step, "block");
        *self.blocks.get(name).unwrap_or_else(|| panic!("no block named {name}"))
    }

    fn step(&mut self, step: &Value) {
        let expect = text(step, "expect", "ok");
        match required(step, "do") {
            "deposit" => {
                let result = self.h.deposit(account(text(step, "from", "other")), ccd(step));
                expect_result(&result, expect);
            }
            "withdraw" => {
                let result = self.h.withdraw(account(text(step, "from", "admin")), ccd(step));
                expect_result(&result, expect);
            }
            "pause" => {
                let on = step["on"].as_bool().expect("pause names on");
                let result = self.h.pause(ADMIN, on);
                expect_result(&result, expect);
            }
            "register" => {
                let result = self.h.register_adjudicator(ADMIN, account(required(step, "judge")));
                expect_result(&result, expect);
            }
            "revoke" => {
                let result = self.h.revoke_adjudicator(ADMIN, account(required(step, "judge")));
                expect_result(&result, expect);
            }
            "create" => {
                let now = self.h.now();
                let payee = account(text(step, "payee", "payee"));
                let due_at = after(now, step["due_in_ms"].as_u64().unwrap_or(DAY_MS));
                let window = step["window_ms"].as_u64().unwrap_or(WINDOW_MS);
                let decision_time = step["decision_ms"].as_u64().unwrap_or(DECISION_MS);
                let result = self.h.create_terms(ADMIN, payee, ccd(step), due_at, window, decision_time);
                if let (Some(name), Some(id)) = (step["as"].as_str(), created_block(&result)) {
                    self.blocks.insert(name.to_string(), id);
                }
                expect_result(&result, expect);
            }
            "cancel" => {
                let id = self.block(step);
                let result = self.h.cancel(account(text(step, "from", "admin")), id);
                expect_result(&result, expect);
            }
            "accept" => {
                let id = self.block(step);
                let from = account(text(step, "from", "payee"));
                let result = match text(step, "attest", "valid") {
                    "valid" => self.h.accept(from, id),
                    "none" => self.h.accept_with(from, id, None),
                    other => panic!("no attestation named {other}"),
                };
                expect_result(&result, expect);
            }
            "deliver" => {
                let id = self.block(step);
                let from = account(text(step, "from", "payee"));
                let result = self.h.deliver(from, id, delivery_hash(text(step, "delivery", "A")));
                expect_result(&result, expect);
            }
            "decide" => {
                let id = self.block(step);
                let judge = account(text(step, "judge", "judgeA"));
                let now = self.h.now();
                let result = self.h.decide_with(judge, decision_from(step, id, now));
                expect_result(&result, expect);
            }
            "approve" => {
                let id = self.block(step);
                let result = self.h.approve(ADMIN, id);
                expect_result(&result, expect);
            }
            "appeal" => {
                let id = self.block(step);
                let result = self.h.appeal(account(text(step, "from", "admin")), id);
                expect_result(&result, expect);
            }
            "release" => {
                let id = self.block(step);
                let result = self.h.release(account(text(step, "from", "other")), id);
                expect_result(&result, expect);
            }
            "settle" => {
                let id = self.block(step);
                let result = self.h.settle(account(text(step, "from", "other")), id);
                expect_result(&result, expect);
            }
            "advance" => {
                let target = after(self.h.now(), step["ms"].as_u64().expect("advance names ms"));
                self.h.tick_to(target);
            }
            "advance_to" => {
                let id = self.block(step);
                let state = self.h.state();
                let block = &state.blocks[&id];
                let base = match required(step, "at") {
                    "due" => block.due,
                    "window_end" => block.ruling.as_ref().expect("the block has a ruling").window_end,
                    "decision_deadline" => block.decision_deadline.expect("the block was delivered"),
                    "appeal_deadline" => block.appeal.as_ref().expect("the block has an appeal").deadline,
                    other => panic!("no time named {other}"),
                };
                let target = (base.timestamp_millis() as i64 + step["offset_ms"].as_i64().unwrap_or(0)) as u64;
                self.h.tick_to(Timestamp::from_timestamp_millis(target));
            }
            "check_cap" => {
                let state = self.h.state();
                let got = match cap_refusal(&state, ccd(step)) {
                    Some(reason) => format!("denied:{reason:?}"),
                    None => "ok".to_string(),
                };
                assert_eq!(got, expect, "the cap check");
            }
            "status" => {
                let id = self.block(step);
                let got = format!("{:?}", self.h.status(id));
                assert_eq!(got, required(step, "is"), "the block status");
            }
            "ruling" => {
                let id = self.block(step);
                let state = self.h.state();
                let got = match &state.blocks[&id].ruling {
                    Some(ruling) => format!("{:?}", ruling.outcome),
                    None => "none".to_string(),
                };
                assert_eq!(got, required(step, "is"), "the ruling");
            }
            other => panic!("no action named {other}"),
        }
    }
}

/// Runs one scenario on a fresh chain. The judges it lists are registered first, and judgeA is the default.
fn run_scenario(scenario: &Value) {
    let judges: Vec<&str> = match scenario["judges"].as_array() {
        Some(list) => list.iter().map(|judge| judge.as_str().expect("judge names are strings")).collect(),
        None => vec!["judgeA"],
    };
    let mut run = Run::new(&judges);
    for step in scenario["steps"].as_array().expect("steps is an array") {
        run.step(step);
    }
}

/// The scenario for one row of the first-ruling mapping: a block, a delivery, and one decision.
fn mapping_scenario(row: &Value) -> Value {
    let outcome = required(row, "outcome");
    let ruling = if outcome == "Undetermined" { "none" } else { outcome };
    json!({"steps": [
        {"do": "create", "as": "a", "ccd": 1},
        {"do": "accept", "block": "a"},
        {"do": "deliver", "block": "a"},
        {"do": "decide", "block": "a", "decision": 1, "satisfied": row["satisfied"], "verdict": row["verdict"], "confidence": row["confidence"], "expect": format!("outcome:{outcome}")},
        {"do": "ruling", "block": "a", "is": ruling}
    ]})
}

fn policy() -> Value {
    serde_json::from_str(POLICY).expect("the policy vectors parse")
}

#[test]
fn first_ruling_mapping_holds() {
    let policy = policy();
    let rows = policy["first_ruling_mapping"].as_array().expect("the mapping is an array");
    assert_eq!(rows.len(), 12, "two satisfied values, three verdicts, and two confidences");
    for row in rows {
        run_scenario(&mapping_scenario(row));
    }
}

#[test]
fn policy_scenarios_hold() {
    let policy = policy();
    for scenario in policy["scenarios"].as_array().expect("the scenarios are an array") {
        let name = required(scenario, "name");
        let result = std::panic::catch_unwind(|| run_scenario(scenario));
        assert!(result.is_ok(), "scenario {name} failed; the panic above says where");
    }
}

/// Every `denied:` expectation in the policy vectors, by reason name.
fn denied_expectations(value: &Value, found: &mut BTreeSet<String>) {
    match value {
        Value::String(text) => {
            if let Some(reason) = text.strip_prefix("denied:") {
                found.insert(reason.to_string());
            }
        }
        Value::Array(items) => items.iter().for_each(|item| denied_expectations(item, found)),
        Value::Object(fields) => fields.values().for_each(|item| denied_expectations(item, found)),
        _ => {}
    }
}

#[test]
fn every_deny_reason_has_a_scenario() {
    let mut found = BTreeSet::new();
    denied_expectations(&policy(), &mut found);
    let missing: Vec<String> = ALL_DENY_REASONS
        .iter()
        .map(|reason| format!("{reason:?}"))
        .filter(|name| !found.contains(name))
        .collect();
    assert!(missing.is_empty(), "no scenario reaches: {missing:?}");
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn pretty(value: &Value) -> String {
    format!("{}\n", serde_json::to_string_pretty(value).expect("the fixture serializes"))
}

fn ruling_json(ruling: &Ruling) -> Value {
    json!({
        "decision_id": hex(&ruling.decision_id),
        "adjudicator": ruling.adjudicator.to_string(),
        "outcome": format!("{:?}", ruling.outcome),
        "window_end": ruling.window_end.timestamp_millis(),
    })
}

fn appeal_json(appeal: &Appeal) -> Value {
    json!({
        "by_payee": appeal.by_payee,
        "deadline": appeal.deadline.timestamp_millis(),
        "decision_id": appeal.decision_id.map(|id| hex(&id)),
        "outcome": appeal.outcome.map(|outcome| format!("{outcome:?}")),
        "adjudicator": appeal.adjudicator.map(|account| account.to_string()),
    })
}

fn block_json(id: u64, block: &Block) -> Value {
    json!({
        "id": id,
        "payee": block.payee.to_string(),
        "amount": block.amount.micro_ccd,
        "due": block.due.timestamp_millis(),
        "status": format!("{:?}", block.status),
        "brief_hash": hex(&block.brief_hash),
        "delivery_hash": block.delivery_hash.map(|hash| hex(&hash)),
        "delivered_at": block.delivered_at.map(|at| at.timestamp_millis()),
        "decision_deadline": block.decision_deadline.map(|at| at.timestamp_millis()),
        "window_ms": block.window_ms,
        "decision_ms": block.decision_ms,
        "ruling": block.ruling.as_ref().map(ruling_json),
        "appeal": block.appeal.as_ref().map(appeal_json),
    })
}

fn state_json(state: &State) -> Value {
    json!({
        "admin": state.admin.to_string(),
        "policy_version": state.policy_version,
        "paused_until": state.paused_until.map(|at| at.timestamp_millis()),
        "per_block_max": state.per_block_max.micro_ccd,
        "daily_cap": state.daily_cap.micro_ccd,
        "verifier_key": hex(&state.verifier_key),
        "adjudicators": state
            .adjudicators
            .iter()
            .map(|(account, active)| json!({"account": account.to_string(), "active": active}))
            .collect::<Vec<_>>(),
        "next_id": state.next_id,
        "reserved": state.reserved.micro_ccd,
        "ledger": state
            .ledger
            .iter()
            .map(|(at, amount)| json!({"at": at.timestamp_millis(), "amount": amount.micro_ccd}))
            .collect::<Vec<_>>(),
        "replay_ids": state.replay_ids.iter().map(|id| hex(id)).collect::<Vec<_>>(),
        "blocks": state.blocks.iter().map(|(id, block)| block_json(*id, block)).collect::<Vec<_>>(),
    })
}

/// The contract state after a run that reaches every status, both ruling outcomes, an appeal, a ledger entry,
/// a pause, an active judge, a revoked judge, and used decision ids.
fn fixture_state() -> State {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("the deposit succeeds");
    h.register_adjudicator(ADMIN, JUDGE).expect("judgeA registers");
    h.register_adjudicator(ADMIN, JUDGE_B).expect("judgeB registers");
    let mut ids = Vec::new();
    for ccd in [5, 2, 3, 4, 1, 2, 6, 3, 1] {
        ids.push(created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(ccd))));
    }
    // Block 0 is released by judgment, 1 is refunded after a rejection, 2 is split at its deadline,
    // 3 is released on approval, 4 is cancelled, 5 is only accepted, 6 is appealed, 7 is approved, and 8 stays created.
    for &id in &[ids[0], ids[1], ids[2], ids[3], ids[6], ids[7]] {
        h.accept(PAYEE, id).expect("the payee accepts");
        h.deliver(PAYEE, id, DELIVERY_A).expect("the payee delivers");
    }
    h.accept(PAYEE, ids[5]).expect("the payee accepts");
    h.cancel(ADMIN, ids[4]).expect("the owner cancels");
    h.approve(ADMIN, ids[3]).expect("the owner approves");
    h.release(OTHER, ids[3]).expect("the approved block pays");
    h.approve(ADMIN, ids[7]).expect("the owner approves");
    rule(&mut h, JUDGE, ids[0], 1, true, Verdict::Delivered, Outcome::Accepted);
    rule(&mut h, JUDGE, ids[1], 2, false, Verdict::NotDelivered, Outcome::Rejected);
    rule(&mut h, JUDGE, ids[6], 3, true, Verdict::Delivered, Outcome::Accepted);
    h.appeal(ADMIN, ids[6]).expect("the owner appeals block 6");
    let window_end = after(h.now(), WINDOW_MS);
    h.tick_to(window_end);
    h.release(OTHER, ids[0]).expect("the accepted block pays");
    h.settle(OTHER, ids[1]).expect("the rejection refunds");
    h.tick_to(after(window_end, DECISION_MS - WINDOW_MS));
    h.settle(OTHER, ids[2]).expect("the unruled block splits at its deadline");
    h.revoke_adjudicator(ADMIN, JUDGE_B).expect("judgeB is revoked");
    h.pause(ADMIN, true).expect("the owner pauses");
    h.assert_invariants();
    h.state()
}

/// A high-confidence decision on delivery A, with the default expiry, that records `expected`.
fn rule(h: &mut Harness, judge: AccountAddress, id: u64, byte: u8, satisfied: bool, verdict: Verdict, expected: Outcome) {
    let params = SubmitDecisionParams {
        block: id,
        decision_id: [byte; 32],
        delivery_hash: DELIVERY_A,
        brief_hash: BRIEF_A,
        policy_version: POLICY_VERSION,
        satisfied,
        verdict,
        confidence: Confidence::High,
        evidence_hash: EVIDENCE,
        expiry: after(h.now(), 1_800_000),
    };
    assert_recorded(&h.decide_with(judge, params), expected);
}

fn attestation_json(attestation: &Attestation) -> Value {
    json!({
        "badge_id": attestation.badge_id,
        "expiry": attestation.expiry.timestamp_millis(),
        "signature": hex(&attestation.signature.0),
    })
}

fn params_entry(kind: &str, fields: Value, bytes: Vec<u8>) -> Value {
    json!({"type": kind, "fields": fields, "hex": hex(&bytes)})
}

fn params_fixture() -> Value {
    let entries = vec![
        params_entry(
            "InitParams",
            json!({
                "admin": ADMIN.to_string(),
                "policy_version": POLICY_VERSION,
                "per_block_max": 10_000_000u64,
                "daily_cap": 20_000_000u64,
                "verifier_key": hex(&VERIFIER_KEY),
            }),
            to_bytes(&InitParams {
                admin: ADMIN,
                policy_version: POLICY_VERSION,
                per_block_max: Amount::from_ccd(10),
                daily_cap: Amount::from_ccd(20),
                verifier_key: VERIFIER_KEY,
            }),
        ),
        params_entry(
            "CreateBlockParams",
            json!({
                "payee": PAYEE.to_string(),
                "amount": 5_000_000u64,
                "due": due().timestamp_millis(),
                "brief_hash": hex(&BRIEF_A),
                "window_ms": WINDOW_MS,
                "decision_ms": DECISION_MS,
            }),
            to_bytes(&CreateBlockParams {
                payee: PAYEE,
                amount: Amount::from_ccd(5),
                due: due(),
                brief_hash: BRIEF_A,
                window_ms: WINDOW_MS,
                decision_ms: DECISION_MS,
            }),
        ),
        params_entry(
            "AcceptParams",
            json!({"id": 3, "attestation": null}),
            to_bytes(&AcceptParams { id: 3, attestation: None }),
        ),
        params_entry(
            "AcceptParams",
            json!({"id": 3, "attestation": attestation_json(&vector_attestation("valid_3"))}),
            to_bytes(&AcceptParams { id: 3, attestation: Some(vector_attestation("valid_3")) }),
        ),
        params_entry(
            "Attestation",
            attestation_json(&vector_attestation("valid_3")),
            to_bytes(&vector_attestation("valid_3")),
        ),
        params_entry(
            "SubmitDeliveryParams",
            json!({"id": 3, "hash": hex(&DELIVERY_A)}),
            to_bytes(&SubmitDeliveryParams { id: 3, hash: DELIVERY_A }),
        ),
        params_entry(
            "SubmitDecisionParams",
            json!({
                "block": 3,
                "decision_id": hex(&[0x44; 32]),
                "delivery_hash": hex(&DELIVERY_A),
                "brief_hash": hex(&BRIEF_A),
                "policy_version": POLICY_VERSION,
                "satisfied": true,
                "verdict": "Delivered",
                "confidence": "High",
                "evidence_hash": hex(&EVIDENCE),
                "expiry": START_MS + 1_800_000,
            }),
            to_bytes(&SubmitDecisionParams {
                block: 3,
                decision_id: [0x44; 32],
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
        params_entry("u64", json!({"value": 7}), to_bytes(&7u64)),
        params_entry("bool", json!({"value": true}), to_bytes(&true)),
        params_entry("Amount", json!({"value": 5_000_000u64}), to_bytes(&Amount::from_ccd(5))),
        params_entry("AccountAddress", json!({"value": PAYEE.to_string()}), to_bytes(&PAYEE)),
    ];
    json!({
        "format": "One entry per parameter type. hex is the Concordium serialization of the value. fields holds the same values in the JSON form used by state-v3.json: u64 as numbers, amounts in micro CCD, timestamps in ms since the Unix epoch, hashes and keys as lowercase hex, accounts as base58.",
        "entries": entries,
    })
}

fn event_examples() -> Vec<Event> {
    let due_at = due();
    let hash = [0x5a; 32];
    let split_share = Amount::from_micro_ccd(1_500_000);
    vec![
        Event::Deposited { amount: Amount::from_ccd(100) },
        Event::BlockCreated {
            id: 3,
            payee: PAYEE,
            amount: Amount::from_ccd(5),
            due: due_at,
            window_ms: WINDOW_MS,
            decision_ms: DECISION_MS,
        },
        Event::BlockAccepted { id: 3 },
        Event::DeliverySubmitted { id: 3, hash, decision_deadline: after(due_at, DECISION_MS) },
        Event::ReleaseApproved { id: 3 },
        Event::Released {
            id: 3,
            payee: PAYEE,
            amount: Amount::from_ccd(5),
            delivery_hash: hash,
            path: ReleasePath::Approval,
            decision_id: None,
        },
        Event::Released {
            id: 4,
            payee: PAYEE,
            amount: Amount::from_ccd(10),
            delivery_hash: hash,
            path: ReleasePath::Judgment,
            decision_id: Some([0x44; 32]),
        },
        Event::Released {
            id: 5,
            payee: PAYEE,
            amount: Amount::from_ccd(10),
            delivery_hash: hash,
            path: ReleasePath::Appeal,
            decision_id: Some([0x45; 32]),
        },
        Event::Refunded { id: 6, amount: Amount::from_ccd(2), reason: RefundReason::Cancelled },
        Event::Refunded { id: 7, amount: Amount::from_ccd(2), reason: RefundReason::Expired },
        Event::Refunded { id: 8, amount: Amount::from_ccd(2), reason: RefundReason::Rejected },
        Event::Split { id: 9, worker_amount: split_share, owner_amount: split_share, reason: SplitReason::NoRuling },
        Event::Split {
            id: 10,
            worker_amount: split_share,
            owner_amount: split_share,
            reason: SplitReason::NoAppealRuling,
        },
        Event::PausedChanged { paused: true, until: Some(after(due_at, PAUSE_MS)) },
        Event::PausedChanged { paused: false, until: None },
        Event::Withdrawn { amount: Amount::from_ccd(1) },
        Event::Denied { block: Some(3), reason: DenyReason::Paused },
        Event::Denied { block: None, reason: DenyReason::Paused },
        Event::DecisionRecorded {
            block: 3,
            role: Role::First,
            decision_id: [0x44; 32],
            outcome: Outcome::Accepted,
            evidence_hash: EVIDENCE,
        },
        Event::DecisionRecorded {
            block: 3,
            role: Role::Appeal,
            decision_id: [0x45; 32],
            outcome: Outcome::Undetermined,
            evidence_hash: EVIDENCE,
        },
        Event::WindowOpened { block: 3, window_end: after(due_at, WINDOW_MS) },
        Event::AppealOpened { block: 3, by_payee: true, deadline: after(due_at, DECISION_MS) },
        Event::AdjudicatorRegistered { adjudicator: JUDGE },
        Event::AdjudicatorRevoked { adjudicator: JUDGE_B },
    ]
}

/// One event in the JSON form: its variant tag, its name, and its fields.
fn event_json(event: &Event) -> Value {
    match event {
        Event::Deposited { amount } => json!({"tag": 0, "name": "Deposited", "fields": {"amount": amount.micro_ccd}}),
        Event::BlockCreated { id, payee, amount, due, window_ms, decision_ms } => json!({"tag": 1, "name": "BlockCreated", "fields": {
            "id": id, "payee": payee.to_string(), "amount": amount.micro_ccd, "due": due.timestamp_millis(),
            "window_ms": window_ms, "decision_ms": decision_ms}}),
        Event::BlockAccepted { id } => json!({"tag": 2, "name": "BlockAccepted", "fields": {"id": id}}),
        Event::DeliverySubmitted { id, hash, decision_deadline } => json!({"tag": 3, "name": "DeliverySubmitted", "fields": {
            "id": id, "hash": hex(hash), "decision_deadline": decision_deadline.timestamp_millis()}}),
        Event::ReleaseApproved { id } => json!({"tag": 4, "name": "ReleaseApproved", "fields": {"id": id}}),
        Event::Released { id, payee, amount, delivery_hash, path, decision_id } => json!({"tag": 5, "name": "Released", "fields": {
            "id": id, "payee": payee.to_string(), "amount": amount.micro_ccd, "delivery_hash": hex(delivery_hash),
            "path": format!("{path:?}"), "decision_id": decision_id.map(|id| hex(&id))}}),
        Event::Refunded { id, amount, reason } => json!({"tag": 6, "name": "Refunded", "fields": {
            "id": id, "amount": amount.micro_ccd, "reason": format!("{reason:?}")}}),
        Event::Split { id, worker_amount, owner_amount, reason } => json!({"tag": 7, "name": "Split", "fields": {
            "id": id, "worker_amount": worker_amount.micro_ccd, "owner_amount": owner_amount.micro_ccd,
            "reason": format!("{reason:?}")}}),
        Event::PausedChanged { paused, until } => json!({"tag": 8, "name": "PausedChanged", "fields": {
            "paused": paused, "until": until.map(|at| at.timestamp_millis())}}),
        Event::Withdrawn { amount } => json!({"tag": 9, "name": "Withdrawn", "fields": {"amount": amount.micro_ccd}}),
        Event::Denied { block, reason } => json!({"tag": 10, "name": "Denied", "fields": {
            "block": block, "reason": format!("{reason:?}")}}),
        Event::DecisionRecorded { block, role, decision_id, outcome, evidence_hash } => json!({"tag": 11, "name": "DecisionRecorded", "fields": {
            "block": block, "role": format!("{role:?}"), "decision_id": hex(decision_id), "outcome": format!("{outcome:?}"),
            "evidence_hash": hex(evidence_hash)}}),
        Event::WindowOpened { block, window_end } => json!({"tag": 12, "name": "WindowOpened", "fields": {
            "block": block, "window_end": window_end.timestamp_millis()}}),
        Event::AppealOpened { block, by_payee, deadline } => json!({"tag": 13, "name": "AppealOpened", "fields": {
            "block": block, "by_payee": by_payee, "deadline": deadline.timestamp_millis()}}),
        Event::AdjudicatorRegistered { adjudicator } => json!({"tag": 14, "name": "AdjudicatorRegistered", "fields": {
            "adjudicator": adjudicator.to_string()}}),
        Event::AdjudicatorRevoked { adjudicator } => json!({"tag": 15, "name": "AdjudicatorRevoked", "fields": {
            "adjudicator": adjudicator.to_string()}}),
    }
}

fn events_fixture() -> Value {
    let entries: Vec<Value> = event_examples()
        .iter()
        .map(|event| json!({"hex": hex(&to_bytes(event)), "event": event_json(event)}))
        .collect();
    json!({
        "format": "One entry per Event variant. Released has one entry per path, Refunded and Split one per reason, PausedChanged both states, Denied one with a block and one without, and DecisionRecorded a first ruling and an appeal ruling. hex is the Concordium serialization of the event. event holds its variant tag, its name, and its fields in the same JSON form as state-v3.json.",
        "entries": entries,
    })
}

/// Every fixture file, as the text that the committed file must equal.
fn fixture_files() -> Vec<(&'static str, String)> {
    let state = fixture_state();
    vec![
        ("state-v3.hex", format!("{}\n", hex(&to_bytes(&state)))),
        ("state-v3.json", pretty(&state_json(&state))),
        ("events-v3.json", pretty(&events_fixture())),
        ("params-v3.json", pretty(&params_fixture())),
    ]
}

#[test]
fn fixtures_are_current() {
    for (file, expected) in fixture_files() {
        let committed = std::fs::read_to_string(format!("{FIXTURES}/{file}")).expect("the fixture is committed");
        assert!(
            committed == expected,
            "{file} is stale; run PAYOUT_WRITE_FIXTURES=1 cargo test --test vectors regenerate_fixtures"
        );
    }
}

#[test]
fn regenerate_fixtures() {
    if std::env::var("PAYOUT_WRITE_FIXTURES").as_deref() != Ok("1") {
        return;
    }
    for (file, contents) in fixture_files() {
        std::fs::write(format!("{FIXTURES}/{file}"), contents).expect("the fixture is written");
    }
}

#[test]
fn state_fixture_covers_every_status_and_field() {
    let state = fixture_state();
    let statuses: BTreeSet<String> = state.blocks.values().map(|block| format!("{:?}", block.status)).collect();
    assert_eq!(statuses.len(), 7, "one block per status: {statuses:?}");
    let outcomes: BTreeSet<String> = state
        .blocks
        .values()
        .filter_map(|block| block.ruling.as_ref())
        .map(|ruling| format!("{:?}", ruling.outcome))
        .collect();
    assert_eq!(outcomes, BTreeSet::from(["Accepted".to_string(), "Rejected".to_string()]), "both ruling outcomes");
    assert!(state.blocks.values().any(|block| block.appeal.is_some()), "an appeal");
    assert!(!state.ledger.is_empty(), "a ledger entry");
    assert!(state.paused_until.is_some(), "a pause");
    assert!(state.adjudicators.values().any(|active| *active), "an active judge");
    assert!(state.adjudicators.values().any(|active| !*active), "a revoked judge");
    assert!(!state.replay_ids.is_empty(), "used decision ids");
    assert_eq!(state.next_id, state.blocks.len() as u64, "every block id is in use");
}

#[test]
fn state_fixture_roundtrips() {
    let committed = std::fs::read_to_string(format!("{FIXTURES}/state-v3.hex")).expect("the state fixture is committed");
    let bytes = unhex(committed.trim());
    let decoded: State = from_bytes(&bytes).expect("the state fixture decodes");
    assert_eq!(to_bytes(&decoded), bytes, "decoding and encoding the state fixture gives the same bytes");
}
