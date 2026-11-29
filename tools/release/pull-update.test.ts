import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { profileFor, readProfiles, type RepoProfile } from '../ship/repos.ts';
import { parseChannels } from './channels.ts';
import type { Fetch } from './release-merge.ts';
import { pullUpdate, pullUpdateCommand, releaseHead, type ReleaseHead } from './pull-update.ts';

const CHANNELS = parseChannels(JSON.stringify({ zone: 'Asia/Jerusalem', previewSlots: ['09:00', '12:00', '21:00'], stableAt: '20:00', soakHours: 3 }));
/** 09:00 in Asia/Jerusalem, winter time (UTC+2). */
const SLOT_START = new Date('2026-11-22T07:00:00Z');
const minutesAfter = (minutes: number): Date => new Date(SLOT_START.getTime() + minutes * 60_000);
/** A head committed `at`, no release merged yet, its ci passed and main not past it, unless `more` says otherwise. */
const headAt = (at: Date, more: Partial<Pick<Extract<ReleaseHead, { kind: 'one' }>, 'lastRelease' | 'ci' | 'behindMain'>> = {}): ReleaseHead => ({
  kind: 'one',
  committedAt: at,
  lastRelease: null,
  ci: 'passed',
  behindMain: false,
  ...more,
});
/** The release pull request's head as the last slot (21:00 the day before) left it. */
const OLD_HEAD = headAt(new Date('2026-11-21T19:05:00Z'));

const REPO = 'acme/tool';
const HEAD = 'release-please--branches--main';
const SHA = 'a'.repeat(40);
const BRANCH = { repo: REPO, main: 'main', head: HEAD };
const OPEN = `/pulls?state=open&base=main&head=${encodeURIComponent(`acme:${HEAD}`)}&per_page=100`;
const COMMIT = `/commits/${SHA}`;
const CLOSED = `/pulls?state=closed&base=main&head=${encodeURIComponent(`acme:${HEAD}`)}&sort=updated&direction=desc&per_page=100`;
const RUNS = `/actions/workflows/ci.yml/runs?head_sha=${SHA}&per_page=100`;
const COMPARE = `/compare/${SHA}...main`;
/** The reads of a head whose ci passed, no release merged yet and main two commits past it. */
const HEAD_READS = {
  [CLOSED]: [{ number: 9, merged_at: null }],
  [RUNS]: { workflow_runs: [{ status: 'completed', conclusion: 'success' }] },
  [COMPARE]: { ahead_by: 2 },
};

