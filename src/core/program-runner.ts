import { spawn } from 'node:child_process';
import type { Env } from './home.ts';
import { endOf, type ShellEnd } from './shell-end.ts';

/**
 * One run of a command-line tool: the program and its arguments, passed as a list and never read by a shell, and the
 * environment it runs in when the caller sets one (a connector hands its tool a key there); else this process's own.
 * The folder it runs in is likewise the one the caller sets, else this process's.
 */
export interface ProgramRequest {
  readonly program: string;
  readonly args: readonly string[];
  readonly env?: Env;
  /** The working folder it starts in, an absolute path. */
  readonly cwd?: string;
  /** Text written to the program's standard input, which is then closed; without it the program gets no stdin. */
  readonly input?: string;
  /** `latin1` gives stdout one character for each byte, for an answer that need not be UTF-8; else it is read as UTF-8. */
  readonly stdoutAs?: 'latin1';
}

export interface ProgramResult {
  readonly end: ShellEnd;
  readonly stdout: string;
  readonly stderr: string;
  /** The time limit ended the run, so what it printed may not be all of it, whatever its end says. */
  readonly cut?: true;
}

/** Runs a program to its end, with the request's input as its stdin or none. It rejects when the program cannot start, such as when it is not installed. */
export type ProgramRunner = (request: ProgramRequest) => Promise<ProgramResult>;

/**
 * The environment and folder a run takes when its request sets none: the run's own (`NodeProcessContext` in
 * src/cli/node-main.ts), which a resident teamrig answering a session's hook gets from that session's request and not
 * from its own process. Unset, the program takes this process's.
 */
export interface ProgramDefaults {
  readonly env?: Env;
  readonly cwd?: string;
  /** Called with the pid of each program as soon as it started, such as to set its priority; not for one that could not start. */
  readonly started?: (pid: number) => void;
}

/** A run stopped for printing more than its cap; nothing it printed is used. */
export class ProgramOutputCapError extends Error {
  override readonly name = 'ProgramOutputCapError';

  constructor(program: string, maxBytes: number) {
    super(`${program} printed more than ${maxBytes} bytes, so teamrig stopped it and used none of it`);
  }
}

/**
 * The real runner: `spawn` with no shell, stdin holding only the request's input, else closed at once, and the
 * caller's time limit. With `maxBytes`, a run that prints more than that, stdout and stderr together, is stopped and
 * rejects with ProgramOutputCapError: the cap of a tool whose output holds text people post, so no run's memory grows
 * without bound. Without it nothing is capped.
 *
 * The time limit bounds the whole run, not only the program: one that exits but leaves a child holding its stdout or
 * stderr open (a helper or a compiler it started) would keep `close` from coming until that child ends, so at the
 * limit the runner stops the program if it still runs and stops reading its pipes, and the run ends with what came,
 * marked as cut.
 */
export function nodeProgramRunner(timeoutMs: number, maxBytes: number = Number.POSITIVE_INFINITY, defaults: ProgramDefaults = {}): ProgramRunner {
  return (request) =>
    new Promise((resolve, reject) => {
      const runEnv = request.env ?? defaults.env;
      const runCwd = request.cwd ?? defaults.cwd;
      const env = runEnv === undefined ? {} : { env: runEnv };
      const cwd = runCwd === undefined ? {} : { cwd: runCwd };
      const child = spawn(request.program, [...request.args], { ...env, ...cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      if (child.pid !== undefined) {
        defaults.started?.(child.pid);
      }
      let cut = false;
      const limit = setTimeout(() => {
        cut = true;
        child.kill();
        child.stdout.destroy();
        child.stderr.destroy();
      }, timeoutMs);
      // Cleared on a failed start too, so its timer never holds the process open (Node 22 keeps spawn's own).
      child.once('error', () => clearTimeout(limit));
      child.once('close', () => clearTimeout(limit));
      // A program may end without reading its input; the broken pipe that leaves is its end's business, not a crash.
      child.stdin.on('error', () => undefined);
      // Closed at once without input: the program reads end of file, as from a closed stdin.
      child.stdin.end(request.input ?? '');
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let printed = 0;
      let over = false;
      const keep =
        (into: Buffer[]) =>
        (chunk: Buffer): void => {
          if (over) {
            return;
          }
          printed += chunk.length;
          if (printed > maxBytes) {
            over = true;
            stdout.length = 0;
            stderr.length = 0;
            child.kill();
            return;
          }
          into.push(chunk);
        };
      child.stdout.on('data', keep(stdout));
      child.stderr.on('data', keep(stderr));
      child.once('error', reject);
      child.once('close', (code, signal) => {
        if (over) {
          reject(new ProgramOutputCapError(request.program, maxBytes));
          return;
        }
        // Joined before decoding, so a character split across two chunks reads whole.
        resolve({ end: endOf(code, signal), stdout: Buffer.concat(stdout).toString(request.stdoutAs ?? 'utf8'), stderr: Buffer.concat(stderr).toString('utf8'), ...(cut ? { cut } : {}) });
      });
    });
}
