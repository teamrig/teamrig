import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { CutLog } from '../../budget/cut.ts';
import { LiftLog } from '../../budget/lift.ts';
import type { JsonRecord } from '../../core/guards.ts';
import { INTERFACE_VERSION } from '../../interface/index.ts';
import { formatMeeting, MEETING_LAPSE_MS, type Meeting } from '../../meeting/state.ts';
import { EVENT_VERSION, type RegisterEvent, type TaskFields } from '../../register/events.ts';
import { CliHarness, EVENTS_PATH, TEAM_HOME } from '../../testing/cli-harness.ts';
import { problemsOf, rowsOf, served } from '../../testing/read-answers.ts';
import { meetingEndOf } from './read-decisions.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const READ_DECISIONS = ['read', 'decisions', '--json'] as const;
const MEETING = join(TEAM_HOME, 'state', 'meeting.json');
const CUTS = join(TEAM_HOME, 'state', 'usage', 'cuts.jsonl');
const LIFTS = join(TEAM_HOME, 'state', 'usage', 'lifts.jsonl');
/** The harness clock's now. */
const NOW = Date.parse('2030-01-08T10:00:00.000Z');
const FIELDS: TaskFields = { title: 'Ship it', description: null, owner: 'alpha', source: 'owner', ref: null, priority: 2, due: null, goals: [], noGoal: false, week: null, after: [], size: null, type: null, critical: false, pin: null, exempt: null, workClass: null, prepares: null, level: null, designFile: null };

const iso = (time: number): string => new Date(time).toISOString();

function create(id: string, time: number): RegisterEvent {
  return { v: EVENT_VERSION, type: 'create', id, at: iso(time), by: 'lead', task: FIELDS };
}

function raise(id: string, time: number, by: string, priority: number): RegisterEvent {
  return { v: EVENT_VERSION, type: 'update', id, at: iso(time), by, changes: { priority }, note: `raised by ${by}` };
}

async function holdEvents(kit: CliHarness, ...events: readonly RegisterEvent[]): Promise<void> {
  await kit.files.write(EVENTS_PATH, events.map((event) => `${JSON.stringify(event)}\n`).join(''));
}

function meeting(startedAt: number, endedAt: number | null, since: number | null = null): Meeting {
  return { startedAt: iso(startedAt), by: 'lead', endedAt: endedAt === null ? null : iso(endedAt), since: since === null ? null : iso(since), carried: [], kind: 'daily', moved: [] };
}

/** Each served call as its task, writer and what it changed. */
function callsOf(answer: JsonRecord): unknown[][] {
  return rowsOf(answer, 'calls').map((call) => [call['task'], call['by'], call['changes']]);
}

