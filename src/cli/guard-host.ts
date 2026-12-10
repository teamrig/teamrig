import type { GuardHost } from './guard-runner.ts';

/** The parts of Node.js's `process` the guard entry's host reaches. */
export interface GuardProcess {
  on(event: 'uncaughtException' | 'unhandledRejection', listener: (cause: unknown) => void): unknown;
  exit(code: number): unknown;
  exitCode: number | string | null | undefined;
  readonly stdin: NodeJS.ReadableStream;
}

/** What the guard entry's host is built from: Node.js's process, timer, file write and stream reader as they are. */
export interface GuardHostDeps {
  readonly process: GuardProcess;
  readonly setTimeout: (fire: () => void, ms: number) => { unref(): unknown };
  readonly writeSync: (fd: number, text: string) => unknown;
  readonly text: (stream: NodeJS.ReadableStream) => Promise<string>;
}

/**
 * The host the guard entry runs its guard on (T1818), built here and not in the entry so its specs run in-process: the
 * entry's own specs run it as a child, where a host too loaded to answer in time ends the run at the limit before the
 * answer's writes, and those writes went uncounted by the coverage gate (T6851). Writes are synchronous: the runner may
 * end the process right after one.
 */
export function nodeGuardHost(deps: GuardHostDeps): GuardHost {
  const { process } = deps;
  return {
    onFatal: (listener) => {
      process.on('uncaughtException', listener);
      process.on('unhandledRejection', listener);
    },
    startLimit: (ms, fire) => {
      const timer = deps.setTimeout(fire, ms);
      return { release: () => timer.unref() };
    },
    write: (text) => deps.writeSync(1, text),
    writeError: (text) => deps.writeSync(2, text),
    exit: (code) => process.exit(code),
    setExitCode: (code) => {
      process.exitCode = code;
    },
    readStdin: () => deps.text(process.stdin),
  };
}