describe('pullUpdate', () => {
  it('moves the release pull request on the hourly run once its head predates the slot', () => {
    assert.deepEqual(pullUpdate('schedule', minutesAfter(1), CHANNELS, OLD_HEAD), {
      update: true,
      reason: "the release pull request's head predates the 09:00 slot: it takes main's commits",
    });
  });

  it('moves it on a scheduled run GitHub delayed past the slot’s first hour', () => {
    assert.equal(pullUpdate('schedule', minutesAfter(150), CHANNELS, OLD_HEAD).update, true);
  });

  it('moves it on a push after the slot started when its head is older, so no hourly run is needed', () => {
    assert.deepEqual(pullUpdate('push', minutesAfter(95), CHANNELS, OLD_HEAD), {
      update: true,
      reason: "the release pull request's head predates the 09:00 slot: it takes main's commits",
    });
  });

  it('leaves it still on a second run in the same slot while its ci runs, so its ci finishes', () => {
    const running = headAt(minutesAfter(3), { ci: 'running', behindMain: true });
    assert.deepEqual(pullUpdate('push', minutesAfter(40), CHANNELS, running), {
      update: false,
      reason: 'the release pull request already moved in the 09:00 slot and its ci has not ended: it stays as it is',
    });
    assert.equal(pullUpdate('schedule', minutesAfter(61), CHANNELS, running).update, false);
    // A run held for approval never started, so it is no end to move on.
    assert.equal(pullUpdate('push', minutesAfter(40), CHANNELS, headAt(minutesAfter(3), { ci: 'none', behindMain: true })).update, false);
  });

  it('leaves a moved head whose ci passed in a slot with no release yet, so release-merge.yml merges it', () => {
    assert.deepEqual(pullUpdate('push', minutesAfter(40), CHANNELS, headAt(minutesAfter(3), { behindMain: true })), {
      update: false,
      reason: 'the release pull request already moved in the 09:00 slot and its ci passed: release-merge.yml merges it as it is',
    });
  });

  it('leaves a moved head that holds every commit of main', () => {
    const released = headAt(minutesAfter(3), { lastRelease: minutesAfter(1) });
    assert.deepEqual(pullUpdate('workflow_run', minutesAfter(30), CHANNELS, released), {
      update: false,
      reason: 'the release pull request already moved in the 09:00 slot and holds every commit of main: it stays as it is',
    });
  });

  it('moves a head that cannot merge in this slot once its ci ended and main gained commits (T6044, 11-29)', () => {
    // 11-29: a release merged at 13:58 IST, the head moved at 14:10 and its ci passed; the push at 14:24 was held.
    const slot = new Date('2026-11-29T10:00:00Z');
    const after = (minutes: number): Date => new Date(slot.getTime() + minutes * 60_000);
    const held = headAt(after(130), { lastRelease: after(118), behindMain: true });
    assert.deepEqual(pullUpdate('push', after(144), CHANNELS, held), {
      update: true,
      reason: "a preview release already merged in the 12:00 slot: the next starts at 21:00 Asia/Jerusalem, so its ci passed for nothing in this slot: it takes main's commits",
    });
    // The end of its ci moves it too, with no later push.
    assert.equal(pullUpdate('workflow_run', after(140), CHANNELS, held).update, true);
  });

  it('moves a head whose ci failed once main gained commits', () => {
    assert.deepEqual(pullUpdate('workflow_run', minutesAfter(30), CHANNELS, headAt(minutesAfter(3), { ci: 'failed', behindMain: true })), {
      update: true,
      reason: "the release pull request already moved in the 09:00 slot, but its ci failed: it takes main's commits",
    });
  });

  it('moves a busy main once per finished ci: a run after the move waits for the new ci', () => {
    const released = { lastRelease: minutesAfter(1), behindMain: true };
    assert.equal(pullUpdate('push', minutesAfter(20), CHANNELS, headAt(minutesAfter(3), released)).update, true);
    // The move rewrote the head at 20 minutes; the pushes until its ci ends leave it.
    for (const minute of [22, 25, 31]) assert.equal(pullUpdate('push', minutesAfter(minute), CHANNELS, headAt(minutesAfter(20), { ...released, ci: 'running' })).update, false);
  });

  it('counts the slot that wraps past midnight from its own start', () => {
    // 01:30 the next day falls in the 21:00 slot, which started 19:00 UTC.
    assert.equal(pullUpdate('push', new Date('2026-11-22T23:30:00Z'), CHANNELS, headAt(new Date('2026-11-22T19:10:00Z'))).update, false);
    assert.equal(pullUpdate('push', new Date('2026-11-22T23:30:00Z'), CHANNELS, headAt(new Date('2026-11-22T18:50:00Z'))).update, true);
  });

  it('lets release-please open one when none is open', () => {
    assert.deepEqual(pullUpdate('push', minutesAfter(5), CHANNELS, { kind: 'none' }), {
      update: true,
      reason: 'no release pull request is open: release-please may open one',
    });
  });

  it('moves none of two open release pull requests', () => {
    assert.deepEqual(pullUpdate('schedule', minutesAfter(5), CHANNELS, { kind: 'many', count: 2 }), {
      update: false,
      reason: '2 open pull requests come from the release branch: none is moved',
    });
  });

  it('moves it when ci ends and its head predates the slot', () => {
    assert.equal(pullUpdate('workflow_run', minutesAfter(5), CHANNELS, OLD_HEAD).update, true);
  });

  it('updates it on a run by hand, at any time', () => {
    assert.equal(pullUpdate('workflow_dispatch', minutesAfter(120), CHANNELS, headAt(minutesAfter(110))).update, true);
  });

  it('refuses an event release.yml does not run on', () => {
    assert.throws(() => pullUpdate('pull_request', minutesAfter(1), CHANNELS, OLD_HEAD), /not pull_request/);
  });
});

/** A fake repository reader answering by path, recording each path read. */
function reader(answers: Readonly<Record<string, unknown>>) {
  const read: string[] = [];
  const get = async (path: string): Promise<unknown> => {
    read.push(path);
    if (!(path in answers)) throw new Error(`no fake answer for ${path}`);
    return answers[path];
  };
  return { get, read };
}

