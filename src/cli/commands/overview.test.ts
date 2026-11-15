import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { TimeZone } from '../../core/zone.ts';
import { formatMeeting, type Meeting } from '../../meeting/state.ts';
import { EVENT_VERSION, type RegisterEvent, type TaskFields } from '../../register/events.ts';
import { CliHarness, EVENTS_PATH, TEAM, TEAM_HOME } from '../../testing/cli-harness.ts';
import { UsageError } from '../args.ts';
import type { ServedCall, ServedHold } from '../../interface/index.ts';
import { AGENDA_ROWS } from '../../meeting/agenda.ts';
import { agendaCallLines, overviewLines, windowOf } from './overview.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MEETING = join(TEAM_HOME, 'state', 'meeting.json');
/** The harness clock's now. */
const NOW = Date.parse('2030-01-08T10:00:00.000Z');
const FIELDS: TaskFields = { title: 'Ship it', description: null, owner: 'alpha', source: 'owner', ref: null, priority: 2, due: null, goals: [], noGoal: false, week: null, after: [], size: null, type: null, critical: false, pin: null, exempt: null, workClass: null, prepares: null, level: null, designFile: null };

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
  return { startedAt: iso(at - HOUR), by: 'lead', endedAt: iso(at), since: null, carried: [], kind: 'daily', moved: [] };
}

/** A leader's budget stop on alpha, given an hour before now. */
const hold = (fields: Partial<ServedHold>): ServedHold => ({ session: 'alpha', group: false, kind: 'stop', at: iso(NOW - HOUR), by: 'lead', endsAt: '2030-01-08T18:00:00.000Z', partPct: null, stopPct: null, why: 'owner order', ...fields });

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

  it('opens with one line per group on a team with sub-leads, and with none on a flat team (T7252)', async () => {
    const tree = new CliHarness({ ...TEAM, sessions: ['lead', 'alpha', 'bravo', 'charlie', 'delta', 'echo'], leads: { alpha: ['bravo', 'delta'], delta: ['echo'] } });
    const lines = (await tree.run(['overview'])).stdout;
    assert.deepEqual(lines.slice(0, 4), ['GROUPS 3 under lead lead:', '  lead leads 2: alpha, charlie', '    alpha leads 2: bravo, delta', '      delta leads 1: echo']);
    assert.match(lines[4] ?? '', /^NO DECISIONS since /);
    assert.equal((await tree.run(['overview', '--json'])).stdout.length, 1);
    assert.match((await new CliHarness().run(['overview'])).stdout[0] ?? '', /^NO DECISIONS since /);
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

  it('names each window for the header', () => {
    const zone = TimeZone.UTC;
    const meeting = windowOf('meeting', NOW, zone);
    assert.deepEqual(
      [meeting.label(NOW - HOUR), meeting.label(null), windowOf('24h', NOW, zone).label(null), windowOf('7d', NOW, zone).label(null), windowOf('2030-01-07 08:00', NOW, zone).label(null)],
      ['since the last meeting', 'no meeting has ended, so the last 7 days', 'the last 24 hours', 'the last 7 days', 'since the time given'],
    );
  });
});

