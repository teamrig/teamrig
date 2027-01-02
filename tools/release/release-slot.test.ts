import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { profileFor, readProfiles, type RepoProfile } from '../ship/repos.ts';
import { parseChannels, readChannels } from './channels.ts';
import { HOLD_LABEL } from './release-hold.ts';
import type { Fetch } from './release-merge.ts';
import { SLOT_WAIT_CAP_SECONDS, SLOT_WAIT_MARGIN_SECONDS, holdWaitSeconds, slotCommand, slotDecision, slotWaitSeconds } from './release-slot.ts';

const REPO = 'acme/tool';
const HEAD = 'release-please--branches--main';
const SHA = 'a'.repeat(40);
const BRANCH = { repo: REPO, main: 'main', head: HEAD };
const CHANNELS = parseChannels(JSON.stringify({ zone: 'Asia/Jerusalem', previewSlots: ['09:00', '12:00', '21:00'], stableAt: '20:00', soakHours: 3 }));
/** 09:30 in Asia/Jerusalem, winter time: inside the 09:00 slot, which started 07:00 UTC. */
const NOW = new Date('2026-11-22T07:30:00Z');

const OPEN = `/pulls?state=open&base=main&head=${encodeURIComponent(`acme:${HEAD}`)}&per_page=100`;
const CLOSED = `/pulls?state=closed&base=main&head=${encodeURIComponent(`acme:${HEAD}`)}&sort=updated&direction=desc&per_page=100`;
const RUNS = `/actions/workflows/ci.yml/runs?branch=${encodeURIComponent(HEAD)}&per_page=1`;
const eventsPath = (page: number): string => `/issues/12/events?per_page=100&page=${page}`;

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

const quiet = (over: Readonly<Record<string, unknown>> = {}) =>
  reader({
    [OPEN]: [{ number: 12, head: { sha: SHA }, labels: [] }],
    [CLOSED]: [{ number: 11, merged_at: '2026-11-21T19:30:00Z' }],
    [RUNS]: { workflow_runs: [{ head_sha: SHA, created_at: '2026-11-21T20:00:00Z' }] },
    ...over,
  });

