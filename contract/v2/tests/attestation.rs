//! Badge attestation checks for `accept_block`. The vectors come from
//! `tests/vectors/make_attestation.py`, which signs them with fixed test keys.
mod common;

use common::*;
use concordium_smart_contract_testing::*;
use concordium_std::SignatureEd25519;
use payout_blocks::{attestation_message, AcceptParams, Attestation, Error, Event, SetVerifierKeyParams, Status};
use serde_json::Value;

const VECTORS: &str = include_str!("vectors/v2-attestation.json");

fn vectors() -> Value {
    serde_json::from_str(VECTORS).expect("the attestation vectors parse")
}

fn case(name: &str) -> Value {
    vectors()["cases"]
        .as_array()
        .expect("cases is an array")
        .iter()
        .find(|c| c["id"] == name)
        .unwrap_or_else(|| panic!("no attestation case named {name}"))
        .clone()
}

fn unhex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).expect("the vector is hex"))
        .collect()
}

fn public_key() -> [u8; 32] {
    unhex(vectors()["public_key"].as_str().expect("public_key")).try_into().expect("32 bytes")
}

fn attestation(c: &Value) -> Attestation {
    Attestation {
        badge_id: c["badge_id"].as_str().expect("badge_id").to_string(),
        expiry: Timestamp::from_timestamp_millis(c["expiry_ms"].as_u64().expect("expiry_ms")),
        signature: SignatureEd25519(unhex(c["signature"].as_str().expect("signature")).try_into().expect("64 bytes")),
    }
}

fn set_key(h: &mut Harness, key: Option<[u8; 32]>) -> Outcome {
    h.call(ADMIN, Amount::zero(), "set_verifier_key", to_bytes(&SetVerifierKeyParams { key }))
}

/// A harness with 100 CCD deposited, so blocks can be created.
fn funded() -> Harness {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    h
}

/// A funded harness with the test verifier key set.
fn keyed() -> Harness {
    let mut h = funded();
    set_key(&mut h, Some(public_key())).expect("the key is set");
    h
}

/// Accepts block `id` as the payee, presenting the case's attestation.
fn accept_case(h: &mut Harness, id: u64, c: &Value) -> Outcome {
    let params = AcceptParams { id, attestation: Some(attestation(c)) };
    h.call(PAYEE, Amount::zero(), "accept_block", to_bytes(&params))
}

/// Creates a block to PAYEE and returns its id.
fn new_block(h: &mut Harness) -> u64 {
    created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(5)))
}

#[test]
fn valid_attestation_accepts_the_block() {
    let mut h = keyed();
    let id = new_block(&mut h);
    accept_case(&mut h, id, &case("valid")).expect("the block is accepted");
    assert_eq!(h.status(id), Status::Accepted);
}

#[test]
fn signed_message_is_the_contract_message() {
    let h = keyed();
    let valid = case("valid");
    let expiry = Timestamp::from_timestamp_millis(valid["expiry_ms"].as_u64().expect("expiry_ms"));
    let built = attestation_message(
        h.address(),
        0,
        PAYEE,
        AGENT,
        valid["badge_id"].as_str().expect("badge_id").as_bytes(),
        expiry,
    );
    assert_eq!(built, unhex(valid["message"].as_str().expect("message")));
}

#[test]
fn missing_attestation_refused_when_key_set() {
    let mut h = keyed();
    let id = new_block(&mut h);
    assert_reverted(&h.accept(PAYEE, id), Error::AttestationInvalid);
}

#[test]
fn attestation_for_other_payee_refused() {
    let mut h = keyed();
    let id = new_block(&mut h);
    assert_reverted(&accept_case(&mut h, id, &case("other_payee")), Error::AttestationInvalid);
}

#[test]
fn attestation_for_other_block_refused() {
    let mut h = keyed();
    let first = new_block(&mut h);
    let _second = new_block(&mut h);
    assert_reverted(&accept_case(&mut h, first, &case("other_block")), Error::AttestationInvalid);
}

#[test]
fn attestation_expiry_bounds() {
    for name in ["expiry_now", "expiry_past_bound"] {
        let mut h = keyed();
        let id = new_block(&mut h);
        assert_reverted(&accept_case(&mut h, id, &case(name)), Error::AttestationInvalid);
    }
    let mut h = keyed();
    let id = new_block(&mut h);
    accept_case(&mut h, id, &case("expiry_at_bound")).expect("exactly 15 minutes ahead is accepted");
}

#[test]
fn badge_id_over_64_bytes_refused() {
    let mut h = keyed();
    let id = new_block(&mut h);
    assert_reverted(&accept_case(&mut h, id, &case("badge_id_over_64_bytes")), Error::AttestationInvalid);
}

#[test]
fn wrong_key_signature_refused() {
    let mut h = keyed();
    let id = new_block(&mut h);
    assert_reverted(&accept_case(&mut h, id, &case("wrong_key")), Error::AttestationInvalid);
}

#[test]
fn key_unset_ignores_attestation() {
    let mut h = funded();
    let id = new_block(&mut h);
    accept_case(&mut h, id, &case("other_payee")).expect("with no key, attestations are not checked");
    assert_eq!(h.status(id), Status::Accepted);
}

#[test]
fn clearing_the_key_stops_checks() {
    let mut h = keyed();
    set_key(&mut h, None).expect("the key is cleared");
    let id = new_block(&mut h);
    h.accept(PAYEE, id).expect("accepted without an attestation");
    assert_eq!(h.status(id), Status::Accepted);
}

#[test]
fn set_verifier_key_only_by_admin() {
    let mut h = Harness::new();
    let params = SetVerifierKeyParams { key: Some(public_key()) };
    assert_reverted(&h.call(AGENT, Amount::zero(), "set_verifier_key", to_bytes(&params)), Error::NotAdmin);
    let success = h
        .call(ADMIN, Amount::zero(), "set_verifier_key", to_bytes(&params))
        .expect("the admin sets the key");
    assert!(events(&success).contains(&Event::VerifierKeySet { key: Some(public_key()) }));
}