describe('teamrig read decisions (T5682)', () => {
  it('answers the envelope and the calls of the last week when no meeting has ended, oldest first', async () => {
    const kit = new CliHarness();
    await holdEvents(kit, create('T1', NOW - 9 * DAY), raise('T1', NOW - 8 * DAY, 'lead', 3), raise('T1', NOW - 2 * HOUR, 'lead', 1), raise('T1', NOW - HOUR, 'bravo', 0));
    const answer = served(await kit.run(READ_DECISIONS));
    assert.deepEqual(
      [answer['interface'], answer['document'], answer['problems'], answer['cuts'], answer['since'], answer['until'], answer['meetingEnded']],
      [INTERFACE_VERSION, 'decisions', [], [], iso(NOW - 7 * DAY), iso(NOW), null],
    );
    // bravo leads no one, so its change is no call; the lead's of 8 days ago is outside the window, yet sets `from`.
    assert.deepEqual(callsOf(answer), [['T1', 'lead', [{ field: 'priority', from: 'p3', to: 'p1' }]]]);
    const [call] = rowsOf(answer, 'calls');
    assert.deepEqual([call?.['title'], call?.['kind'], call?.['ownerSet'], call?.['outcome'], call?.['why']], [{ text: 'Ship it', source: 'team' }, 'lead', true, 'open', 'raised by lead']);
  });

  it('opens the window at the last meeting end when that is more than a week back', async () => {
    const kit = new CliHarness();
    await holdEvents(kit, create('T1', NOW - 12 * DAY), raise('T1', NOW - 9 * DAY, 'lead', 1));
    await kit.files.write(MEETING, formatMeeting(meeting(NOW - 11 * DAY, NOW - 10 * DAY)));
    const answer = served(await kit.run(READ_DECISIONS));
    assert.deepEqual([answer['since'], answer['meetingEnded']], [iso(NOW - 10 * DAY), iso(NOW - 10 * DAY)]);
    assert.deepEqual(callsOf(answer), [['T1', 'lead', [{ field: 'priority', from: 'p2', to: 'p1' }]]]);
  });

  it('counts a parent team lead as a leader, after the owner order the task was made for', async () => {
    const kit = new CliHarness();
    await holdEvents(kit, create('T1', NOW - DAY), raise('T1', NOW - HOUR, 'root/lead', 0));
    const calls = rowsOf(served(await kit.run(READ_DECISIONS)), 'calls').map((call) => [call['by'], call['kind'], call['category'], call['changes']]);
    assert.deepEqual(calls, [
      ['lead', 'owner', 'order', []],
      ['root/lead', 'lead', 'priority', [{ field: 'priority', from: 'p2', to: 'p0' }]],
    ]);
  });

  it('serves no call and no problem on a register with no events', async () => {
    const answer = served(await new CliHarness().run(READ_DECISIONS));
    assert.deepEqual([answer['calls'], problemsOf(answer)], [[], []]);
  });

  it("serves the leaders' budget cuts and lifts from their logs, counts a damaged line, and moves the revision with them", async () => {
    const kit = new CliHarness();
    await holdEvents(kit, create('T1', NOW - DAY));
    const held = String(served(await kit.run(READ_DECISIONS))['revision']);
    await new CutLog(kit.files, CUTS).append({ session: 'alpha', endsAt: NOW + HOUR, stop: true, reason: 'owner order', by: 'lead', at: NOW - HOUR });
    await new LiftLog(kit.files, LIFTS).append({ session: 'bravo', group: false, partPct: 30, stopPct: 99, endsAt: NOW + HOUR, reserve: false, quietHoursExempt: true, reason: 'the release', by: 'lead', at: NOW - 2 * HOUR });
    await kit.files.append(CUTS, 'not json\n');
    const answer = served(await kit.run(READ_DECISIONS));
    assert.notEqual(String(answer['revision']), held);
    assert.deepEqual(
      rowsOf(answer, 'holds').map((hold) => [hold['session'], hold['kind'], hold['by'], hold['why']]),
      [
        ['bravo', 'lift', 'lead', 'the release'],
        ['alpha', 'stop', 'lead', 'owner order'],
      ],
    );
    assert.deepEqual(problemsOf(answer), ['app/state/usage/cuts.jsonl: 1 damaged or newer line(s) left out']);
  });

  it('answers unchanged to a reader holding the revision, and moves it with the meeting file', async () => {
    const kit = new CliHarness();
    await holdEvents(kit, create('T1', NOW - DAY));
    const held = String(served(await kit.run(READ_DECISIONS))['revision']);
    assert.deepEqual(served(await kit.run([...READ_DECISIONS, '--unless', `decisions=${held}`])), { interface: INTERFACE_VERSION, document: 'decisions', revision: held, unchanged: true });
    await kit.files.write(MEETING, formatMeeting(meeting(NOW - 2 * HOUR, NOW - HOUR)));
    assert.notEqual(String(served(await kit.run(READ_DECISIONS))['revision']), held);
  });
});

describe('meetingEndOf (T5682)', () => {
  it('reads an ended meeting at its end, a lapsed one at its lapse, an open one at the end of the one before', () => {
    assert.deepEqual(
      [
        meetingEndOf(undefined, NOW),
        meetingEndOf(meeting(NOW - 3 * HOUR, NOW - 2 * HOUR), NOW),
        meetingEndOf(meeting(NOW - DAY, null), NOW),
        meetingEndOf(meeting(NOW - HOUR, null, NOW - DAY), NOW),
        meetingEndOf(meeting(NOW - HOUR, null), NOW),
      ],
      [null, NOW - 2 * HOUR, NOW - DAY + MEETING_LAPSE_MS, NOW - DAY, null],
    );
  });
});
