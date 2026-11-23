import type { ContractState } from './chain.ts';
import { POLICY_VERSION } from './config.ts';

/** The settings the deploy record fixes, as the check reads them. */
export type DeployedSettings = {
  admin: string;
  policyVersion: number;
  perBlockMaxMicroCcd: number;
  dailyCapMicroCcd: number;
  verifierKeyPublic: string;
  judgeA: string;
  judgeB: string;
};

/**
 * Every way the contract's state differs from the deploy record. The admin, policy version, caps, and verifier key are
 * fixed at deploy, so they are checked every time. With `fresh` (no block created yet), the contract must also be
 * unpaused and have no judge other than the two in the record. Both can change once the contract is used, so a used
 * contract may be paused and may have its judges changed.
 */
export function stateProblems(
  state: ContractState,
  record: DeployedSettings,
  options: { fresh: boolean; now?: Date },
): string[] {
  const problems: string[] = [];
  if (state.admin !== record.admin) problems.push(`state admin ${state.admin} differs from the record`);
  if (state.policyVersion !== POLICY_VERSION || record.policyVersion !== POLICY_VERSION) {
    problems.push(`policy version is ${state.policyVersion}, not ${POLICY_VERSION}`);
  }
  if (state.perBlockMaxMicroCcd !== BigInt(record.perBlockMaxMicroCcd)) {
    problems.push(`the per-block maximum is ${state.perBlockMaxMicroCcd} micro CCD, not ${record.perBlockMaxMicroCcd}`);
  }
  if (state.dailyCapMicroCcd !== BigInt(record.dailyCapMicroCcd)) {
    problems.push(`the daily cap is ${state.dailyCapMicroCcd} micro CCD, not ${record.dailyCapMicroCcd}`);
  }
  if (state.verifierKey.toLowerCase() !== record.verifierKeyPublic.toLowerCase()) {
    problems.push('the verifier key differs from the record');
  }
  if (!options.fresh) return problems;

  const now = options.now ?? new Date();
  if (state.pausedUntil !== null && state.pausedUntil > now) problems.push('the contract is paused');
  for (const judge of state.adjudicators) {
    if (judge.address !== record.judgeA && judge.address !== record.judgeB) {
      problems.push(`judge ${judge.address} is registered but not in the record`);
    }
  }
  return problems;
}
