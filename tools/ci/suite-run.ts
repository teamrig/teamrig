import { spawn } from 'node:child_process';
import { nodeTreeKill, type TreeKill } from '../../src/delivery/tree-kill.ts';
import { silenceHostCpu, watchSilence, type SilenceHostCpu, type WatchedChild } from '../../src/test-run/silence.ts';

/** How the suite run ended: it exited with this status, or printed nothing for `silentMs` and was killed with its tree. */
export type SuiteEnd = { readonly kind: 'exited'; readonly status: number | null } | { readonly kind: 'idle'; readonly silentMs: number };

/** Where the suite's output is echoed as it comes. */
export interface SuiteEcho {
  readonly out: NodeJS.WritableStream;
  readonly err: NodeJS.WritableStream;
}

export interface SuiteRequest {
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  /** Past this long with no output, the suite is killed with every process it started. */
  readonly idleMs: number;
}

/**
 * Echoes the suite's output and kills it with every process it started once it prints nothing for `idleMs`, a busy
 * host stretching the limit (`watchSilence`); settles when the suite has closed and any kill is done.
 */
export async function watchSuite(child: WatchedChild, idleMs: number, kill: TreeKill, echo: SuiteEcho, cpu: SilenceHostCpu, cancel?: AbortSignal): Promise<SuiteEnd> {
  let cancelled = false;
  let cancelKill: Promise<void> | undefined;
  const onCancel = (): void => {
    if (cancelled) return;
    cancelled = true;
    cancelKill = kill(child);
  };
  if (cancel !== undefined) {
    if (cancel.aborted) onCancel();
    else cancel.addEventListener('abort', onCancel, { once: true });
  }
  try {
    const end = await watchSilence(
      child,
      idleMs,
      (target) => cancelKill ?? kill(target),
      (stream, chunk) => (stream === 'out' ? echo.out : echo.err).write(chunk),
      cpu,
    );
    await cancelKill;
    if (cancelled) return { kind: 'exited', status: end.kind === 'closed' ? end.code : null };
    return end.kind === 'idle' ? end : { kind: 'exited', status: end.code };
  } finally {
    cancel?.removeEventListener('abort', onCancel);
  }
}

/**
 * Runs the suite with no shell and no window, its output echoed to this process's; on POSIX it runs as its own process
 * group, so the idle kill ends the group.
 */
export function runSuite(
  request: SuiteRequest,
  platform: NodeJS.Platform = process.platform,
  kill: TreeKill = nodeTreeKill(platform),
  echo: SuiteEcho = { out: process.stdout, err: process.stderr },
  // The queue's default heavy-step CPU share, as CI reads no team config.
  cpu: SilenceHostCpu = silenceHostCpu(),
  cancel?: AbortSignal,
): Promise<SuiteEnd> {
  const child = spawn(request.program, [...request.args], {
    cwd: request.cwd,
    env: request.env,
    stdio: ['inherit', 'pipe', 'pipe'],
    windowsHide: true,
    detached: platform !== 'win32',
  });
  return watchSuite(child, request.idleMs, kill, echo, cpu, cancel);
}

/** Per release line, the first minor whose test runner has the fix for nodejs/node#62704; lines not listed are older or newer as a whole. */
const RUNNER_HANG_FIXED_IN: Readonly<Record<number, number>> = { 24: 18, 26: 2 };

/**
 * Whether this Node's test runner can loop forever reading a test file's output: a 64 KB read that ends right after a
 * message header whose size byte is 0xFF misaligns its parser (nodejs/node#62704, fixed in 24.18.0 and 26.2.0, in no 22.x).
 */
export function hasRunnerHangBug(version: string): boolean {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  const fixedIn = RUNNER_HANG_FIXED_IN[major];
  return fixedIn === undefined ? major < 26 : minor < fixedIn;
}

/** The gate's finding for a suite stopped as hung, naming Node's runner bug when this Node has it. */
export function hangFinding(silentMs: number, nodeVersion: string): string {
  const stopped = `the test run printed nothing for ${silentMs / 1000} s and was stopped with every process it started`;
  return hasRunnerHangBug(nodeVersion)
    ? `${stopped}; Node ${nodeVersion}'s test runner can loop forever on a test file's output (nodejs/node#62704): run the gate on Node 24.18 or later`
    : `${stopped}; find the test file that never ends, one the run never reported`;
}
