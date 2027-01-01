import { spawn } from 'node:child_process';
import { basename } from 'node:path';
import { errorCode, errorMessage, isNonNegativeInteger, isRecord, stringField, type JsonRecord } from '../core/guards.ts';
import type { Env } from '../core/home.ts';
import { parseObject } from '../core/jsonl.ts';
import { UTF8_OUTPUT } from '../core/powershell.ts';
import { psTimeMs } from '../delivery/memory.ts';
import { sweepTree, windowsSweepHost, type SweepHost } from '../delivery/tree-kill.ts';
import { nodeProgramRunner, type ProgramResult, type ProgramRunner } from '../core/program-runner.ts';
import { exitText, outcomeOfError } from './processes.ts';

/** One running process as the system describes it. */
export interface ProcessInfo {
  readonly pid: number;
  /** The process that started it; that one may have ended since. */
  readonly parentPid: number;
  /** Its program's file name, such as `claude.exe` or `node`. */
  readonly name: string;
  /** Its whole command line; empty when the system does not show it (a process of another user). */
  readonly commandLine: string;
}

export type EndOutcome = { readonly kind: 'ended' } | { readonly kind: 'gone' } | { readonly kind: 'failed'; readonly error: string };

/** A program run with `input` on its stdin; its output is dropped. */
export interface FeedRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  /** Its whole environment: it inherits nothing else from teamrig's own. */
  readonly env: Env;
  readonly input: string;
}

export type FeedOutcome = { readonly kind: 'done' } | { readonly kind: 'missing' } | { readonly kind: 'failed'; readonly error: string };

/** How a process is ended: `ask` lets it shut down, `force` does not. */
export type EndHow = 'ask' | 'force';

/**
 * The processes around a running Claude Code session, for the automatic restart (`refresh.autoRestart`):
 * the hook's parent (the session's Claude Code), whether a process still runs and what it is, ending it,
 * and running the program that stands in for the SessionEnd hooks such an end skips.
 */
export interface SessionProcesses {
  /** The process that started this one: for a hook, the session's Claude Code. */
  readonly parentPid: number;
  alive(pid: number): boolean;
  /** What runs as `pid`; undefined when nothing does, or the system would not tell. */
  describe(pid: number): Promise<ProcessInfo | undefined>;
  /**
   * The running processes `pid` started, such as the shells a Claude Code runs commands in; undefined when the
   * system would not tell. A process keeps its starter's id after the starter ends, so where ids are reused a
   * process an earlier holder of `pid` started is listed too.
   */
  children(pid: number): Promise<readonly ProcessInfo[] | undefined>;
  /**
   * `pid` first, then the process that started it, and so on to the oldest that still runs, from one listing of
   * every process; undefined when the system would not tell. Where ids are reused (Windows), a listed starter that
   * started after the process it would have started is a later process with an ended starter's id, and the line
   * stops there. Where it would stop at a process an exec stub runs (a Git hook's shell under `env.exe`), it goes on
   * through that stub when exactly one is listed.
   */
  lineage(pid: number): Promise<readonly ProcessInfo[] | undefined>;
  /** `lineage`, or why the system would not tell, so a caller that logs the failure can say why (`LineageLookup`). */
  lineageLookup(pid: number): Promise<LineageLookup>;
  /**
   * Every running process from one listing, each with its start where the system says (Windows); undefined when the
   * system would not tell. An entry of an unreadable shape is left out.
   */
  list(): Promise<readonly ListedProcess[] | undefined>;
  /**
   * Ends `pid`. On Windows, where a console program cannot be asked to close, it and every process it started end
   * at once through the start-checked sweep (`sweepTree`): a process whose starter has ended is no longer in that
   * tree, a later process holding an ended starter's id is never taken for its child, and when the host's processes
   * cannot be listed nothing is ended (`failed`). Elsewhere `ask` sends SIGTERM and `force` SIGKILL, to `pid` alone.
   */
  end(pid: number, how: EndHow): Promise<EndOutcome>;
  /** Runs a program with `input` on stdin until it exits, for at most a time limit. */
  feed(request: FeedRequest): Promise<FeedOutcome>;
}

/**
 * A lineage, or why the listing failed: its program timed out, exited non-zero, gave output that cannot be read
 * (with stderr's first line) or could not start.
 */
