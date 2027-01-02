import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import type { Task } from '../register/fold.ts';
import { loginCallProblem, loginCallsOf } from '../hooks/hand-step-login.ts';
import { nodeStepProblem, readNodeStep } from '../hooks/hand-step-modules.ts';
import { runtimeInstallProblem, runtimeScanOf } from '../hooks/hand-step-runtime.ts';
import { handStepKindOf, isNodeStepKind, isShellStepKind, type AuditPin, type HandStepKind, type RunFiles } from '../register/hand-step.ts';
import { UsageError } from './args.ts';
import { RefusedError, type CliRuntime } from './runtime.ts';

/**
 * The hand step file `typed` names (T2312, core rule 11), read from the caller's folder: its absolute path and its
 * bytes now. `flag` names the flag that typed it, for the usage error a blank path or one with a line break gets
 * (parseAuditPin reads such a pin back as bad, so the register line it wrote would be lost); a missing file is refused.
 */
async function handStepNow(runtime: CliRuntime, flag: string, typed: string): Promise<{ readonly path: string; readonly bytes: Uint8Array }> {
  if (typed.trim() === '') {
    throw new UsageError(`--${flag} needs the hand step file's path`);
  }
  if (/[\r\n]/.test(typed)) {
    throw new UsageError(`--${flag} takes the hand step file's path on one line: a path with a line break is not pinned`);
  }
  const path = resolve(runtime.cwd, typed);
  const bytes = await runtime.fileBytes.read(path);
  if (bytes === undefined) {
    throw new RefusedError(`no file ${path}`);
  }
  return { path, bytes };
}

/** The pin of the hand step file `typed` names: its absolute path and the sha256 of its bytes now, as `set --run` matches it. */
export async function handStepPin(runtime: CliRuntime, flag: string, typed: string): Promise<AuditPin> {
  const { path, bytes } = await handStepNow(runtime, flag, typed);
  return { path, sha256: sha256Of(bytes) };
}

/** What the audit's own read of a hand step file found: why it is refused, if it is, and what the reviewer must clear. */
interface StepScan {
  readonly problem: string | undefined;
  readonly notes: readonly string[];
}

/**
 * The audit's read of the hand step file at `path` by its kind: a shell kind for calls on the human's login (T4896)
 * and for an in-place Node upgrade with no stop notice and prompt first (T7364), a Node kind for what it loads
 * (T5149, tr-security's T6909 verdict C1-C3). A `.py` step is left to the reviewer's read alone: `-I` on its run line
 * keeps a planted module beside it off its path.
 */
function scanOf(path: string, kind: HandStepKind, text: string, home: string): StepScan {
  if (isShellStepKind(kind)) {
    const problem = loginCallProblem(path, loginCallsOf(text, kind, home)) ?? runtimeInstallProblem(path, runtimeScanOf(text, kind, home));
    return { problem, notes: [] };
  }
  if (isNodeStepKind(kind)) {
    const read = readNodeStep(text);
    return { problem: nodeStepProblem(path, read), notes: read.notes };
  }
  return { problem: undefined, notes: [] };
}

/**
 * The pin `audit --file` writes for the hand step file `typed` names, hashed from the same bytes it scanned: a file
 * the scan of its kind refuses is refused (scanOf), and each run-other-code use it found in a Node step is printed for
 * the reviewer to clear before the pin is relied on. A file of no hand step kind is left to the register's policy,
 * which refuses it.
 */
export async function auditPin(runtime: CliRuntime, typed: string): Promise<AuditPin> {
  const { path, bytes } = await handStepNow(runtime, 'file', typed);
  const kind = handStepKindOf(path);
  if (kind !== undefined) {
    const { problem, notes } = scanOf(path, kind, new TextDecoder().decode(bytes), runtime.userHome);
    if (problem !== undefined) {
      throw new RefusedError(problem);
    }
    for (const note of notes) {
      runtime.out.stderr(`NOTE the reader must clear: ${note}`);
    }
  }
  return { path, sha256: sha256Of(bytes) };
}

/** The sha256 of `bytes`, in lowercase hex as an audit pins it. */
export function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The sha256 of the file at `path` now; null when there is none. */
async function sha256Now(runtime: CliRuntime, path: string): Promise<string | null> {
  const bytes = await runtime.fileBytes.read(path);
  return bytes === undefined ? null : sha256Of(bytes);
}

/**
 * What each hand step file the cards of `tasks` hand the owner hashes to now (T2312), read as handStepPin reads it,
 * each file once, so a card printed from it shows the run line only while the file still has its audit's sha256.
 */
export async function readRunFiles(runtime: CliRuntime, tasks: Iterable<Task>): Promise<RunFiles> {
  const paths = new Set(
    [...tasks].flatMap((task) => {
      const run = task.card?.run;
      return run === undefined ? [] : [run];
    }),
  );
  return new Map(await Promise.all([...paths].map(async (path): Promise<[string, string | null]> => [path, await sha256Now(runtime, path)])));
}
