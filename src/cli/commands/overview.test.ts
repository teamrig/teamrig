import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { TimeZone } from '../../core/zone.ts';
import { formatMeeting, type Meeting } from '../../meeting/state.ts';
import { EVENT_VERSION, type RegisterEvent, type TaskFields } from '../../register/events.ts';
import { CliHarness, EVENTS_PATH, TEAM_HOME } from '../../testing/cli-harness.ts';
import { UsageError } from '../args.ts';
import { windowOf } from './overview.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MEETING = join(TEAM_HOME, 'state', 'meeting.json');
/** The harness clock's now. */
const NOW = Date.parse('2030-01-08T10:00:00.000Z');
const FIELDS: TaskFields = { title: 'Ship it', description: null, owner: 'alpha', source: 'owner', ref: null, priority: 2, due: null, goals: [], noGoal: false, week: null, after: [], size: null, type: null, critical: false, pin: null, exempt: null, workClass: null, prepares: null, level: null };

const iso = (time: number): string => new Date(time).toISOString();

function create(id: string, time: number, fields: Partial<TaskFields> = {}): RegisterEvent {
  return { v: EVENT_VERSION, type: 'create', id, at: iso(time), by: 'lead', task: { ...FIELDS, ...fields } };
}

function raise(id: string, time: number, priority: number, note: string | null): RegisterEvent {
  return { v: EVENT_VERSION, type: 'update', id, at: iso(time), by: 'lead', changes: { priority }, note };
}

async function holdEvents(kit: CliHarness, ...events: readonly RegisterEvent[]): Promise<void> {
  await kit.files.write(EVENTS_PATH, events.map((event) => `${JSON.stringify(event)}\n`).join(''));
}

function ended(at: number): Meeting {
  return { startedAt: iso(at - HOUR), by: 'lead', endedAt: iso(at), since: null, carried: [], kind: 'daily' };
}

/** The stdout lines past the header, each call's own text. */
function bodyOf(lines: readonly string[]): string[] {
  return lines.slice(1);
}

describe('teamrig overview (T5682)', () => {
  it('lists the calls since the last meeting, a call on what the owner set first and one with no note as none given', async () => {
    const kit = new CliHarness();
    await holdEvents(
      kit,
      create('T1', NOW - 3 * DAY),
      create('T2', NOW - 3 * DAY, { source: 'lead', title: 'Tidy' }),
      raise('T1', NOW - 2 * DAY, 3, 'before the meeting'),
      raise('T2', NOW - 2 * HOUR, 0, null),
      raise('T1', NOW - HOUR, 1, 'more urgent'),
    );
    await kit.files.write(MEETING, formatMeeting(ended(NOW - DAY)));
    const result = await kit.run(['overview']);
    assert.equal(result.code, 0);
    assert.match(result.stdout[0] ?? '', /^DECISIONS since .* \(since the last meeting\): 0 by the owner, 2 by leaders, 0 approvals$/);
    // Each call opens with its time, `Tue 01-08 08:00 UTC`, left out here.
    assert.deepEqual(bodyOf(result.stdout).map((line) => line.replace(/^(.) \S+ \S+ \S+ \S+ /, '$1 ')), [
      "LEADERS' CALLS 2, 1 on what the owner set (!):",
      '! T1 "Ship it" priority p3 -> p1 by lead, why: "more urgent" -> open',
      '  T2 "Tidy" priority p2 -> p0 by lead, why: none given -> open',
    ]);
  });

  it('reaches back past the meeting with --since 7d, and prints the document body with --json', async () => {
    const kit = new CliHarness();
    await holdEvents(kit, create('T1', NOW - 9 * DAY), raise('T1', NOW - 2 * DAY, 3, 'later'));
    await kit.files.write(MEETING, formatMeeting(ended(NOW - DAY)));
    assert.match((await kit.run(['overview'])).stdout[0] ?? '', /^NO DECISIONS since .*: neither the owner nor a leader made a call$/);
    const json: unknown = JSON.parse((await kit.run(['overview', '--since', '7d', '--json'])).stdout[0] ?? '');
    assert.ok(typeof json === 'object' && json !== null && 'since' in json && 'calls' in json && Array.isArray(json.calls));
    assert.deepEqual([json.since, json.calls.length], [iso(NOW - 7 * DAY), 1]);
  });

  it('refuses a --since it cannot read, and a time still to come', async () => {
    const kit = new CliHarness();
    for (const since of ['yesterday', '2030-01-09 10:00']) {
      const result = await kit.run(['overview', '--since', since]);
      assert.notEqual(result.code, 0);
      assert.match(result.stderr.join('\n'), /--since takes meeting, 24h, 7d or a past time/);
    }
  });
});

describe('windowOf (T5682)', () => {
  it('opens at the meeting end, else 7 days back; at 24 h or 7 d back; or at a typed time', () => {
    const zone = TimeZone.UTC;
    const meeting = windowOf(undefined, NOW, zone);
    assert.deepEqual(
      [meeting.sinceOf(NOW - HOUR, NOW), meeting.sinceOf(null, NOW), windowOf('24h', NOW, zone).sinceOf(null, NOW), windowOf('7d', NOW, zone).sinceOf(NOW - HOUR, NOW), windowOf('2030-01-07 08:00', NOW, zone).sinceOf(null, NOW)],
      [NOW - HOUR, NOW - 7 * DAY, NOW - DAY, NOW - 7 * DAY, Date.parse('2030-01-07T08:00:00.000Z')],
    );
    assert.throws(() => windowOf('soon', NOW, zone), UsageError);
  });
});
