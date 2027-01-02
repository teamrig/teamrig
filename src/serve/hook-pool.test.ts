import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { stayingCaller } from '../testing/serve-request.ts';
import { hookPool, type HookThread, type HookThreadAnswer, type HookTimer } from './hook-pool.ts';
import type { HookCall, HookOutcome } from './hook-route.ts';
import { hasClientLeft, type HookThreadRun } from './hook-thread-messages.ts';

const CALL: HookCall = { argv: ['hook', 'guards', '--host', 'codex'], stdin: '{}', cwd: '/work/app', env: { PATH: '/usr/bin' }, callerPid: 4100, parentPid: 4000, waitsUntil: 1_800_000_003_500 };

/**
 * A thread a spec answers by hand: each run waits until the spec answers or fails it. It loads at once unless the
 * spec holds its load, then settles it with `load` or `loadFail`.
 */
class FakeThread implements HookThread {
  readonly runs: HookThreadRun[] = [];
  readonly loaded: Promise<void>;
  terminated = false;
  #answer: ((answer: HookThreadAnswer) => void) | undefined;
  #fail: ((cause: unknown) => void) | undefined;
  #load: (() => void) | undefined;
  #loadFail: ((cause: unknown) => void) | undefined;

  constructor(holdLoad: boolean) {
    this.loaded = holdLoad
      ? new Promise((resolve, reject) => {
          this.#load = resolve;
          this.#loadFail = reject;
        })
      : Promise.resolve();
  }

  load(): void {
    this.#load?.();
  }

  loadFail(): void {
    this.#loadFail?.(new Error('the CLI failed to load'));
  }

  run(run: HookThreadRun): Promise<HookThreadAnswer> {
    this.runs.push(run);
    return new Promise((resolve, reject) => {
      this.#answer = resolve;
      this.#fail = reject;
    });
  }

  terminate(): void {
    this.terminated = true;
  }

  answer(stdout: string): void {
    this.#answer?.({ kind: 'ran', stdout, stderr: '', exitCode: 0 });
  }

  handBack(): void {
    this.#answer?.({ kind: 'handed-back' });
  }

  fail(): void {
    this.#fail?.(new Error('the thread ended'));
  }
}

/** Timers a spec fires by hand, by the order they were started. */
class FakeTimers {
  readonly started: { readonly ms: number; readonly fire: () => void; cancelled: boolean }[] = [];
  readonly timer: HookTimer = (ms, onTime) => {
    const entry = { ms, fire: onTime, cancelled: false };
    this.started.push(entry);
    return () => {
      entry.cancelled = true;
    };
  };

  fire(index: number): void {
    const entry = this.started[index];
    assert.ok(entry !== undefined && !entry.cancelled, `timer ${index} is live`);
    entry.fire();
  }
}

/** A pool as the specs call it: a call's client stays to the end unless the spec passes its own `left`. */
interface SpecPool {
  run(call: HookCall, left?: AbortSignal): Promise<HookOutcome>;
  close(): void;
}

function pool(size: number, holdLoads = false): { readonly threads: FakeThread[]; readonly timers: FakeTimers; readonly pool: SpecPool } {
  const threads: FakeThread[] = [];
  const timers = new FakeTimers();
  const built = hookPool({
    size,
    script: '/kit/main.js',
    capMs: 10_000,
    timer: timers.timer,
    startThread: () => {
      const thread = new FakeThread(holdLoads);
      threads.push(thread);
      return thread;
    },
  });
  return { threads, timers, pool: { run: (call, left = stayingCaller()) => built.run(call, left), close: () => built.close() } };
}

/** Whether the flag of each run `thread` was given is raised. */
function flagsOf(thread: FakeThread): readonly boolean[] {
  return thread.runs.map((run) => hasClientLeft(run.clientLeft));
}