describe('slotDecision', () => {
  it('runs ci on the held head once a new slot starts', async () => {
    assert.deepEqual(await slotDecision(quiet().get, BRANCH, CHANNELS, NOW), { dispatch: true, reason: `ci runs on \`${SHA}\` for the 09:00 slot` });
  });

  it('runs ci when ci last ran on another head, or never', async () => {
    assert.equal((await slotDecision(quiet({ [RUNS]: { workflow_runs: [{ head_sha: 'b'.repeat(40), created_at: '2026-11-22T07:10:00Z' }] } }).get, BRANCH, CHANNELS, NOW)).dispatch, true);
    assert.equal((await slotDecision(quiet({ [RUNS]: { workflow_runs: [] } }).get, BRANCH, CHANNELS, NOW)).dispatch, true);
  });

  it('runs nothing with no release pull request open, and reads no further', async () => {
    const fake = quiet({ [OPEN]: [] });
    assert.deepEqual(await slotDecision(fake.get, BRANCH, CHANNELS, NOW), { dispatch: false, reason: 'no release pull request is open', odd: false, waitSeconds: 0 });
    assert.deepEqual(fake.read, [OPEN]);
  });

  it('runs nothing, as odd, with two open release pull requests', async () => {
    assert.deepEqual(await slotDecision(quiet({ [OPEN]: [{ number: 12 }, { number: 13 }] }).get, BRANCH, CHANNELS, NOW), {
      dispatch: false,
      reason: '2 open pull requests come from the release branch',
      odd: true,
      waitSeconds: 0,
    });
  });

  it('runs nothing once a release merged in this slot, and waits for the next slot to start', async () => {
    const decision = await slotDecision(quiet({ [CLOSED]: [{ number: 11, merged_at: '2026-11-22T07:05:00Z' }] }).get, BRANCH, CHANNELS, NOW);
    assert.deepEqual(decision, {
      dispatch: false,
      reason: 'a preview release already merged in the 09:00 slot: the next starts at 12:00 Asia/Jerusalem',
      odd: false,
      waitSeconds: 150 * 60 + SLOT_WAIT_MARGIN_SECONDS,
    });
  });

  it('runs nothing when ci already started on this head in this slot, and waits for nothing', async () => {
    const decision = await slotDecision(quiet({ [RUNS]: { workflow_runs: [{ head_sha: SHA, created_at: '2026-11-22T07:01:00Z' }] }, [eventsPath(1)]: [] }).get, BRANCH, CHANNELS, NOW);
    assert.deepEqual(decision, { dispatch: false, reason: `ci already started on \`${SHA}\` in the 09:00 slot: its end decides`, odd: false, waitSeconds: 0 });
  });

  it("runs nothing and waits for nothing while a maintainer's label holds the release, reading no further", async () => {
    const fake = quiet({ [OPEN]: [{ number: 12, head: { sha: SHA }, labels: [{ name: HOLD_LABEL }] }] });
    const decision = await slotDecision(fake.get, BRANCH, CHANNELS, NOW);
    assert.ok(!decision.dispatch);
    assert.match(decision.reason, /a maintainer holds it/);
    assert.deepEqual([decision.odd, decision.waitSeconds], [false, 0]);
    assert.deepEqual(fake.read, [OPEN]);
  });

  const startedInSlot = { [RUNS]: { workflow_runs: [{ head_sha: SHA, created_at: '2026-11-22T07:01:00Z' }] } };
  const unlabeled = (at: string) => ({ event: 'unlabeled', label: { name: HOLD_LABEL }, created_at: at });

  it('runs ci again in the slot it already ran in once the hold was lifted after that start, not before it', async () => {
    const after = await slotDecision(quiet({ ...startedInSlot, [eventsPath(1)]: [unlabeled('2026-11-22T07:20:00Z')] }).get, BRANCH, CHANNELS, NOW);
    assert.deepEqual(after, { dispatch: true, reason: `ci runs on \`${SHA}\` again: a maintainer's hold was lifted after its last start` });
    const before = await slotDecision(quiet({ ...startedInSlot, [eventsPath(1)]: [unlabeled('2026-11-22T07:00:30Z')] }).get, BRANCH, CHANNELS, NOW);
    assert.equal(before.dispatch, false);
  });

  it('reads the issue events to their last page, and throws past ten full pages or on another shape', async () => {
    const full = Array.from({ length: 100 }, () => ({ event: 'renamed' }));
    const second = quiet({ ...startedInSlot, [eventsPath(1)]: full, [eventsPath(2)]: [unlabeled('2026-11-22T07:20:00Z')] });
    assert.equal((await slotDecision(second.get, BRANCH, CHANNELS, NOW)).dispatch, true);
    const endless = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [eventsPath(index + 1), full]));
    await assert.rejects(slotDecision(quiet({ ...startedInSlot, ...endless }).get, BRANCH, CHANNELS, NOW), /issue events page past 1000/);
    await assert.rejects(slotDecision(quiet({ ...startedInSlot, [eventsPath(1)]: {} }).get, BRANCH, CHANNELS, NOW), /issue event list is not a list/);
  });

  it('replays release pull request #2799: held at 15:30Z, its wait ends inside the 16:00Z slot, which runs ci with no other event', async () => {
    const channels = readChannels();
    const merged = { [CLOSED]: [{ number: 11, merged_at: '2026-11-30T13:40:00Z' }], [RUNS]: { workflow_runs: [{ head_sha: SHA, created_at: '2026-11-30T15:20:00Z' }] } };
    const held = await slotDecision(quiet(merged).get, BRANCH, channels, new Date('2026-11-30T15:30:00Z'));
    assert.ok(!held.dispatch);
    assert.equal(held.waitSeconds, 30 * 60 + SLOT_WAIT_MARGIN_SECONDS);
    const woke = new Date(Date.parse('2026-11-30T15:30:00Z') + held.waitSeconds * 1000);
    assert.deepEqual(await slotDecision(quiet(merged).get, BRANCH, channels, woke), { dispatch: true, reason: `ci runs on \`${SHA}\` for the 18:00 slot` });
  });
});

