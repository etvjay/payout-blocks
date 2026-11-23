//! Badge attestation checks for `accept_block`. The vectors come from
//! `tests/vectors/make_attestation.py`, which signs them with a fixed test key.
mod common;

use common::*;
use concordium_smart_contract_testing::*;
use payout_blocks::{attestation_message, Error, Status};

/// A harness with a block to PAYEE that the payee has not accepted yet.
fn block_to_payee() -> (Harness, u64) {
    let mut h = Harness::new();
    h.deposit(OTHER, Amount::from_ccd(100)).expect("deposit");
    let id = created_id(&h.create(ADMIN, PAYEE, Amount::from_ccd(5)));
    (h, id)
}

/// Presents a vector attestation for a block. The contract must refuse it and keep the block Created.
fn refused(case: &str) {
    let (mut h, id) = block_to_payee();
    assert_reverted(&h.accept_with(PAYEE, id, Some(vector_attestation(case))), Error::AttestationInvalid);
    assert_eq!(h.status(id), Status::Created);
}

#[test]
fn accept_with_valid_attestation() {
    let (mut h, id) = block_to_payee();
    let valid = vector_case("valid_0");
    let expiry = Timestamp::from_timestamp_millis(valid["expiry_ms"].as_u64().expect("expiry_ms"));
    let badge = valid["badge_id"].as_str().expect("badge_id");
    let built = attestation_message(h.address(), 0, PAYEE, badge.as_bytes(), expiry);
    assert_eq!(built, unhex(valid["message"].as_str().expect("message")), "the contract signs the vector's message");
    h.accept(PAYEE, id).expect("the block is accepted");
    assert_eq!(h.status(id), Status::Accepted);
}

#[test]
fn accept_without_attestation_refused() {
    let (mut h, id) = block_to_payee();
    assert_reverted(&h.accept_with(PAYEE, id, None), Error::AttestationInvalid);
    assert_eq!(h.status(id), Status::Created);
}

#[test]
fn attestation_for_other_payee_refused() {
    refused("other_payee");
}

#[test]
fn attestation_for_other_block_refused() {
    refused("other_block");
}

#[test]
fn attestation_for_other_contract_refused() {
    refused("other_contract");
}

#[test]
fn badge_id_over_64_bytes_refused() {
    refused("badge_id_over_64_bytes");
}

#[test]
fn wrong_key_refused() {
    refused("wrong_key");
}

#[test]
fn bad_signature_refused() {
    refused("bad_signature");
}

#[test]
fn attestation_expiry_bounds() {
    refused("expiry_now");
    refused("expiry_past_bound");
    let (mut h, id) = block_to_payee();
    h.accept_with(PAYEE, id, Some(vector_attestation("expiry_at_bound")))
        .expect("exactly 15 minutes ahead is accepted");
    assert_eq!(h.status(id), Status::Accepted);
}

#[test]
fn vector_key_matches_harness_key() {
    assert_eq!(vector_public_key(), VERIFIER_KEY);
}
