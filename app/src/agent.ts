import * as chain from './chain.ts';
import { ChainRejected, type Block, type CallOutcome, type ContractEventData, type ContractState, type Status } from './chain.ts';

// The release loop. Each pass checks every block against the contract's rules for release, settle, and the refund of an
// expired block, and sends the one call that applies. It reads each call's outcome from the events the call logged, so a
// denial comes back with the contract's reason. A denied or refused call leaves its block alone for 15 minutes, because
// each call costs a fee.

/** release pays a block, settle refunds or splits a block that no judgment will release, and cancel refunds an expired block. */
export type Action = 'release' | 'settle' | 'cancel';

export type ReleaseOutcome = {
  id: number;
  action: Action;
  outcome: 'released' | 'refunded' | 'split' | 'denied' | 'already done' | 'failed';
  txHash?: string;
  /** For a denial, the contract's reason. For a failure, the error text. */
  reason?: string;
};

type AgentDeps = {
  readState: () => Promise<ContractState>;
  send: (action: Action, id: number) => Promise<string>;
  outcomeOf: (txHash: string) => Promise<CallOutcome>;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
};

const SENDERS: Record<Action, (id: number) => Promise<string>> = {
  release: chain.release,
  settle: chain.settle,
  cancel: chain.refundExpired,
};

