import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { TempRepo } from '../lib/temp-repo.ts';
import { catchUpRelease, releaseMoveRefusal, repushHeldRelease } from './release-catch-up.ts';

const RELEASE = 'release-please--branches--main';

describe('releaseMoveRefusal (unit)', () => {
  const SHA = '1111111111111111111111111111111111111111';
  const TIP = '2222222222222222222222222222222222222222';
  const fakeGit = (options: { config?: string | null; messages?: readonly string[]; touched?: string }): ((...args: string[]) => string) => {
    const records = (options.messages ?? []).map((message, index) => `${String(index + 1).padStart(9, 'a')}\x1f${message}\x1e`).join('');
    return (...args) => {
      if (args[0] === 'cat-file') {
        if (options.config === null) throw new Error('fatal: path not in tree');
        return options.config ?? '{ "packages": { ".": {} } }\n';
      }
      if (args[0] === 'log' && args.includes('--')) return options.touched ?? '';
      if (args[0] === 'log') return records;
      throw new Error(`unexpected git ${args.join(' ')}`);
    };
  };

  const shown: readonly (readonly [string, string, RegExp])[] = [
    ['a feat', 'feat: b', /its type feat shows in the changelog/],
    ['a fix', 'fix(core): b', /its type fix shows/],
    ['a breaking ci', 'ci!: drop node 20', /breaking change/],
    ['a BREAKING CHANGE footer', 'refactor: b\n\nBREAKING CHANGE: b is gone', /BREAKING CHANGE or Release-As footer/],
    ['a Release-As footer', 'chore: b\n\nRelease-As: 2.0.0', /BREAKING CHANGE or Release-As footer/],
    ['a subject that is not Conventional', 'Merge branch x', /not a Conventional Commits subject/],
  ];
  for (const [name, message, why] of shown) {
    it(`refuses a move by ${name}`, () => {
      assert.match(releaseMoveRefusal(fakeGit({ messages: [message] }), SHA, TIP) ?? '', why);
    });
  }

  it("refuses a hidden-type move that edits release-please's manifest, a custom changelog-sections config, or a missing config", () => {
    assert.match(releaseMoveRefusal(fakeGit({ messages: ['chore: seed the manifest'], touched: 'aaaaaaaaa' }), SHA, TIP) ?? '', /edits release-please-config\.json or \.release-please-manifest\.json/);
    assert.match(releaseMoveRefusal(fakeGit({ config: '{ "changelog-sections": [] }\n' }), SHA, TIP) ?? '', /sets its own changelog-sections/);
    assert.match(releaseMoveRefusal(fakeGit({ config: null }), SHA, TIP) ?? '', /has no release-please-config\.json/);
  });
});

