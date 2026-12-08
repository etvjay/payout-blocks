// The background loops that main.ts starts. RELEASE_LOOP=off turns the release loop off. The server then sends no release,
// settlement, or refund of an expired block on its own.

/** One pass of a background loop. */
export type Tick = () => Promise<void>;

/**
 * Reads RELEASE_LOOP. Unset or "on" keeps the release loop, and "off" turns it off. Any other value is refused, so a typo
 * cannot leave releases on.
 */
export function releaseLoopOn(value: string | undefined): boolean {
  if (value === undefined || value === 'on') return true;
  if (value === 'off') return false;
  throw new Error(`RELEASE_LOOP must be "on" or "off", not "${value}"`);
}

/**
 * The loops to start, in order. Without the release loop, the server sends no release, settlement, or refund on its own.
 */
export function loopsToStart(
  { release, sync, retention }: { release: Tick; sync: Tick; retention: Tick },
  releaseOn: boolean,
): Tick[] {
  return releaseOn ? [release, sync, retention] : [sync, retention];
}
