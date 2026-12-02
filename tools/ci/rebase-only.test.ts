import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FakeGit } from '../lib/fake-git.ts';
import { GitError } from '../lib/git.ts';
import { isRecord } from '../lib/guards.ts';
import type { RunGh } from './every-check.ts';
import type { GithubEvent } from './github-range.ts';
import { MACOS_LEG, checkPassed, isPureRebase, macosCall, pullPushOf, type PullPush } from './rebase-only.ts';

const BEFORE = 'b'.repeat(40);
const AFTER = 'a'.repeat(40);
const BASE = 'c'.repeat(40);
const OLD_FORK = '1'.repeat(40);
const NEW_FORK = '2'.repeat(40);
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
const NEW_OWN = `cherry ${BEFORE} ${AFTER} ${NEW_FORK}`;
const OLD_OWN = `cherry ${AFTER} ${BEFORE} ${OLD_FORK}`;

function rebaseGit(newOwn: string, oldOwn: string): FakeGit {
  return new FakeGit({ [FETCH]: '', [OLD_BASE]: `${OLD_FORK}\n`, [NEW_BASE]: `${NEW_FORK}\n`, [NEW_OWN]: newOwn, [OLD_OWN]: oldOwn });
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

describe('isPureRebase', () => {
  it('is true when every commit on each side has a patch-equal one on the other and the fork moved', async () => {
    const git = rebaseGit(`- ${'d'.repeat(40)}\n- ${'e'.repeat(40)}\n`, `- ${'f'.repeat(40)}\n- ${'9'.repeat(40)}\n`);
    assert.equal(await isPureRebase(git, PUSH), true);
    assert.deepEqual(git.calls.map((call) => call.join(' ')), [FETCH, OLD_BASE, NEW_BASE, NEW_OWN, OLD_OWN]);
  });

  it('is false when the push changed a patch, added a commit or dropped one', async () => {
    assert.equal(await isPureRebase(rebaseGit(`- ${'d'.repeat(40)}\n+ ${'e'.repeat(40)}\n`, `- ${'f'.repeat(40)}\n`), PUSH), false, 'a changed or added commit');
    assert.equal(await isPureRebase(rebaseGit(`- ${'d'.repeat(40)}\n`, `- ${'f'.repeat(40)}\n+ ${'9'.repeat(40)}\n`), PUSH), false, 'a dropped commit');
  });

  it('is false when the fork did not move: the same commits pushed again prove nothing new', async () => {
    const git = new FakeGit({ [FETCH]: '', [OLD_BASE]: `${OLD_FORK}\n`, [NEW_BASE]: `${OLD_FORK}\n` });
    assert.equal(await isPureRebase(git, PUSH), false);
  });

  it('is false when either side has no commits of its own', async () => {
    assert.equal(await isPureRebase(rebaseGit('', `- ${'f'.repeat(40)}\n`), PUSH), false);
  });

  it('is false when git cannot fetch or read the before head, never guessing a skip', async () => {
    const git = new FakeGit({ [FETCH]: new GitError(FETCH.split(' '), 'fatal: remote error: upload-pack: not our ref', new Error('exit 128')) });
    assert.equal(await isPureRebase(git, PUSH), false);
  });
});

describe('checkPassed', () => {
  it('is true only when the named check run concluded with success', async () => {
    assert.equal(await checkPassed(checksGh(BEFORE, [{ name: MACOS_LEG, conclusion: 'success' }]), 'acme/web', BEFORE, MACOS_LEG), true);
    assert.equal(await checkPassed(checksGh(BEFORE, [{ name: MACOS_LEG, conclusion: 'cancelled' }]), 'acme/web', BEFORE, MACOS_LEG), false);
    assert.equal(await checkPassed(checksGh(BEFORE, [{ name: MACOS_LEG, conclusion: null }]), 'acme/web', BEFORE, MACOS_LEG), false);
    assert.equal(await checkPassed(checksGh(BEFORE, [{ name: 'test (ubuntu-latest, node 22)', conclusion: 'success' }]), 'acme/web', BEFORE, MACOS_LEG), false);
    assert.equal(await checkPassed(checksGh(BEFORE, []), 'acme/web', BEFORE, MACOS_LEG), false);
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
  const pure = (): FakeGit => rebaseGit(`- ${'d'.repeat(40)}\n`, `- ${'f'.repeat(40)}\n`);

  it('leaves macOS out of a pure rebase of a head whose macOS leg passed', async () => {
    const call = await macosCall(syncEvent(), pure(), checksGh(BEFORE, [{ name: MACOS_LEG, conclusion: 'success' }]));
    assert.equal(call.skip, true);
    assert.match(call.why, /rebases bbbbbbb, whose test \(macos-latest, node 22\) passed/);
  });

  it("keeps macOS on a pure rebase of a head whose macOS leg failed, was cancelled or never ran", async () => {
    const call = await macosCall(syncEvent(), pure(), checksGh(BEFORE, [{ name: MACOS_LEG, conclusion: 'failure' }]));
    assert.deepEqual(call, { skip: false, why: `${MACOS_LEG} did not pass on bbbbbbb` });
  });

  it('keeps macOS, with no GitHub read, when the push changed a patch', async () => {
    const gh = checksGh(BEFORE, []);
    const call = await macosCall(syncEvent(), rebaseGit(`+ ${'d'.repeat(40)}\n`, `- ${'f'.repeat(40)}\n`), gh);
    assert.deepEqual(call, { skip: false, why: 'aaaaaaa is not a pure rebase of bbbbbbb' });
    assert.deepEqual(gh.calls, []);
  });

  it('keeps macOS, with no git or GitHub call, on a merge queue group or any run but a pull request push', async () => {
    const git = new FakeGit({});
    const gh = checksGh(BEFORE, []);
    assert.deepEqual(await macosCall({ ...syncEvent(), name: 'merge_group' }, git, gh), { skip: false, why: 'not a pull request push' });
    assert.deepEqual(git.calls, []);
    assert.deepEqual(gh.calls, []);
  });
});
