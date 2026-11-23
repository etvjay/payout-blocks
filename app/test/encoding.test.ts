import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeAccount, encodeInitParams, encodeSubmitDeliveryParams, encodeU64 } from '../src/encoding.ts';
import { rawAddress } from './support/address.ts';

const ADMIN = '44Rt6Ck5ZtvHdDdjY3sH5kz2FbkxYrCWPmhaBMXY1pf9yrbegE';
const VERIFIER_KEY = '42'.repeat(32);

test('encodeInitParams writes the admin, the policy version, the per-block maximum, the daily cap, then the verifier key', () => {
  const bytes = encodeInitParams({
    admin: ADMIN,
    policyVersion: 3,
    perBlockMaxMicroCcd: 10_000_000n,
    dailyCapMicroCcd: 20_000_000n,
    verifierKey: VERIFIER_KEY,
  });
  assert.equal(bytes.length, 84);
  assert.deepEqual(Buffer.from(bytes.subarray(0, 32)), rawAddress(ADMIN));
  assert.equal(Buffer.from(bytes.subarray(32, 36)).toString('hex'), '03000000', 'policy version, u32');
  assert.equal(Buffer.from(bytes.subarray(36, 44)).toString('hex'), '8096980000000000', 'per-block maximum, u64: 10 CCD');
  assert.equal(Buffer.from(bytes.subarray(44, 52)).toString('hex'), '002d310100000000', 'daily cap, u64: 20 CCD');
  assert.equal(Buffer.from(bytes.subarray(52)).toString('hex'), VERIFIER_KEY, 'verifier key');
});

test('encodeAccount writes the 32 raw bytes of an address', () => {
  assert.deepEqual(Buffer.from(encodeAccount(ADMIN)), rawAddress(ADMIN));
});

test('encodeU64 writes little-endian bytes and refuses values outside u64', () => {
  assert.equal(Buffer.from(encodeU64(7n)).toString('hex'), '0700000000000000');
  assert.equal(Buffer.from(encodeU64(2n ** 64n - 1n)).toString('hex'), 'ff'.repeat(8));
  assert.throws(() => encodeU64(-1n), /not a u64/);
  assert.throws(() => encodeU64(2n ** 64n), /not a u64/);
});

test('a delivery hash must be 64 hex characters', () => {
  assert.throws(() => encodeSubmitDeliveryParams(1, 'abc'), /64 hex characters/);
  assert.throws(() => encodeSubmitDeliveryParams(1, 'zz'.repeat(32)), /64 hex characters/);
});
