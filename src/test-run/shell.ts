import { spawn } from 'node:child_process';
import { ENDING_SIGNALS, type SignalSource } from '../core/ending-signals.ts';
import type { Env } from '../core/home.ts';
import { errorCode } from '../core/guards.ts';
import { endOf, type ShellEnd } from '../core/shell-end.ts';
import { nodeTreeKill, type HeldProcess, type TreeKill } from '../delivery/tree-kill.ts';
import { posixQuote } from '../open/quote.ts';
import { silenceHostCpu, watchSilence, type SilenceHostCpu } from './silence.ts';

/** How a `teamrig test` run ended: as a shell command does, or stopped with every process it started after printing nothing for `silentMs` (#1532). */
export type TestEnd = ShellEnd | { readonly kind: 'idle'; readonly silentMs: number };

export interface ShellRequest {
  /** One command line, read by the platform's shell: `sh` on POSIX, `cmd.exe` on Windows, or `shell` when given. */
  readonly command: string;
  readonly cwd: string;
  readonly env: Env;
  /** Called with each piece of output as it arrives, stdout and stderr together, so a run that never ends still leaves what it printed (#719). */
  readonly onOutput?: (chunk: string) => void;
  readonly shell?: string | undefined;
  /** Past this long with no output the command is stopped with every process it started; 0 or none never stops it. */
  readonly idleMs?: number;
  /**
   * The start of an output line that starts the `idleMs` limit: until the command prints a line opening with it (after
   * a log line's time stamp, if any), its silence is not timed. The host queue's line for the step starting, so a queued
   * run's wait for its turn is never taken for a hang; none times it from the start.
   */
  readonly idleFrom?: string;
}

export interface ShellResult {
  readonly end: TestEnd;
  /** What it printed on stdout and stderr together, in the order it arrived. */
  readonly output: string;
  /**
   * True when the command ended but a process it started still held its output open past the grace, so the run
   * stopped reading: an orphaned grandchild, such as a test runner a time-boxed script left behind (#719).
   */
  readonly heldOpen?: true;
}

/** Runs a shell command line to its end, with no stdin, and keeps everything it printed. */
export interface ShellRunner {
  run(request: ShellRequest): Promise<ShellResult>;
}

/** How long the run still reads output after the command itself ended, before it takes the pipe as held by an orphan. */
export const HELD_OUTPUT_GRACE_MS = 2_000;

/**
 * How long a POSIX group that got SIGTERM may take to end before it gets SIGKILL: enough for a `teamrig queue` in it to
 * end its step, which runs in a group of its own that the group's signals never reach.
 */
export const TERM_GRACE_MS = 5_000;
/** How often the grace looks whether the group is gone. */
const TERM_POLL_MS = 50;