describe('holdWaitSeconds', () => {
  const NIGHTS = parseChannels(
    JSON.stringify({ zone: 'Asia/Jerusalem', previewSlots: ['09:00', '12:00', '21:00'], stableAt: '20:00', soakHours: 3, quiet: [{ from: '00:00', to: '08:00' }] }),
  );

  it('waits to the end of the quiet window, not the next slot, so no ci runs on a held release inside it', () => {
    // 07:00 Asia/Jerusalem: the window ends at 08:00, the next slot is 09:00.
    assert.equal(holdWaitSeconds(new Date('2026-11-22T05:00:20Z'), NIGHTS), 60 * 60 - 20 + SLOT_WAIT_MARGIN_SECONDS);
  });

  it('waits for the next slot outside a quiet window, capped', () => {
    assert.equal(holdWaitSeconds(new Date('2026-11-22T07:30:20Z'), NIGHTS), slotWaitSeconds(new Date('2026-11-22T07:30:20Z'), NIGHTS));
    assert.equal(holdWaitSeconds(new Date('2026-11-21T22:00:00Z'), NIGHTS), SLOT_WAIT_CAP_SECONDS);
  });

  it('holds a release in a quiet window with no merge in the slot, and waits to its end', async () => {
    // 21:30 UTC Sat = 23:30 Asia/Jerusalem is the 21:00 slot; 22:30 UTC = 00:30 is inside the window.
    const decision = await slotDecision(quiet().get, BRANCH, NIGHTS, new Date('2026-11-21T22:30:00Z'));
    assert.deepEqual(decision, {
      dispatch: false,
      reason: 'release merges wait out the quiet window 00:00-08:00 Asia/Jerusalem: it ends at 08:00 Asia/Jerusalem',
      odd: false,
      waitSeconds: SLOT_WAIT_CAP_SECONDS,
    });
  });
});

describe('slotWaitSeconds', () => {
  it('counts to just past the next slot start, less the seconds already gone in this minute', () => {
    assert.equal(slotWaitSeconds(new Date('2026-11-22T07:30:20Z'), CHANNELS), 150 * 60 - 20 + SLOT_WAIT_MARGIN_SECONDS);
    assert.equal(slotWaitSeconds(new Date('2026-11-22T09:59:00Z'), CHANNELS), 60 + SLOT_WAIT_MARGIN_SECONDS);
  });

  it('caps a wait past midnight, so the overnight wait takes more than one run, each under its timeout', () => {
    // 21:30 Asia/Jerusalem: the next slot is 09:00, 690 minutes on.
    const late = new Date('2026-11-22T19:30:00Z');
    assert.equal(slotWaitSeconds(late, CHANNELS), SLOT_WAIT_CAP_SECONDS);
    const second = new Date(late.getTime() + 2 * SLOT_WAIT_CAP_SECONDS * 1000);
    assert.equal(slotWaitSeconds(second, CHANNELS), (690 - 600) * 60 + SLOT_WAIT_MARGIN_SECONDS);
  });

  it('waits a full day with one slot a day, at that slot', () => {
    const one = parseChannels(JSON.stringify({ zone: 'UTC', previewSlots: ['09:00'], stableAt: '20:00', soakHours: 3 }));
    assert.equal(slotWaitSeconds(new Date('2026-11-22T09:00:00Z'), one), SLOT_WAIT_CAP_SECONDS);
  });

  it('throws on answers of another shape', async () => {
    await assert.rejects(slotDecision(quiet({ [OPEN]: [{ number: 12, head: { sha: 'abc' }, labels: [] }] }).get, BRANCH, CHANNELS, NOW), /head\.sha is not a commit sha/);
    await assert.rejects(slotDecision(quiet({ [RUNS]: {} }).get, BRANCH, CHANNELS, NOW), /workflow run list is not a list/);
    await assert.rejects(slotDecision(quiet({ [RUNS]: { workflow_runs: [{ head_sha: SHA, created_at: 'soon' }] } }).get, BRANCH, CHANNELS, NOW), /created_at is not a time/);
  });
});

