import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FakeGit } from '../lib/fake-git.ts';
import { GitError, createGit } from '../lib/git.ts';
import { isRecord } from '../lib/guards.ts';
import { TempRepo } from '../lib/temp-repo.ts';
import type { RunGh } from './every-check.ts';
import type { GithubEvent } from './github-range.ts';
import { MACOS_LEG, checkPassed, commitDiffArgs, isPureRebase, macosCall, pullPushOf, rebaseNeutral, type PullPush } from './rebase-only.ts';

const BEFORE = 'b'.repeat(40);
const AFTER = 'a'.repeat(40);
const BASE = 'c'.repeat(40);
const OLD_FORK = '1'.repeat(40);
const NEW_FORK = '2'.repeat(40);
const OLD_COMMIT = 'f'.repeat(40);
const NEW_COMMIT = 'd'.repeat(40);
const PUSH: PullPush = { repo: 'acme/web', before: BEFORE, after: AFTER, base: BASE };

function syncEvent(overrides: Record<string, unknown> = {}): GithubEvent {
  return {
    name: 'pull_request',
    headSha: 'm'.repeat(40),
    payload: {
      action: 'synchronize',
      before: BEFORE,
      after: AFTER,
      pull_request: { base: { sha: BASE } },
      repository: { full_name: 'acme/web' },
      ...overrides,
    },
  };
}

const FETCH = `fetch --quiet --no-tags origin ${BEFORE}`;
const OLD_BASE = `merge-base ${BASE} ${BEFORE}`;
const NEW_BASE = `merge-base ${BASE} ${AFTER}`;

/** A git whose before and after heads each hold one commit of their own, with these diffs. */
function rebaseGit(oldDiff: string, newDiff: string): FakeGit {
  return new FakeGit({
    [FETCH]: '',
    [OLD_BASE]: `${OLD_FORK}\n`,
    [NEW_BASE]: `${NEW_FORK}\n`,
    [`rev-list --merges ${OLD_FORK}..${BEFORE}`]: '',
    [`rev-list --merges ${NEW_FORK}..${AFTER}`]: '',
    [`rev-list --reverse ${OLD_FORK}..${BEFORE}`]: `${OLD_COMMIT}\n`,
    [`rev-list --reverse ${NEW_FORK}..${AFTER}`]: `${NEW_COMMIT}\n`,
    [commitDiffArgs(OLD_COMMIT).join(' ')]: oldDiff,
    [commitDiffArgs(NEW_COMMIT).join(' ')]: newDiff,
  });
}

const DIFF = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-1\n+2\n';

/** A check run as GitHub lists it; `slug` names the app that made it. */
function checkRun(conclusion: string | null, name: string = MACOS_LEG, slug = 'github-actions'): Record<string, unknown> {
  return { name, conclusion, app: { slug } };
}

/** A gh that answers the check-runs read of `sha` with `runs`, and fails any other call. */
function checksGh(sha: string, runs: readonly unknown[]): RunGh & { calls: string[][] } {
  const calls: string[][] = [];
  const gh = async (args: readonly string[]): Promise<string> => {
    calls.push([...args]);
    const expected = `repos/acme/web/commits/${sha}/check-runs?check_name=${encodeURIComponent(MACOS_LEG)}&filter=latest&per_page=100`;
    if (args.join(' ') !== `api ${expected}`) throw new Error(`unexpected gh call: ${args.join(' ')}`);
    return JSON.stringify({ total_count: runs.length, check_runs: runs });
  };
  return Object.assign(gh, { calls });
}

describe('MACOS_LEG', () => {
  it('is a leg the ship tool lists as conditional, so a run that leaves it out still lands (tools/ship/repos.json)', () => {
    const profiles: unknown = JSON.parse(readFileSync(fileURLToPath(new URL('../ship/repos.json', import.meta.url)), 'utf8'));
    const teamrig = isRecord(profiles) ? profiles['teamrig/teamrig'] : undefined;
    const conditional = isRecord(teamrig) && Array.isArray(teamrig['conditional']) ? teamrig['conditional'] : [];
    assert.ok(conditional.includes(MACOS_LEG), JSON.stringify(conditional));
  });
});

describe('pullPushOf', () => {
  it('reads a pull request synchronize push: before, after, the base now and the repo', () => {
    assert.deepEqual(pullPushOf(syncEvent()), PUSH);
  });

  it('is null for any other event or action, so a merge group, a main push or an opened pull request keeps macOS', () => {
    assert.equal(pullPushOf({ ...syncEvent(), name: 'merge_group' }), null);
    assert.equal(pullPushOf({ ...syncEvent(), name: 'push' }), null);
    assert.equal(pullPushOf(syncEvent({ action: 'opened' })), null);
    assert.equal(pullPushOf(syncEvent({ action: 'reopened' })), null);
  });

  it('is null for a payload lacking a field or holding something other than a sha', () => {
    assert.equal(pullPushOf(syncEvent({ before: undefined })), null);
    assert.equal(pullPushOf(syncEvent({ repository: {} })), null);
    assert.equal(pullPushOf(syncEvent({ before: 'HEAD~1' })), null);
    assert.equal(pullPushOf({ ...syncEvent(), payload: 'not json' }), null);
  });
});