let deps: AgentDeps = {
  readState: chain.readState,
  send: (action, id) => SENDERS[action](id),
  outcomeOf: chain.outcomeOf,
  now: () => new Date(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** The time, in milliseconds, before which each block is not called again after a denial or a refusal. */
let backoffUntil = new Map<number, number>();

/**
 * Replaces the chain calls, the clock, or the wait between retries. Tests use it to feed fakes. It also clears the
 * backoff, so each test starts with none.
 */
export function useAgentDeps(next: Partial<AgentDeps>): void {
  deps = { ...deps, ...next };
  backoffUntil = new Map();
}

/** A denied or refused call waits this long before its block is called again. Each call costs a fee. */
export const DENIAL_BACKOFF_MS = 15 * 60_000;
/** The loop checks the contract's rules this far in the past, so no call goes out in the seconds around a deadline. */
export const CALL_MARGIN_MS = 30_000;
const RETRIES = 3;
const RETRY_MS = 500;
/** Blocks the payee has not delivered yet. A delivered block's due date only closed the delivery window. */
const UNPAID: Status[] = ['Created', 'Accepted'];
/** Statuses where the contract has paid, refunded, or split the block. Nothing more is sent for them. */
const FINAL: Status[] = ['Released', 'Refunded', 'Split'];
/** The outcome event each action logs for its block. */
const LOGGED: Record<Action, Array<'Released' | 'Refunded' | 'Split'>> = {
  release: ['Released'],
  settle: ['Refunded', 'Split'],
  cancel: ['Refunded'],
};
const RESULTS = { Released: 'released', Refunded: 'refunded', Split: 'split' } as const;

/**
 * The call the loop should make for a block at a time, or null. This mirrors the contract's rules, so the loop does not
 * send a call the contract would refuse. The contract still decides: a cap it enforces comes back as a denial.
 */
export function eligibility(block: Block, state: ContractState, now: Date): Action | null {
  const t = now.getTime();
  if (state.pausedUntil !== null && t < state.pausedUntil.getTime()) return null;
  switch (block.status) {
    case 'Approved':
      return 'release';
    case 'Created':
    case 'Accepted':
      return t >= block.due.getTime() ? 'cancel' : null;
    case 'Delivered':
      return deliveredAction(block, t);
    default:
      return null;
  }
}

/** The call for a delivered block. A filed appeal decides it; without one, the first ruling does. */
function deliveredAction(block: Block, t: number): Action | null {
  const { appeal, ruling } = block;
  if (appeal) {
    if (appeal.outcome === 'Accepted') return 'release';
    if (appeal.outcome === 'Rejected') return 'settle';
    return t >= appeal.deadline.getTime() ? 'settle' : null;
  }
  if (ruling) {
    if (t < ruling.windowEnd.getTime()) return null;
    if (ruling.outcome === 'Accepted') return 'release';
    return ruling.outcome === 'Rejected' ? 'settle' : null;
  }
  return block.decisionDeadline !== null && t >= block.decisionDeadline.getTime() ? 'settle' : null;
}

/** Makes each call that is due and not in backoff, and returns what each call did. */
export async function runReleaseOnce(): Promise<ReleaseOutcome[]> {
  const state = await deps.readState();
  const now = deps.now();
  const checkedAt = new Date(now.getTime() - CALL_MARGIN_MS);
  const outcomes: ReleaseOutcome[] = [];
  for (const block of state.blocks) {
    const action = eligibility(block, state, checkedAt);
    if (action === null) continue;
    if (now.getTime() < (backoffUntil.get(block.id) ?? 0)) continue;
    outcomes.push(await act(block.id, action));
  }
  return outcomes;
}

type Sent = { txHash: string } | { outcome: ReleaseOutcome };

async function act(id: number, action: Action): Promise<ReleaseOutcome> {
  const sent = await send(id, action);
  if ('outcome' in sent) return sent.outcome;
  return judge(id, action, sent.txHash);
}

/** Sends the call. A transient error is retried. A refusal by the node is not, and it starts the block's backoff. */
async function send(id: number, action: Action): Promise<Sent> {
  for (let retry = 0; ; retry++) {
    try {
      return { txHash: await deps.send(action, id) };
    } catch (error) {
      if (error instanceof ChainRejected) {
        // The node refused the call. An earlier attempt may already have settled the block, so read it again.
        backOff(id);
        const status = await statusOf(id);
        if (status !== undefined && FINAL.includes(status)) return { outcome: { id, action, outcome: 'already done' } };
        return { outcome: { id, action, outcome: 'failed', reason: error.message } };
      }
      if (retry === RETRIES) return { outcome: { id, action, outcome: 'failed', reason: messageOf(error) } };
      await deps.sleep(RETRY_MS * 2 ** retry);
    }
  }
}

/** Reads what a finalized call did from the events it logged. A denial starts the block's backoff. */
async function judge(id: number, action: Action, txHash: string): Promise<ReleaseOutcome> {
  let outcome: CallOutcome;
  try {
    outcome = await deps.outcomeOf(txHash);
  } catch (error) {
    return { id, action, outcome: 'failed', reason: `could not read the outcome of ${txHash}: ${messageOf(error)}`, txHash };
  }
  if (!outcome.ok) {
    backOff(id);
    return { id, action, outcome: 'denied', reason: outcome.reason, txHash };
  }
  const result = resultOf(outcome.events, id, action);
  if (result !== undefined) return { id, action, outcome: result, txHash };
  return { id, action, outcome: 'failed', reason: `the call logged no ${LOGGED[action].join(' or ')} of block ${id}`, txHash };
}

/** The result of the event the call logged for the block, or undefined when the call logged none. */
function resultOf(events: ContractEventData[], id: number, action: Action): 'released' | 'refunded' | 'split' | undefined {
  for (const event of events) {
    if (event.name !== 'Released' && event.name !== 'Refunded' && event.name !== 'Split') continue;
    if (event.id === id && LOGGED[action].includes(event.name)) return RESULTS[event.name];
  }
  return undefined;
}

function backOff(id: number): void {
  backoffUntil.set(id, deps.now().getTime() + DENIAL_BACKOFF_MS);
}

async function statusOf(id: number): Promise<Status | undefined> {
  return (await deps.readState()).blocks.find((block) => block.id === id)?.status;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A block is overdue when its due date has passed and it is not yet approved for release. */
export function isOverdue(block: Block, now: Date): boolean {
  return UNPAID.includes(block.status) && block.due.getTime() < now.getTime();
}

/** Blocks past their due date that are not yet approved. */
export async function overdueBlocks(now: Date): Promise<Block[]> {
  const { blocks } = await deps.readState();
  return blocks.filter((block) => isOverdue(block, now));
}
