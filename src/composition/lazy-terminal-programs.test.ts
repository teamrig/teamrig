import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadedClosure } from '../testing/import-closure.ts';
import type { ProgramResult } from '../core/program-runner.ts';
import { lazyTerminalPrograms, nodeLazyTerminalPrograms } from './lazy-terminal-programs.ts';
import type { TerminalPrograms } from './terminal-kit.ts';

const RESULT: ProgramResult = { end: { kind: 'exited', code: 0 }, stdout: 'ok', stderr: '' };

function counted(): { readonly programs: TerminalPrograms; readonly loads: () => number; readonly fail: (times: number) => void } {
  let loads = 0;
  let failures = 0;
  const real: TerminalPrograms = { stage: async (_bytes, sha256, name) => `/staged/${sha256}/${name}`, run: async () => RESULT };
  const programs = lazyTerminalPrograms(async () => {
    loads += 1;
    if (failures > 0) {
      failures -= 1;
      throw new Error('load failed');
    }
    return real;
  });
  return { programs, loads: () => loads, fail: (times) => { failures = times; } };
}

describe('lazyTerminalPrograms (T6351)', () => {
  it('loads nothing until the first stage or run, then loads once for both', async () => {
    const { programs, loads } = counted();
    assert.equal(loads(), 0);
    assert.equal(await programs.stage(new Uint8Array(), 'abc', 'kit'), '/staged/abc/kit');
    assert.deepEqual(await programs.run({ program: 'kit', args: [] }), RESULT);
    assert.equal(loads(), 1);
  });

  it('tries a failed load again at the next use', async () => {
    const { programs, loads, fail } = counted();
    fail(1);
    await assert.rejects(programs.run({ program: 'kit', args: [] }), /load failed/);
    assert.deepEqual(await programs.run({ program: 'kit', args: [] }), RESULT);
    assert.equal(loads(), 2);
  });

  it("runs a program through the real kit's runner once the first run imports it", async () => {
    const result = await nodeLazyTerminalPrograms(tmpdir(), process.pid).run({ program: process.execPath, args: ['--version'] });
    assert.deepEqual(result.end, { kind: 'exited', code: 0 });
    assert.equal(result.stdout.trim(), process.version);
  });

  it("keeps the terminal kit out of the CLI's process adapter, which every hook loads", () => {
    const entry = fileURLToPath(new URL('../cli/node-main.ts', import.meta.url));
    const loaded = loadedClosure(entry, dirname(dirname(entry)), (file) => readFileSync(file, 'utf8'));
    assert.ok(loaded.includes('cli/node-main.ts'));
    assert.deepEqual(['composition/terminal-kit.ts', 'conformance/index.ts'].filter((file) => loaded.includes(file)), []);
  });
});
