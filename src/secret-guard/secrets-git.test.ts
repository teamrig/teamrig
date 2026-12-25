import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { constants } from 'node:os';
import { join } from 'node:path';
import { TempRepo } from '../../tools/lib/temp-repo.ts';
import type { GitRead } from '../core/git-run.ts';
import { STEP_PRIORITY } from '../core/priority.ts';
import { FakePriorities } from '../testing/fake-priorities.ts';
import { STAGED } from './commit-scan.ts';
import { PUBLIC_KEY_MAX_BYTES } from './public-key.ts';
import { GUARD_TIMEOUTS, MAX_TAG_DEPTH, gitSecrets, spawnIn, type GitSpawn, type GitTimeouts, type SpawnedGit } from './secrets-git.ts';

/** Runs git in the repo under `env`, as a hook's git would, and fails the test when it fails. */
function gitIn(repo: TempRepo, env: NodeJS.ProcessEnv, ...args: readonly string[]): void {
  const result = spawnSync('git', args, { cwd: repo.dir, env, encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
}

/**
 * Room for each real git read here, far past the guard's own timeouts: under the full gate on a loaded host a read
 * took longer than those, and the spec read the guard's fail-closed undefined (#1261).
 */
const SPEC_TIMEOUTS: GitTimeouts = { queryMs: 120_000, patchMs: 120_000 };

/** What `read` answered; a read git failed fails the test with its reason. */
function valueOf<T>(read: GitRead<T>): T {
  if (!read.ok) {
    throw new Error(`git failed the read: ${read.reason}`);
  }
  return read.value;
}

const printed = (stdout: string): SpawnedGit => ({ status: 0, signal: null, stdout, stderr: '' });
const refused = (status: number, stderr: string): SpawnedGit => ({ status, signal: null, stdout: '', stderr });
const STALLED: SpawnedGit = { error: Object.assign(new Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT' }), status: null, signal: 'SIGTERM', stdout: '', stderr: '' };

/** A git that ends as `ends` say, in order, and the words of each run it was asked for. */
function scripted(...ends: readonly SpawnedGit[]): { readonly spawn: GitSpawn; readonly asked: string[] } {
  const asked: string[] = [];
  const spawn: GitSpawn = (_dir, args) => {
    const end = ends[asked.length];
    asked.push(args.join(' '));
    assert.ok(end !== undefined, `one git run too many: ${asked.join(', ')}`);
    return end;
  };
  return { spawn, asked };
}

const slashed = (path: string | undefined): string | undefined => path?.replaceAll('\\', '/');

describe('gitSecrets', () => {
  it('reads what the staged change adds from the top folder, before the first commit and with diff.relative set', () => {
    const repo = new TempRepo('secrets-staged').init();
    try {
      const git = gitSecrets(repo.env, SPEC_TIMEOUTS);
      repo.write('top.txt', 'first\n');
      repo.git('add', 'top.txt');
      assert.deepEqual(valueOf(git.staged(repo.dir)), { paths: ['top.txt'], lines: [{ file: 'top.txt', line: 1, text: 'first' }] });
      repo.git('commit', '-q', '-m', 'base');
      repo.git('config', 'diff.relative', 'true');
      repo.write('top.txt', 'first\nsecond\n');
      repo.write('src/app.txt', 'one\n');
      repo.git('add', '-A');
      assert.deepEqual(valueOf(git.staged(join(repo.dir, 'src'))), {
        paths: ['src/app.txt', 'top.txt'],
        lines: [
          { file: 'src/app.txt', line: 1, text: 'one' },
          { file: 'top.txt', line: 2, text: 'second' },
        ],
      });
      assert.equal(slashed(valueOf(git.root(join(repo.dir, 'src')))), slashed(repo.dir));
    } finally {
      repo.remove();
    }
  });

  it("reads a file as the index or a commit holds it, never the disk's copy, and nothing past the key cap (#875)", () => {
    const repo = new TempRepo('secrets-blob').init();
    try {
      const git = gitSecrets(repo.env, SPEC_TIMEOUTS);
      repo.write('keys/a.pub.pem', 'committed\n');
      repo.git('add', 'keys/a.pub.pem');
      repo.git('commit', '-q', '-m', 'key');
      const sha = repo.git('rev-parse', 'HEAD').trim();
      repo.write('keys/a.pub.pem', 'staged\n');
      repo.git('add', 'keys/a.pub.pem');
      repo.write('keys/a.pub.pem', 'on disk\n');
      repo.write('big.pub.pem', 'x'.repeat(PUBLIC_KEY_MAX_BYTES + 1));
      repo.write('cap.pub.pem', 'x'.repeat(PUBLIC_KEY_MAX_BYTES));
      repo.git('add', 'big.pub.pem', 'cap.pub.pem');
      assert.equal(git.blob(join(repo.dir, 'keys'), STAGED, 'keys/a.pub.pem'), 'staged\n');
      assert.equal(git.blob(repo.dir, sha, 'keys/a.pub.pem'), 'committed\n');
      assert.equal(git.blob(repo.dir, STAGED, 'big.pub.pem')?.length, undefined, 'past the cap');
      assert.equal(git.blob(repo.dir, STAGED, 'cap.pub.pem')?.length, PUBLIC_KEY_MAX_BYTES, 'at the cap');
      assert.equal(git.blob(repo.dir, STAGED, 'gone.pub.pem'), undefined);
      assert.equal(git.blob(repo.dir, 'HEAD', 'keys/a.pub.pem'), undefined, 'a full commit id only');
    } finally {
      repo.remove();
    }
  });

  it("reads the index a hook's GIT_INDEX_FILE names, as `git commit -a` stages into a temporary one", () => {
    const repo = new TempRepo('secrets-index').init();
    try {
      repo.write('kept.txt', 'kept\n');
      repo.git('add', 'kept.txt');
      repo.git('commit', '-q', '-m', 'base');
      const hookEnv = { ...repo.env, GIT_INDEX_FILE: join(repo.outside, 'next-index') };
      gitIn(repo, hookEnv, 'read-tree', 'HEAD');
      repo.write('kept.txt', 'kept\nadded\n');
      gitIn(repo, hookEnv, 'add', 'kept.txt');
      assert.deepEqual(valueOf(gitSecrets(hookEnv, SPEC_TIMEOUTS).staged(repo.dir)), { paths: ['kept.txt'], lines: [{ file: 'kept.txt', line: 2, text: 'added' }] });
      assert.deepEqual(valueOf(gitSecrets(repo.env, SPEC_TIMEOUTS).staged(repo.dir)), { paths: [], lines: [] });
    } finally {
      repo.remove();
    }
  });

  it('lists the commits of a range with their messages and adds, the first commit too, and knows which commits it holds', () => {
    const repo = new TempRepo('secrets-log').init();
    try {
      const git = gitSecrets(repo.env, SPEC_TIMEOUTS);
      repo.write('a.txt', 'one\n');
      repo.git('add', 'a.txt');
      repo.git('commit', '-q', '-m', 'first');
      const first = repo.git('rev-parse', 'HEAD').trim();
      repo.write('a.txt', 'one\ntwo\n');
      repo.git('commit', '-q', '-a', '-m', 'second\n\nbody line');
      const second = repo.git('rev-parse', 'HEAD').trim();
      assert.deepEqual(valueOf(git.commits(repo.dir, { kind: 'after', base: first, tip: second })), [
        { sha: second, message: 'second\n\nbody line\n', paths: ['a.txt'], lines: [{ file: 'a.txt', line: 2, text: 'two' }] },
      ]);
      repo.git('config', 'log.showRoot', 'false');
      const unpushed = valueOf(git.commits(repo.dir, { kind: 'unpushed', tip: second, remote: 'origin' }));
      assert.deepEqual(
        unpushed.map(({ sha, lines }) => ({ sha, lines })),
        [
          { sha: second, lines: [{ file: 'a.txt', line: 2, text: 'two' }] },
          { sha: first, lines: [{ file: 'a.txt', line: 1, text: 'one' }] },
        ],
      );
      assert.equal(git.isCommit(repo.dir, second), true);
      assert.equal(git.isCommit(repo.dir, 'f'.repeat(40)), false);
      assert.equal(git.isCommit(repo.dir, '--all'), false);
    } finally {
      repo.remove();
    }
  });

  it("lists what a merge's resolution added past git's own merge of its parents, and nothing for a clean merge", () => {
    const repo = new TempRepo('secrets-merge').init();
    try {
      const git = gitSecrets(repo.env, SPEC_TIMEOUTS);
      repo.write('a.txt', 'base\n');
      repo.git('add', 'a.txt');
      repo.git('commit', '-q', '-m', 'base');
      const base = repo.git('rev-parse', 'HEAD').trim();
      repo.git('checkout', '-q', '-b', 'side');
      repo.write('a.txt', 'side\n');
      repo.git('commit', '-q', '-a', '-m', 'side');
      repo.git('checkout', '-q', '-');
      repo.write('a.txt', 'main\n');
      repo.git('commit', '-q', '-a', '-m', 'main');
      const conflict = spawnSync('git', ['merge', '-q', 'side'], { cwd: repo.dir, env: repo.env, encoding: 'utf8' });
      assert.equal(conflict.status, 1, 'the two sides conflict');
      repo.write('a.txt', 'main\nside\nresolved extra\n');
      repo.git('commit', '-q', '-a', '--no-edit');
      const evil = repo.git('rev-parse', 'HEAD').trim();
      repo.git('checkout', '-q', '-b', 'clean');
      repo.write('c.txt', 'clean side\n');
      repo.git('add', 'c.txt');
      repo.git('commit', '-q', '-m', 'clean side');
      repo.git('checkout', '-q', '-');
      repo.git('merge', '-q', '--no-ff', '--no-edit', 'clean');
      const clean = repo.git('rev-parse', 'HEAD').trim();
      const merges = valueOf(git.commits(repo.dir, { kind: 'after', base, tip: clean })).filter(({ sha }) => sha === evil || sha === clean);
      assert.deepEqual(
        merges.map(({ sha, paths, lines }) => ({ sha, paths, lines })),
        [
          { sha: clean, paths: [], lines: [] },
          { sha: evil, paths: ['a.txt'], lines: [{ file: 'a.txt', line: 3, text: 'resolved extra' }] },
        ],
      );
    } finally {
      repo.remove();
    }
  });

  it("reads a tag's message and each tag it points through, outermost first, none for a commit, and fails past the depth", () => {
    const repo = new TempRepo('secrets-tags').init();
    try {
      const git = gitSecrets(repo.env, SPEC_TIMEOUTS);
      const tag = (name: string, target: string, message: string): string => {
        repo.git('-c', 'advice.nestedTag=false', 'tag', '-a', name, target, '-m', message);
        return repo.git('rev-parse', name).trim();
      };
      repo.write('a.txt', 'one\n');
      repo.git('add', 'a.txt');
      repo.git('commit', '-q', '-m', 'first');
      const head = repo.git('rev-parse', 'HEAD').trim();
      const inner = tag('v1', head, 'release one\n\nbody line');
      const outer = tag('outer', 'v1', 'outer');
      assert.deepEqual(valueOf(git.tagMessages(repo.dir, outer)), [
        { sha: outer, message: 'outer\n' },
        { sha: inner, message: 'release one\n\nbody line\n' },
      ]);
      assert.deepEqual(valueOf(git.tagMessages(repo.dir, head)), []);
      let top = outer;
      for (let depth = 3; depth <= MAX_TAG_DEPTH; depth += 1) {
        top = tag(`t${depth}`, top, `t${depth}`);
      }
      assert.equal(valueOf(git.tagMessages(repo.dir, top)).length, MAX_TAG_DEPTH);
      assert.deepEqual(git.tagMessages(repo.dir, tag('deepest', top, 'deepest')), { ok: false, reason: 'it is a tag of more than 8 tags' });
      assert.equal(git.tagMessages(repo.dir, 'f'.repeat(40)).ok, false);
      assert.deepEqual(git.tagMessages(repo.dir, '--all'), { ok: false, reason: '--all is no object id' });
    } finally {
      repo.remove();
    }
  });

  it("finds the hooks folder from any folder of the repository: the git folder's, or core.hooksPath from the top folder", () => {
    const repo = new TempRepo('secrets-hooks').init();
    try {
      const git = gitSecrets(repo.env, SPEC_TIMEOUTS);
      repo.write('src/app.txt', 'one\n');
      const sub = join(repo.dir, 'src');
      assert.equal(slashed(git.hooksDir(sub)), slashed(join(repo.dir, '.git', 'hooks')));
      repo.git('config', 'core.hooksPath', '.githooks');
      assert.equal(slashed(git.hooksDir(sub)), slashed(join(repo.dir, '.githooks')));
      const shared = join(repo.outside, 'shared-hooks');
      repo.git('config', 'core.hooksPath', shared);
      assert.equal(slashed(git.hooksDir(sub)), slashed(shared));
    } finally {
      repo.remove();
    }
  });

  it('fails closed when git does not answer in time, each read within its own timeout', () => {
    const repo = new TempRepo('secrets-slow').init();
    try {
      repo.write('a.txt', 'one\n');
      repo.git('add', 'a.txt');
      repo.git('commit', '-q', '-m', 'first');
      const head = repo.git('rev-parse', 'HEAD').trim();
      assert.ok(GUARD_TIMEOUTS.queryMs >= 5_000 && GUARD_TIMEOUTS.patchMs >= GUARD_TIMEOUTS.queryMs, 'the guard keeps its own timeouts');
      // A global config that is a pipe with no writer: git blocks opening it, as a git that never answers. Windows has
      // no such pipe to make here.
      if (process.platform !== 'win32') {
        const pipe = join(repo.outside, 'config-pipe');
        execFileSync('mkfifo', [pipe]);
        const stuck = gitSecrets({ ...repo.env, GIT_CONFIG_GLOBAL: pipe }, { queryMs: 200, patchMs: 200 });
        const slow = (words: string): unknown => ({ ok: false, reason: `git ${words} did not answer within 0.2 s, 2 tries in a row, as on a busy host: run it again` });
        const reads: readonly (readonly [() => unknown, unknown])[] = [
          [() => stuck.root(repo.dir), slow('rev-parse')],
          [() => stuck.staged(repo.dir), slow('diff')],
          [() => stuck.commits(repo.dir, { kind: 'unpushed', tip: head, remote: 'origin' }), slow('log')],
          [() => stuck.tagMessages(repo.dir, head), slow('cat-file')],
          [() => stuck.hooksDir(repo.dir), undefined],
          [() => stuck.blob(repo.dir, head, 'a.txt'), undefined],
        ];
        for (const [read, answer] of reads) {
          const started = Date.now();
          assert.deepEqual(read(), answer);
          const took = Date.now() - started;
          assert.ok(took >= 300 && took < 5_000, `gave up after two tries of its own timeout, not the guard's: ${took} ms`);
        }
        assert.equal(stuck.isCommit(repo.dir, head), false);
      }
    } finally {
      repo.remove();
    }
  });

  it('takes a read at normal priority under a lowered step, then goes back below normal (T7966)', () => {
    const repo = new TempRepo('secrets-priority').init();
    try {
      const priorities = new FakePriorities(new Map([[process.pid, STEP_PRIORITY]]));
      assert.equal(slashed(valueOf(gitSecrets(repo.env, SPEC_TIMEOUTS, spawnIn(repo.env, priorities)).root(repo.dir))), slashed(repo.dir));
      assert.deepEqual(priorities.sets, [[process.pid, constants.priority.PRIORITY_NORMAL], [process.pid, STEP_PRIORITY]]);
    } finally {
      repo.remove();
    }
  });

  it('reads nothing outside a repository, so the scan fails closed', () => {
    const repo = new TempRepo('secrets-none');
    try {
      const git = gitSecrets(repo.env, SPEC_TIMEOUTS);
      const root = git.root(repo.outside);
      assert.match(root.ok ? root.value : root.reason, /^git rev-parse: fatal: not a git repository/);
      assert.equal(git.staged(repo.outside).ok, false);
      assert.equal(git.hooksDir(repo.outside), undefined);
      assert.equal(git.commits(repo.outside, { kind: 'unpushed', tip: 'f'.repeat(40), remote: 'origin' }).ok, false);
      assert.equal(git.tagMessages(repo.outside, 'f'.repeat(40)).ok, false);
    } finally {
      repo.remove();
    }
  });

  it('asks a read git stalled on once more and takes the second answer (T7611)', () => {
    const git = scripted(STALLED, printed('/repo\n'), STALLED, printed('commit\n'));
    const reads = gitSecrets({}, GUARD_TIMEOUTS, git.spawn);
    assert.deepEqual(reads.root('.'), { ok: true, value: '/repo' });
    assert.deepEqual(reads.tagMessages('.', 'ab12'), { ok: true, value: [] });
    assert.deepEqual(git.asked, ['rev-parse --show-toplevel', 'rev-parse --show-toplevel', 'cat-file -t ab12', 'cat-file -t ab12']);
  });

  it('says a read stalled twice did not answer in time, never that there is no repository (T7611)', () => {
    const git = scripted(STALLED, STALLED);
    assert.deepEqual(gitSecrets({}, GUARD_TIMEOUTS, git.spawn).root('.'), {
      ok: false,
      reason: `git rev-parse did not answer within ${GUARD_TIMEOUTS.queryMs / 1000} s, 2 tries in a row, as on a busy host: run it again`,
    });
    assert.equal(git.asked.length, 2);
  });

  it('gives a git that failed by itself one try and its own words, or its exit code when it said nothing (T7611)', () => {
    const git = scripted(refused(128, 'fatal: detected dubious ownership\n'), refused(1, ''));
    const reads = gitSecrets({}, GUARD_TIMEOUTS, git.spawn);
    assert.deepEqual(reads.root('.'), { ok: false, reason: 'git rev-parse: fatal: detected dubious ownership' });
    assert.deepEqual(reads.staged('.'), { ok: false, reason: 'git diff exited 1' });
    assert.equal(git.asked.length, 2);
  });
});