describe('rebaseNeutral', () => {
  it('drops the index lines and hunk line numbers, and keeps whitespace, context and the hunk heading', () => {
    const diff = 'diff --git a/a.ts b/a.ts\nindex 1111111..2222222 100644\n@@ -10,3 +12,4 @@ function f() {\n-a \n+a\n';
    assert.equal(rebaseNeutral(diff), 'diff --git a/a.ts b/a.ts\n@@ function f() {\n-a \n+a\n');
  });
});

describe('isPureRebase, on a real repository', () => {
  let repo: TempRepo;
  let fork: string;

  /** Commits every change in the work tree; returns the new commit's sha. */
  function commit(message: string): string {
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', message);
    return repo.git('rev-parse', 'HEAD').trim();
  }

  /** The push from `before` to `after` onto main's tip now, the repository being its own origin. */
  function push(before: string, after: string): PullPush {
    return { repo: 'acme/web', before, after, base: repo.git('rev-parse', 'main').trim() };
  }

  /** The branch's one commit, `content` in src/a.ts, made on top of main's tip. */
  function change(branch: string, content: string | Uint8Array): string {
    repo.git('checkout', '-q', '-B', branch, 'main');
    repo.write('src/a.ts', content);
    return commit(`${branch}: a`);
  }

  /** Moves main on by a commit to another file, as a pull request's base moves. */
  function moveMain(): void {
    repo.git('checkout', '-q', 'main');
    repo.write('src/other.ts', 'export const n = 1;\n');
    commit('main moves');
  }

  beforeEach(() => {
    repo = new TempRepo('rebase-only').init();
    repo.write('src/a.ts', "export const a = '1';\n");
    fork = commit('first');
    repo.git('branch', '-M', 'main');
    repo.git('remote', 'add', 'origin', repo.dir);
  });
  afterEach(() => repo.remove());

  it('is true for the same commit replayed onto a base that moved', async () => {
    const before = change('old', "export const a = '2';\n");
    moveMain();
    const after = change('new', "export const a = '2';\n");
    assert.equal(await isPureRebase(createGit(repo.dir, repo.env), push(before, after)), true);
  });

  it('is false for a rebase that also added a space inside a string, which patch ids ignore', async () => {
    const before = change('old', "export const a = '2';\n");
    moveMain();
    const after = change('new', "export const a = '2 ';\n");
    assert.equal(await isPureRebase(createGit(repo.dir, repo.env), push(before, after)), false);
  });

  it('is false for a rebase that also swapped one byte outside UTF-8 for another, true when the byte stayed (T8325)', async () => {
    const line = (letter: number): Buffer => Buffer.concat([Buffer.from("export const a = '"), Buffer.from([letter]), Buffer.from("';\n")]);
    const before = change('old', line(0xe8));
    moveMain();
    const kept = change('kept', line(0xe8));
    const swapped = change('swapped', line(0xe9));
    const git = createGit(repo.dir, repo.env);
    assert.equal(await isPureRebase(git, push(before, kept)), true);
    assert.equal(await isPureRebase(git, push(before, swapped)), false);
  });

  it("is false for a rebase plus a merge commit carrying code that is in no commit's diff", async () => {
    // A merge's diff-tree prints no diff, so it pairs with an empty commit: only the merge check catches it.
    change('old', "export const a = '2';\n");
    repo.git('commit', '-q', '--allow-empty', '-m', 'old: empty');
    const before = repo.git('rev-parse', 'HEAD').trim();
    moveMain();
    const rebased = change('new', "export const a = '2';\n");
    repo.write('src/a.ts', "export const a = '2';\nexport const extra = 1;\n");
    repo.git('add', '-A');
    const tree = repo.git('write-tree').trim();
    const merge = repo.git('commit-tree', tree, '-p', rebased, '-p', fork, '-m', 'merge').trim();
    assert.equal(await isPureRebase(createGit(repo.dir, repo.env), push(before, merge)), false);
  });

  it('is false for the same commits pushed again on the same base', async () => {
    const before = change('old', "export const a = '2';\n");
    assert.equal(await isPureRebase(createGit(repo.dir, repo.env), push(before, before)), false);
  });
});

describe('isPureRebase', () => {
  it('reads each side once and compares the one commit of each', async () => {
    const git = rebaseGit(`index 1111111..2222222 100644\n${DIFF}`, `index 3333333..4444444 100644\n${DIFF}`);
    assert.equal(await isPureRebase(git, PUSH), true);
  });

  it('is false when the push dropped or added a commit', async () => {
    const git = new FakeGit({
      [FETCH]: '',
      [OLD_BASE]: `${OLD_FORK}\n`,
      [NEW_BASE]: `${NEW_FORK}\n`,
      [`rev-list --merges ${OLD_FORK}..${BEFORE}`]: '',
      [`rev-list --merges ${NEW_FORK}..${AFTER}`]: '',
      [`rev-list --reverse ${OLD_FORK}..${BEFORE}`]: `${OLD_COMMIT}\n`,
      [`rev-list --reverse ${NEW_FORK}..${AFTER}`]: `${NEW_COMMIT}\n${'e'.repeat(40)}\n`,
    });
    assert.equal(await isPureRebase(git, PUSH), false);
  });

  it('is false when the fork did not move: the same commits pushed again prove nothing new', async () => {
    const git = new FakeGit({ [FETCH]: '', [OLD_BASE]: `${OLD_FORK}\n`, [NEW_BASE]: `${OLD_FORK}\n` });
    assert.equal(await isPureRebase(git, PUSH), false);
  });

  it('is false when git cannot fetch or read the before head, never guessing a skip', async () => {
    const git = new FakeGit({ [FETCH]: new GitError(FETCH.split(' '), 'fatal: remote error: upload-pack: not our ref', new Error('exit 128')) });
    assert.equal(await isPureRebase(git, PUSH), false);
  });
});

