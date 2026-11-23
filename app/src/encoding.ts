import * as sdk from '@concordium/web-sdk';

// Byte encoders for the payout_blocks v3 parameters. Each one mirrors a type in contract/src/lib.rs in the
// Concordium serial format: little-endian integers, one byte for a bool or an Option tag, and raw bytes for hashes.
// contract/tests/fixtures/params-v3.json pins the bytes, and app/test/parity.test.ts checks every encoder against it.

export type AttestationInput = { badgeId: string; expiry: Date; signature: string };
export type Verdict = 'Delivered' | 'NotDelivered' | 'Unclear';
export type Confidence = 'High' | 'Low';
export type DecisionFields = {
  block: number;
  decisionId: string;
  deliveryHash: string;
  briefHash: string;
  policyVersion: number;
  satisfied: boolean;
  verdict: Verdict;
  confidence: Confidence;
  evidenceHash: string;
  expiry: Date;
};

const VERDICT_TAGS: Record<Verdict, number> = { Delivered: 0, NotDelivered: 1, Unclear: 2 };
const CONFIDENCE_TAGS: Record<Confidence, number> = { High: 0, Low: 1 };
const U64_MAX = 2n ** 64n - 1n;

/** The bytes of a u64. A value outside 0 to 2^64 - 1 is refused. */
export function encodeU64(value: bigint | number): Buffer {
  const big = BigInt(value);
  if (big < 0n || big > U64_MAX) throw new Error(`${value} is not a u64`);
  const out = Buffer.alloc(8);
  out.writeBigUInt64LE(big);
  return out;
}

/** An amount in micro CCD, as a u64. */
export function encodeAmount(microCcd: bigint): Buffer {
  return encodeU64(microCcd);
}

export function encodeBool(value: boolean): Buffer {
  return Buffer.from([value ? 1 : 0]);
}

/** The 32 raw bytes of a base58 account address. */
export function encodeAccount(address: string): Buffer {
  return Buffer.from(sdk.AccountAddress.toBuffer(sdk.AccountAddress.fromBase58(address)));
}

function encodeU32(value: number): Buffer {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(value);
  return out;
}

function encodeOption(bytes: Buffer | null): Buffer {
  return bytes === null ? Buffer.from([0]) : Buffer.concat([Buffer.from([1]), bytes]);
}

/** Fixed-length hex, such as a hash or a signature, as its raw bytes. */
function encodeHex(text: string, bytes: number, label: string): Buffer {
  if (!new RegExp(`^[0-9a-fA-F]{${bytes * 2}}$`).test(text)) {
    throw new Error(`${label} must be ${bytes * 2} hex characters`);
  }
  return Buffer.from(text, 'hex');
}

/** InitParams: the admin, the policy version, the per-block maximum and daily cap in micro CCD, then the verifier key. */
export function encodeInitParams(p: {
  admin: string;
  policyVersion: number;
  perBlockMaxMicroCcd: bigint;
  dailyCapMicroCcd: bigint;
  verifierKey: string;
}): Buffer {
  return Buffer.concat([
    encodeAccount(p.admin),
    encodeU32(p.policyVersion),
    encodeAmount(p.perBlockMaxMicroCcd),
    encodeAmount(p.dailyCapMicroCcd),
    encodeHex(p.verifierKey, 32, 'the verifier key'),
  ]);
}

/** CreateBlockParams: the payee, the amount, the due time, the brief hash, then the window and decision time in milliseconds. */
export function encodeCreateBlockParams(p: {
  payee: string;
  amountMicroCcd: bigint;
  due: Date;
  briefHash: string;
  windowMs: number;
  decisionMs: number;
}): Buffer {
  return Buffer.concat([
    encodeAccount(p.payee),
    encodeAmount(p.amountMicroCcd),
    encodeU64(p.due.getTime()),
    encodeHex(p.briefHash, 32, 'a brief hash'),
    encodeU64(p.windowMs),
    encodeU64(p.decisionMs),
  ]);
}

/** Attestation: the badge id as a length-prefixed string, the expiry, then the verifier's signature. */
export function encodeAttestation(a: AttestationInput): Buffer {
  const badge = Buffer.from(a.badgeId, 'utf8');
  return Buffer.concat([
    encodeU32(badge.length),
    badge,
    encodeU64(a.expiry.getTime()),
    encodeHex(a.signature, 64, 'an attestation signature'),
  ]);
}

/** AcceptParams: the block id, then the attestation, or a 0 byte when there is none. */
export function encodeAcceptParams(id: number, attestation: AttestationInput | null): Buffer {
  return Buffer.concat([encodeU64(id), encodeOption(attestation === null ? null : encodeAttestation(attestation))]);
}

/** SubmitDeliveryParams: the block id, then the hash of the delivered files. */
export function encodeSubmitDeliveryParams(id: number, hash: string): Buffer {
  return Buffer.concat([encodeU64(id), encodeHex(hash, 32, 'a delivery hash')]);
}

/** SubmitDecisionParams, in the field order of the contract. */
export function encodeSubmitDecisionParams(f: DecisionFields): Buffer {
  return Buffer.concat([
    encodeU64(f.block),
    encodeHex(f.decisionId, 32, 'a decision id'),
    encodeHex(f.deliveryHash, 32, 'a delivery hash'),
    encodeHex(f.briefHash, 32, 'a brief hash'),
    encodeU32(f.policyVersion),
    encodeBool(f.satisfied),
    Buffer.from([VERDICT_TAGS[f.verdict]]),
    Buffer.from([CONFIDENCE_TAGS[f.confidence]]),
    encodeHex(f.evidenceHash, 32, 'an evidence hash'),
    encodeU64(f.expiry.getTime()),
  ]);
}