export type LineageLookup = { readonly kind: 'listed'; readonly lineage: readonly ProcessInfo[] } | { readonly kind: 'failed'; readonly why: string };

/** Why a listing `program` ran gave nothing: Node ends a run at its time limit with SIGTERM, so that end reads as a timeout. */
export function listingFailureOf(program: string, result: ProgramResult, timeoutMs: number): string {
  if (result.end.kind === 'signal') {
    return result.end.signal === 'SIGTERM' ? `${program} timed out after ${timeoutMs} ms` : `${program} was ended by ${result.end.signal}`;
  }
  return `${program} ${exitText(result.end.code, result.stderr)}`;
}

/** Whether a process is a host's own program running a session, as a host's session launcher tells it (`isSessionProcess`). */
export type SessionProcessCheck = (process: ProcessInfo) => boolean;

/**
 * What a recorded pid runs now: `session` while it still runs a session's host program, `other` when nothing runs as it
 * or the system gave it another program since, and `unknown` when a process runs as it but the system would not
 * describe it (a lookup that failed or ran past its time limit, as on a host at full CPU). Each caller takes the side
 * of `unknown` that does no harm: a restore never reopens such a tab, nor ends its process (T3496).
 */
export type SessionRun = 'session' | 'other' | 'unknown';

/** What `pid` runs now (`SessionRun`), its host program told by `isSessionProcess`. */
export async function sessionRunOf(processes: Pick<SessionProcesses, 'alive' | 'describe'>, pid: number | undefined, isSessionProcess: SessionProcessCheck): Promise<SessionRun> {
  if (pid === undefined || !processes.alive(pid)) {
    return 'other';
  }
  const info = await processes.describe(pid);
  if (info === undefined) {
    // It was alive a moment ago: the lookup failed, or it ended in between; only a second look tells which.
    return processes.alive(pid) ? 'unknown' : 'other';
  }
  return isSessionProcess(info) ? 'session' : 'other';
}

/** How far up from a hook its session's host program may be: a hook run through a shell has the shell between. */
const SESSION_HOPS = 3;

/**
 * The session's host program that runs `pid`, which `isSessionProcess` tells: `pid` itself or one of its first
 * parents, from one listing of every process (each look starts a PowerShell on Windows, and a slow hook is killed at
 * its host's timeout); undefined when none is.
 */
export async function sessionProcessOf(processes: Pick<SessionProcesses, 'lineage'>, pid: number, isSessionProcess: SessionProcessCheck): Promise<number | undefined> {
  const lineage = await processes.lineage(pid);
  return lineage?.slice(0, SESSION_HOPS).find((process) => isSessionProcess(process))?.pid;
}

/** The session's host program above a hook, none when the listing holds none near, or why the listing failed (#706). */
export type SessionLookup = { readonly kind: 'found'; readonly pid: number } | { readonly kind: 'none' } | { readonly kind: 'failed'; readonly why: string };

/** `sessionProcessOf`, with why the lookup failed when it did, for a caller that logs the failure. */
export async function lookUpSessionProcess(processes: Pick<SessionProcesses, 'lineageLookup'>, pid: number, isSessionProcess: SessionProcessCheck): Promise<SessionLookup> {
  const looked = await processes.lineageLookup(pid);
  if (looked.kind === 'failed') {
    return looked;
  }
  const found = looked.lineage.slice(0, SESSION_HOPS).find((process) => isSessionProcess(process));
  return found === undefined ? { kind: 'none' } : { kind: 'found', pid: found.pid };
}

export interface SessionProcessesOptions {
  readonly platform?: NodeJS.Platform;
  readonly parentPid?: number;
  /** Runs `ps` and PowerShell. */
  readonly run?: ProgramRunner;
  /** Lists and ends the Windows processes a tree end sweeps. */
  readonly sweepHost?: SweepHost;
  /** `process.kill`: sends `signal`, or with 0 only checks that the process is there. */
  readonly signal?: (pid: number, signal: NodeJS.Signals | 0) => void;
  readonly feedTimeoutMs?: number;
}

/** PowerShell's start alone can take seconds on a busy machine. */
export const LOOKUP_TIMEOUT_MS = 20_000;
/** The stand-in for a SessionEnd hook gets as long as Claude Code gives its hooks by default. */
export const FEED_TIMEOUT_MS = 60_000;

