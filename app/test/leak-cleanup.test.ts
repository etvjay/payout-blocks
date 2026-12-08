import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

// Runs one test file with TMPDIR set to an empty folder, so every folder that file creates lands there
function runWithScratchTmp(file: string, prefix: string): void {
  const scratch = mkdtempSync(join(tmpdir(), 'pb-cleanup-check-'));
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: scratch };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, ['--import', 'tsx', '--test', join(import.meta.dirname, file)], {
      cwd: join(import.meta.dirname, '..'),
      env,
      encoding: 'utf8',
    });
    assert.equal(run.status, 0, `${file} failed:\n${run.stdout}${run.stderr}`);
    assert.deepEqual(readdirSync(scratch).filter((name) => name.startsWith(prefix)), []);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

test('the model tests leave no pb-key folder behind', () => {
  runWithScratchTmp('model.test.ts', 'pb-key-');
});

test('the judgment retention tests leave no pb-retention folder behind', () => {
  runWithScratchTmp('judgment-retention.test.ts', 'pb-retention-');
});