describe('releaseHead', () => {
  const ONE = { [OPEN]: [{ number: 12, head: { sha: SHA } }], [COMMIT]: { commit: { committer: { date: '2026-11-22T07:03:00Z' } } }, ...HEAD_READS };

  it("reads the one open release pull request's head commit time, the last release, its ci and main's lead", async () => {
    const fake = reader({ ...ONE, [CLOSED]: [{ number: 9, merged_at: '2026-11-22T07:01:00Z' }, { number: 8, merged_at: null }] });
    assert.deepEqual(await releaseHead(fake.get, BRANCH), {
      kind: 'one',
      committedAt: new Date('2026-11-22T07:03:00Z'),
      lastRelease: new Date('2026-11-22T07:01:00Z'),
      ci: 'passed',
      behindMain: true,
    });
    assert.deepEqual(fake.read, [OPEN, COMMIT, CLOSED, RUNS, COMPARE]);
  });

  it('reads ci from the newest run, passing over runs held for approval', async () => {
    const ciOf = async (runs: readonly unknown[]): Promise<ReleaseHead> => releaseHead(reader({ ...ONE, [RUNS]: { workflow_runs: runs } }).get, BRANCH);
    const held = { status: 'completed', conclusion: 'action_required' };
    const ci = (head: ReleaseHead): string => (head.kind === 'one' ? head.ci : head.kind);
    assert.equal(ci(await ciOf([held])), 'none');
    assert.equal(ci(await ciOf([])), 'none');
    assert.equal(ci(await ciOf([held, { status: 'completed', conclusion: 'failure' }, { status: 'completed', conclusion: 'success' }])), 'failed');
    assert.equal(ci(await ciOf([{ status: 'completed', conclusion: 'success' }, { status: 'in_progress', conclusion: null }])), 'running');
    assert.equal(ci(await ciOf([{ status: 'queued', conclusion: null }])), 'running');
  });

  it('reads main as not past a head that holds every commit of it', async () => {
    const head = await releaseHead(reader({ ...ONE, [COMPARE]: { ahead_by: 0 } }).get, BRANCH);
    assert.equal(head.kind === 'one' && head.behindMain, false);
  });

  it('reads no commit when none or more than one is open', async () => {
    const none = reader({ [OPEN]: [] });
    assert.deepEqual(await releaseHead(none.get, BRANCH), { kind: 'none' });
    assert.deepEqual(none.read, [OPEN]);
    assert.deepEqual(await releaseHead(reader({ [OPEN]: [{ number: 12 }, { number: 13 }] }).get, BRANCH), { kind: 'many', count: 2 });
  });

  it('throws on answers of another shape', async () => {
    await assert.rejects(releaseHead(reader({ [OPEN]: [{ number: 12, head: { sha: 'abc' } }] }).get, BRANCH), /head\.sha is not a commit sha/);
    await assert.rejects(releaseHead(reader({ [OPEN]: [{ number: 12, head: { sha: SHA } }], [COMMIT]: { commit: {} } }).get, BRANCH), /committer\.date is not a time/);
    await assert.rejects(releaseHead(reader({ ...ONE, [RUNS]: {} }).get, BRANCH), /workflow run list is not a list/);
    await assert.rejects(releaseHead(reader({ ...ONE, [RUNS]: { workflow_runs: [{ conclusion: 'success' }] } }).get, BRANCH), /workflow run status is not text/);
    await assert.rejects(releaseHead(reader({ ...ONE, [COMPARE]: {} }).get, BRANCH), /compare ahead_by is not a number/);
  });
});