describe('release catch-up (T5055)', () => {
  let repo: TempRepo;
  let logged: string[];
  const git = (...args: string[]): string => repo.git(...args).trim();
  const commit = (path: string, content: string, message: string): string => {
    const tracked = repo.has(path);
    repo.write(path, content);
    if (tracked) {
      git('commit', '-q', '-a', '-m', message);
    } else {
      git('add', '--all');
      git('commit', '-q', '-m', message);
    }
    return repo.head();
  };
  const onOrigin = (branch: string): string => git('--git-dir', originOf(repo), 'rev-parse', `refs/heads/${branch}`);
  const publish = (branch: string, sha: string = repo.head()): void => {
    const ref = join(originOf(repo), 'refs', 'heads', ...branch.split('/'));
    mkdirSync(dirname(ref), { recursive: true });
    writeFileSync(ref, `${sha}\n`);
  };
  /** main moved past the release head by `moves` ([path, content, message]), published; returns the release head and main's tip. */
  const moveMain = (...moves: readonly (readonly [string, string, string])[]): { sha: string; tip: string } => {
    for (const [path, content, message] of moves) commit(path, content, message);
    const tip = repo.head();
    publish('main', tip);
    return { sha: releaseSha, tip };
  };
  const catchUp = (sha: string, tip: string) => catchUpRelease({ git, log: (line) => logged.push(line) }, { head: RELEASE, sha, tip, main: 'main' });

  const originOf = (of: TempRepo): string => join(of.outside, 'origin.git');

  // main, its bare origin and the release head published there, made once with git and copied per test (T5274): their
  // twelve git runs took most of each test's time on a loaded Windows host.
  let template: TempRepo;
  let releaseSha = '';

  before(() => {
    repo = new TempRepo('release-catch-up-template').init();
    git('checkout', '-q', '-b', 'main');
    commit('release-please-config.json', '{ "packages": { ".": {} } }\n', 'chore: start');
    commit('src/a.ts', 'export const a = 1;\n', 'feat: a');
    git('init', '-q', '--template=', '--bare', originOf(repo));
    mkdirSync(join(originOf(repo), 'objects', 'info'), { recursive: true });
    // Sharing repo's object store lets setup publish refs directly without spawning `git push` (~350 ms on Windows).
    writeFileSync(join(originOf(repo), 'objects', 'info', 'alternates'), '../../../repo/.git/objects\n');
    // Relative remote path resolves inside each copied TempRepo without spawning `git remote set-url`.
    git('remote', 'add', 'origin', '../outside/origin.git');
    publish('main');
    git('switch', '-q', '-c', RELEASE);
    commit('CHANGELOG.md', '# Changelog\n\n## 1.1.0\n\n- a\n', 'chore(main): release 1.1.0');
    // The release tool's commit is older than any test's rebase, as it is live: a rebase within its second could
    // write the same sha again (T5915).
    git('commit', '-q', '--amend', '--no-edit', '--date', '2026-01-01T00:00:00Z');
    git('rebase', '-q', '--force-rebase', '--committer-date-is-author-date', 'HEAD^');
    releaseSha = repo.head();
    publish(RELEASE, releaseSha);
    git('switch', '-q', 'main');
    git('branch', '-q', '-D', RELEASE);
    template = repo;
  });

  beforeEach(() => {
    repo = new TempRepo('release-catch-up').copyFrom(template);
    logged = [];
  });

  afterEach(() => repo.remove());

  after(() => template.remove());

  it('rebases a head main moved past only by hidden types onto main, pushes it to the same branch and goes back', () => {
    const { sha, tip } = moveMain(['.github/ci.yml', 'on: push\n', 'ci: cache downloads'], ['src/a.ts', 'export const a = 1; // same\n', 'refactor(core): a reads plainer']);

    const caught = catchUp(sha, tip);

    assert.equal(caught.kind, 'rebased');
    assert.ok(caught.kind === 'rebased');
    assert.equal(caught.head, RELEASE);
    assert.equal(onOrigin(RELEASE), caught.sha, 'pushed to the same branch, so the same pull request');
    assert.equal(git('rev-parse', `${caught.sha}^`), tip, 'it sits right on main');
    assert.equal(git('diff', tip, caught.sha), git('diff', `${sha}^`, sha), 'the same diff as the approved head');
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'main', 'the repo dir is back on its branch');
    assert.match(logged.join('\n'), /only by commits its changelog hides/);
  });

  it('goes back to a detached checkout as it was', () => {
    const { sha, tip } = moveMain(['.github/ci.yml', 'on: push\n', 'ci: cache downloads']);
    git('switch', '-q', '--detach', `${tip}^`);

    assert.equal(catchUp(sha, tip).kind, 'rebased');
    assert.equal(git('rev-parse', 'HEAD'), git('rev-parse', `${tip}^`));
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD');
  });

  // Every shown-commit and config refusal rule runs on a fake git above; these real-git specs prove the actual
  // `git log` / `git cat-file` queries and that a refusal leaves the release branch on origin as it was (T5032).
  it('refuses a move by a shown commit and leaves the release branch as it was', () => {
    const { sha, tip } = moveMain(['src/b.ts', 'export const b = 2;\n', 'feat: b']);

    const caught = catchUp(sha, tip);

    assert.equal(caught.kind, 'refused');
    assert.ok(caught.kind === 'refused');
    assert.match(caught.reason, /its type feat shows in the changelog/);
    assert.match(caught.reason, /the release tool rewrites that head/);
    assert.equal(onOrigin(RELEASE), sha);
  });

  it("refuses a hidden-type move that edits release-please's manifest or sets custom changelog-sections against real git", () => {
    const manifestTip = commit('.release-please-manifest.json', '{ ".": "1.0.0" }\n', 'chore: seed the manifest');
    assert.match(releaseMoveRefusal(git, releaseSha, manifestTip) ?? '', /edits release-please-config\.json or \.release-please-manifest\.json/);

    const configTip = commit('release-please-config.json', '{ "changelog-sections": [] }\n', 'chore: show chores');
    assert.match(releaseMoveRefusal(git, releaseSha, configTip) ?? '', /sets its own changelog-sections/);
  });

  it('refuses a rebase that conflicts, with no rebase left in progress', () => {
    const { sha, tip } = moveMain(['CHANGELOG.md', '# Changes\n', 'docs: a changelog of our own']);

    const caught = catchUp(sha, tip);

    assert.ok(caught.kind === 'refused');
    assert.match(caught.reason, /conflicts/);
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'main');
    assert.equal(onOrigin(RELEASE), sha);
  });

  it('refuses a repo dir with uncommitted changes before it switches anything', () => {
    const sha = releaseSha;
    const tip = repo.head();
    repo.write('scratch.txt', 'mine\n');

    const caught = catchUp(sha, tip);

    assert.ok(caught.kind === 'refused');
    assert.match(caught.reason, /uncommitted changes/);
    assert.equal(onOrigin(RELEASE), sha);
  });

  it('never overwrites a head the release tool pushed meanwhile: the lease is on the approved sha', () => {
    const { sha, tip } = moveMain(['.github/ci.yml', 'on: push\n', 'ci: cache downloads']);
    git('switch', '-q', '-c', 'rewrite', sha);
    const rewritten = commit('CHANGELOG.md', '# Changelog\n\n## 1.2.0\n', 'chore(main): release 1.2.0');
    git('push', '-q', '--force', 'origin', `HEAD:refs/heads/${RELEASE}`);
    git('switch', '-q', 'main');

    const caught = catchUp(sha, tip);

    assert.ok(caught.kind === 'refused');
    assert.match(caught.reason, /pushing it rebased to release-please--branches--main failed/);
    assert.equal(onOrigin(RELEASE), rewritten);
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  });

  const HELD = ['https://github.com/o/r/actions/runs/1'];
  const repush = (sha: string, tip: string) => repushHeldRelease({ git, log: (line) => logged.push(line) }, { head: RELEASE, sha, tip, main: 'main', held: HELD });

  it('pushes a held head already on main again as a new sha with the same diff, on the same branch, and goes back (T5915)', () => {
    const sha = onOrigin(RELEASE);
    const tip = git('rev-parse', 'main');
    assert.equal(git('rev-parse', `${sha}^`), tip, 'the head sits on main already');

    const pushed = repush(sha, tip);

    assert.ok(pushed.kind === 'rebased');
    assert.notEqual(pushed.sha, sha, 'a new sha, so GitHub starts its runs again');
    assert.equal(onOrigin(RELEASE), pushed.sha);
    assert.equal(git('rev-parse', `${pushed.sha}^`), tip);
    assert.equal(git('diff', tip, pushed.sha), git('diff', tip, sha), 'the same diff as the approved head');
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'main');
    assert.match(logged.join('\n'), /holds the release pull request's head \w+'s runs for a maintainer's approval \(https:\/\/github\.com\/o\/r\/actions\/runs\/1\)/);
  });

  it('pushes a held head main moved past by hidden commits rebased onto main, and refuses one moved by a shown commit (T5915)', () => {
    const { sha, tip } = moveMain(['.github/ci.yml', 'on: push\n', 'ci: cache downloads']);
    const pushed = repush(sha, tip);
    assert.ok(pushed.kind === 'rebased');
    assert.equal(git('rev-parse', `${pushed.sha}^`), tip);

    const shown = moveMain(['src/b.ts', 'export const b = 2;\n', 'feat: b']);
    const refused = repush(pushed.sha, shown.tip);
    assert.ok(refused.kind === 'refused');
    assert.match(refused.reason, /its type feat shows in the changelog/);
    assert.equal(onOrigin(RELEASE), pushed.sha);
  });
});
