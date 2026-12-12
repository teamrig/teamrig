import type { CallbackResult, PendingCallback } from '../core/loopback-callback.ts';
import type { SignInPorts } from '../core/sign-in.ts';
import type { OpenOutcome } from '../core/url-opener.ts';

/** A listen the fake took: where, for which state, how long. */
export interface FakeListen {
  readonly port: number;
  readonly state: string;
  readonly waitMs: number | undefined;
}

/**
 * The sign-in ports on no machine: the lock records each name and runs the task at once with the fake's own signal,
 * which a spec aborts to play the holder's deadline; the listener answers each listen with the next scripted result
 * (default a timeout); the opener records each URL and answers as set (default opened).
 */
export class FakeSignIn implements SignInPorts {
  readonly held: string[] = [];
  readonly listens: FakeListen[] = [];
  readonly opened: string[] = [];
  readonly deadline = new AbortController();
  private readonly results: CallbackResult[] = [];
  private openOutcome: OpenOutcome = { kind: 'opened' };

  /** The listener's next results, in order. */
  answers(...results: CallbackResult[]): this {
    this.results.push(...results);
    return this;
  }

  /** What every open answers from now on. */
  opens(outcome: OpenOutcome): this {
    this.openOutcome = outcome;
    return this;
  }

  readonly lock = {
    hold: async <T>(name: string, task: (signal: AbortSignal) => Promise<T>): Promise<T> => {
      this.held.push(name);
      return task(this.deadline.signal);
    },
  };

  readonly listen = {
    listen: async (port: number, state: string, waitMs?: number): Promise<PendingCallback> => {
      this.listens.push({ port, state, waitMs });
      const result = this.results.shift() ?? { kind: 'timeout' };
      return { port, result: Promise.resolve(result), close: async () => undefined };
    },
  };

  readonly open = {
    open: async (url: string): Promise<OpenOutcome> => {
      this.opened.push(url);
      return this.openOutcome;
    },
  };
}
