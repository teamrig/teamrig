import { join } from 'node:path';
import { LockBusyError, type LockTimings, type Mutex } from './lock.ts';

/**
 * A sign-in lock's timings: a holder older than two minutes is stale, a second run waits up to 30 s. The holder's
 * own deadline ({@link SIGN_IN_HOLD_MS}) sits well under the stale age, so a live holder is never taken over.
 */
export const SIGN_IN_LOCK_TIMINGS: LockTimings = { ttlMs: 120_000, waitMs: 30_000, pollMs: 250 };

/** How long a holder may work under the lock before its signal aborts: half the stale age. */
export const SIGN_IN_HOLD_MS = 60_000;

/** A lock name: lowercase words of letters and digits joined by single hyphens, at most 80 characters. */
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const NAME_MAX = 80;

/** Whether `name` may name a sign-in lock, so it can become part of a path. */
export function isSignInLockName(name: string): boolean {
  return name.length <= NAME_MAX && NAME.test(name);
}

/** Another run holds the sign-in lock `name` past the wait. */
export class SignInBusyError extends Error {
  readonly lockName: string;

  constructor(lockName: string) {
    super(`another run is signing in (${lockName}); sign in again once it ends`);
    this.name = 'SignInBusyError';
    this.lockName = lockName;
  }
}

/** Runs a sign-in step alone across processes: one run at a time per name, such as one per connector and site. */
export interface SignInLock {
  /**
   * Runs `task` while holding the lock `name`; its signal aborts after {@link SIGN_IN_HOLD_MS}, and the task must
   * write nothing once it has. Throws SignInBusyError when another run holds the lock past the wait, and a plain
   * Error for a name {@link isSignInLockName} refuses, before any path is made of it.
   */
  hold<T>(name: string, task: (signal: AbortSignal) => Promise<T>): Promise<T>;
}

export interface SignInLockDeps {
  /** The folder the lock files live in: the kit's `locks` folder. */
  readonly folder: string;
  /** The cross-process lock at a path (src/core/lock.ts FileLock in a run). */
  mutexAt(path: string, timings: LockTimings): Mutex;
  /** Runs `work` with a signal that aborts after `ms`, its timer cleared once `work` ends. */
  withDeadline<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T>;
}

/** The sign-in lock over `deps`: the file `<folder>/<name>.lock`, holding no secret, only the holder's pid and time. */
export function signInLockOf(deps: SignInLockDeps): SignInLock {
  return {
    hold: async <T>(name: string, task: (signal: AbortSignal) => Promise<T>): Promise<T> => {
      if (!isSignInLockName(name)) {
        throw new Error(`"${name}" is not a sign-in lock name: lowercase letters and digits in hyphen-joined words, at most ${NAME_MAX} characters`);
      }
      const mutex = deps.mutexAt(join(deps.folder, `${name}.lock`), SIGN_IN_LOCK_TIMINGS);
      let taken = false;
      try {
        return await mutex.run(() => {
          taken = true;
          return deps.withDeadline(SIGN_IN_HOLD_MS, task);
        });
      } catch (error) {
        // Only the wait for this lock is busy here: a busy lock the task itself met is its own error.
        if (!taken && error instanceof LockBusyError) {
          throw new SignInBusyError(name);
        }
        throw error;
      }
    },
  };
}

/**
 * Runs `work` with a signal that aborts after `ms`. Its timer holds the process open, unlike `AbortSignal.timeout`'s,
 * so the deadline fires even while nothing else is pending, and it is cleared once `work` ends.
 */
export async function withTimerDeadline<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`the sign-in step ran past ${ms / 1000} s`)), ms);
  try {
    return await work(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}