/**
 * `ps`'s arguments for every process: its id, its starter's, its CPU time, its age and its command line, whole
 * (`-ww`): without it `ps` cuts each line to `$COLUMNS` even into a pipe, which a hook may inherit from its terminal.
 */
const POSIX_LISTING: readonly string[] = ['-A', '-ww', '-o', 'pid=', '-o', 'ppid=', '-o', 'time=', '-o', 'etime=', '-o', 'args='];

/** A real process id; anything else never reaches a command line. */
function isPid(pid: number): boolean {
  return Number.isSafeInteger(pid) && pid > 0;
}

/** Windows PowerShell's arguments for `script`, its output in UTF-8 so a command line's every character reaches the JSON intact. */
function windowsArgs(script: string): readonly string[] {
  return ['-NoProfile', '-NonInteractive', '-Command', UTF8_OUTPUT + script];
}

function windowsLookup(pid: number): readonly string[] {
  const script =
    `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; ` +
    'if ($p) { $p | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress }';
  return windowsArgs(script);
}

function windowsChildren(pid: number): readonly string[] {
  const script =
    `$c = @(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${pid}' | Select-Object ProcessId,ParentProcessId,Name,CommandLine); ` +
    'ConvertTo-Json -Compress -InputObject $c';
  return windowsArgs(script);
}

/** Every process, with when it started in milliseconds since 1970 (0 where Windows does not say, as for its own). */
function windowsListing(): readonly string[] {
  const started = "@{n='Started';e={if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }}}";
  // Kernel and user time come in 100 ns units: a tenth of a microsecond, so 10 000 make a millisecond.
  const cpu = "@{n='CpuMs';e={[long][math]::Floor(([double]$_.KernelModeTime + [double]$_.UserModeTime) / 10000)}}";
  const script = `$a = @(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,${started},${cpu}); ConvertTo-Json -Compress -InputObject $a`;
  return windowsArgs(script);
}

/** One process of a full listing, with when it started where the system says (Windows), to tell a starter from a later process with its id. */
export interface ListedProcess {
  readonly info: ProcessInfo;
  readonly startedMs?: number;
  /** The CPU time it has used since it started, kernel and user, in milliseconds; absent where the listing does not say. */
  readonly cpuMs?: number;
  /**
   * How long it has run, in milliseconds, where the listing gives no start (`ps`). It is cut to whole seconds, so a start
   * reckoned from it moves by up to one between two listings: never compare it as `startedMs` is compared.
   */
  readonly ageMs?: number;
}

/** One process of PowerShell's JSON; undefined for another shape. */
function processOfRecord(record: JsonRecord): ProcessInfo | undefined {
  const pid = record['ProcessId'];
  const parentPid = record['ParentProcessId'];
  const name = stringField(record, 'Name');
  const commandLine = record['CommandLine'];
  if (!isNonNegativeInteger(pid) || !isNonNegativeInteger(parentPid) || name === undefined || (commandLine !== null && typeof commandLine !== 'string')) {
    return undefined;
  }
  return { pid, parentPid, name, commandLine: commandLine ?? '' };
}

/** PowerShell's one-object JSON; undefined for no output or another shape. */
export function parseWindowsProcess(stdout: string): ProcessInfo | undefined {
  const record = parseObject(stdout.trim());
  return record === undefined ? undefined : processOfRecord(record);
}

/** PowerShell's JSON array of processes; undefined for any other output, or one entry of another shape. */
export function parseWindowsProcesses(stdout: string): readonly ProcessInfo[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) {
    return undefined;
  }
  const entries: readonly unknown[] = parsed;
  const found: ProcessInfo[] = [];
  for (const entry of entries) {
    const info = isRecord(entry) ? processOfRecord(entry) : undefined;
    if (info === undefined) {
      return undefined;
    }
    found.push(info);
  }
  return found;
}

/** The file name of a command line's program; a login shell's starts with a dash, as `-bash`. */
function programOf(commandLine: string): string {
  const [program = ''] = commandLine.trim().split(/\s+/);
  return basename(program);
}

