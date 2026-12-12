import { join } from 'node:path';
import type { CallbackListener } from '../core/loopback-callback.ts';
import type { SignInPorts } from '../core/sign-in.ts';
import { signInLockOf, withTimerDeadline } from '../core/sign-in-lock.ts';
import { urlOpenerOf, type UrlOpenerDeps } from '../core/url-opener.ts';
import { fileLockOf, type FileLockRuntime } from './file-locks.ts';

/** What a run's browser sign-in is built from. */
export interface SignInMachine {
  /** The kit home: each sign-in lock is a file in its `locks` folder. */
  readonly kitHome: string;
  /** The parts the cross-process lock under each sign-in lock runs on. */
  readonly lock: FileLockRuntime;
  readonly listen: CallbackListener;
  /** The system's URL opener's platform, environment, probe and runner (a runner capped in time and output). */
  readonly opener: UrlOpenerDeps;
}

/**
 * The machine side of a browser sign-in: a file lock per name in the kit's `locks` folder, taken over once its holder
 * is gone, its holder's work under a deadline; the loopback listener; the system's own URL opener, started with no shell.
 */
export function signInPortsOf(machine: SignInMachine): SignInPorts {
  return {
    lock: signInLockOf({
      folder: join(machine.kitHome, 'locks'),
      mutexAt: (path, timings) => fileLockOf(machine.lock, path, timings),
      withDeadline: withTimerDeadline,
    }),
    listen: machine.listen,
    open: urlOpenerOf(machine.opener),
  };
}
