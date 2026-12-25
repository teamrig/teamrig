import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HostLock, HostLockInfo, Taking } from '../../delivery/host-lock.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { AdoptedError } from '../../delivery/claims.ts';
import { parseArgs, UsageError, type ParsedArgs } from '../args.ts';
import { RefusedError, WithdrawnError } from '../runtime.ts';
import { claimedOf, refuseAdopted, reportError, startedOnTurn, type Reporting } from './detached-run.ts';
import { QUEUE_FLAGS, QUEUE_SWITCHES } from './queue-args.ts';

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

/** A report that counts the starts it was told of; `held` false is a run whose step a newer dispatcher adopted. */
function counting(held = true): Reporting & { starts: number } {
  const report = {
    starts: 0,
    holdsStep: async () => held,
    started: async () => {
      report.starts += 1;
    },
    opened: async () => undefined,
    ended: async () => undefined,
    withdrawn: async () => undefined,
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

describe('a run whose step a newer dispatcher adopted (T7748)', () => {
  it('lets its turn go at once, tells no start and ends with AdoptedError', async () => {
    const lock = new ScriptedLock([{ kind: 'taken', lock: HELD }]);
    const report = counting(false);
    await assert.rejects(startedOnTurn(lock, report).acquire('alpha', 'merge app', 60_000, 30_000, () => undefined), AdoptedError);
    assert.deepEqual([report.starts, lock.released], [0, [HELD]]);
  });

  it('asks nothing of a lock it never took', async () => {
    const report = counting(false);
    const taking = await startedOnTurn(new ScriptedLock([{ kind: 'withdrawn' }]), report).acquire('alpha', 'merge app', 60_000, 30_000, () => undefined);
    assert.deepEqual([taking.kind, report.starts], ['withdrawn', 0]);
  });

  it('refuseAdopted ends only a run that no longer holds its step', async () => {
    await refuseAdopted(counting(true));
    await assert.rejects(refuseAdopted(counting(false)), (error: unknown) => error instanceof AdoptedError && /adopted by a newer dispatcher/.test(error.message));
  });
});

/** The parsed arguments of a queue call with `words`, as the CLI reads them. */
function queueArgsOf(words: readonly string[]): ParsedArgs {
  return parseArgs(['queue', ...words, '--', 'npm', 'test'], { queue: QUEUE_FLAGS }, { queue: QUEUE_SWITCHES }, {}, new Set(['queue']));
}

describe('reportError (T7861)', () => {
  it('tells a withdrawal apart from a refusal and a failure, each with its last line', async () => {
    const told: string[] = [];
    const report: Pick<Reporting, 'ended' | 'withdrawn'> = {
      ended: async (last) => {
        told.push(`ended ${last}`);
      },
      withdrawn: async (last) => {
        told.push(`withdrawn ${last}`);
      },
    };
    for (const error of [new WithdrawnError('left the line'), new RefusedError('frozen'), new Error('broke')]) {
      await reportError(report, error);
    }
    assert.deepEqual(told, ['withdrawn REFUSED left the line', 'ended REFUSED frozen', 'ended FAILED broke']);
  });
});

describe('claimedOf (T7748)', () => {
  it('reads --claimed on a detached run, and its absence as unclaimed', () => {
    assert.deepEqual(
      [claimedOf(queueArgsOf(['--detached-run', '20300108-100000-4242', '--claimed'])), claimedOf(queueArgsOf(['--detached-run', '20300108-100000-4242']))],
      [true, false],
    );
  });

  it('refuses --claimed given by hand, without --detached-run', () => {
    assert.throws(() => claimedOf(queueArgsOf(['--claimed'])), (error: unknown) => error instanceof UsageError && /--claimed is set by the dispatcher on a detached run/.test(error.message));
  });
});
