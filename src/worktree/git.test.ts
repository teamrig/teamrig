import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TempRepo } from '../../tools/lib/temp-repo.ts';
import { runGit, type GitRun } from '../core/git-run.ts';
import { parseBranches, parseLog, parseStatus, parseWorktreeList, worktreeGit } from './git.ts';
import type { GitRunner } from '../core/git-run.ts';

/**
 * The git CLI with room for each real git query here, far past its 10 s: under the full gate on a loaded host a query
 * took longer, read as unknown, and failed the spec (teamrig/teamrig#844). Steps with their own limit keep it.
 */
const git = worktreeGit((dir, args, timeout = 120_000) => runGit(dir, args, timeout));

describe('parseWorktreeList', () => {
  it('reads each worktree with its branch and lock, the main one first', () => {
    const text = [
      'worktree C:/src/app',
      'HEAD 1111111111111111111111111111111111111111',
      'branch refs/heads/main',
      '',
      'worktree C:/src/app-t4',
      'HEAD 2222222222222222222222222222222222222222',
      'branch refs/heads/t4-parser',
      'locked',
      '',
      'worktree C:/src/app-spike',
      'HEAD 3333333333333333333333333333333333333333',
      'detached',
      'locked on a laptop',
      '',
      '',
    ].join('\r\n');
    assert.deepEqual(parseWorktreeList(text), [
      { path: 'C:/src/app', branch: 'main', locked: undefined, head: '1111111111111111111111111111111111111111' },
      { path: 'C:/src/app-t4', branch: 't4-parser', locked: '', head: '2222222222222222222222222222222222222222' },
      { path: 'C:/src/app-spike', branch: undefined, locked: 'on a laptop', head: '3333333333333333333333333333333333333333' },
    ]);
  });

  it('reads no head for a branch with no commit yet, which git lists as all zeros', () => {
    const text = `worktree /w/new\nHEAD ${'0'.repeat(40)}\nbranch refs/heads/t9\n`;
    assert.deepEqual(parseWorktreeList(text), [{ path: '/w/new', branch: 't9', locked: undefined, head: undefined }]);
  });

  it('reads a bare main repository, and skips a block with no worktree line', () => {
    assert.deepEqual(parseWorktreeList('worktree /srv/app.git\nbare\n\nprunable gone\n'), [{ path: '/srv/app.git', branch: undefined, locked: undefined, head: undefined }]);
  });
});

describe('parseStatus', () => {
  it('reads every changed path, a rename once', () => {
    assert.deepEqual(parseStatus('?? new.txt\0 M src/a.ts\0R  b-new.ts\0b-old.ts\0 C c-copy.ts\0c.ts\0D  gone.ts\0'), ['new.txt', 'src/a.ts', 'b-new.ts', 'c-copy.ts', 'gone.ts']);
    assert.deepEqual(parseStatus(''), []);
  });
});

describe('parseLog', () => {
  it('reads each commit with its parents and subject: a root, a merge, a subject holding the separator (T4636)', () => {
    const text = ['aaa\x1f\x1ffirst', 'bbb\x1faaa\x1ffeat(x): add x', 'ccc\x1fbbb aaa\x1fMerge a\x1fb', ''].join('\r\n');
    assert.deepEqual(parseLog(text), [
      { id: 'aaa', parents: [], subject: 'first' },
      { id: 'bbb', parents: ['aaa'], subject: 'feat(x): add x' },
      { id: 'ccc', parents: ['bbb', 'aaa'], subject: 'Merge a\x1fb' },
    ]);
    assert.deepEqual(parseLog(''), []);
  });

  it('reads a line it does not print as unknown', () => {
    assert.equal(parseLog('aaa\n'), undefined);
    assert.equal(parseLog('\x1faaa\x1fs\n'), undefined);
  });
});

