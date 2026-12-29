import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute } from 'node:path';
import { KIT_MODE_ENV, ProgramOutputCapError, type Env, type ProgramRequest, type ProgramRunner, type ProgramResult } from '../../../plugin-api/index.ts';
import type { Transport, TransportAnswer } from './client.ts';
import { ANSWER_CAP_BYTES, failed, quoted, unanswered } from './wire.ts';

/**
 * The terminal program the owner pinned (docs/design/public-interface.md, Terminals as a protocol): its absolute path,
 * the sha256 of the bytes teamrig may run, and the arguments it runs with.
 */
export interface ProgramPin {
  readonly path: string;
  readonly sha256: string;
  readonly args: readonly string[];
}

/** What a pinned run uses of the system; the composition wires the real ones, a spec its fakes. */
export interface PinnedRunPorts {
  /** The file's bytes, or undefined when it is not there. */
  readonly read: (path: string) => Promise<Uint8Array | undefined>;
  /**
   * Puts `bytes`, whose sha256 is `sha256`, in a folder only this user can open, as a file named `name` only this
   * user can run, and gives the copy's path. A copy already holding the same bytes may be given again.
   */
  readonly stage: (bytes: Uint8Array, sha256: string, name: string) => Promise<string>;
  /** Runs with no shell; the composition sets it to `PROTOCOL_TIME_LIMIT_MS` and `PROTOCOL_OUTPUT_CAP_BYTES`. */
  readonly run: ProgramRunner;
  /** This process's environment; only the names in `SHORT_ENV_NAMES` pass to the program. */
  readonly env: Env;
}

/** How long one request may take: a terminal opens or lists in well under a second, so ten is a hung program. */
export const PROTOCOL_TIME_LIMIT_MS = 10_000;

/** The most a run may print, stdout and stderr together: an answer's cap and room for a page of its own errors. */
export const PROTOCOL_OUTPUT_CAP_BYTES = ANSWER_CAP_BYTES + 64 * 1024;

/**
 * The environment a terminal program gets: where programs and temporary files are, the home folder and the language.
 * No other name passes, so no teamrig credential (the GitHub key, a connector's token) ever reaches it.
 */
export const SHORT_ENV_NAMES: readonly string[] = ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LANG'];

const SHA256 = /^[0-9a-f]{64}$/;

export function isSha256(text: string): boolean {
  return SHA256.test(text);
}

export function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Why a pin cannot run at all, or undefined: a path a shell or the working folder would resolve, or no sha256. */
export function pinProblem(pin: ProgramPin): string | undefined {
  if (!isAbsolute(pin.path)) {
    return `the terminal program's pinned path ${quoted(pin.path)} is not an absolute path`;
  }
  return isSha256(pin.sha256) ? undefined : `the terminal program's pin holds no sha256 (64 lowercase hex characters)`;
}

/**
 * The names of `env` that `SHORT_ENV_NAMES` lists, matched without case (Windows spells `Path` and `PATH` alike),
 * each under the spelling it had.
 */
export function shortEnv(env: Env): Env {
  const allowed = new Set(SHORT_ENV_NAMES.map((name) => name.toUpperCase()));
  return Object.fromEntries(Object.entries(env).filter(([name, value]) => value !== undefined && allowed.has(name.toUpperCase())));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function answerOf(label: string, result: ProgramResult, secret?: string): TransportAnswer {
  if (result.end.kind === 'signal') {
    return unanswered(`${label} was stopped by ${result.end.signal}, as when it outlives its time limit`);
  }
  if (result.end.code !== 0) {
    const [first = ''] = result.stderr.trim().split(/\r?\n/);
    return unanswered(`${label} exited with code ${result.end.code}${first === '' ? '' : `: ${quoted(first, secret)}`}`);
  }
  return { kind: 'answered', output: result.stdout };
}

/** How a pinned run starts beyond its pin. */
export interface PinnedRunOptions {
  /**
   * Starts the program with `KIT_MODE_ENV` set to this name, so it serves the kit's requests over the fake terminal
   * of that name: only the conformance kit's run sets it, never a run that opens or wakes a real pane.
   */
  readonly kitWorld?: string;
}

/** Whether a run's rejection is of the stop of a program that had started, which Node reports as it does a failed start. */
function isFailedStop(error: unknown): boolean {
  return error instanceof Error && 'syscall' in error && error.syscall === 'kill';
}

/**
 * Runs a checked program once and reads how it ended; `label` names it in a failure. `failed` only when the program
 * never started, so it cannot have done what the request asks. What it quotes is without `secret`, the wake token the
 * request holds. Never a throw.
 */
export async function runPinned(label: string, run: ProgramRunner, request: ProgramRequest, secret?: string): Promise<TransportAnswer> {
  try {
    return answerOf(label, await run(request), secret);
  } catch (error) {
    if (error instanceof ProgramOutputCapError) {
      return unanswered(`${label} printed more than ${PROTOCOL_OUTPUT_CAP_BYTES} bytes, so teamrig stopped it and used none of it`);
    }
    if (isFailedStop(error)) {
      return unanswered(`${label} could not be stopped: ${quoted(messageOf(error), secret)}`);
    }
    return failed(`${label} would not start: ${quoted(messageOf(error), secret)}`);
  }
}

/**
 * The transport to a pinned terminal program, run once per request line. Each run reads the program's file, checks
 * its sha256 against the pin, and runs a private copy of exactly those bytes, so the file cannot change between the
 * check and the start; a file that no longer matches is never run. The program gets its pinned arguments, the request
 * line on stdin, the copy's folder as its working folder, so on Windows no DLL is looked for in the folder teamrig was
 * started in, and the short environment, plus `KIT_MODE_ENV` in kit mode. Every failure is an answer, never a throw.
 */
export function pinnedTransport(pin: ProgramPin, ports: PinnedRunPorts, options: PinnedRunOptions = {}): Transport {
  const problem = pinProblem(pin);
  const env = options.kitWorld === undefined ? shortEnv(ports.env) : { ...shortEnv(ports.env), [KIT_MODE_ENV]: options.kitWorld };
  return async (line, secret) => {
    if (problem !== undefined) {
      return failed(problem);
    }
    let program: string;
    try {
      const bytes = await ports.read(pin.path);
      if (bytes === undefined) {
        return failed(`the terminal program ${pin.path} is not there`);
      }
      const sha256 = sha256Of(bytes);
      if (sha256 !== pin.sha256) {
        return failed(`the terminal program ${pin.path} no longer matches its pin (its sha256 is now ${sha256}), so teamrig does not run it until the owner pins it again`);
      }
      program = await ports.stage(bytes, sha256, basename(pin.path));
    } catch (error) {
      return failed(`teamrig could not read or copy the terminal program ${pin.path}: ${quoted(messageOf(error))}`);
    }
    return runPinned(`the terminal program ${pin.path}`, ports.run, { program, args: pin.args, env, cwd: dirname(program), input: line }, secret);
  };
}
