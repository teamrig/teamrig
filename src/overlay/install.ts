// `teamrig overlay install`'s work (docs/design/overlay.md, T6118, the security read's D2-D4): npm installs the
// shipped lock into a staging folder beside the install folder, the install is checked there, and only then is it
// renamed to the folder `teamrig run` loads from, so a run never sees a half tree. A failure removes the staging
// folder; a crash leaves one, which a later install removes once it is older than any live install can be.
import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { errorMessage } from '../core/guards.ts';
import type { Env } from '../core/home.ts';
import type { Clock } from '../core/lock.ts';
import type { ShellEnd } from '../core/shell-end.ts';
import type { KitTree } from '../kit/kit-tree.ts';
import type { HostProgram } from '../open/host-program.ts';
import { overlayLockText, overlayPackageText } from './delivery-lock.ts';
import { FOLDER_RUN_TIMEOUT_MS, type FolderRunner, type FolderRunResult } from './folder-runner.ts';
import { installedRecordOf, installProblem, overlayFolderOf, overlayHomeOf, recordProblem } from './installed.ts';
import { NODE_PTY, XTERM_HEADLESS } from './packages.ts';

/**
 * npm's arguments on every OS: exactly the lock, no package's install script, no dev packages, and no audit or fund
 * request. The person's own npm config (registry, proxy, certificates) applies; the lock's hashes hold under any.
 */