describe('slotCommand', () => {
  const PROFILE: RepoProfile = { ...profileFor(readProfiles(), 'teamrig/teamrig'), main: 'main', release: { head: HEAD, changelog: 'CHANGELOG.md', queue: false } };
  const PROFILES: ReadonlyMap<string, RepoProfile> = new Map([[REPO, PROFILE]]);
  let dir: string;
  let output: string;
  let summary: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'release-slot-'));
    output = join(dir, 'output');
    summary = join(dir, 'summary');
    writeFileSync(output, '');
    writeFileSync(summary, '');
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** A fetch answering GitHub's paths from a fake reader, recording the token each call carried. */
  const fetchOf = (answers: Readonly<Record<string, unknown>>, tokens: string[]): Fetch => async (url, init) => {
    tokens.push(new Headers(init.headers).get('authorization') ?? '');
    const path = url.replace(`https://api.github.com/repos/${REPO}`, '');
    if (!(path in answers)) return new Response('', { status: 404 });
    return new Response(JSON.stringify(answers[path]), { status: 200 });
  };
  const env = { GITHUB_REPOSITORY: REPO, GITHUB_TOKEN: 'read-token', GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '' };

  it('writes dispatch and the release branch, and the reason to the summary', async () => {
    const tokens: string[] = [];
    const printed: string[] = [];
    const answers = {
      [OPEN]: [{ number: 12, head: { sha: SHA }, labels: [] }],
      [CLOSED]: [],
      [RUNS]: { workflow_runs: [] },
    };
    const code = await slotCommand({ ...env, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary }, { profiles: PROFILES, fetchFn: fetchOf(answers, tokens), channels: CHANNELS, now: NOW, out: (line) => printed.push(line) });
    assert.equal(code, 0);
    assert.equal(readFileSync(output, 'utf8'), `dispatch=true\nref=${HEAD}\nwait=0\n`);
    assert.equal(readFileSync(summary, 'utf8'), `Release slot: ci runs on \`${SHA}\` for the 09:00 slot\n`);
    assert.deepEqual(printed, [`Release slot: ci runs on \`${SHA}\` for the 09:00 slot`]);
    assert.ok(tokens.length === 3 && tokens.every((token) => token.endsWith('read-token')));
  });

  it('writes no dispatch, and exits 1 on two open release pull requests', async () => {
    const code = await slotCommand(
      { ...env, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary },
      { profiles: PROFILES, fetchFn: fetchOf({ [OPEN]: [{ number: 12 }, { number: 13 }] }, []), channels: CHANNELS, now: NOW, out: () => undefined },
    );
    assert.equal(code, 1);
    assert.equal(readFileSync(output, 'utf8'), 'dispatch=false\nwait=0\n');
    assert.equal(readFileSync(summary, 'utf8'), 'Release slot: no ci run: 2 open pull requests come from the release branch\n');
  });

  it('writes the wait, and says it in the summary, when the clock holds the release', async () => {
    const answers = { [OPEN]: [{ number: 12, head: { sha: SHA }, labels: [] }], [CLOSED]: [{ number: 11, merged_at: '2026-11-22T07:05:00Z' }] };
    const code = await slotCommand({ ...env, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary }, { profiles: PROFILES, fetchFn: fetchOf(answers, []), channels: CHANNELS, now: NOW, out: () => undefined });
    assert.equal(code, 0);
    assert.equal(readFileSync(output, 'utf8'), 'dispatch=false\nwait=9060\n');
    assert.equal(
      readFileSync(summary, 'utf8'),
      'Release slot: no ci run: a preview release already merged in the 09:00 slot: the next starts at 12:00 Asia/Jerusalem (waits 9060 s, then runs this check again)\n',
    );
  });

  it('throws on a missing value or a repository with no release', async () => {
    const deps = { profiles: PROFILES, fetchFn: fetchOf({}, []), channels: CHANNELS, now: NOW, out: () => undefined };
    await assert.rejects(slotCommand({ ...env, GITHUB_STEP_SUMMARY: summary }, deps), /GITHUB_OUTPUT is not set/);
    await assert.rejects(
      slotCommand({ ...env, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary }, { ...deps, profiles: new Map([[REPO, { ...PROFILE, release: null }]]) }),
      /names no release pull request for acme\/tool/,
    );
  });
});

describe('release slot CLI', () => {
  it('takes no arguments', () => {
    const run = spawnSync(process.execPath, [fileURLToPath(new URL('./release-slot-cli.ts', import.meta.url)), 'extra'], { encoding: 'utf8' });
    assert.equal(run.status, 2, run.stderr);
    assert.match(run.stderr, /takes no arguments/);
  });
});