/** Characters a POSIX shell reads as plain text; a word with any other is single-quoted. */
const POSIX_PLAIN = /^[\w@%+=:,./-]+$/;
/** Characters `cmd.exe` reads as syntax or a word break; a word with any of them is double-quoted. */
const CMD_SPECIAL = /[\s"&|<>^%!()]/;

/**
 * The command line for the words after `--`. One word is the line itself, so `"npm run build && npm test"`
 * runs as written. Several are joined, each quoted where the shell would read it, so a glob reaches the
 * program as typed and the shell never expands it.
 */
export function commandLine(words: readonly string[], platform: NodeJS.Platform): string {
  const [only] = words;
  if (words.length === 1 && only !== undefined) {
    return only;
  }
  return words.map((word) => (platform === 'win32' ? cmdWord(word) : posixWord(word))).join(' ');
}

/** A line break, where cmd.exe ends the line it runs. */
const LINE_BREAK = /[\r\n]/;

/** The chain operators a POSIX shell and cmd.exe both read, which `commandLine` quotes when it is a word of its own. */
const CHAIN_OPERATORS: readonly string[] = ['&&', '||', ';'];

/**
 * Why the platform's shell would not run these words as given, or undefined when it would. A blank command runs
 * nothing and exits 0 in every shell. Of several words, one that is only `&&`, `||` or `;` was meant as a chain, but
 * `commandLine` quotes it and the first program gets it as an argument, often after a long wait for the host lock
 * (#661): one word, the whole chain, runs as a shell line. cmd.exe ends its `/c` line at the first line break, and no
 * quoting keeps one, so on Windows only what comes before the break runs: a `bash -c` script that starts with one runs
 * nothing, exit 0. A POSIX shell keeps a quoted line break.
 */
export function unrunnableReason(words: readonly string[], platform: NodeJS.Platform): string | undefined {
  if (words.every((word) => word.trim() === '')) {
    return 'the command after -- is empty, and a shell runs an empty command as nothing, exit 0';
  }
  const operator = words.length > 1 ? words.find((word) => CHAIN_OPERATORS.includes(word)) : undefined;
  if (operator !== undefined) {
    return (
      `the word "${operator}" of the command is a shell operator, and of several words each is passed to the first program as is, ` +
      `so it would get "${operator}" as an argument; pass the whole chain as one quoted word: -- "${words.join(' ')}"`
    );
  }
  if (platform === 'win32' && words.some((word) => LINE_BREAK.test(word))) {
    return (
      'a word of the command holds a line break, and cmd.exe, which runs the command on Windows, stops reading at it: ' +
      'only what comes before it would run. Put a multi-line script in a file and run the file, or keep each word on one line'
    );
  }
  return undefined;
}

/** One word for a POSIX shell: as it is when the shell reads it as plain text, else single-quoted. */
export function posixWord(word: string): string {
  return POSIX_PLAIN.test(word) ? word : posixQuote(word);
}

function cmdWord(word: string): string {
  return word !== '' && !CMD_SPECIAL.test(word) ? word : `"${word.replaceAll('"', '\\"')}"`;
}

/** What the real shell runs with; each part defaults to the real one, and tests swap in fakes. */
export interface NodeShellOptions {
  /** How long after the command exits a process it started may hold its output open before the run stops reading (#719). */
  readonly graceMs?: number;
  /** How long after SIGTERM a POSIX group gets SIGKILL; default `TERM_GRACE_MS`. */
  readonly termGraceMs?: number;
  readonly platform?: NodeJS.Platform;
  readonly kill?: TreeKill;
  readonly cpu?: SilenceHostCpu;
  readonly signals?: SignalSource;
  /** How a POSIX group is signalled; default `nodeGroupSignal`. */
  readonly groupSignal?: GroupSignal;
}

/** Sends the process group led by `pid` a signal (0 only looks), throwing as `process.kill` does when it cannot. */
export type GroupSignal = (pid: number, signal: NodeJS.Signals | 0) => void;

/** The real group signal: `process.kill` with the group's negative id. */
export const nodeGroupSignal: GroupSignal = (pid, signal) => {
  process.kill(-pid, signal);
};

/** A POSIX kill that sends the held process's group SIGTERM, and `kill`s it only when it is still there `graceMs` later. */
export function termFirst(kill: TreeKill, graceMs: number, send: GroupSignal = nodeGroupSignal): TreeKill {
  return async (held, startedMs) => {
    if (!signalGroup(send, held, 'SIGTERM')) {
      return;
    }
    const until = Date.now() + graceMs;
    while (Date.now() < until) {
      await new Promise((done) => setTimeout(done, TERM_POLL_MS));
      if (!signalGroup(send, held, 0)) {
        return;
      }
    }
    await kill(held, startedMs);
  };
}

/** Sends the held process's group `signal` (0 only looks); whether the group is still there. */
function signalGroup(send: GroupSignal, held: HeldProcess, signal: NodeJS.Signals | 0): boolean {
  if (held.pid === undefined) {
    return false;
  }
  try {
    send(held.pid, signal);
    return true;
  } catch (error) {
    // EPERM: a process of the group may not be signalled (macOS says so of one that ended and is not reaped yet).
    return errorCode(error) === 'EPERM';
  }
}

/**
 * The real shell: Node's `spawn` with `shell: true`, stdin closed, stdout and stderr read as they come. A command that
 * prints nothing for its `idleMs` is killed with every process it started, a busy host stretching the limit as in the
 * coverage gate. On POSIX it runs as its own process group so that kill ends the whole tree; a group the terminal no
 * longer signals is ended here when this process gets SIGINT, SIGTERM or SIGHUP (Ctrl-C, a kill, its terminal
 * closing). The group gets SIGTERM first and SIGKILL after a grace (`TERM_GRACE_MS`), so a `teamrig queue` in it ends
 * its step's tree too, which runs in a group of its own. A SIGKILL to this process cannot be caught: it leaves the
 * group running with no watch to stop it, as it leaves a queue step's.
 * When the command exits while a process it started still holds a pipe, it stops reading `graceMs` later and ends
 * with the command's own end, `heldOpen` set (#719).
 */
export function nodeShellRunner(options: NodeShellOptions = {}): ShellRunner {
  const platform = options.platform ?? process.platform;
  const graceMs = options.graceMs ?? HELD_OUTPUT_GRACE_MS;
  const treeKill = options.kill ?? nodeTreeKill(platform);
  const runKill = platform === 'win32' ? treeKill : termFirst(treeKill, options.termGraceMs ?? TERM_GRACE_MS, options.groupSignal);
  const cpu = options.cpu ?? silenceHostCpu();
  const signals = options.signals ?? process;
  const grouped = platform !== 'win32';
  return {
    run: async (request) => {
      // Taken before the spawn, so it is at or before the command's start, as the tree kill needs.
      const startedMs = Date.now();
      const kill = (held: HeldProcess): Promise<void> => runKill(held, startedMs);
      const child = spawn(request.command, {
        shell: request.shell ?? true,
        cwd: request.cwd,
        env: { ...request.env },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: grouped,
      });
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      const chunks: string[] = [];
      const keep = (chunk: string): void => {
        chunks.push(chunk);
        request.onOutput?.(chunk);
      };
      const ended = (): void => {
        void kill(child);
      };
      if (grouped) {
        for (const signal of ENDING_SIGNALS) {
          signals.once(signal, ended);
        }
      }
      // Destroying both pipes lets the child's `close` fire with the command's own end, which ends the watch.
      let heldOpen = false;
      let grace: NodeJS.Timeout | undefined;
      child.once('exit', () => {
        grace = setTimeout(() => {
          heldOpen = true;
          child.stdout.destroy();
          child.stderr.destroy();
        }, graceMs);
      });
      try {
        const { idleFrom } = request;
        const started = idleFrom === undefined ? undefined : (): boolean => hasLineStarting(chunks.join(''), idleFrom);
        const end = await watchSilence(child, request.idleMs ?? 0, kill, (_stream, chunk) => keep(String(chunk)), cpu, started);
        const result: ShellResult = { end: end.kind === 'idle' ? end : endOf(end.code, end.signal), output: chunks.join('') };
        return heldOpen ? { ...result, heldOpen: true } : result;
      } finally {
        clearTimeout(grace);
        if (grouped) {
          for (const signal of ENDING_SIGNALS) {
            signals.off(signal, ended);
          }
        }
      }
    },
  };
}

/** A log line's leading time stamp, `2030-01-08 10:00:02 UTC ` as the host queue prints it, or `10:00:02 UTC `. */
const LINE_STAMP = /^(?:\d{4}-\d{2}-\d{2} )?\d{2}:\d{2}:\d{2} \S+ /;

/** Whether one of `output`'s lines opens with `start`, past a leading time stamp. */
export function hasLineStarting(output: string, start: string): boolean {
  return output.split(/\r?\n/).some((line) => line.replace(LINE_STAMP, '').startsWith(start));
}