describe('parseBranches', () => {
  it('reads each local branch with its tip, a name with a slash too (T4636)', () => {
    assert.deepEqual(parseBranches('aaa\x1frefs/heads/main\r\nbbb\x1frefs/heads/fix/t4-x\n'), [
      { name: 'main', tip: 'aaa' },
      { name: 'fix/t4-x', tip: 'bbb' },
    ]);
  });

  it('reads a ref outside refs/heads or a line with no tip as unknown', () => {
    assert.equal(parseBranches('aaa\x1frefs/remotes/origin/main\n'), undefined);
    assert.equal(parseBranches('\x1frefs/heads/main\n'), undefined);
    assert.equal(parseBranches('aaa\n'), undefined);
  });
});

/** A repo on `main` with one commit and a linked worktree on `feat`, beside it in the temp folder. */
function repoWithWorktree(prefix: string): { repo: TempRepo; worktree: string } {
  const repo = new TempRepo(prefix).init();
  repo.git('checkout', '-q', '-b', 'main');
  repo.write('a.txt', 'a\n');
  repo.git('add', '-A');
  repo.git('commit', '-q', '-m', 'first');
  const worktree = join(repo.outside, 'feat');
  repo.git('worktree', 'add', '-q', '-b', 'feat', worktree);
  return { repo, worktree };
}

