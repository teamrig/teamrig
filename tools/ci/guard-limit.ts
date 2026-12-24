import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GUARD_LIMIT_MS } from '../../src/cli/guard-runner.ts';
import { CLIENT_MANIFEST, clientFileHash, clientManifestText, parseClientManifest } from '../../src/exec/client-integrity.ts';
import type { Runner } from './dist-smoke.ts';

/**
 * The guard runner's time limit in the smokes (T6965). The smokes prove that every built hook answers, not how fast the
 * host is: on a loaded host real guards ran past the 12 s limit and failed the check. So they run the hooks from a
 * scratch copy of the plugin whose runner waits longer, and one guard that never answers proves the shipped limit on
 * that copy before it is stretched. The limit takes no environment variable, as one would weaken the installed guards.
 */

/** How long a guard may take in a smoke: what the real-CLI specs of guard-main.test.ts give theirs. */
export const SMOKE_GUARD_LIMIT_MS = 45_000;

/** The built guard runner, which declares the limit, as the client's list names it. */
export const GUARD_RUNNER = 'dist/cli/guard-runner.js';
/** The built script of the guard thread, which loads the CLI. */
export const GUARD_WORKER = 'dist/cli/guard-worker.js';
const GUARD_MAIN = 'dist/cli/guard-main.js';

const LIMIT_LINE = /^export const GUARD_LIMIT_MS = ([\d_]+);$/m;

/** A guard thread that never loads the CLI and never ends. */
const HUNG_WORKER = 'setInterval(() => undefined, 1000);\n';

/** The text files of the scratch copy; a read of a missing one throws. */
export interface CopyFiles {
  readonly read: (path: string) => string;
  readonly write: (path: string, text: string) => void;
}

export const nodeCopyFiles: CopyFiles = {
  read: (path) => readFileSync(path, 'utf8'),
  write: (path, text) => writeFileSync(path, text),
};

/**
 * Gives the guard runner of the plugin copy at `pluginRoot` the smokes' limit, and lists its new hash, since a session
 * start copies only a client that matches its list. Returns what is wrong with the build, having written nothing, or
 * undefined. Never call it on the plugin a release is built from.
 */
export function stretchGuardLimit(pluginRoot: string, files: CopyFiles): string | undefined {
  const runnerPath = join(pluginRoot, GUARD_RUNNER);
  const listPath = join(pluginRoot, CLIENT_MANIFEST);
  const runner = files.read(runnerPath);
  const declared = LIMIT_LINE.exec(runner)?.[1];
  if (declared === undefined || Number(declared.replaceAll('_', '')) !== GUARD_LIMIT_MS) {
    return `${GUARD_RUNNER}: expected the line "export const GUARD_LIMIT_MS" with ${GUARD_LIMIT_MS} ms, got ${declared ?? 'none'}; rebuild the dist`;
  }
  const list = parseClientManifest(files.read(listPath));
  // A runner that is not the one the build listed stays a mismatch: listing it anew would hide a broken build.
  if (list?.get(GUARD_RUNNER) !== clientFileHash(runner)) {
    return `${CLIENT_MANIFEST} does not list ${GUARD_RUNNER} as built; rebuild the dist`;
  }
  const stretched = runner.replace(LIMIT_LINE, `export const GUARD_LIMIT_MS = ${SMOKE_GUARD_LIMIT_MS};`);
  files.write(runnerPath, stretched);
  files.write(listPath, clientManifestText(new Map([...list, [GUARD_RUNNER, clientFileHash(stretched)]])));
  return undefined;
}

/**
 * Runs one guard that never answers on the plugin copy at `pluginRoot`, at the shipped limit, and puts the copy back.
 * Returns what is wrong when the runner did not block the call at that limit. It takes the limit's 12 s; host load
 * only delays the block, so it never fails the proof.
 */
export function hungGuardFinding(pluginRoot: string, nodePath: string, run: Runner, files: CopyFiles): string | undefined {
  const workerPath = join(pluginRoot, GUARD_WORKER);
  const worker = files.read(workerPath);
  files.write(workerPath, HUNG_WORKER);
  try {
    const result = run({ file: nodePath, args: [join(pluginRoot, GUARD_MAIN), 'hook', 'push-guard'], input: '{}' });
    if (result.status === 2 && result.stderr.includes(`gave no answer within ${GUARD_LIMIT_MS / 1000} s`)) {
      return undefined;
    }
    return `a guard that never answers: expected a block (exit 2) at ${GUARD_LIMIT_MS / 1000} s, got exit ${result.status ?? 'none'}: ${result.stderr.trim()}`;
  } finally {
    files.write(workerPath, worker);
  }
}
