import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { TOOLS_REPO } from '../lib/repo-root.ts';
import { memoryUsedMb, projectConfig, TYPECHECK_PROJECTS, typecheckVerdict } from './typecheck.ts';

/** The files tsc reads a config as naming, each as a full path. */
function filesOf(config: string): readonly string[] {
  const path = join(TOOLS_REPO, config);
  const parsed = ts.getParsedCommandLineOfConfigFile(path, undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (problem) => assert.fail(ts.flattenDiagnosticMessageText(problem.messageText, '\n')),
  });
  assert.ok(parsed !== undefined, `tsc read no config at ${path}`);
  assert.deepEqual(parsed.errors.map((error) => ts.flattenDiagnosticMessageText(error.messageText, '\n')), []);
  return parsed.fileNames.map((file) => resolve(file));
}

const diagnostics = (kilobytes: number): string => `Files:            12\nMemory used:  ${kilobytes}K\nTotal time:    1.00s\n`;

describe('TYPECHECK_PROJECTS', () => {
  it('check every file of tsconfig.json once: none is left unchecked, and none is loaded as source by two runs', () => {
    const checked = TYPECHECK_PROJECTS.flatMap((project) => filesOf(projectConfig(project)));
    assert.deepEqual([...checked].sort(), [...filesOf('tsconfig.json')].sort());
  });

  it('are every config of the folder, so a new one cannot be left out', () => {
    const configs = readdirSync(join(TOOLS_REPO, 'tools/ci/typecheck')).map((file) => `tools/ci/typecheck/${file}`);
    assert.deepEqual(configs.sort(), TYPECHECK_PROJECTS.map(projectConfig).sort());
  });
});

describe('memoryUsedMb', () => {
  it("reads the memory line of tsc's diagnostics in MB", () => {
    assert.equal(memoryUsedMb(diagnostics(1_048_576)), 1024);
    assert.equal(memoryUsedMb(diagnostics(1_048_576).replaceAll('\n', '\r\n')), 1024);
  });

  it('is undefined when the run printed none', () => {
    assert.equal(memoryUsedMb("src/a.ts(1,1): error TS2304: Cannot find name 'x'.\n"), undefined);
  });
});

describe('typecheckVerdict', () => {
  it('passes a run up to the ceiling, and names what it used', () => {
    assert.deepEqual(typecheckVerdict('src', { status: 0, stdout: diagnostics(1024 * 1400) }, 1400), { ok: true, line: 'typecheck src: passed, used 1400 MB of 1400' });
  });

  it('fails a run over the ceiling with no type error, and names the config to split', () => {
    assert.deepEqual(typecheckVerdict('specs-cli', { status: 0, stdout: diagnostics(1024 * 1401) }, 1400), {
      ok: false,
      line: 'typecheck specs-cli: FAILED, used 1401 MB of 1400: split tools/ci/typecheck/tsconfig.specs-cli.json in two rather than raise the ceiling',
    });
  });

  it('fails a run with type errors, and still names what it used', () => {
    assert.deepEqual(typecheckVerdict('src', { status: 2, stdout: diagnostics(1024 * 900) }, 1400), { ok: false, line: 'typecheck src: FAILED, exit 2, used 900 MB of 1400' });
  });

  it('fails a run a signal ended, as one out of memory is', () => {
    assert.deepEqual(typecheckVerdict('src', { status: null, stdout: '' }, 1400), { ok: false, line: 'typecheck src: FAILED, exit by a signal, named no memory' });
  });

  it('fails a passing run that names no memory, as its growth would go unseen', () => {
    assert.equal(typecheckVerdict('src', { status: 0, stdout: '' }, 1400).ok, false);
  });
});
