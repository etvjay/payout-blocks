import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

// Runs the upload tests with TMPDIR set to an empty folder, so every folder they create lands there
test('upload tests leave no upload folder behind', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'pb-cleanup-check-'));
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: scratch };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, ['--import', 'tsx', '--test', join(import.meta.dirname, 'uploads.test.ts')], {
      cwd: join(import.meta.dirname, '..'),
      env,
      encoding: 'utf8',
    });
    assert.equal(run.status, 0, `upload tests failed:\n${run.stdout}${run.stderr}`);
    assert.deepEqual(readdirSync(scratch).filter((name) => name.startsWith('pb-uploads-')), []);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
