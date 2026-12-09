import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

// The modules the paid read runs through. None of them may reach the keystore or a sponsor key.
const RECORD_MODULES = [
  '../src/x402/record.ts',
  '../src/x402/record-content.ts',
  '../src/x402/store.ts',
  '../src/x402/chain-status.ts',
  '../src/x402/facilitator-client.ts',
  '../src/server.ts',
];
const KEY_NAMES = ['loadKeystore', 'KEYSTORE_FILE', 'accountOf', 'X402_SPONSOR_KEY_FILE', 'sponsor-key'];

test('record modules import no keystore loader and no key path', () => {
  for (const file of RECORD_MODULES) {
    const source = read(file);
    for (const name of KEY_NAMES) {
      assert.equal(source.includes(name), false, `${file} names ${name}`);
    }
  }
});

test('the facilitator listens on 127.0.0.1 only', () => {
  assert.match(read('../src/x402-facilitator-main.ts'), /\.listen\(X402_FACILITATOR_PORT, '127\.0\.0\.1'/);
});