describe('pullUpdateCommand', () => {
  const PROFILE: RepoProfile = { ...profileFor(readProfiles(), 'teamrig/teamrig'), main: 'main', release: { head: HEAD, changelog: 'CHANGELOG.md', queue: false } };
  const PROFILES: ReadonlyMap<string, RepoProfile> = new Map([[REPO, PROFILE]]);
  let dir: string;
  let output: string;
  let summary: string;
  const lines: string[] = [];
  const tokens: string[] = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pull-update-'));
    output = join(dir, 'output');
    summary = join(dir, 'summary');
    writeFileSync(output, '');
    writeFileSync(summary, '');
    lines.length = 0;
    tokens.length = 0;
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** A fetch answering GitHub's paths from fixed answers, recording the token each call carried. */
  const fetchOf = (answers: Readonly<Record<string, unknown>>): Fetch => async (url, init) => {
    tokens.push(new Headers(init.headers).get('authorization') ?? '');
    const path = url.replace(`https://api.github.com/repos/${REPO}`, '');
    if (!(path in answers)) return new Response('', { status: 404 });
    return new Response(JSON.stringify(answers[path]), { status: 200 });
  };
  const OLD = { [OPEN]: [{ number: 12, head: { sha: SHA } }], [COMMIT]: { commit: { committer: { date: '2026-11-21T19:05:00Z' } } }, ...HEAD_READS };

  const run = (env: Readonly<Record<string, string | undefined>>, now: Date, answers: Readonly<Record<string, unknown>> = OLD): Promise<number> =>
    pullUpdateCommand(
      { GITHUB_REPOSITORY: REPO, GITHUB_TOKEN: 'job-token', GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, ...env },
      { profiles: PROFILES, fetchFn: fetchOf(answers), channels: CHANNELS, now, out: (line) => lines.push(line) },
    );

  it("writes update=true and its reason on a push after the slot started, read with the job's token", async () => {
    assert.equal(await run({ GITHUB_EVENT_NAME: 'push' }, minutesAfter(95)), 0);
    const line = "Release pull request: updates: the release pull request's head predates the 09:00 slot: it takes main's commits";
    assert.equal(readFileSync(output, 'utf8'), 'update=true\n');
    assert.equal(readFileSync(summary, 'utf8'), `${line}\n`);
    assert.deepEqual(lines, [line]);
    assert.ok(tokens.length === 5 && tokens.every((token) => token.endsWith('job-token')));
  });

  it('writes update=false once the pull request moved in this slot and may still merge in it', async () => {
    const moved = { ...OLD, [COMMIT]: { commit: { committer: { date: '2026-11-22T07:02:00Z' } } } };
    assert.equal(await run({ GITHUB_EVENT_NAME: 'schedule' }, minutesAfter(30), moved), 0);
    assert.equal(readFileSync(output, 'utf8'), 'update=false\n');
  });

  /** Writes a workflow_run event payload into the run's folder and returns its path. */
  const eventFile = (fullName: string, branch: string): string => {
    const path = join(dir, 'event.json');
    writeFileSync(path, JSON.stringify({ workflow_run: { head_repository: { full_name: fullName }, head_branch: branch } }));
    return path;
  };
  const HELD = { ...OLD, [COMMIT]: { commit: { committer: { date: '2026-11-22T07:02:00Z' } } }, [CLOSED]: [{ number: 9, merged_at: '2026-11-22T07:01:00Z' }] };

  it('writes update=true when ci ends on a moved head held by a release in this slot', async () => {
    assert.equal(await run({ GITHUB_EVENT_NAME: 'workflow_run', GITHUB_EVENT_PATH: eventFile(REPO, HEAD) }, minutesAfter(30), HELD), 0);
    assert.equal(readFileSync(output, 'utf8'), 'update=true\n');
  });

  it("refuses a workflow_run from a fork's branch of the release head's name, reading nothing from GitHub", async () => {
    const env = { GITHUB_EVENT_NAME: 'workflow_run', GITHUB_EVENT_PATH: eventFile('someone/fork', HEAD) };
    await assert.rejects(run(env, minutesAfter(30), HELD), /came from someone\/fork, not acme\/tool/);
    assert.equal(readFileSync(output, 'utf8'), '');
    assert.deepEqual(tokens, []);
  });

  it('refuses a workflow_run on another branch of this repository', async () => {
    const env = { GITHUB_EVENT_NAME: 'workflow_run', GITHUB_EVENT_PATH: eventFile(REPO, 'feat/other') };
    await assert.rejects(run(env, minutesAfter(30), HELD), /ran on feat\/other, not the release head/);
    assert.equal(readFileSync(output, 'utf8'), '');
  });

  it('refuses a workflow_run with no event payload, or one without workflow_run', async () => {
    await assert.rejects(run({ GITHUB_EVENT_NAME: 'workflow_run' }, minutesAfter(30), HELD), /GITHUB_EVENT_PATH is not set/);
    const path = join(dir, 'empty.json');
    writeFileSync(path, '{}');
    await assert.rejects(run({ GITHUB_EVENT_NAME: 'workflow_run', GITHUB_EVENT_PATH: path }, minutesAfter(30), HELD), /payload has no workflow_run/);
    assert.equal(readFileSync(output, 'utf8'), '');
  });

  it('reads nothing from GitHub on a run by hand', async () => {
    assert.equal(await run({ GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_TOKEN: undefined, GITHUB_REPOSITORY: undefined }, minutesAfter(2), {}), 0);
    assert.equal(readFileSync(output, 'utf8'), 'update=true\n');
    assert.deepEqual(tokens, []);
  });

  it('throws naming a missing value, writing no output', async () => {
    await assert.rejects(run({ GITHUB_EVENT_NAME: undefined }, minutesAfter(2)), /GITHUB_EVENT_NAME is not set/);
    await assert.rejects(run({ GITHUB_EVENT_NAME: 'push', GITHUB_TOKEN: undefined }, minutesAfter(2)), /GITHUB_TOKEN is not set/);
    assert.equal(readFileSync(output, 'utf8'), '');
  });

  it('throws for a repository with no release pull request', async () => {
    const env = { GITHUB_REPOSITORY: REPO, GITHUB_TOKEN: 't', GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, GITHUB_EVENT_NAME: 'push' };
    const profiles = new Map([[REPO, { ...PROFILE, release: null }]]);
    await assert.rejects(pullUpdateCommand(env, { profiles, fetchFn: fetchOf(OLD), channels: CHANNELS, now: minutesAfter(2), out: () => undefined }), /names no release pull request for acme\/tool/);
  });
});
