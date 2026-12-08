import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loopsToStart, releaseLoopOn } from '../src/loops.ts';

const release = async () => {};
const sync = async () => {};
const retention = async () => {};
const LOOPS = { release, sync, retention };

test('the release loop runs when RELEASE_LOOP is unset', () => {
  assert.deepEqual(loopsToStart(LOOPS, releaseLoopOn(undefined)), [release, sync, retention]);
});

test('the release loop runs when RELEASE_LOOP is on', () => {
  assert.deepEqual(loopsToStart(LOOPS, releaseLoopOn('on')), [release, sync, retention]);
});

test('RELEASE_LOOP=off starts the sync and retention loops and no release loop', () => {
  assert.deepEqual(loopsToStart(LOOPS, releaseLoopOn('off')), [sync, retention]);
});

test('any other RELEASE_LOOP value is refused, so a typo cannot leave releases on', () => {
  for (const value of ['OFF', 'off ', '0', 'false', '']) {
    assert.throws(() => releaseLoopOn(value), /RELEASE_LOOP must be "on" or "off"/);
  }
});