export const NPM_CI_ARGS: readonly string[] = ['ci', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund'];

/** Linux has no prebuilt node-pty, so its one build step runs alone, never every locked package's scripts. */
export const NPM_REBUILD_ARGS: readonly string[] = ['rebuild', NODE_PTY];

/** How much of a failed step's own message is shown. */
export const FAILURE_TAIL_LINES = 20;

/** What a staging folder's name starts with, so a later install knows a crashed one's leftovers. */
export const STAGING_PREFIX = '.staging-';

/**
 * How old a staging folder must be before another install removes it: an install runs at most three steps (npm ci,
 * the Linux rebuild, the load check), each stopped at the runner's limit, plus one limit's margin for its writes and
 * the move. A younger one may be a live install's, which a removal would break mid-check.
 */
export const STAGING_STALE_MS = 4 * FOLDER_RUN_TIMEOUT_MS;

/**
 * Loads both packages from the folder given as its argument, by absolute path as `teamrig run` does, and checks
 * each is the package teamrig knows. It runs in a child: on Windows a native module loaded in teamrig's own process
 * stays locked, and the folder could not then be renamed.
 */
export const LOAD_CHECK_SCRIPT = [
  "const { createRequire } = require('node:module');",
  "const { join } = require('node:path');",
  "const { pathToFileURL } = require('node:url');",
  "const from = createRequire(join(process.argv[1], 'package.json'));",
  'const load = async (name) => { const loaded = await import(pathToFileURL(from.resolve(name)).href); return loaded.default ?? loaded; };',
  `Promise.all([load('${NODE_PTY}'), load('${XTERM_HEADLESS}')]).then(([pty, xterm]) => {`,
  "  if (typeof pty.spawn !== 'function') throw new Error('node-pty has no spawn');",
  "  if (typeof xterm.Terminal !== 'function') throw new Error('@xterm/headless has no Terminal');",
  '}).catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); });',
].join('\n');

export interface OverlayInstallPorts {
  readonly files: Pick<Files, 'read' | 'write' | 'list' | 'move'>;
  readonly tree: Pick<KitTree, 'removeFolder'>;
  readonly runner: FolderRunner;
  /** A name no other install picks, for this install's staging folder. */
  readonly stagingName: () => string;
  /** Stamps a staging folder's start in its name, and tells a crashed install's leftover from a live one. */
  readonly clock: Clock;
}

export interface OverlayInstallRequest {
  readonly kitHome: string;
  /** npm as a program started with no shell (npm-program.ts). */
  readonly npm: HostProgram;
  /** The Node.js program that runs the load check. */
  readonly node: string;
  readonly platform: NodeJS.Platform;
  /** The environment npm runs in, passed as it is: teamrig adds no npm setting and no token. */
  readonly env: Env;
}

export type OverlayInstallOutcome =
  | { readonly kind: 'present'; readonly folder: string }
  | { readonly kind: 'installed'; readonly folder: string }
  /** `step` names what failed, `why` how, `tail` the last lines of its own message. */
  | { readonly kind: 'failed'; readonly step: string; readonly why: string; readonly tail: readonly string[] };

export interface OverlayInstallReport {
  /** Staging folders a stopped install left, removed first. */
  readonly cleared: readonly string[];
  readonly outcome: OverlayInstallOutcome;
}

/** The last `count` non-empty lines of a step's own message: its stderr, else its stdout. */
export function lastLines(result: Pick<FolderRunResult, 'stdout' | 'stderr'>, count: number = FAILURE_TAIL_LINES): readonly string[] {
  const text = result.stderr.trim() === '' ? result.stdout : result.stderr;
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .slice(-count);
}

function endText(end: ShellEnd): string {
  return end.kind === 'exited' ? `exited with code ${end.code}` : `was stopped by ${end.signal}`;
}

type Failed = Extract<OverlayInstallOutcome, { kind: 'failed' }>;

/** Runs one step in `folder`; undefined when it exited 0, else its failure. */
async function runStep(ports: OverlayInstallPorts, step: string, program: string, args: readonly string[], folder: string, env: Env): Promise<Failed | undefined> {
  let result: FolderRunResult;
  try {
    result = await ports.runner({ program, args, cwd: folder, env });
  } catch (error) {
    return { kind: 'failed', step, why: `it could not start: ${errorMessage(error)}`, tail: [] };
  }
  if (result.end.kind === 'exited' && result.end.code === 0) {
    return undefined;
  }
  return { kind: 'failed', step, why: endText(result.end), tail: lastLines(result) };
}

/** A staging folder's name: the prefix, the install's start in epoch milliseconds, then its own name. */
function stagingFolderName(startedAt: number, name: string): string {
  return `${STAGING_PREFIX}${startedAt}-${name}`;
}

/** The start stamped in a staging folder's name; undefined for a name with no stamp, which no live install makes. */
function startOfStaging(name: string): number | undefined {
  const stamp = /^(\d+)-/.exec(name.slice(STAGING_PREFIX.length))?.[1];
  return stamp === undefined ? undefined : Number(stamp);
}

/** A leftover staging folder: one with no start stamp, or one started longer ago than any live install runs. */
function isStaleStaging(name: string, now: number): boolean {
  if (!name.startsWith(STAGING_PREFIX)) {
    return false;
  }
  const startedAt = startOfStaging(name);
  return startedAt === undefined || now - startedAt > STAGING_STALE_MS;
}

/** Removes the staging folders a stopped install left under `home`, never a live install's. */
async function clearStaging(ports: OverlayInstallPorts, home: string): Promise<readonly string[]> {
  const now = ports.clock.now();
  const leftovers = (await ports.files.list(home)).filter((name) => isStaleStaging(name, now)).map((name) => join(home, name));
  for (const leftover of leftovers) {
    await ports.tree.removeFolder(leftover);
  }
  return leftovers;
}

/** Installs and checks the lock in `staging`; undefined once both packages load from it. */
async function buildIn(ports: OverlayInstallPorts, request: OverlayInstallRequest, staging: string): Promise<Failed | undefined> {
  await ports.files.write(join(staging, 'package.json'), overlayPackageText());
  await ports.files.write(join(staging, 'package-lock.json'), overlayLockText());
  const { command, prefix } = request.npm;
  const ci = await runStep(ports, `npm ${NPM_CI_ARGS.join(' ')}`, command, [...prefix, ...NPM_CI_ARGS], staging, request.env);
  if (ci !== undefined) return ci;
  if (request.platform === 'linux') {
    const rebuild = await runStep(ports, `npm ${NPM_REBUILD_ARGS.join(' ')}`, command, [...prefix, ...NPM_REBUILD_ARGS], staging, request.env);
    if (rebuild !== undefined) return rebuild;
  }
  const record = await ports.files.read(installedRecordOf(staging));
  const problem = record === undefined ? 'npm left no install record' : recordProblem(record);
  if (problem !== undefined) {
    return { kind: 'failed', step: 'the install record check', why: problem, tail: [] };
  }
  return runStep(ports, 'the load check', request.node, ['-e', LOAD_CHECK_SCRIPT, staging], staging, request.env);
}

/**
 * Moves the checked staging folder to `folder`. Another install may have finished first: its folder then stays and
 * this one goes. A folder there that does not verify is no install teamrig loads, so it is replaced.
 */
async function moveInto(ports: OverlayInstallPorts, staging: string, folder: string): Promise<OverlayInstallOutcome> {
  try {
    await ports.files.move(staging, folder);
    return { kind: 'installed', folder };
  } catch {
    if ((await installProblem(ports.files, folder)) === undefined) {
      await ports.tree.removeFolder(staging);
      return { kind: 'present', folder };
    }
  }
  try {
    await ports.tree.removeFolder(folder);
    await ports.files.move(staging, folder);
    return { kind: 'installed', folder };
  } catch (error) {
    await ports.tree.removeFolder(staging).catch(() => undefined);
    return { kind: 'failed', step: `the move into ${folder}`, why: errorMessage(error), tail: [] };
  }
}

/** Installs the overlay's packages for the lock this teamrig ships, unless they are installed already. */
export async function installOverlay(ports: OverlayInstallPorts, request: OverlayInstallRequest): Promise<OverlayInstallReport> {
  const home = overlayHomeOf(request.kitHome);
  const cleared = await clearStaging(ports, home);
  const folder = overlayFolderOf(request.kitHome);
  if ((await installProblem(ports.files, folder)) === undefined) {
    return { cleared, outcome: { kind: 'present', folder } };
  }
  const staging = join(home, stagingFolderName(ports.clock.now(), ports.stagingName()));
  let failed: Failed | undefined;
  try {
    failed = await buildIn(ports, request, staging);
  } catch (error) {
    failed = { kind: 'failed', step: `the install in ${staging}`, why: errorMessage(error), tail: [] };
  }
  if (failed !== undefined) {
    // A folder Windows still holds stays; the next install removes it first, and the failure is what is shown.
    await ports.tree.removeFolder(staging).catch(() => undefined);
    return { cleared, outcome: failed };
  }
  return { cleared, outcome: await moveInto(ports, staging, folder) };
}
