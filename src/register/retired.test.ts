import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { testTask } from '../testing/task.ts';
import { joinRetired, NONE_RETIRED, RETIRED_UNREAD, retiredOf, withOwnRetired } from './retired.ts';
import { tombstonesById } from './tombstones.ts';
import { HeldElsewhere, type TaskElsewhere } from './tree.ts';

const OWN = retiredOf({ retired: { count: 1, lastWeek: null, tombstones: tombstonesById([{ id: 'T1', status: 'done', week: null }]) } });
const THERE = retiredOf({
  retired: {
    count: 2,
    lastWeek: null,
    tombstones: tombstonesById([
      { id: 'T1', status: 'dropped', week: null },
      { id: 'T2', status: 'dropped', week: null },
    ]),
  },
});
const HELD: readonly (readonly [string, TaskElsewhere])[] = [['T7', { team: 'app', task: testTask({ id: 'T7' }) }]];

describe('retiredOf', () => {
  it('names each retired task by its tombstone, and is whole', () => {
    assert.deepEqual([OWN.whole, OWN.statusOf('T1'), OWN.statusOf('T2')], [true, 'done', undefined]);
  });

  it('is whole and empty for a register that holds every task', () => {
    const none = retiredOf({ retired: null });
    assert.deepEqual([none.whole, none.statusOf('T1')], [true, undefined]);
  });

  it('is not whole when a teamrig before tombstones left its tasks unnamed', () => {
    const legacy = retiredOf({ retired: { count: 3, lastWeek: null, tombstones: null } });
    assert.deepEqual([legacy.whole, legacy.statusOf('T1')], [false, undefined]);
  });
});

describe('joinRetired', () => {
  it('names what any of them names, the first winning', () => {
    const joined = joinRetired([OWN, THERE]);
    assert.deepEqual([joined.whole, joined.statusOf('T1'), joined.statusOf('T2'), joined.statusOf('T3')], [true, 'done', 'dropped', undefined]);
  });

  it('is whole only when each is, and still names what it knows', () => {
    const joined = joinRetired([OWN, RETIRED_UNREAD]);
    assert.deepEqual([joined.whole, joined.statusOf('T1')], [false, 'done']);
    assert.equal(joinRetired([]).whole, true);
  });
});

describe('withOwnRetired', () => {
  it("joins the register's own retired tasks to the others', keeping the tasks and the ids away", () => {
    const away = new Set(['T40']);
    const joined = withOwnRetired(OWN, new HeldElsewhere(HELD, { away, retiredThere: THERE }));
    assert.deepEqual([...joined.keys()], ['T7']);
    assert.equal(joined.away, away);
    assert.deepEqual([joined.retired?.whole, joined.retired?.statusOf('T1'), joined.retired?.statusOf('T2')], [true, 'done', 'dropped']);
    assert.equal(withOwnRetired(THERE, joined), joined, 'joined once, never twice');
  });

  it('leaves out the ids away when there are none', () => {
    assert.equal(withOwnRetired(NONE_RETIRED, new HeldElsewhere(HELD, { retiredThere: NONE_RETIRED })).away, undefined);
  });

  it('gives the others back as they are when nobody read what retired there', () => {
    const others = new Map(HELD);
    assert.equal(withOwnRetired(OWN, others), others);
  });
});