describe('GIT_WORKTREES', () => {
  it('finds the top folder and lists the worktrees, the main one first', () => {
    const { repo, worktree } = repoWithWorktree('wt-list');
    try {
      const top = git.topOf(worktree);
      assert.ok(top !== undefined);
      assert.equal(realpathSync.native(top), realpathSync.native(worktree));
      const listed = git.worktrees(worktree) ?? [];
      assert.deepEqual(
        listed.map((entry) => [realpathSync.native(entry.path), entry.branch, entry.locked]),
        [
          [realpathSync.native(repo.dir), 'main', undefined],
          [realpathSync.native(worktree), 'feat', undefined],
        ],
      );
    } finally {
      repo.remove();
    }
  });

  it('lists changes, leaving out excluded paths, and the files git tracks', () => {
    const { repo, worktree } = repoWithWorktree('wt-status');
    try {
      assert.deepEqual(git.changes(worktree, []), []);
      repo.git('-C', worktree, 'mv', 'a.txt', 'b.txt');
      writeFileSync(join(worktree, 'new.txt'), 'new\n');
      assert.deepEqual([...(git.changes(worktree, []) ?? [])].sort(), ['b.txt', 'new.txt']);
      assert.deepEqual(git.changes(worktree, ['new.txt']), ['b.txt']);
      assert.deepEqual(git.tracked(repo.dir, ['a.txt', 'missing']), ['a.txt']);
      assert.deepEqual(git.tracked(repo.dir, []), []);
    } finally {
      repo.remove();
    }
  });

  it('reads the branch origin/HEAD names, when it names one', () => {
    const { repo } = repoWithWorktree('wt-base');
    try {
      assert.equal(git.defaultBase(repo.dir), undefined);
      repo.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      repo.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
      assert.equal(git.defaultBase(repo.dir), 'origin/main');
    } finally {
      repo.remove();
    }
  });

  it('counts the commits of a branch not on its base: by ancestry, or as the same patch under a new id', () => {
    const { repo, worktree } = repoWithWorktree('wt-merged');
    try {
      assert.equal(git.commitsNotOn(repo.dir, 'feat', 'main'), 0, 'no commits of its own');
      writeFileSync(join(worktree, 'b.txt'), 'b\n');
      repo.git('-C', worktree, 'add', '-A');
      repo.git('-C', worktree, 'commit', '-q', '-m', 'b');
      assert.equal(git.commitsNotOn(repo.dir, 'feat', 'main'), 1);
      repo.write('c.txt', 'c\n');
      repo.git('add', '-A');
      repo.git('commit', '-q', '-m', 'c on main');
      repo.git('cherry-pick', 'feat');
      assert.equal(git.commitsNotOn(repo.dir, 'feat', 'main'), 0, 'a rebase merge leaves the same patch');
      assert.equal(git.commitsNotOn(repo.dir, 'no-such-branch', 'main'), undefined);
      assert.equal(git.commitsNotOn(repo.dir, 'feat', 'no-such-base'), undefined);
    } finally {
      repo.remove();
    }
  });

  it('counts a branch landed by a rebase merge that changed its patch as on its base by subject, a new subject as not (T5506)', () => {
    const { repo, worktree } = repoWithWorktree('wt-subjects');
    try {
      writeFileSync(join(worktree, 'b.txt'), 'b\n');
      repo.git('-C', worktree, 'add', '-A');
      repo.git('-C', worktree, 'commit', '-q', '-m', 'feat(b): add b');
      repo.write('c.txt', 'c\n');
      repo.git('add', '-A');
      repo.git('commit', '-q', '-m', 'c on main');
      // The rebase merge landed it after a conflict fix: the same subject, another patch.
      repo.write('b.txt', 'b, fixed on the rebase\n');
      repo.git('add', '-A');
      repo.git('commit', '-q', '-m', 'feat(b): add b');
      assert.equal(git.commitsNotOn(repo.dir, 'feat', 'main'), 1, 'its patch is not on main');
      assert.equal(git.subjectsNotOn(repo.dir, 'feat', 'main'), 0, 'its subject is');
      writeFileSync(join(worktree, 'd.txt'), 'd\n');
      repo.git('-C', worktree, 'add', '-A');
      repo.git('-C', worktree, 'commit', '-q', '-m', 'feat(d): add d');
      assert.equal(git.subjectsNotOn(repo.dir, 'feat', 'main'), 1, 'a commit main has under no subject');
      assert.equal(git.subjectsNotOn(repo.dir, 'no-such-branch', 'main'), undefined);
      assert.equal(git.subjectsNotOn(repo.dir, 'feat', 'no-such-base'), undefined);
    } finally {
      repo.remove();
    }
  });

  it('reads a branch tip and bundles the commits not on its base, which fetch the branch back once it is deleted (T5506)', () => {
    const { repo, worktree } = repoWithWorktree('wt-bundle');
    try {
      writeFileSync(join(worktree, 'b.txt'), 'b\n');
      repo.git('-C', worktree, 'add', '-A');
      repo.git('-C', worktree, 'commit', '-q', '-m', 'b');
      const tip = git.tipOf(repo.dir, 'feat');
      assert.equal(tip, repo.git('rev-parse', 'feat').trim());
      assert.equal(git.tipOf(repo.dir, 'no-such-branch'), undefined);
      const file = join(repo.outside, 'feat.bundle');
      assert.deepEqual(git.bundle(repo.dir, 'feat', 'main', file), { ok: true });
      repo.git('bundle', 'verify', '-q', file);
      repo.git('worktree', 'remove', worktree);
      repo.git('branch', '-D', 'feat');
      repo.git('fetch', '-q', file, 'feat:feat');
      assert.equal(repo.git('rev-parse', 'feat').trim(), tip);
      const empty = git.bundle(repo.dir, 'main', 'main', join(repo.outside, 'empty.bundle'));
      assert.equal(empty.ok, false, 'a branch with nothing past its base makes no bundle');
    } finally {
      repo.remove();
    }
  });

  it('lists the local branches, the commits they hold off the base, and the base history newest first, in one read each (T4636)', () => {
    const { repo, worktree } = repoWithWorktree('wt-prune-reads');
    try {
      repo.git('branch', 'gone');
      writeFileSync(join(worktree, 'b.txt'), 'b\n');
      repo.git('-C', worktree, 'add', '-A');
      repo.git('-C', worktree, 'commit', '-q', '-m', 'feat(b): add b');
      repo.write('c.txt', 'c\n');
      repo.git('add', '-A');
      repo.git('commit', '-q', '-m', 'c on main');
      const tip = (ref: string): string => repo.git('rev-parse', ref).trim();
      assert.deepEqual(
        [...(git.localBranches(repo.dir) ?? [])].sort((left, right) => left.name.localeCompare(right.name)),
        [
          { name: 'feat', tip: tip('feat') },
          { name: 'gone', tip: tip('gone') },
          { name: 'main', tip: tip('main') },
        ],
      );
      assert.deepEqual(git.commitsOffBase(repo.dir, 'main'), [{ id: tip('feat'), parents: [tip('gone')], subject: 'feat(b): add b' }]);
      assert.deepEqual(git.baseLog(repo.dir, 'main'), [
        { id: tip('main'), parents: [tip('gone')], subject: 'c on main' },
        { id: tip('gone'), parents: [], subject: 'first' },
      ]);
      assert.equal(git.commitsOffBase(repo.dir, 'no-such-base'), undefined);
      assert.equal(git.baseLog(repo.dir, 'no-such-base'), undefined);
      repo.git('cherry-pick', tip('feat'));
      const patches = git.patchIds(repo.dir, [tip('feat'), tip('main'), tip('main~1')]);
      assert.equal(patches?.size, 3, 'a patch for each named commit, not its history');
      assert.equal(patches.get(tip('feat')), patches.get(tip('main')), 'a cherry-pick keeps the patch');
      assert.notEqual(patches.get(tip('main~1')), patches.get(tip('main')));
    } finally {
      repo.remove();
    }
  });

  it('gives two commits that differ in one byte outside UTF-8 two patches (T8325)', () => {
    const repo = new TempRepo('wt-patch-bytes').init();
    try {
      repo.git('commit', '-q', '--allow-empty', '-m', 'base');
      const base = repo.git('rev-parse', 'HEAD').trim();
      const commitOf = (byte: number): string => {
        repo.git('switch', '-q', '--detach', base);
        repo.write('a.txt', Buffer.from([0x78, byte, 0x0a]));
        repo.git('add', '-A');
        repo.git('commit', '-q', '-m', `byte ${byte}`);
        return repo.git('rev-parse', 'HEAD').trim();
      };
      const [one, two] = [commitOf(0xe8), commitOf(0xe9)];
      const patches = git.patchIds(repo.dir, [one, two]);
      assert.equal(patches?.size, 2);
      assert.notEqual(patches.get(one), patches.get(two));
    } finally {
      repo.remove();
    }
  });

  it("counts the commits of a worktree's detached HEAD not on a base, as it counts a branch's (T1856)", () => {
    const { repo, worktree } = repoWithWorktree('wt-head-merged');
    try {
      repo.git('-C', worktree, 'switch', '--detach', '-q');
      assert.equal(git.headCommitsNotOn(worktree, 'main'), 0, "detached at main's commit");
      writeFileSync(join(worktree, 'b.txt'), 'b\n');
      repo.git('-C', worktree, 'add', '-A');
      repo.git('-C', worktree, 'commit', '-q', '-m', 'b');
      assert.equal(git.headCommitsNotOn(worktree, 'main'), 1, "the worktree's HEAD, not the main checkout's");
      repo.write('c.txt', 'c\n');
      repo.git('add', '-A');
      repo.git('commit', '-q', '-m', 'c on main');
      repo.git('cherry-pick', repo.git('-C', worktree, 'rev-parse', 'HEAD').trim());
      assert.equal(git.headCommitsNotOn(worktree, 'main'), 0, 'a rebase merge leaves the same patch');
      assert.equal(git.headCommitsNotOn(worktree, 'no-such-base'), undefined);
    } finally {
      repo.remove();
    }
  });

  it('removes a clean worktree, refuses a dirty one with git\'s reason, and deletes a branch', () => {
    const { repo, worktree } = repoWithWorktree('wt-remove');
    try {
      writeFileSync(join(worktree, 'new.txt'), 'new\n');
      const dirty = git.removeWorktree(repo.dir, worktree);
      assert.equal(dirty.ok, false);
      assert.match(dirty.ok ? '' : dirty.reason, /modified or untracked files/);
      assert.ok(existsSync(worktree));
      repo.git('-C', worktree, 'clean', '-q', '-f');
      assert.deepEqual(git.removeWorktree(repo.dir, worktree), { ok: true });
      assert.equal(existsSync(worktree), false);
      assert.deepEqual(git.deleteBranch(repo.dir, 'feat'), { ok: true });
      const again = git.deleteBranch(repo.dir, 'feat');
      assert.match(again.ok ? '' : again.reason, /not found/);
    } finally {
      repo.remove();
    }
  });

  it('adds a worktree on a new branch from the fetched default branch, with no upstream (T1305)', () => {
    const { repo } = repoWithWorktree('wt-add');
    const origin = new TempRepo('wt-add-origin').init();
    try {
      origin.git('checkout', '-q', '-b', 'main');
      origin.write('o.txt', 'o\n');
      origin.git('add', '-A');
      origin.git('commit', '-q', '-m', 'on origin');
      repo.git('remote', 'add', 'origin', origin.dir);
      assert.equal(git.hasBranch(repo.dir, 'feat'), true);
      assert.equal(git.hasBranch(repo.dir, 't9-new'), false);
      assert.deepEqual(git.fetch(repo.dir, 'origin', 'main'), { ok: true });
      const path = join(repo.outside, 't9-new');
      assert.deepEqual(git.addWorktree(repo.dir, path, 't9-new', 'origin/main'), { ok: true });
      assert.ok(existsSync(join(path, 'o.txt')), 'checked out from the fetched origin/main');
      assert.equal(repo.git('-C', path, 'branch', '--show-current').trim(), 't9-new');
      assert.equal(repo.git('for-each-ref', '--format=%(upstream)', 'refs/heads/t9-new').trim(), '', 'no upstream until its first push');
      const again = git.addWorktree(repo.dir, join(repo.outside, 't9-again'), 't9-new', 'origin/main');
      assert.match(again.ok ? '' : again.reason, /already exists/);
      assert.equal(git.fetch(repo.dir, 'origin', 'no-such-branch').ok, false);
    } finally {
      repo.remove();
      origin.remove();
    }
  });

  it('reads the origin URL and sets a local config key to exactly the values given, again with the same result (T4897)', () => {
    const { repo } = repoWithWorktree('wt-config');
    try {
      assert.equal(git.originUrl(repo.dir), undefined, 'no origin yet');
      repo.git('remote', 'add', 'origin', 'https://example.test/acme/app.git');
      assert.equal(git.originUrl(repo.dir), 'https://example.test/acme/app.git');
      const key = 'credential.https://example.test.helper';
      repo.git('config', '--local', '--add', key, 'old-helper');
      for (const run of [1, 2]) {
        assert.deepEqual(git.setLocalConfig(repo.dir, key, ['', '!helper get']), { ok: true }, `run ${run}`);
        assert.deepEqual(repo.git('config', '--local', '--get-all', key).split('\n'), ['', '!helper get', ''], `run ${run}: the old value replaced, no value twice`);
      }
    } finally {
      repo.remove();
    }
  });

  it('reads every local value of the keys a pattern matches, in order, none when none matches, unknown outside a repository (T5398)', () => {
    const { repo } = repoWithWorktree('wt-config-read');
    try {
      const pattern = String.raw`^credential\..*\.helper$`;
      assert.deepEqual(git.localConfigMatching(repo.dir, pattern), [], 'none set: no entry');
      const key = 'credential.https://example.test.helper';
      git.setLocalConfig(repo.dir, key, ['', "!'/opt/node' 'a\nb' git-credential"]);
      git.setLocalConfig(repo.dir, 'credential.https://example.test.useHttpPath', ['true']);
      assert.deepEqual(git.localConfigMatching(repo.dir, pattern), [
        { key, value: '' },
        { key, value: "!'/opt/node' 'a\nb' git-credential" },
      ]);
      assert.equal(git.localConfigMatching(join(tmpdir(), 'teamrig-no-such-repo'), pattern), undefined);
    } finally {
      repo.remove();
    }
  });

  it('reads no config key pattern git would read as an option, running nothing (T5398)', () => {
    const calls: (readonly string[])[] = [];
    const recording = worktreeGit((_dir, args) => {
      calls.push(args);
      return { status: 0, stdout: '', stderr: '' };
    });
    assert.equal(recording.localConfigMatching('/repo', '--global'), undefined);
    assert.deepEqual(calls, []);
  });

  it('refuses a config key or value git would read as an option, running nothing (T4897)', () => {
    const calls: (readonly string[])[] = [];
    const recording = worktreeGit((_dir, args) => {
      calls.push(args);
      return { status: 0, stdout: '', stderr: '' };
    });
    assert.deepEqual(recording.setLocalConfig('/repo', 'credential.helper', ['--global']), { ok: false, reason: 'git config would read --global as an option' });
    assert.deepEqual(recording.setLocalConfig('/repo', '-n', ['x']), { ok: false, reason: 'git config would read -n as an option' });
    assert.deepEqual(calls, []);
  });

  it('reads as unknown where git cannot answer', () => {
    const missing = join(tmpdir(), 'teamrig-no-such-worktree');
    assert.equal(git.topOf(missing), undefined);
    assert.equal(git.worktrees(missing), undefined);
    assert.equal(git.changes(missing, []), undefined);
    assert.equal(git.tracked(missing, ['a.txt']), undefined);
    assert.equal(git.defaultBase(missing), undefined);
    assert.equal(git.hasBranch(missing, 'main'), undefined);
    assert.equal(git.localBranches(missing), undefined);
    const failed = git.removeWorktree(missing, join(missing, 'wt'));
    assert.equal(failed.ok, false);
  });
});

