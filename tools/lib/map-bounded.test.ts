import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { mapBounded } from './map-bounded.ts';

describe('mapBounded', () => {
  it('gives the results in the order of the items, whichever ends first', async () => {
    const turns = [3, 0, 2, 1];
    const ended: number[] = [];
    const results = await mapBounded(turns, 4, async (count) => {
      for (let turn = 0; turn < count; turn += 1) await nextTurn();
      ended.push(count);
      return `took ${count}`;
    });
    assert.deepEqual(ended, [0, 1, 2, 3]);
    assert.deepEqual(results, ['took 3', 'took 0', 'took 2', 'took 1']);
  });

  it('keeps an undefined result in its place', async () => {
    assert.deepEqual(await mapBounded([1, 2, 3], 2, async (item) => (item === 2 ? undefined : item)), [1, undefined, 3]);
  });

  it('takes every item once, with as many under way as the width and never more', async () => {
    let [underWay, most] = [0, 0];
    const taken: number[] = [];
    await mapBounded([0, 1, 2, 3, 4, 5, 6], 3, async (item) => {
      taken.push(item);
      underWay += 1;
      most = Math.max(most, underWay);
      await nextTurn();
      underWay -= 1;
    });
    assert.deepEqual(taken, [0, 1, 2, 3, 4, 5, 6]);
    assert.equal(most, 3);
  });

  it('rejects with the first failure and starts no item after it', async () => {
    const started: number[] = [];
    const work = async (item: number): Promise<void> => {
      started.push(item);
      if (item === 0) throw new Error('item 0 failed');
      await nextTurn();
    };
    await assert.rejects(mapBounded([0, 1, 2, 3], 2, work), /item 0 failed/);
    await nextTurn();
    await nextTurn();
    assert.deepEqual(started, [0, 1]);
  });

  it('gives nothing for no items, and refuses a width that would take none', async () => {
    assert.deepEqual(await mapBounded([], 4, async () => 1), []);
    await assert.rejects(mapBounded([1], 0, async () => 1), RangeError);
  });
});