/** `ps -o ppid= -o args=`'s line for `pid`; undefined for no line. */
export function parsePosixProcess(pid: number, stdout: string): ProcessInfo | undefined {
  const line = stdout.split(/\r?\n/).find((entry) => entry.trim() !== '');
  const match = line === undefined ? null : /^\s*(\d+)\s+(.*)$/.exec(line);
  if (match === null) {
    return undefined;
  }
  const [, parent = '', commandLine = ''] = match;
  return { pid, parentPid: Number(parent), name: programOf(commandLine), commandLine: commandLine.trim() };
}

/** Every process, from `ps -A -o pid= -o ppid= -o time= -o etime= -o args=`'s lines; a time it cannot read is left out, never guessed. */
export function parsePosixListing(stdout: string): readonly ListedProcess[] {
  return stdout.split(/\r?\n/).flatMap((line): readonly ListedProcess[] => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(line);
    if (match === null) {
      return [];
    }
    const [, pid = '', parent = '', time = '', etime = '', commandLine = ''] = match;
    const info: ProcessInfo = { pid: Number(pid), parentPid: Number(parent), name: programOf(commandLine), commandLine: commandLine.trim() };
    const cpuMs = psTimeMs(time);
    const ageMs = psTimeMs(etime);
    return [{ info, ...(cpuMs === undefined ? {} : { cpuMs }), ...(ageMs === undefined ? {} : { ageMs }) }];
  });
}

/** The processes `pid` started, from `ps -A -o pid= -o ppid= -o time= -o etime= -o args=`'s lines. */
export function parsePosixChildren(pid: number, stdout: string): readonly ProcessInfo[] {
  return parsePosixListing(stdout).flatMap(({ info }) => (info.parentPid === pid ? [info] : []));
}

/** PowerShell's JSON array of every process with its start; undefined for other output, and an entry of another shape is left out. */
export function parseWindowsListing(stdout: string): readonly ListedProcess[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) {
    return undefined;
  }
  const entries: readonly unknown[] = parsed;
  return entries.flatMap((entry) => {
    const info = isRecord(entry) ? processOfRecord(entry) : undefined;
    const started = isRecord(entry) ? entry['Started'] : undefined;
    if (info === undefined || !isNonNegativeInteger(started)) {
      return [];
    }
    // A CPU time of another shape (an older listing, or one Windows would not give) is left out, never guessed.
    const cpu = isRecord(entry) ? entry['CpuMs'] : undefined;
    return [isNonNegativeInteger(cpu) ? { info, startedMs: started, cpuMs: cpu } : { info, startedMs: started }];
  });
}

/**
 * How long before a shell its exec stub may have started: the measured gap from Git's `env.exe` to the hook shell it
 * runs was 33 ms (T764), so this is room for a busy host, still short of matching an unrelated older process.
 */
export const EXEC_STUB_MS = 5_000;

/**
 * `pid` and its starters, from a listing of every process: it stops at a starter that is not listed (it ended), at
 * one that started after the process it would have started (an ended starter's reused id), and at a loop or id 0
 * (Windows lists its idle process as its own starter). Where it would stop, it goes on through the process's exec
 * stub when exactly one is listed (`execStubOf`): the `env.exe` Git for Windows runs a `#!/usr/bin/env sh` hook in.
 */
export function lineageOf(pid: number, listed: readonly ListedProcess[]): readonly ProcessInfo[] {
  const byPid = new Map(listed.map((entry) => [entry.info.pid, entry]));
  const chain: ProcessInfo[] = [];
  const seen = new Set<number>();
  let current = byPid.get(pid);
  while (current !== undefined && !seen.has(current.info.pid)) {
    seen.add(current.info.pid);
    chain.push(current.info);
    const starter = isPid(current.info.parentPid) ? byPid.get(current.info.parentPid) : undefined;
    current = starter !== undefined && startedFirst(starter, current) ? starter : execStubOf(current, listed, seen);
  }
  return chain;
}

/** Whether `starter` started no later than `child`; true where either start is unknown, as in a `ps` listing. */
function startedFirst(starter: ListedProcess, child: ListedProcess): boolean {
  return starter.startedMs === undefined || child.startedMs === undefined || starter.startedMs <= child.startedMs;
}

