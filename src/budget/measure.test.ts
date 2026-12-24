import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { claudeSessionTranscripts } from '../adapters/hosts/claude-code/transcript-files.ts';
import { antigravitySessionTranscripts } from '../adapters/hosts/antigravity-cli/transcript-files.ts';
import { toolCallShape } from '../adapters/hosts/antigravity-cli/tool-call.ts';
import { antigravityTranscriptReader } from '../adapters/hosts/antigravity-cli/transcript.ts';
import { antigravityUsageMeter } from '../adapters/hosts/antigravity-cli/usage.ts';
import { Roster } from '../config/roster.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { MemoryTranscripts } from '../testing/memory-transcripts.ts';
import { shippedToolCall, shippedTranscripts } from '../testing/shipped-transcripts.ts';
import { shippedUsage } from '../testing/shipped-usage.ts';
import { replyLine, transcript, type FixtureReply } from '../testing/transcript-lines.ts';
import { measure, OUTSIDE_ID, type MeasureDeps, type MeasureInput } from './measure.ts';
import { emptyPatterns } from './patterns.ts';
import { EMPTY_USAGE, MemoryUsageStore, type UsageState } from './store.ts';

const NOW = '2030-01-08T10:00:00Z';
const DAY = '2030-01-08';
const SINCE = Date.parse('2030-01-07T00:00:00Z');
const PROJECTS = join('/', 'u', '.claude', 'projects');
const PROJECT = join(PROJECTS, 'app');
const ROSTER = new Roster({ sessions: ['lead', 'alpha', 'bravo'], names: { lead: 'captain' }, roles: { lead: 'lead' } }, 'app');

const TITLED_ALPHA = '0000000a-0000-4000-8000-000000000001';
const MARKED_BRAVO = '0000000b-0000-4000-8000-000000000002';
const STRANGER = '0000000c-0000-4000-8000-000000000003';
const OLD = '0000000d-0000-4000-8000-000000000004';

function path(session: string): string {
  return join(PROJECT, `${session}.jsonl`);
}

function subagent(session: string, name: string): string {
  return join(PROJECT, session, 'subagents', `${name}.jsonl`);
}

/** A reply of `input` plain input tokens, so its W is `input`. */
function reply(id: string, input: number): string {
  const fixture: FixtureReply = { id, requestId: `q-${id}`, at: `${DAY}T09:00:00.000Z`, usage: { input } };
  return replyLine(fixture);
}

const TITLES: Readonly<Record<string, string>> = { [path(TITLED_ALPHA)]: 'alpha', [path(STRANGER)]: 'release checks' };

interface World {
  readonly deps: MeasureDeps;
  readonly team: MemoryUsageStore;
  readonly outside: MemoryUsageStore;
  readonly input: MeasureInput;
}

function world(input: Partial<MeasureInput> = {}): World {
  const changed = Date.parse(NOW);
  const transcripts = new MemoryTranscripts();
  transcripts.set(path(TITLED_ALPHA), transcript([reply('a1', 100), reply('a2', 20)]), changed);
  transcripts.set(subagent(TITLED_ALPHA, 'agent-1'), transcript([reply('a3', 5)]), changed);
  transcripts.set(subagent(MARKED_BRAVO, 'agent-2'), transcript([reply('b1', 40)]), changed);
  transcripts.set(path(STRANGER), transcript([reply('c1', 7)]), changed);
  transcripts.set(path(OLD), transcript([reply('d1', 1_000)]), SINCE - 1);
  const team = new MemoryUsageStore();
  const outside = new MemoryUsageStore();
  return {
    deps: { transcripts, reader: shippedTranscripts(), toolCall: shippedToolCall(), usage: shippedUsage(), titleOf: async (file) => TITLES[file], team, outside, clock: new FakeClock(NOW) },
    team,
    outside,
    input: {
      sessions: claudeSessionTranscripts(transcripts, PROJECTS, 'linux'),
      since: SINCE,
      team: 'app',
      roster: ROSTER,
      areaBySession: new Map([[MARKED_BRAVO, 'bravo']]),
      peers: [],
      subagentWeight: 1,
      modelWeights: [],
      chunkBytes: 1_000_000,
      maxRuns: 4,
      ...input,
    },
  };
}

function wOn(state: UsageState | undefined): number | undefined {
  return state?.byDay[DAY]?.w;
}

/** A reply on `day` at 09:00 UTC with `input` plain input tokens. */
function replyOn(day: string, id: string, input: number): string {
  return replyLine({ id, requestId: `q-${id}`, at: `${day}T09:00:00.000Z`, usage: { input } });
}

