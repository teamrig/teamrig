import type { HookCall, HookOutcome, HookRunner } from './hook-route.ts';
import { clientLeftFlag, raiseClientLeft, type HookThreadRun } from './hook-thread-messages.ts';

/** What a thread answered for one run: its whole output and exit code, or that it handed the run back to its caller. */
export type HookThreadAnswer = Extract<HookOutcome, { readonly kind: 'ran' | 'handed-back' }>;

/**
 * One hook thread (hook-thread.ts on node): `loaded` settles once the thread loaded the CLI or failed to; `run`
 * answers one run at a time and rejects when the thread fails to load, crashes on the run or ends, after which the
 * thread is spent.
 */
export interface HookThread {
  readonly loaded: Promise<void>;
  run(run: HookThreadRun): Promise<HookThreadAnswer>;
  terminate(): void;
}

/** Starts `onTime` after `ms`; the function it returns cancels it. */
export type HookTimer = (ms: number, onTime: () => void) => () => void;

/** What a pool is built from. */
export interface HookPoolParts {
  /** The most threads that run at once; a call past them waits its turn. */
  readonly size: number;
  /** The CLI's entry script each run is handed (`runtime.self.script`). */
  readonly script: string;
  /** How long a call may take from the route's ask, its wait for a thread included. */
  readonly capMs: number;
  startThread(): HookThread;
  readonly timer: HookTimer;
}

/** A pool's runner, and its close, which stops every thread and fails every call still waiting. */
export interface HookPool {
  readonly run: HookRunner;
  close(): void;
}

/** How long a hook call may take on the server before it is stopped and the client runs the hook itself. */
export const HOOK_CAP_MS = 10_000;

/** The most hook threads a resident teamrig keeps: hooks are short, and each thread holds a loaded CLI. */
export const HOOK_THREADS_MOST = 4;

interface Job {
  readonly call: HookCall;
  readonly settle: (outcome: HookOutcome) => void;
  /** Stops the cap's timer and the watch on the client, once the call is answered. */
  readonly release: () => void;
  /** Raised once the client no longer waits for this call, which the thread running it reads before it writes. */
  readonly clientLeft: SharedArrayBuffer;
  thread?: HookThread;
}

/**
 * Hook threads for a resident teamrig (T7567): at most `size` run at once, the rest wait first in, first out. A call
 * past its cap is answered timed-out, and the thread running it is stopped, since a run cannot be cut off any other
 * way, and its place goes to a fresh thread. A thread that fails or ends answers its call failed and is replaced the
 * same way. A thread that hands a run back is as good as before and serves the next call. A call whose client left
 * before a thread took it is handed back without running; one that left during the run has its flag raised, and the
 * thread runs on, since stopping it could leave a write half done. A call failed, timed out or handed back is never a
 * verdict: the client runs the hook in its own process.
 */
export function hookPool(parts: HookPoolParts): HookPool {
  const idle: HookThread[] = [];
  const loading = new Set<HookThread>();
  const running = new Set<Job>();
  const waiting: Job[] = [];
  let started = 0;
  let closed = false;

  const spend = (thread: HookThread): void => {
    thread.terminate();
    started -= 1;
  };

  // A load outlives the call that started it: a call past its cap while the thread loads goes to the client, and the
  // thread, once loaded, serves the next. Stopping it there would restart every load on a slow host, and none finish.
  const load = (): void => {
    started += 1;
    const thread = parts.startThread();
    loading.add(thread);
    thread.loaded.then(
      () => {
        if (loading.delete(thread)) {
          idle.push(thread);
          drain();
        }
      },
      () => {
        if (loading.delete(thread)) {
          spend(thread);
          // A load that fails will fail again for the calls still waiting: each goes to the client now.
          for (const job of waiting.splice(0)) {
            job.settle({ kind: 'failed' });
          }
        }
      },
    );
  };

  const drain = (): void => {
    while (!closed && waiting.length > 0) {
      const thread = idle.pop();
      if (thread === undefined) {
        if (started < parts.size && loading.size < waiting.length) {
          load();
          continue;
        }
        return;
      }
      const job = waiting.shift();
      if (job === undefined) {
        idle.push(thread);
        return;
      }
      start(job, thread);
    }
  };

  const start = (job: Job, thread: HookThread): void => {
    job.thread = thread;
    running.add(job);
    thread.run({ ...job.call, argv: [...job.call.argv], script: parts.script, clientLeft: job.clientLeft }).then(
      (answer) => {
        if (!running.delete(job)) {
          return;
        }
        idle.push(thread);
        job.settle(answer);
        drain();
      },
      () => {
        if (!running.delete(job)) {
          return;
        }
        spend(thread);
        job.settle({ kind: 'failed' });
        drain();
      },
    );
  };

  /** Takes `job` out of the line; false when it is not in it, as a thread has it or it was answered. */
  const unqueue = (job: Job): boolean => {
    const queued = waiting.indexOf(job);
    if (queued < 0) {
      return false;
    }
    waiting.splice(queued, 1);
    return true;
  };

  const run: HookRunner = (call, left) =>
    new Promise<HookOutcome>((resolve) => {
      if (closed) {
        resolve({ kind: 'failed' });
        return;
      }
      if (left.aborted) {
        resolve({ kind: 'handed-back' });
        return;
      }
      let settled = false;
      const onLeft = (): void => {
        raiseClientLeft(job.clientLeft);
        if (unqueue(job)) {
          job.settle({ kind: 'handed-back' });
        }
      };
      const cancelTimer = parts.timer(parts.capMs, () => {
        unqueue(job);
        // The answer sends the client to its own run, and a stopped thread may still finish the step it is in.
        raiseClientLeft(job.clientLeft);
        if (running.delete(job) && job.thread !== undefined) {
          spend(job.thread);
        }
        job.settle({ kind: 'timed-out' });
        drain();
      });
      const job: Job = {
        call,
        clientLeft: clientLeftFlag(),
        settle: (outcome) => {
          if (!settled) {
            settled = true;
            job.release();
            resolve(outcome);
          }
        },
        release: () => {
          cancelTimer();
          left.removeEventListener('abort', onLeft);
        },
      };
      left.addEventListener('abort', onLeft, { once: true });
      waiting.push(job);
      drain();
    });

  return {
    run,
    close: () => {
      closed = true;
      for (const thread of [...idle.splice(0), ...loading]) {
        thread.terminate();
      }
      loading.clear();
      for (const job of [...running]) {
        running.delete(job);
        raiseClientLeft(job.clientLeft);
        job.thread?.terminate();
        job.settle({ kind: 'failed' });
      }
      for (const job of waiting.splice(0)) {
        job.settle({ kind: 'failed' });
      }
      started = 0;
    },
  };
}
