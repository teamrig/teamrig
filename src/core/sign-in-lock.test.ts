import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FakeClock } from '../testing/fake-clock.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { FileLock, LockBusyError, type LockTimings, type Mutex } from './lock.ts';
import { isSignInLockName, SIGN_IN_HOLD_MS, SIGN_IN_LOCK_TIMINGS, SignInBusyError, signInLockOf, type SignInLockDeps, withTimerDeadline } from './sign-in-lock.ts';

const FOLDER = '/kit/locks';

/** A mutex that records where and how it was made, and runs the task at once. */
class RecordingMutexes {
  readonly made: Array<{ readonly path: string; readonly timings: LockTimings }> = [];
  ran = 0;

  mutexAt = (path: string, timings: LockTimings): Mutex => {
    this.made.push({ path, timings });
    return {
      run: async <T>(task: () => Promise<T>): Promise<T> => {
        this.ran += 1;
        return task();
      },
    };
  };
}

/** A deadline that records its length and hands the work a signal the test aborts by hand. */
class HandDeadline {
  readonly asked: number[] = [];
  readonly controller = new AbortController();

  withDeadline = async <T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    this.asked.push(ms);
    return work(this.controller.signal);
  };
}

function depsWith(mutexAt: SignInLockDeps['mutexAt'], deadline: HandDeadline = new HandDeadline()): SignInLockDeps {
  return { folder: FOLDER, mutexAt, withDeadline: deadline.withDeadline };
}

describe('isSignInLockName', () => {
  it('takes lowercase hyphen-joined words up to 80 characters', () => {
    assert.equal(isSignInLockName('jira-oauth-acme-atlassian-net'), true);
    assert.equal(isSignInLockName('a'.repeat(80)), true);
  });

  it('refuses a path, dots, capitals, empty words and a name past 80 characters', () => {
    for (const name of ['', '../x', 'a/b', 'a\\b', 'acme.atlassian.net', 'Jira', 'a--b', '-a', 'a-', 'a b', 'a'.repeat(81)]) {
      assert.equal(isSignInLockName(name), false, name);
    }
  });
});

describe('signInLockOf', () => {
  it('holds <folder>/<name>.lock on the sign-in timings and hands the task the deadline signal', async () => {
    const mutexes = new RecordingMutexes();
    const deadline = new HandDeadline();
    const lock = signInLockOf(depsWith(mutexes.mutexAt, deadline));
    let seen: AbortSignal | undefined;
    const result = await lock.hold('jira-oauth-acme', async (signal) => {
      seen = signal;
      return 'done';
    });
    assert.equal(result, 'done');
    assert.deepEqual(mutexes.made, [{ path: join(FOLDER, 'jira-oauth-acme.lock'), timings: SIGN_IN_LOCK_TIMINGS }]);
    assert.deepEqual(deadline.asked, [SIGN_IN_HOLD_MS]);
    assert.equal(seen, deadline.controller.signal);
  });

  it('keeps the holder deadline well under the stale age, so a live holder is never taken over', () => {
    assert.ok(SIGN_IN_HOLD_MS * 2 <= SIGN_IN_LOCK_TIMINGS.ttlMs);
  });

  it('refuses a bad name before any lock path is made', async () => {
    const mutexes = new RecordingMutexes();
    const lock = signInLockOf(depsWith(mutexes.mutexAt));
    await assert.rejects(lock.hold('../../etc', async () => 'x'), /not a sign-in lock name/);
    assert.deepEqual(mutexes.made, []);
  });

  it('turns a busy wait into "another run is signing in"', async () => {
    const busy: Mutex = { run: () => Promise.reject(new LockBusyError('/kit/locks/jira-oauth-acme.lock', 30_000)) };
    const lock = signInLockOf(depsWith(() => busy));
    await assert.rejects(lock.hold('jira-oauth-acme', async () => 'x'), (error: unknown) => {
      assert.ok(error instanceof SignInBusyError);
      assert.equal(error.lockName, 'jira-oauth-acme');
      assert.match(error.message, /another run is signing in \(jira-oauth-acme\)/);
      return true;
    });
  });

  it('lets a busy lock the task itself met through as its own error', async () => {
    const mutexes = new RecordingMutexes();
    const lock = signInLockOf(depsWith(mutexes.mutexAt));
    const inner = new LockBusyError('/elsewhere.lock', 10);
    await assert.rejects(
      lock.hold('jira-oauth-acme', () => Promise.reject(inner)),
      (error: unknown) => error === inner,
    );
  });

  it('waits on a real file lock another live run holds, then reports it busy', async () => {
    const files = new MemoryFiles();
    const clock = new FakeClock();
    const path = join(FOLDER, 'jira-oauth-acme.lock');
    const held = JSON.stringify({ pid: 7, at: clock.now(), id: 'other' });
    await files.write(path, held);
    const lock = signInLockOf({
      folder: FOLDER,
      mutexAt: (at, timings) => new FileLock(at, timings, { files, clock, sleep: clock.sleep, pid: 42, alive: (pid) => pid === 7, newId: () => 'mine' }),
      withDeadline: new HandDeadline().withDeadline,
    });
    await assert.rejects(lock.hold('jira-oauth-acme', async () => 'x'), SignInBusyError);
    assert.equal(files.get(path), held);
  });
});

describe('withTimerDeadline', () => {
  it('aborts the signal once the time passes, and clears its timer when the work ends first', async (context) => {
    context.mock.timers.enable({ apis: ['setTimeout'] });
    const late = withTimerDeadline(1_000, (signal) => new Promise<string>((resolve) => signal.addEventListener('abort', () => resolve(String(signal.reason)))));
    context.mock.timers.tick(1_000);
    assert.match(await late, /ran past 1 s/);
    let kept: AbortSignal | undefined;
    await withTimerDeadline(1_000, async (signal) => {
      kept = signal;
    });
    context.mock.timers.tick(5_000);
    assert.equal(kept?.aborted, false);
  });
});