describe('measure: the outside sessions of one UTC day (#75)', () => {
  const BIG = '0000000e-0000-4000-8000-000000000005';
  const SPAN = '0000000f-0000-4000-8000-000000000006';
  const STALE = '00000010-0000-4000-8000-000000000007';
  const UNTITLED = '00000011-0000-4000-8000-000000000008';
  const DAY_BEFORE = '2030-01-07';
  const names: Readonly<Record<string, string>> = { [path(BIG)]: 'big', [path(SPAN)]: 'span', [path(STALE)]: 'stale' };

  function onDay(clock: string): { deps: MeasureDeps; input: MeasureInput } {
    const transcripts = new MemoryTranscripts();
    const changed = Date.parse(NOW);
    transcripts.set(path(BIG), transcript([replyOn(DAY, 'g1', 1_000)]), changed);
    transcripts.set(path(SPAN), transcript([replyOn(DAY_BEFORE, 's1', 700), replyOn(DAY, 's2', 5)]), changed);
    // Last written the day before: it has nothing on the later day.
    transcripts.set(path(STALE), transcript([replyOn(DAY_BEFORE, 'o1', 9_000)]), Date.parse('2030-01-07T20:00:00Z'));
    transcripts.set(path(UNTITLED), transcript([replyOn(DAY, 'u1', 3)]), changed);
    const { input } = world();
    return { deps: { transcripts, reader: shippedTranscripts(), toolCall: shippedToolCall(), usage: shippedUsage(), titleOf: async (file) => names[file], team: new MemoryUsageStore(), outside: new MemoryUsageStore(), clock: new FakeClock(clock) }, input: { ...input, sessions: claudeSessionTranscripts(transcripts, PROJECTS, 'linux'), areaBySession: new Map() } };
  }

  it('counts and names only the sessions with a call that day, each with that day\'s W', async () => {
    const later = onDay('2030-01-08T23:00:00Z');
    const measured = await measure(later.deps, later.input);
    assert.equal(measured.outsideSessions, 3, 'big, span and the untitled one; stale ran only the day before');
    assert.deepEqual(measured.outsideTop, [
      { title: 'big', w: 1_000 },
      { title: 'span', w: 5 },
    ]);
  });

  it('answers differently for the day before: the session that spanned both counts there with that day\'s W only', async () => {
    const earlier = onDay('2030-01-07T23:00:00Z');
    const measured = await measure(earlier.deps, earlier.input);
    assert.equal(measured.outsideSessions, 2, 'span and stale');
    assert.deepEqual(measured.outsideTop, [
      { title: 'stale', w: 9_000 },
      { title: 'span', w: 700 },
    ]);
  });
});

describe('measure: the outside sessions of one UTC day by folder (#3070)', () => {
  const SHOP = '00000012-0000-4000-8000-000000000009';
  const SHOP_TREE = '00000013-0000-4000-8000-00000000000a';
  const DOCS = '00000014-0000-4000-8000-00000000000b';
  const YESTERDAY_ONLY = '00000015-0000-4000-8000-00000000000c';

  it("shows each folder outside the team with that day's W and sessions, the most first, a worktree's in its repository's", async () => {
    const transcripts = new MemoryTranscripts();
    const changed = Date.parse(NOW);
    transcripts.set(join(PROJECTS, '-u-shop', `${SHOP}.jsonl`), transcript([replyOn(DAY, 'p1', 300)]), changed);
    transcripts.set(join(PROJECTS, '-u-shop--claude-worktrees-fix', `${SHOP_TREE}.jsonl`), transcript([replyOn(DAY, 'p2', 200)]), changed);
    transcripts.set(join(PROJECTS, '-u-docs', `${DOCS}.jsonl`), transcript([replyOn(DAY, 'p3', 600)]), changed);
    transcripts.set(join(PROJECTS, '-u-old', `${YESTERDAY_ONLY}.jsonl`), transcript([replyOn('2030-01-07', 'p4', 9_000)]), Date.parse('2030-01-07T20:00:00Z'));
    const { input } = world();
    const deps: MeasureDeps = { transcripts, reader: shippedTranscripts(), toolCall: shippedToolCall(), usage: shippedUsage(), titleOf: async () => undefined, team: new MemoryUsageStore(), outside: new MemoryUsageStore(), clock: new FakeClock(NOW) };
    const measured = await measure(deps, { ...input, sessions: claudeSessionTranscripts(transcripts, PROJECTS, 'linux', join('/', 'u')), areaBySession: new Map() });
    // docs' one session has a later id than shop's, so only the order by W puts docs first.
    assert.deepEqual(
      measured.outsidePlaces.map(({ place, sessions, usage }) => ({ place, sessions, w: usage.w, calls: usage.calls })),
      [
        { place: '~-docs', sessions: 1, w: 600, calls: 1 },
        { place: '~-shop', sessions: 2, w: 500, calls: 2 },
      ],
    );
  });
});