describe('checkPassed', () => {
  it('is true only when the named GitHub Actions check run concluded with success', async () => {
    assert.equal(await checkPassed(checksGh(BEFORE, [checkRun('success')]), 'acme/web', BEFORE, MACOS_LEG), true);
    assert.equal(await checkPassed(checksGh(BEFORE, [checkRun('cancelled')]), 'acme/web', BEFORE, MACOS_LEG), false);
    assert.equal(await checkPassed(checksGh(BEFORE, [checkRun(null)]), 'acme/web', BEFORE, MACOS_LEG), false);
    assert.equal(await checkPassed(checksGh(BEFORE, [checkRun('success', 'test (ubuntu-latest, node 22)')]), 'acme/web', BEFORE, MACOS_LEG), false);
    assert.equal(await checkPassed(checksGh(BEFORE, []), 'acme/web', BEFORE, MACOS_LEG), false);
  });

  it('is false for a run of the same name that another app made', async () => {
    assert.equal(await checkPassed(checksGh(BEFORE, [checkRun('success', MACOS_LEG, 'other-app')]), 'acme/web', BEFORE, MACOS_LEG), false);
    assert.equal(await checkPassed(checksGh(BEFORE, [{ name: MACOS_LEG, conclusion: 'success' }]), 'acme/web', BEFORE, MACOS_LEG), false);
  });

  it('is false when the read fails or answers in a shape GitHub never sends', async () => {
    const failing: RunGh = async () => {
      throw new Error('HTTP 403');
    };
    assert.equal(await checkPassed(failing, 'acme/web', BEFORE, MACOS_LEG), false);
    const odd: RunGh = async () => 'not json';
    assert.equal(await checkPassed(odd, 'acme/web', BEFORE, MACOS_LEG), false);
  });
});

describe('macosCall', () => {
  const pure = (): FakeGit => rebaseGit(DIFF, DIFF);

  it('leaves macOS out of a pure rebase of a head whose macOS leg passed', async () => {
    const call = await macosCall(syncEvent(), pure(), checksGh(BEFORE, [checkRun('success')]));
    assert.equal(call.skip, true);
    assert.match(call.why, /rebases bbbbbbb, whose test \(macos-latest, node 22\) passed/);
  });

  it("keeps macOS on a pure rebase of a head whose macOS leg failed, was cancelled or never ran", async () => {
    const call = await macosCall(syncEvent(), pure(), checksGh(BEFORE, [checkRun('failure')]));
    assert.deepEqual(call, { skip: false, why: `${MACOS_LEG} did not pass on bbbbbbb` });
  });

  it('keeps macOS, with no GitHub read, when the push changed a diff', async () => {
    const gh = checksGh(BEFORE, []);
    const call = await macosCall(syncEvent(), rebaseGit(DIFF, DIFF.replace('+2', '+3')), gh);
    assert.deepEqual(call, { skip: false, why: 'aaaaaaa is not a pure rebase of bbbbbbb' });
    assert.deepEqual(gh.calls, []);
  });

  it('leaves macOS out of a merge queue group, with no git or GitHub call, so a runner GitHub never starts drops no group (T7727)', async () => {
    const git = new FakeGit({});
    const gh = checksGh(BEFORE, []);
    const group: GithubEvent = { name: 'merge_group', headSha: AFTER, payload: { merge_group: { base_sha: BASE, head_sha: AFTER } } };
    assert.deepEqual(await macosCall(group, git, gh), { skip: true, why: 'a merge queue group: its pull request passed macOS, and main runs it once it lands' });
    assert.deepEqual(git.calls, []);
    assert.deepEqual(gh.calls, []);
  });

  it('keeps macOS, with no git or GitHub call, on a push to main and any run but a pull request push', async () => {
    const git = new FakeGit({});
    const gh = checksGh(BEFORE, []);
    const mainPush: GithubEvent = { name: 'push', headSha: AFTER, payload: { before: BEFORE, after: AFTER } };
    assert.deepEqual(await macosCall(mainPush, git, gh), { skip: false, why: 'not a pull request push' });
    assert.deepEqual(await macosCall({ ...mainPush, name: 'workflow_dispatch' }, git, gh), { skip: false, why: 'not a pull request push' });
    assert.deepEqual(git.calls, []);
    assert.deepEqual(gh.calls, []);
  });
});
