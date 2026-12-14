import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { EXIT_USAGE } from '../lib/exit.ts';

const CLI = fileURLToPath(new URL('./kit-gate-cli.ts', import.meta.url));

describe('kit-gate-cli', () => {
  const folder = mkdtempSync(join(tmpdir(), 'kit-gate-cli-'));
  after(() => rmSync(folder, { recursive: true, force: true }));

  it('refuses a pins file that lists no release, before it clones or installs anything', () => {
    const pins = join(folder, 'pins.json');
    writeFileSync(pins, '{"from":[]}\n');
    const result = spawnSync(process.execPath, [CLI, '--pins', pins], { encoding: 'utf8' });
    assert.equal(result.status, EXIT_USAGE, result.stderr);
    assert.equal(result.stdout, 'kit-gate: kit-gate.json lists no "from" releases\n');
  });
});