describe('worktreeGit: a query git gave no answer to (#847)', () => {
  const STOPPED: GitRun = { status: null, stdout: '', stderr: '', unanswered: 'stopped by SIGTERM' };
  const said = (status: number, stdout = ''): GitRun => ({ status, stdout, stderr: '' });
  /** A runner that answers each command from `answers` by its first word or two, stalling the first run of each `stalled` one. */
  const runner = (answers: Readonly<Record<string, GitRun>>, stalled: readonly string[]): { run: GitRunner; calls: string[] } => {
    const calls: string[] = [];
    const run: GitRunner = (_dir, args) => {
      const key = args.slice(0, 2).join(' ');
      calls.push(key);
      if (stalled.includes(key) && calls.filter((call) => call === key).length === 1) {
        return STOPPED;
      }
      return answers[key] ?? answers[args[0] ?? ''] ?? said(128);
    };
    return { run, calls };
  };
  const MERGED = { 'rev-parse': said(0, 'abc123\n'), 'merge-base --is-ancestor': said(0) };

  it('runs a query stopped at its timeout once more, so a merged branch still counts 0, not "could not tell"', () => {
    const { run, calls } = runner(MERGED, ['merge-base --is-ancestor']);
    assert.equal(worktreeGit(run).commitsNotOn('/repo', 'feat', 'origin/main'), 0);
    assert.equal(calls.filter((call) => call === 'merge-base --is-ancestor').length, 2);
  });

  it('reads two stalls in a row as git could not tell, and runs it no third time', () => {
    const calls: string[] = [];
    const run: GitRunner = (_dir, args) => {
      calls.push(args.slice(0, 2).join(' '));
      return args[0] === 'rev-parse' ? said(0, 'abc123\n') : STOPPED;
    };
    assert.equal(worktreeGit(run).commitsNotOn('/repo', 'feat', 'origin/main'), undefined);
    assert.equal(calls.filter((call) => call === 'merge-base --is-ancestor').length, 2);
  });

  it("never runs git's own no again: exit 1 and 128 are answers", () => {
    const { run, calls } = runner({ 'show-ref --verify': said(1) }, []);
    assert.equal(worktreeGit(run).hasBranch('/repo', 'feat'), false);
    assert.deepEqual(calls, ['show-ref --verify']);
  });

  it('retries a stalled branch lookup and the top-folder read too', () => {
    const { run } = runner({ 'show-ref --verify': said(0), 'rev-parse --show-toplevel': said(0, '/repo\n') }, ['show-ref --verify', 'rev-parse --show-toplevel']);
    const port = worktreeGit(run);
    assert.equal(port.hasBranch('/repo', 'feat'), true);
    assert.equal(port.topOf('/repo'), '/repo');
  });

  it('runs a step that changes something once, even when it stalled', () => {
    const { run, calls } = runner({}, ['worktree remove', 'branch -D']);
    const port = worktreeGit(run);
    assert.equal(port.removeWorktree('/repo', '/repo/wt').ok, false);
    assert.equal(port.deleteBranch('/repo', 'feat').ok, false);
    assert.deepEqual(calls, ['worktree remove', 'branch -D']);
  });
});
