import { writeWhole, type WriteBytes } from '../kit/launcher.ts';
import type { nodeAskServe } from '../serve/hook-client-node.ts';
import type { GuardHost } from './guard-runner.ts';

/** The parts of Node.js's `process` the guard entry's host reaches. */
export interface GuardProcess {
  on(event: 'uncaughtException' | 'unhandledRejection', listener: (cause: unknown) => void): unknown;
  exit(code: number): unknown;
  exitCode: number | string | null | undefined;
  readonly stdin: NodeJS.ReadableStream;
  readonly env: NodeJS.ProcessEnv;
  cwd(): string;
  readonly pid: number;
  readonly ppid: number;
}

/** The service's hook client, loaded only when a guard asks it (hook-client-node.ts). */
export interface GuardHookClient {
  readonly nodeAskServe: typeof nodeAskServe;
}

/** What the guard entry's host is built from: Node.js's process, timer, clock, file write and stream reader as they are. */
export interface GuardHostDeps {
  readonly process: GuardProcess;
  readonly setTimeout: (fire: () => void, ms: number) => { unref(): unknown };
  /** Node.js's `performance`: a clock that never goes back, so a clock change moves no limit. */
  readonly clock: { now(): number };
  readonly writeSync: WriteBytes;
  readonly text: (stream: NodeJS.ReadableStream) => Promise<string>;
  readonly homedir: () => string;
  /** The kit launcher's block replies for the shipped hosts, so the guard and the launcher answer a host alike. */
  readonly blockReply: GuardHost['blockReply'];
  /**
   * Loads the hook client when the guard runs (T7567): a dynamic import, so a client module that cannot load fails
   * only the ask, which the runner then runs in-process, and never the entry's start.
   */
  readonly loadClient: () => Promise<GuardHookClient>;
}

/**
 * The host the guard entry runs its guard on (T1818), built here and not in the entry so its specs run in-process: the
 * entry's own specs run it as a child, where a host too loaded to answer in time ends the run at the limit before the
 * answer's writes, and those writes went uncounted by the coverage gate (T6851). Writes are synchronous: the runner may
 * end the process right after one. Once any of an answer is out, a block is exit 2 alone: a reply after it would leave
 * two texts, which a host does not read as one answer.
 */
export function nodeGuardHost(deps: GuardHostDeps): GuardHost {
  const own = deps.process;
  let answered = false;
  const writeAnswer: WriteBytes = (fd, bytes, offset) => {
    const written = deps.writeSync(fd, bytes, offset);
    answered ||= written > 0;
    return written;
  };
  return {
    onFatal: (listener) => {
      own.on('uncaughtException', listener);
      own.on('unhandledRejection', listener);
    },
    startLimit: (ms, fire) => {
      const timer = deps.setTimeout(fire, ms);
      return { release: () => timer.unref() };
    },
    now: () => deps.clock.now(),
    write: (text) => writeWhole(writeAnswer, 1, text),
    writeError: (text) => writeWhole(deps.writeSync, 2, text),
    blockReply: (argv, event, reason) => (answered ? undefined : deps.blockReply(argv, event, reason)),
    exit: (code) => own.exit(code),
    setExitCode: (code) => {
      own.exitCode = code;
    },
    readStdin: () => deps.text(own.stdin),
    askServe: async (argv, stdin) => {
      const client = await deps.loadClient();
      return client.nodeAskServe(argv, stdin, { env: own.env, cwd: own.cwd(), callerPid: own.pid, parentPid: own.ppid, userHome: deps.homedir() });
    },
  };
}
