// The pause checks for the 72-hour pause test. The contract sets the pause end to the call time plus 72 hours, and a
// pause is in force while the time is before that end. It ends by itself. No chain calls here, so the rules are tested
// without the chain.

/** One pause, in milliseconds. The contract sets the pause end to the call time plus this. */
export const PAUSE_MS = 72 * 3_600_000;

/** How far a pause end may differ from the call time plus PAUSE_MS: the gap between the chain's clock and this one. */
const PAUSE_END_TOLERANCE_MS = 10 * 60_000;

/** The reasons a new pause cannot be planned now. An empty list means it can go ahead. */
export function pausePlanProblems(pausedUntil: Date | null, now: Date): string[] {
  if (pausedUntil !== null && now < pausedUntil) {
    return [`the contract is already paused until ${pausedUntil.toISOString()}`];
  }
  return [];
}

/** Whether a pause end is 72 hours after the moment the call was sent, within the tolerance. */
export function pauseEndOk(until: Date, sentAt: Date): boolean {
  return Math.abs(until.getTime() - (sentAt.getTime() + PAUSE_MS)) <= PAUSE_END_TOLERANCE_MS;
}

/** Whether a pause is in force at `now`, and how long it has left. */
export function pauseStatus(pausedUntil: Date | null, now: Date): { paused: boolean; remainingMs: number } {
  if (pausedUntil === null || now >= pausedUntil) return { paused: false, remainingMs: 0 };
  return { paused: true, remainingMs: pausedUntil.getTime() - now.getTime() };
}
