import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as sdk from '@concordium/web-sdk';
import {
  ATTESTATION_LIFETIME_MS,
  acceptanceAttestation,
  attestationMessage,
  signAttestation,
  verifierPublicKey,
} from '../src/attestation.ts';

// Vectors written by contract/tests/vectors/make_attestation.py. Its seeds are public test keys.
type Vector = {
  id: string;
  expect: string;
  signed_block: number;
  signed_payee: string;
  contract_index: number;
  badge_id: string;
  expiry_ms: number;
  signature: string;
  message: string;
};
const VECTORS = JSON.parse(
  readFileSync(new URL('../../contract/tests/vectors/v3-attestation.json', import.meta.url), 'utf8'),
) as { public_key: string; cases: Vector[] };

const VERIFIER_SEED = '42'.repeat(32);
const IMPOSTOR_SEED = '07'.repeat(32);

/** The base58 account for 32 raw bytes given as hex. */
const accountOfHex = (hex: string): string =>
  sdk.AccountAddress.toBase58(sdk.AccountAddress.fromBuffer(new Uint8Array(Buffer.from(hex, 'hex')).buffer));

/** Flips the least significant bit of the last byte. */
function flipLastBit(hex: string): string {
  const bytes = Buffer.from(hex, 'hex');
  bytes[bytes.length - 1] ^= 1;
  return bytes.toString('hex');
}

/** The signature a vector records. wrong_key is signed by the impostor. bad_signature is the genuine signature with its last bit flipped. */
function recordedSignature(vector: Vector): string {
  const message = Buffer.from(vector.message, 'hex');
  if (vector.id === 'wrong_key') return signAttestation(message, IMPOSTOR_SEED);
  const genuine = signAttestation(message, VERIFIER_SEED);
  return vector.id === 'bad_signature' ? flipLastBit(genuine) : genuine;
}

/** The verifier public key as node:crypto reads it: 32 raw bytes after the Ed25519 SubjectPublicKeyInfo prefix. */
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const verifierKeyObject = createPublicKey({
  key: Buffer.concat([SPKI_PREFIX, Buffer.from(VECTORS.public_key, 'hex')]),
  format: 'der',
  type: 'spki',
});

test('attestationMessage writes the bytes the contract checks, for every vector', () => {
  for (const vector of VECTORS.cases) {
    const message = attestationMessage({
      contractIndex: BigInt(vector.contract_index),
      contractSubindex: 0n,
      blockId: BigInt(vector.signed_block),
      payee: accountOfHex(vector.signed_payee),
      badgeId: vector.badge_id,
      expiry: new Date(vector.expiry_ms),
    });
    assert.equal(Buffer.from(message).toString('hex'), vector.message, vector.id);
  }
});

test('signAttestation reproduces each vector signature, since Ed25519 signs deterministically', () => {
  for (const vector of VECTORS.cases) {
    assert.equal(recordedSignature(vector), vector.signature, vector.id);
  }
});

test('node:crypto accepts every genuine signature and refuses the wrong key and the flipped bit', () => {
  for (const vector of VECTORS.cases) {
    const accepted = verify(null, Buffer.from(vector.message, 'hex'), verifierKeyObject, Buffer.from(vector.signature, 'hex'));
    assert.equal(accepted, vector.id !== 'wrong_key' && vector.id !== 'bad_signature', vector.id);
  }
});

test('verifierPublicKey is the key the vectors are signed for', () => {
  assert.equal(verifierPublicKey(VERIFIER_SEED), VECTORS.public_key);
  assert.notEqual(verifierPublicKey(IMPOSTOR_SEED), VECTORS.public_key);
});

test('a seed that is not 32 bytes is refused', () => {
  assert.throws(() => signAttestation(new Uint8Array(4), '42'.repeat(4)), /32-byte seed/);
});

test('acceptanceAttestation signs the block for five minutes, and refuses a seed for another key', () => {
  const now = new Date(1_800_000_000_000);
  const payee = accountOfHex('03'.repeat(32));
  const badgeId = 'JyP9VsLzkvyGx1Ti9UY4V';
  const base = { verifierKey: VECTORS.public_key, contractIndex: 0n, contractSubindex: 0n, blockId: 0, payee, badgeId, now };
  const attestation = acceptanceAttestation({ ...base, seedHex: VERIFIER_SEED });
  assert.equal(ATTESTATION_LIFETIME_MS, 300_000);
  assert.equal(attestation.expiry.getTime(), now.getTime() + 300_000);
  const message = attestationMessage({
    contractIndex: 0n,
    contractSubindex: 0n,
    blockId: 0n,
    payee,
    badgeId,
    expiry: attestation.expiry,
  });
  assert.equal(signAttestation(message, VERIFIER_SEED), attestation.signature);
  assert.throws(() => acceptanceAttestation({ ...base, seedHex: IMPOSTOR_SEED }), /does not match the verifier key/);
});
