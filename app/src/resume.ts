// What a resume checks before it sends anything. The first run stopped after block C with the chain in one state: blocks
// A to C released, 15 CCD judged, nothing reserved or paused, and judge A the only active judge. A resume starts only from
// that state. No chain calls here, so the rules are tested without the chain.
import type { Block, ContractState } from './chain.ts';

/** The parts of the chain state that the resume checks. */
export type ResumeView = {
  nextId: number;
  pausedUntil: Date | null;
  reservedMicroCcd: bigint;
  blocks: Array<{ id: number; status: string }>;
  ledger: Array<{ amountMicroCcd: bigint }>;
  adjudicators: Array<{ address: string; active: boolean }>;
};

const NEXT_ID = 3;
const RELEASED_IDS = [0, 1, 2];
const JUDGED_MICRO_CCD = 15_000_000n;

/** Takes the parts of the chain state that the check reads. */
export function toResumeView(
  state: Pick<ContractState, 'nextId' | 'pausedUntil' | 'reservedMicroCcd' | 'ledger' | 'adjudicators'> & {
    blocks: Array<Pick<Block, 'id' | 'status'>>;
  },
): ResumeView {
  return {
    nextId: state.nextId,
    pausedUntil: state.pausedUntil,
    reservedMicroCcd: state.reservedMicroCcd,
    blocks: state.blocks.map((block) => ({ id: block.id, status: block.status })),
    ledger: state.ledger.map((entry) => ({ amountMicroCcd: entry.amountMicroCcd })),
    adjudicators: state.adjudicators.map((judge) => ({ address: judge.address, active: judge.active })),
  };
}

/** The reasons the chain is not in the state the first run left. An empty list means the resume can go ahead. */
export function resumeProblems(view: ResumeView, judgeA: string): string[] {
  const problems: string[] = [];
  if (view.nextId !== NEXT_ID) problems.push(`the next block id is ${view.nextId}, expected ${NEXT_ID}`);
  for (const id of RELEASED_IDS) {
    const status = view.blocks.find((block) => block.id === id)?.status;
    if (status === undefined) problems.push(`block ${id} is missing`);
    else if (status !== 'Released') problems.push(`block ${id} is ${status}, expected Released`);
  }
  const judged = view.ledger.reduce((sum, entry) => sum + entry.amountMicroCcd, 0n);
  if (judged !== JUDGED_MICRO_CCD) problems.push(`the judged ledger holds ${judged} micro CCD, expected ${JUDGED_MICRO_CCD}`);
  if (view.reservedMicroCcd !== 0n) problems.push(`${view.reservedMicroCcd} micro CCD is reserved, expected 0`);
  if (view.pausedUntil !== null) problems.push(`the contract is paused until ${view.pausedUntil.toISOString()}`);
  const active = view.adjudicators.filter((judge) => judge.active).map((judge) => judge.address);
  if (!active.includes(judgeA)) problems.push('judge A is not active');
  else if (active.length > 1) problems.push('judge A is not the only active judge');
  return problems;
}
