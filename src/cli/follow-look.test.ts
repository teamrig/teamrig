import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { QueuedStepRecord } from '../delivery/ledger.ts';
import type { StepKind } from '../delivery/process-request.ts';
import type { SelfMerge } from '../merge/merge-log.ts';
import { UsageError } from './args.ts';
import { afterFlagOf, followsOf, lastMergesOf } from './follow-look.ts';

/** A queued step of `task` of `kind` that ended at `endedAt` with `exitCode`. */
function step(task: string, kind: StepKind, endedAt: string, exitCode: number): QueuedStepRecord {
  return { type: 'heavy', id: `id-${task}-${endedAt}`, session: 'alpha', what: `${task} ${kind}`, kind, task, startedAt: '2030-01-08T09:00:00.000Z', endedAt, exitCode };
}

/** A change of `task` that `teamrig merge` landed at `at`. */
function landed(task: string | undefined, at: string): SelfMerge {
  return { at, session: 'alpha', repo: 'app', branch: 'feat', task, base: 'b'.repeat(40), head: 'h'.repeat(40), tree: 'e'.repeat(40), files: 1, lines: 2, checks: [], review: 'checked', route: 'self' };
}

describe('afterFlagOf: the tasks --after names (T3461)', () => {
  it('reads no flag as unset, none as no task, and a comma list as its ids', () => {
    assert.deepEqual([afterFlagOf(undefined), afterFlagOf('none'), afterFlagOf('T12'), afterFlagOf('T12, T14')], [undefined, [], ['T12'], ['T12', 'T14']]);
  });

  it('refuses a word that is no task id', () => {
    for (const text of ['T12,merge', '', 'T0', '12']) {
      assert.throws(() => afterFlagOf(text), (error: unknown) => error instanceof UsageError && /--after is a comma-separated list of register task ids/.test(error.message), text);
    }
  });
});

describe('followsOf: the tasks a step follows', () => {
  const own = { after: ['T3'] };

  it("follows what --after names over its own task's after-links, and none for --after none", () => {
    assert.deepEqual([followsOf(['T9'], 'merge', own, true), followsOf([], 'merge', own, true)], [['T9'], []]);
  });

  it("follows its own task's after-links by default for a merge or ship, never for a test, nor with waitOnAfter off", () => {
    assert.deepEqual(
      [followsOf(undefined, 'merge', own, true), followsOf(undefined, 'test', own, true), followsOf(undefined, 'merge', own, false), followsOf(undefined, 'merge', undefined, true)],
      [['T3'], [], [], []],
    );
  });
});

describe('lastMergesOf: when each task last merged', () => {
  it('counts a passed queued merge step and a merges-log record, the latest of each task', () => {
    const ledger = [step('T1', 'merge', '2030-01-08T10:00:00.000Z', 0), step('T1', 'merge', '2030-01-08T11:00:00.000Z', 0), step('T2', 'merge', '2030-01-08T12:00:00.000Z', 0)];
    const merges = [landed('T2', '2030-01-08T09:00:00.000Z'), landed('T3', '2030-01-08T13:00:00.000Z')];
    assert.deepEqual(
      Object.fromEntries(lastMergesOf(ledger, merges)),
      { T1: '2030-01-08T11:00:00.000Z', T2: '2030-01-08T12:00:00.000Z', T3: '2030-01-08T13:00:00.000Z' },
    );
  });

  it('counts no failed or running merge step, no step of another kind, and no change that names no task', () => {
    const running: QueuedStepRecord = { ...step('T1', 'merge', '2030-01-08T10:00:00.000Z', 0), endedAt: null, exitCode: null };
    const ledger = [step('T1', 'merge', '2030-01-08T10:00:00.000Z', 1), running, step('T1', 'test', '2030-01-08T10:00:00.000Z', 0), step('T1', 'ship', '2030-01-08T10:00:00.000Z', 0)];
    assert.equal(lastMergesOf(ledger, [landed(undefined, '2030-01-08T10:00:00.000Z')]).size, 0);
  });
});
