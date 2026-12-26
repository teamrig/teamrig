import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { InOrder } from './in-order.ts';

describe('InOrder', () => {
  it('starts each work only once the one before it is done, and gives each its own result', async () => {
    const order = new InOrder();
    const steps: string[] = [];
    const work = (name: string) => async (): Promise<string> => {
      steps.push(`${name} starts`);
      await Promise.resolve();
      steps.push(`${name} ends`);
      return name;
    };
    assert.deepEqual(await Promise.all([order.run(work('one')), order.run(work('two'))]), ['one', 'two']);
    assert.deepEqual(steps, ['one starts', 'one ends', 'two starts', 'two ends']);
  });

  it('tells a failure to who asked for that work alone, and runs the next', async () => {
    const order = new InOrder();
    const failed = order.run(() => Promise.reject(new Error('disk full')));
    const next = order.run(async () => 'done');
    await assert.rejects(failed, /disk full/);
    assert.equal(await next, 'done');
  });
});
