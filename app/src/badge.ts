// Checks an agent's Verified by Concordium badge against the Concordium Agent Registry (testnet).
// Fails closed: an error, or any answer other than a clear pass, means the badge is not valid.

export const REGISTRY_URL = 'https://agent-registry-mcp.concordium.com';
const NETWORK = 'testnet';
const CACHE_MS = 60_000;
const TIMEOUT_MS = 10_000;
const BADGE_ID = /^[1-9A-HJ-NP-Za-km-z]{1,64}$/; // base58

export type BadgeResult = { valid: boolean; network: string; reason?: string; owner?: string };

type Deps = {
  fetch: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
  now: () => number;
};

let deps: Deps = {
  fetch: (url, init) => globalThis.fetch(url, init),
  now: () => Date.now(),
};

/** Only definitive answers are cached. An error is asked again on the next call. */
const cache = new Map<string, { result: BadgeResult; until: number }>();

/** Replaces the HTTP client or the clock, and empties the cache. Tests use it to feed fixtures. */
export function useBadgeDeps(next: Partial<Deps>): void {
  deps = { ...deps, ...next };
  cache.clear();
}

/** Checks one badge. Never throws: any failure is a result with valid set to false. */
export async function checkBadge(agentId: string): Promise<BadgeResult> {
  if (!BADGE_ID.test(agentId)) return { valid: false, network: 'unknown', reason: 'the agent id is not a badge id' };
  const now = deps.now();
  const cached = cache.get(agentId);
  if (cached && cached.until > now) return cached.result;
  let result: BadgeResult;
  try {
    result = judge(await fetchAnswer(agentId));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { valid: false, network: 'unknown', reason: `the registry check failed: ${reason}` };
  }
  cache.set(agentId, { result, until: now + CACHE_MS });
  return result;
}

/** The registry answers 400 when it cannot read the id as a badge id or an account address. */
const NOT_A_BADGE_ID = { notABadgeId: true } as const;

async function fetchAnswer(agentId: string): Promise<unknown> {
  const response = await deps.fetch(`${REGISTRY_URL}/v1/badge-check/${agentId}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 400) return NOT_A_BADGE_ID;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

type Answer = {
  badge_valid?: unknown;
  network?: unknown;
  on_chain?: { status?: unknown; owner_account?: unknown } | null;
  issues?: Array<{ message?: unknown }>;
};

/** The rule: valid only when the badge is valid, it is on testnet, and its agent is Active. */
function judge(answer: unknown): BadgeResult {
  if (answer === NOT_A_BADGE_ID) return { valid: false, network: 'unknown', reason: 'the registry does not recognise this as a badge id' };
  if (typeof answer !== 'object' || answer === null) throw new Error('the answer is not an object');
  const fields = answer as Answer;
  if (typeof fields.network !== 'string') throw new Error('the answer has no network');
  if (typeof fields.badge_valid !== 'boolean') throw new Error('the answer has no badge_valid');
  const network = fields.network;
  if (network !== NETWORK) return { valid: false, network, reason: `the badge is on ${network}, not ${NETWORK}` };
  const status = fields.on_chain?.status;
  if (status !== 'Active') return { valid: false, network, reason: `the agent status is ${String(status)}, not Active` };
  if (!fields.badge_valid) {
    const issue = fields.issues?.find((item) => typeof item.message === 'string')?.message;
    return { valid: false, network, reason: typeof issue === 'string' ? issue : 'the registry says the badge is not valid' };
  }
  const owner = fields.on_chain?.owner_account;
  return typeof owner === 'string' ? { valid: true, network, owner } : { valid: true, network };
}

/**
 * Binds a valid badge to the payee account that the block names. The badge must belong to that account, so a worker
 * cannot accept with another agent's badge. Fails closed when the registry names no owner.
 */
export function boundToPayee(badge: BadgeResult, payee: string): BadgeResult {
  if (!badge.valid || badge.owner === payee) return badge;
  const { owner } = badge;
  if (owner === undefined) {
    return { valid: false, network: badge.network, reason: 'the registry names no owner account for the badge, so it cannot be tied to the payee' };
  }
  return { valid: false, network: badge.network, owner, reason: `the badge belongs to ${owner}, not to the payee ${payee}` };
}
