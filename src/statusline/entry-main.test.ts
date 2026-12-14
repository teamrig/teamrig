import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENTRY = fileURLToPath(new URL('./entry-main.ts', import.meta.url));

/** Runs the real entry script with `args` and `input`, in a temp folder holding an empty kit home and host config. */
function runEntry(args: readonly string[], input: string): { readonly status: number | null; readonly stdout: string; readonly stderr: string } {
  const root = mkdtempSync(join(tmpdir(), 'teamrig-entry-main-'));
  try {
    const kitHome = join(root, 'kit');
    const configDir = join(root, 'config');
    mkdirSync(kitHome);
    mkdirSync(configDir);
    const result = spawnSync(process.execPath, [ENTRY, ...args], {
      input,
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_CONFIG_DIR: configDir, TEAMRIG_HOME: kitHome, TEAMRIG_TEAM: 'app' },
      cwd: root,
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('status line entry script', () => {
  it('with --pass and input naming no session, runs the full command in its own process, which passes the input on', () => {
    const result = runEntry(['--pass'], '{"model":{}}\n');
    assert.deepEqual([result.status, result.stdout], [0, '{"model":{}}\n']);
  });

  it('exits 0 even when the full command refuses an argument, so the launcher never runs it a second time', () => {
    const result = runEntry(['--no-such-flag'], '{"model":{}}\n');
    assert.equal(result.status, 0);
    assert.match(result.stderr, /--no-such-flag/);
  });
});
