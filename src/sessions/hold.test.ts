import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LeadTree } from '../config/lead-tree.ts';
import { NewerDataError } from '../core/jsonl.ts';
import { TimeZone } from '../core/zone.ts';
import { fieldPaths } from '../testing/field-paths.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { decideHold, HOLD_FORMAT, HoldLog, holdClause, holdOver, holdRefusalOf, holdText, parseHold, type Hold, type HoldDecision, type HoldRequest } from './hold.ts';

const NOW = Date.parse('2030-01-08T10:00:00Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const UNTIL = NOW + 4 * HOUR;

/** lead over bravo and echo; bravo over charlie. */
const TREE = new LeadTree({ sessions: ['lead', 'bravo', 'charlie', 'echo'], roles: { lead: 'lead' }, leads: { bravo: ['charlie'] } });

const REQUEST: HoldRequest = { leader: 'lead', until: UNTIL, end: false, reason: 'repo move', by: 'lead', now: NOW };

const nameOf = (id: string): string => id;

function hold(overrides: Partial<Hold> = {}): Hold {
  return { leader: 'lead', endsAt: UNTIL, reason: 'repo move', by: 'lead', at: NOW, ...overrides };
}

function refusal(decision: HoldDecision): string {
  assert.equal(decision.kind, 'refused');
  return decision.kind === 'refused' ? decision.reason : '';
}

function given(decision: HoldDecision): Hold {
  if (decision.kind !== 'hold') {
    throw new Error(`refused: ${decision.reason}`);
  }
  return decision.hold;
}

describe('decideHold', () => {
  it('holds until --until', () => {
    assert.deepEqual(given(decideHold(REQUEST, TimeZone.UTC)), hold());
  });

  it('refuses a hold with no end, or one whose end has passed', () => {
    assert.match(refusal(decideHold({ ...REQUEST, until: undefined }, TimeZone.UTC)), /needs its end: --until/);
    assert.match(refusal(decideHold({ ...REQUEST, until: NOW }, TimeZone.UTC)), /^--until 2030-01-08 10:00 UTC has passed$/);
  });

  it('ends a hold now on --end, which takes no --until', () => {
    assert.deepEqual(given(decideHold({ ...REQUEST, until: undefined, end: true }, TimeZone.UTC)), hold({ endsAt: NOW }));
    assert.match(refusal(decideHold({ ...REQUEST, end: true }, TimeZone.UTC)), /takes no --until/);
  });
});

describe('holdRefusalOf', () => {
  it('lets a leader hold its own group and a leader above hold it', () => {
    assert.equal(holdRefusalOf(TREE, nameOf, 'lead', 'lead'), undefined);
    assert.equal(holdRefusalOf(TREE, nameOf, 'bravo', 'bravo'), undefined);
    assert.equal(holdRefusalOf(TREE, nameOf, 'lead', 'bravo'), undefined);
  });

  it('refuses a session holding a group it is not over, and a target that leads none', () => {
    assert.equal(holdRefusalOf(TREE, nameOf, 'bravo', 'lead'), "lead's group is held only by lead");
    assert.equal(holdRefusalOf(TREE, nameOf, 'echo', 'bravo'), "bravo's group is held only by bravo or lead");
    assert.equal(holdRefusalOf(TREE, nameOf, 'lead', 'echo'), "a hold covers a leader's group, and echo leads none");
  });
});

describe('holdOver', () => {
  it("holds every session under the leader, at any depth, never the leader itself", () => {
    const holds = [hold()];
    assert.deepEqual(
      ['lead', 'bravo', 'charlie', 'echo'].map((id) => holdOver(holds, TREE, id, NOW + MINUTE)?.leader),
      [undefined, 'lead', 'lead', 'lead'],
    );
    assert.deepEqual(
      ['lead', 'bravo', 'charlie', 'echo'].map((id) => holdOver([hold({ leader: 'bravo', by: 'bravo' })], TREE, id, NOW)?.leader),
      [undefined, undefined, 'bravo', undefined],
    );
  });

  it('holds from its giving to its end, and a newer hold of the same group replaces it', () => {
    assert.equal(holdOver([hold()], TREE, 'echo', NOW - MINUTE), undefined);
    assert.equal(holdOver([hold()], TREE, 'echo', UNTIL), undefined);
    const ended = [hold(), hold({ endsAt: NOW + HOUR, at: NOW + HOUR })];
    assert.equal(holdOver(ended, TREE, 'echo', NOW + 30 * MINUTE)?.endsAt, UNTIL);
    assert.equal(holdOver(ended, TREE, 'echo', NOW + HOUR), undefined);
  });

  it('takes the hold ending last when leaders at two depths hold', () => {
    const holds = [hold(), hold({ leader: 'bravo', by: 'bravo', endsAt: UNTIL + HOUR })];
    assert.equal(holdOver(holds, TREE, 'charlie', NOW)?.leader, 'bravo');
    assert.equal(holdOver(holds, TREE, 'echo', NOW)?.leader, 'lead');
  });
});

describe('holdClause and holdText', () => {
  it('say who holds, until when and why, and how to end it', () => {
    assert.equal(holdClause(hold(), nameOf, TimeZone.UTC), 'held by lead until 14:00 UTC: repo move');
    assert.match(holdText(hold(), nameOf, TimeZone.UTC), /^lead's group until 14:00 UTC: the idle pass neither wakes nor reopens .*`teamrig hold lead --end` ends it sooner\.$/);
    assert.match(holdText(hold({ endsAt: NOW }), nameOf, TimeZone.UTC), /^lead's group: its hold ended;/);
  });
});

describe('HoldLog', () => {
  const PATH = '/kit/teams/app/state/holds.jsonl';

  it('appends whole lines and reads them back, skipping damaged ones', async () => {
    const files = new MemoryFiles({ [PATH]: '{"v":1,"leader":"lead"}' });
    const log = new HoldLog(files, PATH);
    await log.append(hold());
    await log.append(hold({ leader: 'bravo', endsAt: NOW }));
    assert.deepEqual(await log.read(), { holds: [hold(), hold({ leader: 'bravo', endsAt: NOW })], skipped: 1 });
  });

  it('starts a missing log, and refuses to write beside a newer teamrig', async () => {
    const empty = new HoldLog(new MemoryFiles(), PATH);
    assert.deepEqual(await empty.read(), { holds: [], skipped: 0 });
    const newer = new HoldLog(new MemoryFiles({ [PATH]: `{"v":${HOLD_FORMAT + 1},"leader":"lead"}\n` }), PATH);
    assert.deepEqual(await newer.read(), { holds: [], skipped: 1 });
    await assert.rejects(newer.append(hold()), NewerDataError);
  });

  it('writes the pinned fields of its format: a field added to a hold raises HOLD_FORMAT', async () => {
    const written: Readonly<Record<number, readonly string[]>> = { 1: ['at', 'by', 'endsAt', 'leader', 'reason', 'v'] };
    const files = new MemoryFiles();
    await new HoldLog(files, PATH).append(hold());
    assert.deepEqual(fieldPaths(JSON.parse(files.get(PATH) ?? '')), written[HOLD_FORMAT]);
  });

  it('reads no hold from a record with a damaged time', () => {
    assert.equal(parseHold({ leader: 'lead', endsAt: 'soon', reason: 'r', by: 'lead', at: new Date(NOW).toISOString() }), undefined);
  });
});