/** A command line's arguments: all after its program, a "quoted path" or the first word; empty for none. */
function argumentsOf(commandLine: string): string {
  const line = commandLine.trim();
  const program = /^("[^"]*"|\S+)\s*/.exec(line);
  return program === null ? '' : line.slice(program[0].length);
}

/**
 * The process that ran `stopped` by an exec, where the line from `stopped` up has ended: Git for Windows runs a
 * `#!/usr/bin/env sh` hook as `env <hook>`, a Windows child of git that stays for the whole hook, and its runtime execs
 * the shell through a second `env` that ends at once, so the hook shell's own starter is gone and no listing links it
 * to git. The stub has the same arguments under another program (the exec swapped `env` for `sh`), started no later
 * than `stopped` and at most `EXEC_STUB_MS` before, and is not in the line yet. Only one such process counts: two
 * (two hooks run at once with one path as git passes it, such as a relative `.git/hooks/pre-commit` or
 * `.githooks/pre-push` in any two repos or worktrees) or none leave the line where it stopped, as does an unknown start
 * (a `ps` listing, where starters stay linked) or no arguments.
 */
function execStubOf(stopped: ListedProcess, listed: readonly ListedProcess[], seen: ReadonlySet<number>): ListedProcess | undefined {
  const args = argumentsOf(stopped.info.commandLine);
  const started = stopped.startedMs;
  if (args === '' || started === undefined) {
    return undefined;
  }
  const name = stopped.info.name.toLowerCase();
  const stubs = listed.filter(
    (entry) =>
      !seen.has(entry.info.pid) &&
      entry.startedMs !== undefined &&
      entry.startedMs <= started &&
      started - entry.startedMs <= EXEC_STUB_MS &&
      entry.info.name.toLowerCase() !== name &&
      argumentsOf(entry.info.commandLine) === args,
  );
  return stubs.length === 1 ? stubs[0] : undefined;
}

function feedProgram(request: FeedRequest, timeoutMs: number): Promise<FeedOutcome> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(request.command, request.args, { cwd: request.cwd, env: request.env, stdio: ['pipe', 'ignore', 'pipe'], timeout: timeoutMs, windowsHide: true });
    } catch (error) {
      resolve(outcomeOfError(error));
      return;
    }
    const stderr: string[] = [];
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => stderr.push(chunk));
    // A program that exits without reading its input closes the pipe: that is its business, not an error.
    child.stdin.on('error', () => undefined);
    child.stdin.end(request.input);
    child.once('error', (error) => resolve(outcomeOfError(error)));
    child.once('close', (code) => resolve(code === 0 ? { kind: 'done' } : { kind: 'failed', error: exitText(code, stderr.join('')) }));
  });
}

/** Every running process from one listing (`SessionProcesses.list`), or why the listing failed. */
type ListingLookup = { readonly kind: 'listed'; readonly listed: readonly ListedProcess[] } | { readonly kind: 'failed'; readonly why: string };

/** One listing of every process, or why it failed: its program timed out, exited non-zero, gave output it cannot read or could not start. */
async function lookUpListing(run: ProgramRunner, platform: NodeJS.Platform): Promise<ListingLookup> {
  const program = platform === 'win32' ? 'powershell.exe' : 'ps';
  try {
    if (platform === 'win32') {
      const result = await run({ program, args: windowsListing() });
      if (result.end.kind !== 'exited' || result.end.code !== 0) {
        return { kind: 'failed', why: listingFailureOf(program, result, LOOKUP_TIMEOUT_MS) };
      }
      const listed = parseWindowsListing(result.stdout);
      return listed === undefined ? { kind: 'failed', why: `${program} gave no listing it could read: ${firstLineOf(result.stderr)}` } : { kind: 'listed', listed };
    }
    // A process whose starter ends is adopted (its parent id changes), so no id in this listing is an ended starter's.
    const result = await run({ program, args: POSIX_LISTING });
    return result.end.kind === 'exited' && result.end.code === 0
      ? { kind: 'listed', listed: parsePosixListing(result.stdout) }
      : { kind: 'failed', why: listingFailureOf(program, result, LOOKUP_TIMEOUT_MS) };
  } catch (error) {
    return { kind: 'failed', why: `${program} could not start: ${errorMessage(error)}` };
  }
}

