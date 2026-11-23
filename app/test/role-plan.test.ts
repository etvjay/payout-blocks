import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPlan, checkRoles, rolesFromPlan, type Entry } from '../src/role-plan.ts';

const OWNER = '44Rt6Ck5ZtvHdDdjY3sH5kz2FbkxYrCWPmhaBMXY1pf9yrbegE';
const AGENT = '4MMcTyrPBboJ8r6jPg1uzZNZce5z7guj1xa1QdFuoweSwXUEa2';
const JUDGE_A = '3nECVr1DQDue9LMkuCpPPa7UdU332u5EyXS78g8VdRaRkC5Eyp';
const SPARE = '3Zjf3XEanV48Bfj4qdEhsVd3tU9aSJmUY423CsRymPiEoEs8mm';
const RELEASE = 'TEST-RELEASE-ACCOUNT';
const RELEASE_ENTRY: Entry = { credNumber: 4, address: RELEASE };

/** The accounts as the keystore holds them before setup: four entries under their old role names. */
function beforeSetup(): Record<string, Entry> {
  return {
    owner: { credNumber: 0, address: OWNER },
    agent: { credNumber: 1, address: AGENT },
    payee: { credNumber: 2, address: SPARE },
    adjudicator: { credNumber: 3, address: JUDGE_A },
  };
}

test('the plan maps each role to its planned credential', () => {
  const roles = rolesFromPlan(beforeSetup(), RELEASE_ENTRY);
  assert.deepEqual(
    Object.fromEntries(Object.entries(roles).map(([role, entry]) => [role, entry.credNumber])),
    { owner: 0, payee: 1, judgeA: 3, judgeB: 2, release: 4 },
  );
  assert.equal(roles.payee.address, AGENT);
  assert.equal(roles.judgeB.address, SPARE);
  checkRoles(roles);
});

test('the plan cannot map five roles without the release account', () => {
  assert.throws(() => rolesFromPlan(beforeSetup()), /no keystore entry for release/);
});

test('checkPlan accepts the keystore as it is now', () => {
  assert.doesNotThrow(() => checkPlan({ accounts: beforeSetup() }));
});

test('checkPlan refuses a keystore whose credential is a different account', () => {
  const accounts = beforeSetup();
  accounts.agent = { credNumber: 1, address: JUDGE_A };
  assert.throws(() => checkPlan({ accounts }), /credential 1 is not the payee account/);
});

test('checkRoles refuses judges that are swapped', () => {
  const roles = rolesFromPlan(beforeSetup(), RELEASE_ENTRY);
  assert.throws(() => checkRoles({ ...roles, judgeA: roles.judgeB, judgeB: roles.judgeA }), /judgeA is credential 2/);
});

test('checkRoles refuses a missing release account', () => {
  const roles = rolesFromPlan(beforeSetup(), RELEASE_ENTRY);
  const { release: _release, ...withoutRelease } = roles;
  assert.throws(() => checkRoles(withoutRelease), /no release account/);
});

test('checkRoles refuses two roles on one account', () => {
  const roles = rolesFromPlan(beforeSetup(), RELEASE_ENTRY);
  assert.throws(() => checkRoles({ ...roles, release: { credNumber: 4, address: JUDGE_A } }), /not distinct/);
});