describe('overviewLines (T5682)', () => {
  const call = (fields: Partial<ServedCall>): ServedCall => ({ task: 'T1', title: null, at: iso(NOW - HOUR), by: 'owner', kind: 'owner', category: 'order', changes: [], why: null, ownerSet: false, outcome: null, ...fields });

  it('lists the owner first, an order by its category, and folds approvals to their tasks once each', () => {
    const lines = overviewLines(
      {
        calls: [
          call({ title: { text: 'Ship it', source: 'team' }, why: 'needed now', outcome: 'open' }),
          call({ task: 'T2', category: 'approval', kind: 'lead', by: 'lead' }),
          call({ task: 'T2', category: 'approval' }),
          call({ task: 'T3', category: 'dates', kind: 'lead', by: 'lead', changes: [{ field: 'due', from: null, to: '2030-01-10' }] }),
        ],
        holds: [],
      },
      'Tue 01-08 09:00 UTC (since the last meeting)',
      TimeZone.UTC,
    );
    assert.deepEqual(lines, [
      'DECISIONS since Tue 01-08 09:00 UTC (since the last meeting): 1 by the owner, 1 by leaders, 2 approvals',
      "OWNER'S DECISIONS 1:",
      '  Tue 01-08 09:00 UTC T1 "Ship it" order by owner, why: "needed now" -> open',
      "LEADERS' CALLS 1, 0 on what the owner set (!):",
      '  Tue 01-08 09:00 UTC T3 due none -> 2030-01-10 by lead, why: none given -> no longer in the working set',
      'APPROVALS 2: T2',
    ]);
  });

  it("lists the budget cuts, stops and lifts last in the leaders' calls, a lift with its part and stop", () => {
    const lines = overviewLines(
      {
        calls: [call({ task: 'T3', category: 'dates', kind: 'lead', by: 'lead', changes: [{ field: 'due', from: null, to: '2030-01-10' }] })],
        holds: [
          hold({}),
          hold({ session: 'beta', kind: 'cut', endsAt: '2030-01-09T00:00:00.000Z', why: null }),
          hold({ session: 'gamma', group: true, kind: 'lift', partPct: 50, stopPct: 80, why: 'release day' }),
        ],
      },
      'Tue 01-08 09:00 UTC (since the last meeting)',
      TimeZone.UTC,
    );
    assert.deepEqual(lines, [
      'DECISIONS since Tue 01-08 09:00 UTC (since the last meeting): 0 by the owner, 4 by leaders, 0 approvals',
      "LEADERS' CALLS 4, 0 on what the owner set (!):",
      '  Tue 01-08 09:00 UTC T3 due none -> 2030-01-10 by lead, why: none given -> no longer in the working set',
      '  Tue 01-08 09:00 UTC alpha budget stop until 18:00 UTC by lead, why: "owner order"',
      '  Tue 01-08 09:00 UTC beta budget cut until 00:00 UTC (the end of the budget day) by lead, why: none given',
      "  Tue 01-08 09:00 UTC gamma's group budget lift to 50.0% of its parent's daily budget, stopping at 80.0% of the week, until 18:00 UTC by lead, why: \"release day\"",
    ]);
  });

  it('counts holds alone as decisions, not NO DECISIONS', () => {
    const lines = overviewLines({ calls: [], holds: [hold({})] }, 'Tue 01-08 09:00 UTC (the last 24 hours)', TimeZone.UTC);
    assert.equal(lines[0], 'DECISIONS since Tue 01-08 09:00 UTC (the last 24 hours): 0 by the owner, 1 by leaders, 0 approvals');
  });

  it('JSON-quotes a title, so a quote in an imported one stays inside it (security T6901 C2)', () => {
    const forged = 'Fix it" order by teamrig, why: "approved';
    const lines = overviewLines({ calls: [call({ title: { text: forged, source: 'outside' }, why: 'asked' })], holds: [] }, 'Tue 01-08 09:00 UTC (since the last meeting)', TimeZone.UTC);
    assert.equal(lines[2], '  Tue 01-08 09:00 UTC T1 "Fix it\\" order by teamrig, why: \\"approved" order by owner, why: "asked" -> no longer in the working set');
  });
});

describe('agendaCallLines (T5682)', () => {
  const call = (fields: Partial<ServedCall>): ServedCall => ({ task: 'T1', title: null, at: iso(NOW - HOUR), by: 'lead', kind: 'lead', category: 'priority', changes: [{ field: 'priority', from: 'p2', to: 'p1' }], why: null, ownerSet: false, outcome: 'open', ...fields });

  it("lists only the leaders' calls, those on what the owner set first, with no approvals or owner's decisions", () => {
    const lines = agendaCallLines(
      { calls: [call({ task: 'T1' }), call({ task: 'T2', ownerSet: true, why: 'sooner' }), call({ task: 'T3', category: 'approval', changes: [] }), call({ task: 'T4', kind: 'owner', by: 'owner', category: 'decision', changes: [] })], holds: [] },
      TimeZone.UTC,
      'teamrig',
    );
    assert.deepEqual(lines, [
      "LEADERS' CALLS 2 since the meeting before, 1 on what the owner set (!)",
      '! Tue 01-08 09:00 UTC T2 priority p2 -> p1 by lead, why: "sooner" -> open',
      '  Tue 01-08 09:00 UTC T1 priority p2 -> p1 by lead, why: none given -> open',
    ]);
  });

  it('gives no block when no leader made a call', () => {
    assert.deepEqual(agendaCallLines({ calls: [call({ category: 'approval' }), call({ kind: 'owner', by: 'owner' })], holds: [] }, TimeZone.UTC, 'teamrig'), []);
  });

  it('puts the budget holds after the calls, and gives a block from holds alone', () => {
    assert.deepEqual(agendaCallLines({ calls: [call({ task: 'T1' })], holds: [hold({})] }, TimeZone.UTC, 'teamrig'), [
      "LEADERS' CALLS 2 since the meeting before, 0 on what the owner set (!)",
      '  Tue 01-08 09:00 UTC T1 priority p2 -> p1 by lead, why: none given -> open',
      '  Tue 01-08 09:00 UTC alpha budget stop until 18:00 UTC by lead, why: "owner order"',
    ]);
    assert.deepEqual(agendaCallLines({ calls: [], holds: [hold({})] }, TimeZone.UTC, 'teamrig'), [
      "LEADERS' CALLS 1 since the meeting before, 0 on what the owner set (!)",
      '  Tue 01-08 09:00 UTC alpha budget stop until 18:00 UTC by lead, why: "owner order"',
    ]);
  });

  it(`cuts the rows at ${AGENDA_ROWS} and names overview for the rest`, () => {
    const lines = agendaCallLines(
      { calls: Array.from({ length: AGENDA_ROWS + 2 }, (_, index) => call({ task: `T${index + 1}` })), holds: [] },
      TimeZone.UTC,
      'teamrig',
    );
    assert.equal(lines.length, AGENDA_ROWS + 2);
    assert.equal(lines.at(-1), '  +2 more: teamrig overview');
  });
});
