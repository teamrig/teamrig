import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { once } from './once.ts';

describe('once', () => {
  it('runs nothing until the first call', () => {
    let runs = 0;
    once(() => Promise.resolve((runs += 1)));
    assert.equal(runs, 0);
  });

  it('runs its load once and answers every later call from that run, even calls made while it runs', async () => {
    let runs = 0;
    const load = once(() => Promise.resolve((runs += 1)));
    const [first, second] = await Promise.all([load(), load()]);
    assert.deepEqual([first, second, await load(), runs], [1, 1, 1, 1]);
  });

  it('answers a failed load with its failure again, without running it twice', async () => {
    let runs = 0;
    const load = once(() => {
      runs += 1;
      return Promise.reject(new Error('cannot load'));
    });
    await assert.rejects(load(), /cannot load/);
    await assert.rejects(load(), /cannot load/);
    assert.equal(runs, 1);
  });
});
