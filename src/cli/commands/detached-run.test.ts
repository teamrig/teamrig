import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HostLock, HostLockInfo, Taking } from '../../delivery/host-lock.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { startedOnTurn, type Reporting } from './detached-run.ts';

const HELD: HostLockInfo = { id: 't1', pid: 4242, session: 'alpha', purpose: 'merge app', kit: KIT_VERSION, acquiredAt: '2030-01-08T10:00:00.000Z', expiresAt: '2030-01-08T12:30:00.000Z' };

/** A lock that answers each acquire with the next of `takings`, and keeps each lock released. */
class ScriptedLock implements Pick<HostLock, 'acquire' | 'release'> {
  readonly released: HostLockInfo[] = [];
  private readonly takings: Taking[];

  constructor(takings: Taking[]) {
    this.takings = takings;
  }

  async acquire(): Promise<Taking> {
    return this.takings.shift() ?? { kind: 'withdrawn' };
  }

  async release(lock: HostLockInfo): Promise<boolean> {
    this.released.push(lock);
    return true;
  }
}

/** A report that counts the starts it was told of. */
function counting(): Reporting & { starts: number } {
  const report = {
    starts: 0,
    started: async () => {
      report.starts += 1;
    },
    opened: async () => undefined,
    ended: async () => undefined,
    notRun: async () => undefined,
  };
  return report;
}

describe('startedOnTurn (T5419)', () => {
  it('tells the report the run started the first time the lock is taken, and only then', async () => {
    const lock = new ScriptedLock([{ kind: 'withdrawn' }, { kind: 'taken', lock: HELD }, { kind: 'taken', lock: HELD }]);
    const report = counting();
    const turned = startedOnTurn(lock, report);
    const kinds: string[] = [];
    for (let look = 0; look < 3; look += 1) {
      kinds.push((await turned.acquire('alpha', 'merge app', 60_000, 30_000, () => undefined)).kind);
    }
    await turned.release(HELD);
    assert.deepEqual([kinds, report.starts, lock.released], [['withdrawn', 'taken', 'taken'], 1, [HELD]]);
  });

  it('tells nothing of a lock never taken', async () => {
    const report = counting();
    await startedOnTurn(new ScriptedLock([{ kind: 'withdrawn' }]), report).acquire('alpha', 'merge app', 60_000, 30_000, () => undefined);
    assert.equal(report.starts, 0);
  });
});
