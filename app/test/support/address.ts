import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// Independent decode of a Concordium account address, so tests do not reuse the SDK's decoder:
// base58check of one version byte (1), 32 address bytes, and a 4-byte double-SHA-256 checksum.
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58Decode(text: string): Buffer {
  let value = 0n;
  for (const ch of text) {
    const digit = ALPHABET.indexOf(ch);
    assert.ok(digit >= 0, `bad base58 character ${ch}`);
    value = value * 58n + BigInt(digit);
  }
  const bytes: number[] = [];
  while (value > 0n) {
    bytes.unshift(Number(value % 256n));
    value /= 256n;
  }
  for (const ch of text) {
    if (ch !== '1') break;
    bytes.unshift(0);
  }
  return Buffer.from(bytes);
}

/** The 32 raw bytes of a base58 account address. Fails the test when the checksum does not match. */
export function rawAddress(text: string): Buffer {
  const decoded = base58Decode(text);
  assert.equal(decoded.length, 37, 'version byte, 32 address bytes, 4 checksum bytes');
  const payload = decoded.subarray(0, 33);
  const checksum = createHash('sha256').update(createHash('sha256').update(payload).digest()).digest().subarray(0, 4);
  assert.deepEqual(decoded.subarray(33), checksum, 'checksum must match');
  return payload.subarray(1);
}
