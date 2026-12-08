import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CALL_BOUNDS_MICRO_CCD, OWNER_FEE_CAP_MICRO_CCD, assertWithinCap, ownerFeesSpent } from '../src/spend.ts';

test('the owner fees are the balance drop since the v3 setup, less the deposit', () => {
  // The balance is 16,311.393752 CCD now. It was 17,245.413881 CCD before the setup, and 50 CCD went to the deposit.
  assert.equal(ownerFeesSpent(16_311_393_752n), 884_020_129n);
});

test('the owner may spend up to 1,400 CCD on fees, the cap raised on 23 Nov', () => {
  assert.equal(OWNER_FEE_CAP_MICRO_CCD, 1_400_000_000n);
});

test('the fees may pass 1,000 CCD while they stay under the 1,400 CCD cap', () => {
  assert.doesNotThrow(() => assertWithinCap(1_150_000_000n, 25_000_000n, 'the next call'));
});

test('a call is allowed when its bound keeps the fees at or under the cap', () => {
  const fees = OWNER_FEE_CAP_MICRO_CCD - 25_000_000n;
  assert.doesNotThrow(() => assertWithinCap(fees, 25_000_000n, 'the next call'));
});

test('a call is refused when its bound would take the fees one micro CCD over the cap', () => {
  const fees = OWNER_FEE_CAP_MICRO_CCD - 25_000_000n + 1n;
  assert.throws(() => assertWithinCap(fees, 25_000_000n, 'the next call'), /stopped before the next call/);
});

test('a pause reserves room for the resume as well', () => {
  const fees = OWNER_FEE_CAP_MICRO_CCD - 50_000_000n;
  assert.doesNotThrow(() => assertWithinCap(fees, 50_000_000n, 'pause'));
  assert.throws(() => assertWithinCap(fees + 1n, 50_000_000n, 'pause'), /stopped before pause/);
});

test('each bound is above the most that kind of call has cost on testnet', () => {
  // Costs seen: deposit 7.140685, register judge A 8.032229, approve B 12.048344 CCD. On 8 Dec, create 25.896724 and release 32.234496 CCD.
  assert.ok(CALL_BOUNDS_MICRO_CCD.deposit > 7_140_685n);
  assert.ok(CALL_BOUNDS_MICRO_CCD.registerJudge > 8_032_229n);
  assert.ok(CALL_BOUNDS_MICRO_CCD.approve > 12_048_344n);
  assert.ok(CALL_BOUNDS_MICRO_CCD.create > 25_896_724n);
  assert.ok(CALL_BOUNDS_MICRO_CCD.release > 32_234_496n);
});

test('the approve bound is above the 8 Dec approval of block 5, which cost 28.987854 CCD', () => {
  assert.ok(CALL_BOUNDS_MICRO_CCD.approve > 28_987_854n);
});

test('the create bound is at least 10% above the block 5 create, 29.964607 CCD', () => {
  assert.ok(CALL_BOUNDS_MICRO_CCD.create * 10n >= 29_964_607n * 11n);
});

test('the release bound is at least 10% above the block 5 release, 34.490228 CCD', () => {
  assert.ok(CALL_BOUNDS_MICRO_CCD.release * 10n >= 34_490_228n * 11n);
});

test('the resume fits under the cap even if every call uses its bound', () => {
  // The fees after block D's release on 8 Dec were 1,116.495970 CCD. The worst case: a create and a release, a pause and its resume, and a refused create.
  const b = CALL_BOUNDS_MICRO_CCD;
  const worst = b.create + b.release + b.setPaused + b.setPaused + b.create;
  assert.ok(1_116_495_970n + worst <= OWNER_FEE_CAP_MICRO_CCD);
});