/** A program's error text, its first line with text; a note when it wrote none. */
function firstLineOf(text: string): string {
  return text.split(/\r?\n/).find((line) => line.trim() !== '')?.trim() ?? 'it wrote no error';
}

/** The real processes of this machine. */
export function nodeSessionProcesses(options: SessionProcessesOptions = {}): SessionProcesses {
  const platform = options.platform ?? process.platform;
  const run = options.run ?? nodeProgramRunner(LOOKUP_TIMEOUT_MS);
  const signal = options.signal ?? ((pid: number, sent: NodeJS.Signals | 0): void => {
    process.kill(pid, sent);
  });
  const feedTimeoutMs = options.feedTimeoutMs ?? FEED_TIMEOUT_MS;
  const sweepHost = options.sweepHost ?? windowsSweepHost;
  const list = async (): Promise<readonly ListedProcess[] | undefined> => {
    const looked = await lookUpListing(run, platform);
    return looked.kind === 'listed' ? looked.listed : undefined;
  };
  /** `pid`'s lineage from one listing of every process (`SessionProcesses.lineage`), or why the listing failed. */
  const lineageLookup = async (pid: number): Promise<LineageLookup> => {
    if (!isPid(pid)) {
      return { kind: 'failed', why: `${pid} is not a process id` };
    }
    const looked = await lookUpListing(run, platform);
    return looked.kind === 'listed' ? { kind: 'listed', lineage: lineageOf(pid, looked.listed) } : looked;
  };
  return {
    // Own process on purpose: the default of a caller in its own process; a run's runtime passes its caller's (node-main.ts).
    parentPid: options.parentPid ?? process.ppid,
    alive(pid) {
      if (!isPid(pid)) {
        return false;
      }
      try {
        signal(pid, 0);
        return true;
      } catch (error) {
        // The process is there, and belongs to someone this one may not signal.
        return errorCode(error) === 'EPERM';
      }
    },
    async describe(pid) {
      if (!isPid(pid)) {
        return undefined;
      }
      try {
        if (platform === 'win32') {
          const result = await run({ program: 'powershell.exe', args: windowsLookup(pid) });
          return result.end.kind === 'exited' && result.end.code === 0 ? parseWindowsProcess(result.stdout) : undefined;
        }
        const result = await run({ program: 'ps', args: ['-ww', '-o', 'ppid=', '-o', 'args=', '-p', String(pid)] });
        return result.end.kind === 'exited' && result.end.code === 0 ? parsePosixProcess(pid, result.stdout) : undefined;
      } catch {
        return undefined;
      }
    },
    async children(pid) {
      if (!isPid(pid)) {
        return undefined;
      }
      try {
        if (platform === 'win32') {
          const result = await run({ program: 'powershell.exe', args: windowsChildren(pid) });
          return result.end.kind === 'exited' && result.end.code === 0 ? parseWindowsProcesses(result.stdout) : undefined;
        }
        const result = await run({ program: 'ps', args: POSIX_LISTING });
        return result.end.kind === 'exited' && result.end.code === 0 ? parsePosixChildren(pid, result.stdout) : undefined;
      } catch {
        return undefined;
      }
    },
    async lineage(pid) {
      const looked = await lineageLookup(pid);
      return looked.kind === 'listed' ? looked.lineage : undefined;
    },
    lineageLookup,
    list,
    async end(pid, how) {
      if (!isPid(pid)) {
        return { kind: 'gone' };
      }
      if (platform === 'win32') {
        try {
          const swept = await sweepTree(pid, sweepHost);
          if (swept === 'unlisted') {
            return { kind: 'failed', error: "the host's processes could not be listed, so nothing was ended" };
          }
          return swept === 'gone' ? { kind: 'gone' } : { kind: 'ended' };
        } catch (error) {
          return { kind: 'failed', error: `the sweep failed: ${errorMessage(error)}` };
        }
      }
      try {
        signal(pid, how === 'ask' ? 'SIGTERM' : 'SIGKILL');
        return { kind: 'ended' };
      } catch (error) {
        return errorCode(error) === 'ESRCH' ? { kind: 'gone' } : { kind: 'failed', error: errorMessage(error) };
      }
    },
    feed: (request) => feedProgram(request, feedTimeoutMs),
  };
}
