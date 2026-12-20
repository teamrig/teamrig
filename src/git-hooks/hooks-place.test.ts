import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { GitRun, GitRunner } from '../core/git-run.ts';
import { gitHooksOf, hooksPlaceOf } from './hooks-place.ts';

const REPO = resolve('/', 'r', 'wt');

/** A git that answers each call by its words joined with spaces, in turn; a call with no answer left fails the spec. */
function scriptedGit(answers: Record<string, readonly GitRun[]>): { run: GitRunner; calls: string[] } {
  const calls: string[] = [];
  const left = new Map(Object.entries(answers).map(([words, runs]) => [words, [...runs]]));
  const run: GitRunner = (_dir, args) => {
    const words = args.join(' ');
    calls.push(words);
    const next = left.get(words)?.shift();
    assert.ok(next !== undefined, `no answer for git ${words}`);
    return next;
  };
  return { run, calls };
}

const said = (stdout: string): GitRun => ({ status: 0, stdout, stderr: '' });
const UNSET: GitRun = { status: 1, stdout: '', stderr: '' };

describe('hooksPlaceOf', () => {
  it("is the common git folder's hooks, so a worktree gets its main repository's folder", () => {
    const { run } = scriptedGit({ 'config --get core.hooksPath': [UNSET], 'rev-parse --git-common-dir': [said('../main/.git\n')] });
    assert.deepEqual(hooksPlaceOf(run, REPO), { kind: 'git', dir: join(resolve(REPO, '../main/.git'), 'hooks') });
  });

  it('is elsewhere, at the folder git runs hooks from, when core.hooksPath is set', () => {
    const { run } = scriptedGit({ 'config --get core.hooksPath': [said('.husky/_\n')], 'rev-parse --git-path hooks': [said('.husky/_\n')] });
    assert.deepEqual(hooksPlaceOf(run, REPO), { kind: 'elsewhere', dir: resolve(REPO, '.husky/_') });
  });

  it('is unreadable, with git\'s reason, when git reads no repository there', () => {
    const { run } = scriptedGit({ 'config --get core.hooksPath': [UNSET], 'rev-parse --git-common-dir': [{ status: 128, stdout: '', stderr: 'fatal: not a git repository\n' }] });
    assert.deepEqual(hooksPlaceOf(run, REPO), { kind: 'unreadable', reason: 'git rev-parse --git-common-dir exited 128: fatal: not a git repository' });
  });

  it('is unreadable when the config read fails other than unset, never taken for no core.hooksPath', () => {
    const { run } = scriptedGit({ 'config --get core.hooksPath': [{ status: 3, stdout: '', stderr: '' }] });
    assert.deepEqual(hooksPlaceOf(run, REPO), { kind: 'unreadable', reason: 'git config --get core.hooksPath exited 3' });
  });

  it('asks a stalled query again once, and is unreadable when git stalls twice', () => {
    const stalled: GitRun = { status: null, stdout: '', stderr: '', unanswered: 'stopped by SIGTERM' };
    const again = scriptedGit({ 'config --get core.hooksPath': [stalled, UNSET], 'rev-parse --git-common-dir': [said('.git')] });
    assert.deepEqual(hooksPlaceOf(again.run, REPO), { kind: 'git', dir: join(REPO, '.git', 'hooks') });
    const twice = scriptedGit({ 'config --get core.hooksPath': [stalled, stalled] });
    assert.deepEqual(hooksPlaceOf(twice.run, REPO), { kind: 'unreadable', reason: 'git config --get core.hooksPath stopped by SIGTERM' });
  });

  it('is unreadable when git prints no folder for a set core.hooksPath', () => {
    const { run } = scriptedGit({ 'config --get core.hooksPath': [said('x')], 'rev-parse --git-path hooks': [said('\n')] });
    assert.deepEqual(hooksPlaceOf(run, REPO), { kind: 'unreadable', reason: 'git rev-parse --git-path hooks exited 0' });
  });
});

describe('gitHooksOf', () => {
  it('reads the hooks place through the git runner it was given', async () => {
    const { run, calls } = scriptedGit({ 'config --get core.hooksPath': [UNSET], 'rev-parse --git-common-dir': [said('.git\n')] });
    assert.deepEqual(await gitHooksOf(run).place(REPO), { kind: 'git', dir: join(REPO, '.git', 'hooks') });
    assert.deepEqual(calls, ['config --get core.hooksPath', 'rev-parse --git-common-dir']);
  });
});

describe('gitHooksOf modes', () => {
  it('reads and sets a file\'s permission bits, and reports a missing file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hooks-place-'));
    try {
      const hooks = gitHooksOf(scriptedGit({}).run);
      const script = join(dir, 'pre-commit');
      await writeFile(script, '#!/bin/sh\n');
      assert.equal(await hooks.setMode(script, 0o755), true);
      const mode = await hooks.mode(script);
      // Windows keeps only the owner's write bit, so the mode read back is the one it shows for any writable file.
      assert.equal(mode, process.platform === 'win32' ? 0o666 : 0o755);
      assert.equal(await hooks.mode(join(dir, 'missing')), undefined);
      assert.equal(await hooks.setMode(join(dir, 'missing'), 0o755), false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
