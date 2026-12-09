import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { AccountInfo } from '@concordium/web-sdk';
import { accountHoldsKey, buildSponsorKeyFile, publicKeyHexOf, writeSponsorKeyFile } from '../scripts/x402-sponsor-key.ts';
import { loadSponsorKey } from '../src/x402/facilitator.ts';

const SEED = '42'.repeat(64);
const ADDRESS = 'sponsor-test';

/** A file path in a fresh temp directory. The directory is removed when the test ends. */
function tempFile(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'x402-sponsor-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'x402-sponsor.key.json');
}

test('writes a file with mode 0600', (t) => {
  const file = tempFile(t);
  writeSponsorKeyFile(file, buildSponsorKeyFile(SEED, 5, ADDRESS));
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('refuses to overwrite an existing file', (t) => {
  const file = tempFile(t);
  writeFileSync(file, 'keep me');
  assert.throws(() => writeSponsorKeyFile(file, buildSponsorKeyFile(SEED, 5, ADDRESS)), /already exists/);
  assert.equal(readFileSync(file, 'utf8'), 'keep me');
});

test('derives a different key for each credential number', () => {
  const five = buildSponsorKeyFile(SEED, 5, ADDRESS).signingKeyHex;
  const four = buildSponsorKeyFile(SEED, 4, ADDRESS).signingKeyHex;
  assert.match(five, /^[0-9a-f]{64}$/);
  assert.notEqual(five, four);
});

test('the file holds only address and signingKeyHex', (t) => {
  const file = tempFile(t);
  writeSponsorKeyFile(file, buildSponsorKeyFile(SEED, 5, ADDRESS));
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(parsed).sort(), ['address', 'signingKeyHex']);
  assert.equal(parsed.address, ADDRESS);
});

test('the written file loads with loadSponsorKey', (t) => {
  const file = tempFile(t);
  const content = buildSponsorKeyFile(SEED, 5, ADDRESS);
  writeSponsorKeyFile(file, content);
  assert.deepEqual(loadSponsorKey(file), content);
});

/** An account whose credential with this number is a normal credential holding one key. Only the fields the check reads. */
function accountWith(credNumber: number, verifyKey: string): AccountInfo {
  const credential = { v: 0, value: { type: 'normal', contents: { credentialPublicKeys: { keys: { 0: { schemeId: 'Ed25519', verifyKey } }, threshold: 1 } } } };
  return { accountCredentials: { [credNumber]: credential } } as unknown as AccountInfo;
}

test('the account must hold the derived key on that credential', () => {
  const key = publicKeyHexOf(SEED, 5);
  const info = accountWith(5, key);
  assert.equal(accountHoldsKey(info, 5, key), true);
  assert.equal(accountHoldsKey(info, 4, key), false);
  assert.equal(accountHoldsKey(info, 5, publicKeyHexOf(SEED, 4)), false);
});

test('a malformed seed is refused without echoing it', () => {
  const bad = '7'.repeat(20);
  assert.throws(() => buildSponsorKeyFile(bad, 5, ADDRESS), (error: unknown) => error instanceof Error && !error.message.includes(bad));
});
