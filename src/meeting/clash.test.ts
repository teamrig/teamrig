import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MS_PER_MINUTE } from '../core/time.ts';
import { clashOf, slotMeetingOf, type ClashViewer } from './clash.ts';
import type { LiveMeeting } from './live.ts';
import type { ScheduledMeeting } from './schedule.ts';

const AT = Date.parse('2030-01-08T14:00:00Z');

function meeting(id: string, session: string, fields: Partial<ScheduledMeeting> = {}): ScheduledMeeting {
  return {
    id,
    at: AT,
    minutes: 30,
    session,
    with: [],
    tasks: [],
    about: `the ${id} plan.`,
    brief: null,
    status: 'scheduled',
    startedAt: null,
    notifiedAt: null,
    by: 'lead',
    changedAt: AT,
    note: null,
    ...fields,
  };
}

const M1 = meeting('M1', 'alpha');
const LIVE_M2: LiveMeeting = { kind: 'booked', team: 'app', meeting: meeting('M2', 'bravo', { status: 'started' }) };
const ALPHA: ClashViewer = { team: 'app', session: 'alpha', lead: 'lead' };

describe('slotMeetingOf', () => {
  it('takes the earliest scheduled meeting whose slot runs now, none before its time or past its end', () => {
    const later = meeting('M3', 'bravo', { at: AT + 10 * MS_PER_MINUTE });
    assert.equal(slotMeetingOf([later, M1], AT + 15 * MS_PER_MINUTE)?.id, 'M1');
    assert.equal(slotMeetingOf([M1], AT - 1), undefined);
    assert.equal(slotMeetingOf([M1], AT + 30 * MS_PER_MINUTE), undefined);
    assert.equal(slotMeetingOf([meeting('M4', 'alpha', { status: 'started' })], AT), undefined);
  });
});

describe('clashOf', () => {
  it('is null when nothing but the meeting itself is on', () => {
    assert.equal(clashOf(M1, [], ALPHA), null);
    assert.equal(clashOf(M1, [{ kind: 'booked', team: 'app', meeting: M1 }], ALPHA), null);
  });

  it("lets the session met move it, yet holds a switch over another session's meeting, naming who ends it", () => {
    assert.deepEqual(clashOf(M1, [LIVE_M2], ALPHA), {
      id: 'M1',
      about: 'the M1 plan',
      onNow: ['M2 (the M2 plan)'],
      session: 'alpha',
      canMove: true,
      switchable: false,
      held: 'M2 (the M2 plan): the lead or bravo ends it: teamrig meeting end M2',
    });
  });

  it("lets the lead's tab move it and switch over the team's booked meetings", () => {
    const clash = clashOf(M1, [LIVE_M2], { ...ALPHA, session: 'lead' });
    assert.equal(clash?.canMove, true);
    assert.equal(clash?.switchable, true);
    assert.equal(clash?.held, null);
  });

  it('offers another session neither, and holds the daily meeting and other teams for their own end', () => {
    const daily: LiveMeeting = { kind: 'daily', team: 'app' };
    const web: LiveMeeting = { kind: 'booked', team: 'web', meeting: meeting('M1', 'carol', { status: 'started' }) };
    const clash = clashOf(M1, [daily, web], { ...ALPHA, session: 'lead' });
    assert.deepEqual(clash?.onNow, ['the daily meeting of team app', 'web/M1 (the M1 plan)']);
    assert.equal(clash?.switchable, false);
    assert.equal(clash?.held, "the daily meeting of team app: team app's lead ends it: teamrig meeting end; web/M1 (the M1 plan): team web ends it: teamrig meeting end M1");
    assert.equal(clashOf(M1, [LIVE_M2], { ...ALPHA, session: 'carol' })?.canMove, false);
  });
});
