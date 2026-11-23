import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REGISTRY_URL, checkBadge } from '../src/badge.ts';

// Checks against the live Concordium Agent Registry on testnet. Read-only.
// Run by hand with `npm run test:live`; plain `npm test` skips these checks.
const skip = process.env.LIVE_CHECKS === '1' ? false : 'run by hand with npm run test:live';

// A valid testnet badge (another team's agent) and our own badge, which has no agent card yet.
const BADGES = ['JyP9TwhskJ6cKHDzW23Yj', 'JyP9VsLzkvyGx1Ti9UY4V'];

test('checkBadge agrees with the registry answer for each badge', { skip }, async (t) => {
  for (const id of BADGES) {
    const response = await fetch(`${REGISTRY_URL}/v1/badge-check/${id}`);
    assert.equal(response.status, 200, `registry status for ${id}`);
    const answer = await response.json();
    const expected = answer.badge_valid === true && answer.network === 'testnet' && answer.on_chain?.status === 'Active';
    const result = await checkBadge(id);
    assert.equal(result.valid, expected, `valid for ${id}`);
    const reason = result.reason ? `, reason: ${result.reason}` : '';
    t.diagnostic(
      `${id}: registry badge_valid ${answer.badge_valid}, network ${answer.network}, ` +
        `on-chain status ${answer.on_chain?.status}; checkBadge valid ${result.valid}${reason}`,
    );
  }
});