/** Lets the pool's promise callbacks run. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

function threadAt(threads: readonly FakeThread[], index: number): FakeThread {
  const thread = threads[index];
  assert.ok(thread !== undefined, `thread ${index} started`);
  return thread;
}

describe('hookPool', () => {
  it('hands a loaded thread the call with the entry script and answers what it printed, its cap timer cancelled', async () => {
    const { threads, timers, pool: built } = pool(2);
    const outcome = built.run(CALL);
    await settle();
    const thread = threadAt(threads, 0);
    assert.deepEqual(thread.runs.map(({ clientLeft, ...run }) => run), [{ ...CALL, script: '/kit/main.js' }]);
    assert.deepEqual(flagsOf(thread), [false]);
    thread.answer('{"decision":"allow"}\n');
    assert.deepEqual(await outcome, { kind: 'ran', stdout: '{"decision":"allow"}\n', stderr: '', exitCode: 0 });
    assert.deepEqual(timers.started.map((entry) => [entry.ms, entry.cancelled]), [[10_000, true]]);
  });

  it('reuses an idle thread rather than starting one', async () => {
    const { threads, pool: built } = pool(2);
    const first = built.run(CALL);
    await settle();
    threadAt(threads, 0).answer('one');
    await first;
    const second = built.run(CALL);
    await settle();
    threadAt(threads, 0).answer('two');
    assert.equal((await second).kind, 'ran');
    assert.equal(threads.length, 1);
  });

  it('runs at most size calls at once and starts a waiting one, first in, as a thread frees', async () => {
    const { threads, pool: built } = pool(1);
    const first = built.run(CALL);
    const second = built.run({ ...CALL, cwd: '/work/second' });
    const third = built.run({ ...CALL, cwd: '/work/third' });
    await settle();
    assert.equal(threads.length, 1);
    const thread = threadAt(threads, 0);
    thread.answer('first');
    await first;
    await settle();
    assert.deepEqual(thread.runs.map((run) => run.cwd), ['/work/app', '/work/second']);
    thread.answer('second');
    await second;
    await settle();
    thread.answer('third');
    assert.deepEqual(await third, { kind: 'ran', stdout: 'third', stderr: '', exitCode: 0 });
  });

  it('answers a running call past its cap timed-out, stops its thread and runs the next call on a fresh one', async () => {
    const { threads, timers, pool: built } = pool(1);
    const stuck = built.run(CALL);
    const next = built.run({ ...CALL, cwd: '/work/next' });
    await settle();
    timers.fire(0);
    assert.deepEqual(await stuck, { kind: 'timed-out' });
    assert.equal(threadAt(threads, 0).terminated, true);
    assert.deepEqual(flagsOf(threadAt(threads, 0)), [true]);
    await settle();
    const fresh = threadAt(threads, 1);
    assert.deepEqual(fresh.runs.map((run) => run.cwd), ['/work/next']);
    // The stopped thread's late answer counts for nothing.
    threadAt(threads, 0).answer('late');
    fresh.answer('next');
    assert.deepEqual(await next, { kind: 'ran', stdout: 'next', stderr: '', exitCode: 0 });
  });

  it('times a waiting call out of the queue, its wait counted against its cap, no thread stopped', async () => {
    const { threads, timers, pool: built } = pool(1);
    const running = built.run(CALL);
    const waiting = built.run({ ...CALL, cwd: '/work/waiting' });
    await settle();
    timers.fire(1);
    assert.deepEqual(await waiting, { kind: 'timed-out' });
    const thread = threadAt(threads, 0);
    assert.equal(thread.terminated, false);
    thread.answer('ran');
    await running;
    await settle();
    assert.deepEqual(thread.runs.map((run) => run.cwd), ['/work/app']);
  });

  it('hands back a waiting call whose client left, never giving it to a thread, and serves the next one', async () => {
    const { threads, timers, pool: built } = pool(1);
    const leaving = new AbortController();
    const running = built.run(CALL);
    const gone = built.run({ ...CALL, cwd: '/work/gone' }, leaving.signal);
    const next = built.run({ ...CALL, cwd: '/work/next' });
    await settle();
    leaving.abort();
    assert.deepEqual(await gone, { kind: 'handed-back' });
    assert.deepEqual(timers.started.map((entry) => entry.cancelled), [false, true, false]);
    const thread = threadAt(threads, 0);
    thread.answer('ran');
    await running;
    await settle();
    thread.answer('next');
    assert.deepEqual(await next, { kind: 'ran', stdout: 'next', stderr: '', exitCode: 0 });
    assert.deepEqual(thread.runs.map((run) => run.cwd), ['/work/app', '/work/next']);
  });

  it('hands back a call whose client left before it was asked, starting no thread and no timer', async () => {
    const { threads, timers, pool: built } = pool(1);
    assert.deepEqual(await built.run(CALL, AbortSignal.abort()), { kind: 'handed-back' });
    await settle();
    assert.deepEqual([threads.length, timers.started.length], [0, 0]);
  });

  it('raises the flag of a running call whose client left, keeps its thread and serves the next call on it, flag down', async () => {
    const { threads, pool: built } = pool(1);
    const leaving = new AbortController();
    const left = built.run(CALL, leaving.signal);
    await settle();
    leaving.abort();
    const thread = threadAt(threads, 0);
    assert.equal(thread.terminated, false);
    assert.deepEqual(flagsOf(thread), [true]);
    thread.answer('late');
    await left;
    const next = built.run({ ...CALL, cwd: '/work/next' });
    await settle();
    assert.deepEqual(flagsOf(thread), [true, false]);
    thread.answer('next');
    assert.deepEqual(await next, { kind: 'ran', stdout: 'next', stderr: '', exitCode: 0 });
    assert.equal(threads.length, 1);
  });

  it('answers a call failed when its thread fails, and replaces the thread', async () => {
    const { threads, pool: built } = pool(1);
    const failing = built.run(CALL);
    await settle();
    threadAt(threads, 0).fail();
    assert.deepEqual(await failing, { kind: 'failed' });
    assert.equal(threadAt(threads, 0).terminated, true);
    const after = built.run(CALL);
    await settle();
    threadAt(threads, 1).answer('fresh');
    assert.equal((await after).kind, 'ran');
  });

  it('answers a call its thread hands back as handed back, and serves the next call on the same thread', async () => {
    const { threads, timers, pool: built } = pool(1);
    const handed = built.run(CALL);
    await settle();
    const thread = threadAt(threads, 0);
    thread.handBack();
    assert.deepEqual(await handed, { kind: 'handed-back' });
    assert.deepEqual(timers.started.map((entry) => entry.cancelled), [true]);
    const next = built.run({ ...CALL, cwd: '/work/next' });
    await settle();
    thread.answer('next');
    assert.deepEqual(await next, { kind: 'ran', stdout: 'next', stderr: '', exitCode: 0 });
    assert.deepEqual([threads.length, thread.terminated], [1, false]);
  });

  it('hands no run to a thread still loading', async () => {
    const { threads, pool: built } = pool(1, true);
    const outcome = built.run(CALL);
    await settle();
    const thread = threadAt(threads, 0);
    assert.equal(thread.runs.length, 0);
    thread.load();
    await settle();
    assert.deepEqual(thread.runs.map((run) => run.cwd), ['/work/app']);
    thread.answer('loaded');
    assert.equal((await outcome).kind, 'ran');
  });

  it('answers a call past its cap during the load timed-out, keeps the loading thread and serves the next call on it', async () => {
    const { threads, timers, pool: built } = pool(1, true);
    const slow = built.run(CALL);
    await settle();
    timers.fire(0);
    assert.deepEqual(await slow, { kind: 'timed-out' });
    const thread = threadAt(threads, 0);
    assert.equal(thread.terminated, false);
    thread.load();
    await settle();
    assert.equal(thread.runs.length, 0);
    const next = built.run({ ...CALL, cwd: '/work/next' });
    await settle();
    assert.deepEqual(thread.runs.map((run) => run.cwd), ['/work/next']);
    thread.answer('next');
    assert.deepEqual(await next, { kind: 'ran', stdout: 'next', stderr: '', exitCode: 0 });
    assert.equal(threads.length, 1);
  });

  it('fails every call waiting on a load that fails, spends the thread and loads a fresh one for the next call', async () => {
    const { threads, pool: built } = pool(1, true);
    const first = built.run(CALL);
    const second = built.run({ ...CALL, cwd: '/work/second' });
    await settle();
    const broken = threadAt(threads, 0);
    broken.loadFail();
    assert.deepEqual([await first, await second], [{ kind: 'failed' }, { kind: 'failed' }]);
    assert.equal(broken.terminated, true);
    assert.deepEqual(broken.runs, []);
    const after = built.run(CALL);
    await settle();
    const fresh = threadAt(threads, 1);
    fresh.load();
    await settle();
    fresh.answer('fresh');
    assert.equal((await after).kind, 'ran');
  });

  it('on close stops every thread and fails what runs, what waits and every later call', async () => {
    const { threads, pool: built } = pool(1);
    const running = built.run(CALL);
    const waiting = built.run(CALL);
    await settle();
    built.close();
    assert.deepEqual([await running, await waiting, await built.run(CALL)], [{ kind: 'failed' }, { kind: 'failed' }, { kind: 'failed' }]);
    assert.deepEqual(flagsOf(threadAt(threads, 0)), [true]);
    assert.equal(threadAt(threads, 0).terminated, true);
    assert.equal(threads.length, 1);
  });

  it('on close stops a thread still loading, which then serves nothing', async () => {
    const { threads, pool: built } = pool(1, true);
    const waiting = built.run(CALL);
    await settle();
    built.close();
    assert.deepEqual(await waiting, { kind: 'failed' });
    const thread = threadAt(threads, 0);
    assert.equal(thread.terminated, true);
    thread.load();
    await settle();
    assert.equal(thread.runs.length, 0);
  });
});
