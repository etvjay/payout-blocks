import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AccountInfo } from '@concordium/web-sdk';
import { publicKeyHexOf } from '../scripts/x402-sponsor-key.ts';
import { SPONSOR_TARGET_MICRO_CCD, planSponsorFunding, sponsorKeyError } from '../scripts/x402-sponsor-account.ts';

const CCD = 1_000_000n;
const SPONSOR = 'sponsor-address';
const ROLES = ['payee-address', 'owner-address'];
const SEED = '42'.repeat(64);

/** An account whose credential at on-chain index 0 lists the given key at key index 0. Only the fields the check reads. */
function accountWithKey(verifyKey: string): AccountInfo {
  const credential = { v: 0, value: { type: 'normal', contents: { credentialPublicKeys: { keys: { 0: { schemeId: 'Ed25519', verifyKey } }, threshold: 1 } } } };
  return { accountCredentials: { 0: credential } } as unknown as AccountInfo;
}

test('a sponsor that is not on chain is created and funded to 20 CCD', () => {
  const plan = planSponsorFunding({ onChain: false, sponsorMicroCcd: 0n, payeeMicroCcd: 19_776n * CCD, sponsorAddress: SPONSOR, roleAddresses: ROLES });
  assert.deepEqual(plan, { createAccount: true, fundMicroCcd: 20n * CCD });
});

test('a sponsor on chain below the target is topped up to 20 CCD', () => {
  const plan = planSponsorFunding({ onChain: true, sponsorMicroCcd: 5n * CCD, payeeMicroCcd: 19_776n * CCD, sponsorAddress: SPONSOR, roleAddresses: ROLES });
  assert.deepEqual(plan, { createAccount: false, fundMicroCcd: 15n * CCD });
});

test('a sponsor that already holds 20 CCD is not funded again', () => {
  const plan = planSponsorFunding({ onChain: true, sponsorMicroCcd: 20n * CCD, payeeMicroCcd: 0n, sponsorAddress: SPONSOR, roleAddresses: ROLES });
  assert.deepEqual(plan, { createAccount: false, fundMicroCcd: 0n });
});

test('the funding target is the 20 CCD the owner approved', () => {
  assert.equal(SPONSOR_TARGET_MICRO_CCD, 20n * CCD);
});

test('funding goes ahead when the payee keeps its 10 CCD reserve after the fee allowance', () => {
  const plan = planSponsorFunding({ onChain: false, sponsorMicroCcd: 0n, payeeMicroCcd: 40n * CCD, sponsorAddress: SPONSOR, roleAddresses: ROLES });
  assert.equal(plan.fundMicroCcd, 20n * CCD);
});

test('funding is refused when the payee would fall below its reserve', () => {
  assert.throws(() => planSponsorFunding({ onChain: false, sponsorMicroCcd: 0n, payeeMicroCcd: 39n * CCD, sponsorAddress: SPONSOR, roleAddresses: ROLES }), /reserve/);
});

test('a sponsor that holds the credential 5 key on its credential 0 passes the key check', () => {
  assert.equal(sponsorKeyError(accountWithKey(publicKeyHexOf(SEED, 5)), SEED, SPONSOR), null);
});

test('a sponsor that lacks the credential 5 key is refused before funding', () => {
  assert.match(sponsorKeyError(accountWithKey(publicKeyHexOf(SEED, 4)), SEED, SPONSOR) ?? '', /does not hold/);
});

test('the sponsor may not be one of the v3 role accounts', () => {
  assert.throws(() => planSponsorFunding({ onChain: true, sponsorMicroCcd: 0n, payeeMicroCcd: 0n, sponsorAddress: 'owner-address', roleAddresses: ROLES }), /role account/);
});