describe('measure', () => {
  it("meters each team session's transcripts under its id and everyone else's under the outside id", async () => {
    const { deps, input, team, outside } = world();
    const measured = await measure(deps, input);
    assert.deepEqual(
      ROSTER.ids.map((id) => wOn(measured.bySession.get(id))),
      [undefined, 125, 40],
    );
    assert.equal(wOn(measured.outside), 7);
    assert.deepEqual([measured.outsideSessions, measured.outsideTop, measured.behind], [1, [{ title: 'release checks', w: 7 }], []]);
    assert.equal(wOn((await team.load('alpha')).state), 125);
    assert.equal(wOn((await outside.load(OUTSIDE_ID)).state), 7);
  });

  it("counts each subagent's W at the subagent weight", async () => {
    const { deps, input } = world({ subagentWeight: 3 });
    const measured = await measure(deps, input);
    assert.deepEqual(
      ROSTER.ids.map((id) => wOn(measured.bySession.get(id))),
      [undefined, 120 + 3 * 5, 3 * 40],
    );
    assert.equal(wOn(measured.outside), 7);
  });

  it('only loads a session with no transcripts, and the outside store when no one is outside', async () => {
    const { deps, input, outside } = world({ areaBySession: new Map([[MARKED_BRAVO, 'bravo'], [STRANGER, 'lead']]) });
    const stored: UsageState = { byDay: { [DAY]: { w: 9, calls: 1, patterns: emptyPatterns() } }, byHour: {}, byTask: {}, cursors: {}, recentKeys: [] };
    assert.equal(await outside.save(OUTSIDE_ID, stored, 0), true);
    const measured = await measure(deps, { ...input, roster: new Roster({ sessions: ['lead', 'alpha', 'bravo', 'charlie'], names: {}, roles: { lead: 'lead' } }, 'app') });
    assert.equal(wOn(measured.bySession.get('lead')), 7);
    assert.deepEqual(measured.bySession.get('charlie'), EMPTY_USAGE);
    assert.equal(measured.outside, stored);
    assert.equal((await outside.load(OUTSIDE_ID)).rev, 1);
    assert.equal(measured.outsideSessions, 0);
  });

  it("leaves a tab a peer team's mark binds to that team's own meter, out of the outside store", async () => {
    const { deps, input, outside } = world({ peers: [{ ids: ['ops'], areaBySession: new Map([[STRANGER, 'ops']]) }] });
    const measured = await measure(deps, input);
    assert.deepEqual(
      ROSTER.ids.map((id) => wOn(measured.bySession.get(id))),
      [undefined, 125, 40],
    );
    assert.equal(wOn(measured.outside), undefined);
    assert.deepEqual([measured.outsideSessions, measured.outsideTop], [0, []]);
    assert.equal(wOn((await outside.load(OUTSIDE_ID)).state), undefined);
  });

  it('names the sessions still behind after the most runs, and catches them up on the next measure', async () => {
    const { deps, input } = world({ chunkBytes: 1, maxRuns: 1 });
    const first = await measure(deps, input);
    // A run reads at least one whole line, so bravo's and the outsider's single lines are read whole; alpha's three are not.
    assert.deepEqual(first.behind, ['alpha']);
    const caught = await measure(deps, { ...input, chunkBytes: 1_000_000 });
    assert.deepEqual(caught.behind, []);
    assert.equal(wOn(caught.bySession.get('alpha')), 125);
  });

  it('discovers and meters Antigravity CLI transcript_full.jsonl files under brain/<id>/.system_generated/logs/ (#2418)', async () => {
    const brain = join('/', 'people', 'sam', '.gemini', 'antigravity-cli', 'brain');
    const id = '0a96fa6d-1887-4a20-86ee-57861bd24131';
    const file = join(brain, id, '.system_generated', 'logs', 'transcript_full.jsonl');
    const transcripts = new MemoryTranscripts();
    transcripts.set(
      file,
      `${JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: `${DAY}T09:00:00.000Z`,
        model: 'gemini-4-neon-high',
        input_tokens: 100,
        cache_read_tokens: 200,
        output_tokens: 10,
      })}\n`,
      Date.parse(NOW),
    );
    const team = new MemoryUsageStore();
    const outside = new MemoryUsageStore();
    const measured = await measure(
      {
        transcripts,
        reader: antigravityTranscriptReader,
        toolCall: toolCallShape(process.platform),
        usage: antigravityUsageMeter,
        titleOf: async () => undefined,
        team,
        outside,
        clock: new FakeClock(NOW),
      },
      {
        sessions: antigravitySessionTranscripts(transcripts, brain, process.platform),
        team: 'app',
        roster: ROSTER,
        areaBySession: new Map([[id, 'alpha']]),
        peers: [],
        since: SINCE,
        subagentWeight: 1,
        modelWeights: [],
        chunkBytes: 1_000_000,
        maxRuns: 10,
      },
    );
    // 100 * 1 + 200 * 0.1 + 10 * 5 = 170
    assert.equal(wOn(measured.bySession.get('alpha')), 170);
    assert.equal(measured.outsideSessions, 0);
  });
});
