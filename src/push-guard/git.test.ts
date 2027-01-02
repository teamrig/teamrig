import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TempRepo } from '../../tools/lib/temp-repo.ts';
import { DEFAULT_COMMITS } from '../config/defaults.ts';
import { runGit, type GitRun } from '../core/git-run.ts';
import { largeCommits, type CommitRange, type CommitStat } from './commit-size.ts';
import { COMMIT_LOG_TIMEOUT_MS, commitLogWith, configFailureOf, GIT_CLI, GIT_COMMIT_LOG, GIT_HELPER_CHAIN, helperChainWith, repoStateWith, type GitRunner } from './git.ts';

/** The commits of a range git listed; fails the spec on any other result. */
function listed(range: CommitRange): readonly CommitStat[] {
  assert.equal(range.kind, 'listed');
  return range.kind === 'listed' ? range.commits : [];
}

describe('GIT_CLI', () => {
  it('reads the branch of a new repository, with no push target yet', () => {
    const dir = mkdtempSync(join(tmpdir(), 'teamrig-git-'));
    try {
      execFileSync('git', ['init', '-q', '-b', 'trunk'], { cwd: dir, stdio: 'ignore' });
      assert.deepEqual(GIT_CLI.branch(dir), { ok: true, value: 'trunk' });
      assert.equal(GIT_CLI.head(dir), undefined);
      assert.deepEqual(GIT_CLI.pushTarget(dir), { ok: true, value: undefined });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names a missing or non-directory working folder instead of a git spawn error (#3642)', () => {
    const base = mkdtempSync(join(tmpdir(), 'teamrig-git-missing-'));
    try {
      const missing = join(base, 'teamrig-no-such-folder');
      assert.deepEqual(GIT_CLI.branch(missing), { ok: false, reason: `the working folder does not exist: ${missing}` });
      assert.deepEqual(GIT_CLI.pushTarget(missing), { ok: false, reason: `the working folder does not exist: ${missing}` });
      assert.equal(GIT_CLI.head(missing), undefined);
      assert.deepEqual(GIT_CLI.config(missing, 'alias.ship'), { kind: 'unreadable', reason: `the working folder does not exist: ${missing}` });
      assert.deepEqual(GIT_COMMIT_LOG.between(missing, 'HEAD', 'HEAD'), {
        kind: 'unanswered',
        reason: `the working folder does not exist: ${missing}`,
      });

      const file = join(base, 'file.txt');
      writeFileSync(file, 'x');
      assert.deepEqual(GIT_CLI.branch(file), { ok: false, reason: `the working folder is not a directory: ${file}` });
      assert.deepEqual(GIT_CLI.config(file, 'alias.ship'), { kind: 'unreadable', reason: `the working folder is not a directory: ${file}` });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('names the read git did not answer where git cannot start in an existing folder, never reading it as no branch or no upstream (T3384)', () => {
    const failed = repoStateWith(() => ({ status: null, stdout: '', stderr: '', unanswered: 'spawnSync git ENOENT' }));
    assert.deepEqual(failed.branch('/existing'), { ok: false, reason: 'git symbolic-ref --short -q HEAD in /existing did not answer: spawnSync git ENOENT' });
    assert.deepEqual(failed.pushTarget('/existing'), {
      ok: false,
      reason: 'git rev-parse --abbrev-ref --symbolic-full-name @{push} in /existing did not answer: spawnSync git ENOENT',
    });
    assert.equal(failed.head('/existing'), undefined);
    assert.deepEqual(failed.config('/existing', 'alias.ship'), { kind: 'unreadable', reason: 'git did not answer: spawnSync git ENOENT' });
  });

  it('keeps git\'s exit code and first error line when it cannot read the config (T3148)', () => {
    const repo = new TempRepo('git-bad-config').init();
    try {
      repo.write('.git/config', '[core\n');
      const read = GIT_CLI.config(repo.dir, 'alias.ship');
      assert.match(read.kind === 'unreadable' ? read.reason : read.kind, /^git exited 128: fatal: bad config line 1 in file \.git[\\/]config$/);
    } finally {
      repo.remove();
    }
  });
});

describe('configFailureOf (T3148)', () => {
  const run = (over: Partial<GitRun>): GitRun => ({ status: 128, stdout: '', stderr: '', ...over });

  it('names why git gave no answer of its own over any exit code', () => {
    assert.equal(configFailureOf(run({ status: null, unanswered: 'stopped by SIGTERM' })), 'git did not answer: stopped by SIGTERM');
  });

  it('keeps the exit code with the first non-empty error line, cut to 200 characters', () => {
    assert.equal(configFailureOf(run({ stderr: '\n  fatal: not in a git directory  \nmore\n' })), 'git exited 128: fatal: not in a git directory');
    assert.equal(configFailureOf(run({ stderr: `fatal: ${'x'.repeat(300)}` })), `git exited 128: fatal: ${'x'.repeat(193)}`);
  });

  it('keeps the exit code alone when git said nothing', () => {
    assert.equal(configFailureOf(run({ status: 3, stderr: ' \r\n' })), 'git exited 3');
  });

  it('reads the short id of the commit HEAD names, on a branch or detached', () => {
    const repo = new TempRepo('git-head').init();
    try {
      repo.write('a.txt', 'a');
      repo.git('add', 'a.txt');
      repo.git('commit', '-q', '-m', 'first');
      const id = repo.git('rev-parse', '--short', 'HEAD').trim();
      assert.equal(GIT_CLI.head(repo.dir), id);
      repo.git('checkout', '-q', '--detach');
      assert.deepEqual([GIT_CLI.branch(repo.dir), GIT_CLI.head(repo.dir)], [{ ok: true, value: undefined }, id]);
    } finally {
      repo.remove();
    }
  });

  it('reads a config key as set or unset', () => {
    const repo = new TempRepo('git-config').init();
    try {
      repo.git('config', 'alias.ship', 'push origin main');
      assert.deepEqual(GIT_CLI.config(repo.dir, 'alias.ship'), { kind: 'set', value: 'push origin main' });
      assert.deepEqual(GIT_CLI.config(repo.dir, 'alias.teamrig-never-set'), { kind: 'unset' });
    } finally {
      repo.remove();
    }
  });

  it('reads the push target of a named branch as well as of the checked-out one', () => {
    const repo = new TempRepo('git-push-target').init();
    try {
      repo.git('commit', '-q', '--allow-empty', '-m', 'Base');
      repo.git('branch', '-M', 'main');
      repo.git('config', 'push.default', 'simple');
      repo.git('config', 'remote.origin.url', repo.outside);
      repo.git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
      repo.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      repo.git('branch', '--set-upstream-to=origin/main', 'main');
      assert.deepEqual(GIT_CLI.pushTarget(repo.dir), { ok: true, value: 'origin/main' });
      repo.git('switch', '-q', '-c', 'feature');
      assert.deepEqual(GIT_CLI.pushTarget(repo.dir, 'main'), { ok: true, value: 'origin/main' });
      assert.deepEqual(GIT_CLI.pushTarget(repo.dir), { ok: true, value: undefined });
      assert.deepEqual(GIT_CLI.pushTarget(repo.dir, '-main'), { ok: true, value: undefined });
    } finally {
      repo.remove();
    }
  });
});

describe('GIT_COMMIT_LOG', () => {
  it('lists the commits a range adds, newest first, with their numstat', () => {
    const repo = new TempRepo('commit-log').init();
    try {
      repo.write('a.ts', 'one\n');
      repo.git('add', '.');
      repo.git('commit', '-q', '-m', 'Base');
      repo.git('branch', 'base');
      repo.write('a.ts', 'one\ntwo\n');
      repo.write('src/a.test.ts', 'x\n');
      repo.git('add', '.');
      repo.git('commit', '-q', '-m', 'Grow a', '-m', 'Large-commit: test');
      repo.git('mv', 'a.ts', 'b.ts');
      repo.git('commit', '-q', '-m', 'Move a');
      const commits = GIT_COMMIT_LOG.between(repo.dir, 'base', 'HEAD');
      assert.deepEqual(
        listed(commits).map((commit) => [commit.sha.length, commit.subject, commit.body, commit.files]),
        [
          [40, 'Move a', '', [{ path: 'a.ts => b.ts', added: 0, deleted: 0 }]],
          [
            40,
            'Grow a',
            'Large-commit: test',
            [
              { path: 'a.ts', added: 1, deleted: 0 },
              { path: 'src/a.test.ts', added: 1, deleted: 0 },
            ],
          ],
        ],
      );
      assert.deepEqual(GIT_COMMIT_LOG.between(repo.dir, 'HEAD', 'HEAD'), { kind: 'listed', commits: [] });
      assert.deepEqual(GIT_COMMIT_LOG.between(repo.dir, 'no-such-ref', 'HEAD'), { kind: 'refused' });
    } finally {
      repo.remove();
    }
  });
});

const STOPPED: GitRun = { status: null, stdout: '', stderr: '', unanswered: 'stopped by SIGTERM' };

/** A runner that gives `done` to every query and records each query's limit. */
function runner(done: GitRun): GitRunner & { readonly limits: number[] } {
  const limits: number[] = [];
  const run: GitRunner = (_dir, _args, timeoutMs) => {
    limits.push(timeoutMs);
    return done;
  };
  return Object.assign(run, { limits });
}

describe('the commit log, through a runner that keeps a no answer apart (#1523)', () => {

  it('reads a log run its time limit stopped as no answer, and only git exiting non-zero as an unknown range', () => {
    assert.deepEqual(commitLogWith(runner(STOPPED)).between('/repo', 'main', 'HEAD'), { kind: 'unanswered', reason: 'stopped by SIGTERM' });
    assert.deepEqual(commitLogWith(runner({ status: 128, stdout: '', stderr: 'fatal: bad revision' })).between('/repo', 'nope', 'HEAD'), { kind: 'refused' });
  });

  it('gives the query its limit, under the guard limit', () => {
    const run = runner({ status: 0, stdout: '', stderr: '' });
    assert.deepEqual(commitLogWith(run).between('/repo', 'main', 'HEAD'), { kind: 'listed', commits: [] });
    assert.deepEqual(run.limits, [COMMIT_LOG_TIMEOUT_MS]);
  });

  it('gives the query the limit its caller names instead', () => {
    const run = runner({ status: 0, stdout: '', stderr: '' });
    commitLogWith(run, 42_000).between('/repo', 'main', 'HEAD');
    assert.deepEqual(run.limits, [42_000]);
  });

  it('lists a range git answers slowly within its limit, so the size rule passes it', () => {
    const repo = new TempRepo('commit-log-slow').init();
    try {
      repo.write('a.ts', 'one\n');
      repo.git('add', '.');
      repo.git('commit', '-q', '-m', 'Base');
      repo.git('branch', 'base');
      repo.write('a.ts', 'one\ntwo\n');
      repo.git('commit', '-q', '-am', 'Grow a');
      const slow: GitRunner = (dir, args, timeoutMs) => {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
        return runGit(dir, args, timeoutMs);
      };
      // Real git on a loaded host can take longer than the guard's own limit, which this case is not about.
      const commits = listed(commitLogWith(slow, 60_000).between(repo.dir, 'base', 'HEAD'));
      assert.deepEqual(commits.map((commit) => commit.subject), ['Grow a']);
      assert.deepEqual(largeCommits(commits, DEFAULT_COMMITS), []);
    } finally {
      repo.remove();
    }
  });
});

describe('the credential helpers git lists (T5110)', () => {
  it('reads the credential helpers git lists, none on its exit 1, and a stopped or failed run as not read (T5110)', () => {
    const listed = runner({ status: 0, stdout: 'credential.helper\nmanager\0credential.https://example.test.helper\n\0credential.helper\0', stderr: '' });
    assert.deepEqual(helperChainWith(listed).entries('/repo'), {
      ok: true,
      value: [
        { key: 'credential.helper', value: 'manager' },
        { key: 'credential.https://example.test.helper', value: '' },
        { key: 'credential.helper', value: '' },
      ],
    });
    assert.deepEqual(listed.limits, [5_000]);
    assert.deepEqual(helperChainWith(runner({ status: 1, stdout: '', stderr: '' })).entries('/repo'), { ok: true, value: [] });
    assert.equal(helperChainWith(runner(STOPPED)).entries('/repo').ok, false);
    assert.equal(helperChainWith(runner({ status: 128, stdout: '', stderr: 'fatal: bad config' })).entries('/repo').ok, false);
  });

  it('lists a repository\'s own helpers after those of the user\'s config, as git reads them (T5110)', () => {
    const repo = new TempRepo('helper-chain').init();
    try {
      repo.git('config', '--local', '--add', 'credential.https://example.test.helper', '');
      repo.git('config', '--local', '--add', 'credential.https://example.test.helper', "!'/opt/node' git-credential");
      repo.git('config', '--local', '--add', 'credential.helper', 'store');
      const read = GIT_HELPER_CHAIN.entries(repo.dir);
      assert.deepEqual(read.ok ? read.value.slice(-3) : read.reason, [
        { key: 'credential.https://example.test.helper', value: '' },
        { key: 'credential.https://example.test.helper', value: "!'/opt/node' git-credential" },
        { key: 'credential.helper', value: 'store' },
      ]);
    } finally {
      repo.remove();
    }
  });
});
