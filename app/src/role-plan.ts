// The v3 role plan: the keystore credential each role uses and the account it must be. setup-roles.ts uses it, and so do
// its tests. Testnet only.
import type { Role } from './config.ts';

/** The credential the release account uses: the next unused one after the four accounts the v2 keystore holds. */
export const RELEASE_CREDENTIAL = 4;

export type Entry = { credNumber: number; address: string; credTx?: string };

/** The five roles. A null address means the account does not exist yet; setup creates it. */
export const ROLE_PLAN: ReadonlyArray<{ role: Role; credNumber: number; address: string | null }> = [
  { role: 'owner', credNumber: 0, address: '44Rt6Ck5ZtvHdDdjY3sH5kz2FbkxYrCWPmhaBMXY1pf9yrbegE' },
  { role: 'payee', credNumber: 1, address: '4MMcTyrPBboJ8r6jPg1uzZNZce5z7guj1xa1QdFuoweSwXUEa2' },
  { role: 'judgeA', credNumber: 3, address: '3nECVr1DQDue9LMkuCpPPa7UdU332u5EyXS78g8VdRaRkC5Eyp' },
  { role: 'judgeB', credNumber: 2, address: '3Zjf3XEanV48Bfj4qdEhsVd3tU9aSJmUY423CsRymPiEoEs8mm' },
  { role: 'release', credNumber: RELEASE_CREDENTIAL, address: null },
];

/** Refuses a keystore whose planned credentials hold other accounts. It works before and after setup. */
export function checkPlan(ks: { accounts: Record<string, Entry> }): void {
  const byCred = credentialIndex(ks.accounts);
  for (const row of ROLE_PLAN) {
    if (row.address === null) continue;
    if (byCred.get(row.credNumber)?.address !== row.address) {
      throw new Error(`credential ${row.credNumber} is not the ${row.role} account in the plan; the keystore differs`);
    }
  }
}

/** The five roles, each with its entry. `release` is the account setup created. */
export function rolesFromPlan(accounts: Record<string, Entry>, release?: Entry): Record<Role, Entry> {
  const byCred = credentialIndex(accounts);
  const roles = {} as Record<Role, Entry>;
  for (const row of ROLE_PLAN) {
    const entry = row.address === null ? release : byCred.get(row.credNumber);
    if (!entry) throw new Error(`no keystore entry for ${row.role}`);
    roles[row.role] = entry;
  }
  return roles;
}

/** Refuses a set of roles that is not the plan: a missing role, another credential, or two roles on one account. */
export function checkRoles(roles: Partial<Record<Role, Entry>>): void {
  const addresses = new Set<string>();
  for (const row of ROLE_PLAN) {
    const entry = roles[row.role];
    if (!entry) throw new Error(`no ${row.role} account in the keystore`);
    if (entry.credNumber !== row.credNumber) {
      throw new Error(`${row.role} is credential ${entry.credNumber}, the plan says ${row.credNumber}`);
    }
    if (row.address !== null && entry.address !== row.address) {
      throw new Error(`${row.role} is not the planned account`);
    }
    addresses.add(entry.address);
  }
  if (addresses.size !== ROLE_PLAN.length) throw new Error('the five role accounts are not distinct');
}

function credentialIndex(accounts: Record<string, Entry>): Map<number, Entry> {
  return new Map(Object.values(accounts).map((entry) => [entry.credNumber, entry]));
}
