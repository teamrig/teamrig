import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MS_PER_HOUR } from '../core/time.ts';
import { liveEndOf, liveMeetingsOf, liveNameOf, liveRefusal, type LiveMeeting } from './live.ts';
import type { ScheduledMeeting } from './schedule.ts';
import type { Meeting } from './state.ts';

const NOW = Date.parse('2030-01-08T10:00:00Z');

function bookedMeeting(id: string, status: ScheduledMeeting['status'], startedAgoMs = 0): ScheduledMeeting {
  return { id, at: NOW, minutes: 30, session: 'alpha', with: [], tasks: [], about: 'the pane.', brief: null, status, startedAt: status === 'scheduled' ? null : NOW - startedAgoMs, notifiedAt: null, by: 'lead', changedAt: NOW - startedAgoMs, note: null };
}

function daily(endedAt: string | null, startedAgoMs = 0): Meeting {
  return { startedAt: new Date(NOW - startedAgoMs).toISOString(), by: 'lead', endedAt, since: null, carried: [], kind: 'daily', moved: [] };
}

const WAYS = { starting: 'M4 (the plan)', remind: 'teamrig meeting move M4 --in <minutes>', switchTo: 'teamrig meeting start M4 --switch' };

describe('liveMeetingsOf', () => {
  it('finds each team\'s open daily meeting and its started booked ones, not those scheduled, finished, ended or lapsed', () => {
    const live = liveMeetingsOf(
      [
        { team: 'app', booked: [bookedMeeting('M1', 'started'), bookedMeeting('M2', 'scheduled'), bookedMeeting('M3', 'done'), bookedMeeting('M5', 'started', 5 * MS_PER_HOUR)], daily: daily(null) },
        { team: 'web', booked: [bookedMeeting('M1', 'started')], daily: daily('2030-01-08T09:00:00.000Z') },
        { team: 'ops', booked: [], daily: daily(null, 5 * MS_PER_HOUR) },
      ],
      NOW,
    );
    assert.deepEqual(
      live.map((each) => (each.kind === 'daily' ? `${each.team} daily` : `${each.team}/${each.meeting.id}`)),
      ['app daily', 'app/M1', 'web/M1'],
    );
  });

  it('finds none in a tree with no meeting on', () => {
    assert.deepEqual(liveMeetingsOf([{ team: 'app', booked: [], daily: undefined }], NOW), []);
  });
});

describe('liveRefusal', () => {
  const own: LiveMeeting = { kind: 'booked', team: 'app', meeting: bookedMeeting('M1', 'started') };
  const other: LiveMeeting = { kind: 'booked', team: 'web', meeting: bookedMeeting('M2', 'started') };
  const dailyOn: LiveMeeting = { kind: 'daily', team: 'ops' };

  it('names a meeting of the team by its id, one of another team by team/id, and a daily one by its team', () => {
    assert.equal(liveNameOf(own, 'app'), 'M1 (the pane)');
    assert.equal(liveNameOf(other, 'app'), 'web/M2 (the pane)');
    assert.equal(liveNameOf(dailyOn, 'app'), 'the daily meeting of team ops');
    assert.equal(liveEndOf(own, 'app'), 'the lead or alpha ends it: teamrig meeting end M1');
    assert.equal(liveEndOf(other, 'app'), 'team web ends it: teamrig meeting end M2');
    assert.equal(liveEndOf(dailyOn, 'app'), "team ops's lead ends it: teamrig meeting end");
  });

  it('offers remind and switch when a switch ends every live one', () => {
    assert.equal(
      liveRefusal([own], 'app', WAYS, () => true),
      'M4 (the plan) would start over M1 (the pane), still on: the owner meets one at a time. Remind: teamrig meeting move M4 --in <minutes>; switch: teamrig meeting start M4 --switch ends M1 (the pane) and starts it',
    );
  });

  it('names how each live one a switch cannot end is ended, in place of the switch', () => {
    assert.equal(
      liveRefusal([dailyOn, own, other], 'app', WAYS, (each) => each === own),
      "M4 (the plan) would start over the daily meeting of team ops and M1 (the pane) and web/M2 (the pane), still on: the owner meets one at a time. Remind: teamrig meeting move M4 --in <minutes>; switch: end the daily meeting of team ops first (team ops's lead ends it: teamrig meeting end), and web/M2 (the pane) first (team web ends it: teamrig meeting end M2)",
    );
  });
});
