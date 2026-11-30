import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HostShare, LockState, LockWaiter } from '../../delivery/host-lock.ts';
import type { LineSample } from '../../delivery/line-sample.ts';
import { lineSamplerOver } from './queue-line-sampler.ts';

const SHARE: HostShare = {
  id: 's1',
  pid: 100,
  session: 'tr-a',
  purpose: 'test api',
  acquiredAt: '2030-01-08T09:50:00.000Z',
  expiresAt: '2030-01-08T11:50:00.000Z',
  reserveMb: 512,
};

const WAITER: LockWaiter = {
  id: 'w1',
  pid: 200,
  session: 'tr-b',
  purpose: 'build web',
  arrivedAt: '2030-01-08T09:55:00.000Z',
  expiresAt: '2030-01-08T11:55:00.000Z',
  waitingOn: { reason: 'smallCap', text: 'waits for a small slot', since: '2030-01-08T09:56:00.000Z' },
};

describe('lineSamplerOver (T4266)', () => {
  it("stores one sample of the lock's state, shares and line, stamped by its clock against its caps", async () => {
    const reads: string[] = [];
    const added: LineSample[] = [];
    const sample = lineSamplerOver({
      lock: {
        state: async (): Promise<LockState> => {
          reads.push('state');
          return { kind: 'free' };
        },
        shares: async () => {
          reads.push('shares');
          return [SHARE];
        },
        line: async () => {
          reads.push('line');
          return [WAITER];
        },
      },
      samples: {
        add: async (taken) => {
          added.push(taken);
        },
      },
      caps: { heavy: 1, small: 1 },
      now: () => Date.parse('2030-01-08T10:00:00.000Z'),
    });

    await sample();

    assert.deepEqual(reads, ['state', 'shares', 'line']);
    assert.deepEqual(added, [
      {
        v: 1,
        at: '2030-01-08T10:00:00.000Z',
        running: { lock: false, heavy: 0, small: 1, ship: 0 },
        caps: { heavy: 1, small: 1 },
        waiting: 1,
        causes: { smallCap: 1 },
        front: { id: 'w1', session: 'tr-b', purpose: 'build web', ship: false, reason: 'smallCap', since: '2030-01-08T09:56:00.000Z' },
      },
    ]);
  });
});
