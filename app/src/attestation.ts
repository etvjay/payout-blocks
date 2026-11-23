import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { encodeAccount, encodeU64, type AttestationInput } from './encoding.ts';

// The bytes a badge verifier signs. contract/src/lib.rs (attestation_message) builds the same bytes and checks the
// signature with the verifier key. The tag and field order must match, and contract/tests/vectors pins them.

const TAG = Buffer.from('payout-blocks/badge/v3', 'ascii');
/** The PKCS#8 prefix of an Ed25519 private key. The 32-byte seed follows it. */
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export type AttestationFields = {
  contractIndex: bigint;
  contractSubindex: bigint;
  blockId: bigint;
  payee: string;
  badgeId: string;
  expiry: Date;
};

/** The message: the tag, the contract address, the block, its payee, the badge id, and the expiry. */
export function attestationMessage(f: AttestationFields): Buffer {
  const badge = Buffer.from(f.badgeId, 'utf8');
  const badgeLength = Buffer.alloc(4);
  badgeLength.writeUInt32LE(badge.length);
  return Buffer.concat([
    TAG,
    encodeU64(f.contractIndex),
    encodeU64(f.contractSubindex),
    encodeU64(f.blockId),
    encodeAccount(f.payee),
    badgeLength,
    badge,
    encodeU64(f.expiry.getTime()),
  ]);
}

function privateKeyOf(seedHex: string) {
  if (!/^[0-9a-fA-F]{64}$/.test(seedHex)) throw new Error('a verifier seed must be a 32-byte seed, as 64 hex characters');
  return createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(seedHex, 'hex')]),
    format: 'der',
    type: 'pkcs8',
  });
}

/** The Ed25519 signature of the message, as hex. Ed25519 signs deterministically, so the same seed gives the same bytes. */
export function signAttestation(message: Uint8Array, seedHex: string): string {
  return sign(null, message, privateKeyOf(seedHex)).toString('hex');
}

/** The public key of a verifier seed, as hex. */
export function verifierPublicKey(seedHex: string): string {
  const spki = createPublicKey(privateKeyOf(seedHex)).export({ format: 'der', type: 'spki' });
  return Buffer.from(spki).subarray(-32).toString('hex');
}

/** How long a badge attestation stays valid. The contract accepts an expiry at most 15 minutes ahead. */
export const ATTESTATION_LIFETIME_MS = 300_000;

/** The attestation that accepts one block. It signs the contract, the block, its payee, and the badge. */
export function acceptanceAttestation(p: {
  seedHex: string;
  verifierKey: string;
  contractIndex: bigint;
  contractSubindex: bigint;
  blockId: number;
  payee: string;
  badgeId: string;
  now: Date;
}): AttestationInput {
  if (verifierPublicKey(p.seedHex) !== p.verifierKey) {
    throw new Error('the verifier seed does not match the verifier key on the chain');
  }
  const expiry = new Date(p.now.getTime() + ATTESTATION_LIFETIME_MS);
  const message = attestationMessage({
    contractIndex: p.contractIndex,
    contractSubindex: p.contractSubindex,
    blockId: BigInt(p.blockId),
    payee: p.payee,
    badgeId: p.badgeId,
    expiry,
  });
  return { badgeId: p.badgeId, expiry, signature: signAttestation(message, p.seedHex) };
}
