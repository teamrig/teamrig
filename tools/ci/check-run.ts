import { execFile, spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { errorCode } from '../../src/core/guards.ts';
import { treeOf, wholeNumberLines, type ProcessLink } from '../../src/delivery/processes.ts';
import { nodeTreeKill, type TreeKill } from '../../src/delivery/tree-kill.ts';
import { silenceHostCpu, watchSilence, type RunTreeKill, type SilenceHostCpu } from '../../src/test-run/silence.ts';
import { DEFAULT_SUITE_IDLE_SECONDS } from './coverage.ts';

/**
 * Runs one program of the local gate under a limit: past it with nothing printed, the program is ended with every
 * process it started and the result says so, so a hung check never holds the host until the push's own cap (T8191).
 */

export interface CheckRun {
  /** The exit code; null when the program did not start or was killed. */
  readonly status: number | null;
  /** True when the program did not start because it is not installed (not found). */
  readonly missing?: boolean;
  /** Why the gate itself ended the program, naming the spec file where it was one; absent when it ended by itself. */
  readonly stopped?: string;
  /** Its stdout, then its stderr. */
  readonly output: string;
  readonly ms: number;
}

/** How long a check may print nothing, how many spec files run at once, and what ends one past its limit. */
export interface CheckLimits {
  readonly checkIdleMs: number;
  /** The limit of each spec file of a check that lists them (`LocalCheck.specs`). */
  readonly specIdleMs: number;
  /** The most output kept of one program; one that prints more is ended, as it would never fall silent. */
  readonly maxOutputBytes: number;
  readonly lanes: number;
  readonly kill: TreeKill;
  /** A busy host stretches each limit (`watchSilence`). */
  readonly cpu: SilenceHostCpu;
}

export interface ProgramRequest {
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly idleMs: number;
}

/**
 * A check other than a spec prints only when it ends, so its limit bounds its whole time: the scrub of the tree, the
 * slowest that passes often, has taken 1036 s on a loaded host.
 */
const CHECK_IDLE_MS = 20 * 60_000;

const MAX_OUTPUT_BYTES = 64 * 2 ** 20;

/** Bounds the process list, so a hung one cannot hold the kill. */
const LIST_TIMEOUT_MS = 30_000;

/** The limits on this machine; as many spec files at once as `node --test` runs by default. */
export function machineLimits(): CheckLimits {
  return {
    checkIdleMs: CHECK_IDLE_MS,
    specIdleMs: DEFAULT_SUITE_IDLE_SECONDS * 1000,
    maxOutputBytes: MAX_OUTPUT_BYTES,
    lanes: Math.max(1, availableParallelism() - 1),
    kill: checkTreeKill(process.platform),
    cpu: silenceHostCpu(),
  };
}

/** Every process now, with its parent; none when they cannot be listed. */
function posixProcesses(): Promise<readonly ProcessLink[]> {
  return new Promise((resolve) => {
    execFile('ps', ['-A', '-o', 'pid=,ppid='], { timeout: LIST_TIMEOUT_MS }, (error, stdout) => {
      const rows = error === null ? wholeNumberLines(stdout, [2]) : [];
      resolve(rows.flatMap(([pid, parent]) => (pid === undefined || parent === undefined ? [] : [{ pid, parent }])));
    });
  });
}

/**
 * Ends a check with every process it started. On POSIX a check stays in the gate's own process group, so Ctrl+C and the
 * queue step's cap still reach it; there is then no group of its own to kill, and its tree is read from the process list.
 */
export function checkTreeKill(platform: NodeJS.Platform, list: () => Promise<readonly ProcessLink[]> = posixProcesses): TreeKill {
  if (platform === 'win32') return nodeTreeKill(platform);
  return async (held) => {
    const { pid } = held;
    if (pid === undefined) return;
    const started = treeOf(pid, await list()).filter((row) => row.pid !== pid);
    held.kill('SIGKILL');
    for (const row of started) {
      try {
        process.kill(row.pid, 'SIGKILL');
      } catch {
        // It ended between the list and the kill.
      }
    }
  };
}

const seconds = (ms: number): string => `${Math.round(ms / 1000)} s`;

/** Runs the program with no window and no stdin, keeping its output; it never rejects. */
export async function runProgram(request: ProgramRequest, limits: CheckLimits): Promise<CheckRun> {
  // Taken before the spawn, so it is at or before the program's start, as the tree kill needs.
  const started = Date.now();
  const kill: RunTreeKill = (held) => limits.kill(held, started);
  const kept = { out: '', err: '' };
  let bytes = 0;
  let overflow: Promise<void> | undefined;
  const output = (): string => `${kept.out}${kept.err}`;
  try {
    const child = spawn(request.program, [...request.args], { cwd: request.cwd, env: request.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    const end = await watchSilence(
      child,
      request.idleMs,
      kill,
      (stream, chunk) => {
        if (overflow !== undefined) return;
        kept[stream] += chunk.toString();
        bytes += Buffer.byteLength(chunk);
        if (bytes <= limits.maxOutputBytes) return;
        overflow = kill(child).then(() => {
          child.stdout.destroy();
          child.stderr.destroy();
        });
      },
      limits.cpu,
    );
    await overflow;
    const ms = Date.now() - started;
    if (overflow !== undefined) return { status: null, stopped: `printed more than ${limits.maxOutputBytes} bytes`, output: output(), ms };
    if (end.kind === 'idle') return { status: null, stopped: `printed nothing for ${seconds(end.silentMs)}`, output: output(), ms };
    return { status: end.code, output: output(), ms };
  } catch (error) {
    const failed = `${request.program} did not start: ${error instanceof Error ? error.message : String(error)}\n${output()}`;
    const result: CheckRun = { status: null, output: failed, ms: Date.now() - started };
    return errorCode(error) === 'ENOENT' ? { ...result, missing: true } : result;
  }
}

/**
 * Runs each spec file by itself, at most `lanes` at once, so one that hangs is ended and named while the others finish.
 * The result fails with the first failing file's exit code and holds the output of the failing files only.
 */
export async function runSpecs(files: readonly string[], run: (file: string) => Promise<CheckRun>, lanes: number): Promise<CheckRun> {
  const started = Date.now();
  const results = new Map<string, CheckRun>();
  const waiting = files.values();
  const lane = async (): Promise<void> => {
    for (const file of waiting) results.set(file, await run(file));
  };
  await Promise.all(Array.from({ length: Math.min(lanes, files.length) }, lane));

  const failed = files.flatMap((file) => {
    const result = results.get(file);
    return result === undefined || result.status === 0 ? [] : [{ file, result }];
  });
  const ms = Date.now() - started;
  const [first] = failed;
  if (first === undefined) return { status: 0, output: '', ms };
  const output = failed.map(({ file, result }) => `${file}:\n${result.output.trimEnd()}\n`).join('');
  const stopped = failed.flatMap(({ file, result }) => (result.stopped === undefined ? [] : [`${file} ${result.stopped}`]));
  return { status: first.result.status, output, ms, ...(stopped.length === 0 ? {} : { stopped: stopped.join('; ') }) };
}
