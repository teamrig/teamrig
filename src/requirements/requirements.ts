import { errorMessage } from '../core/guards.ts';
import type { Env } from '../core/home.ts';
import { findProgram, type PathSearchDeps } from '../core/path-search.ts';
import type { HostSteps } from '../ports/host/index.ts';
import type { NodeSecurityRow } from './node-security.ts';

/**
 * The oldest Node.js teamrig supports: package.json's `engines.node`. No older one is tested (the tests run
 * on Node.js 22 and 24); the built CLI may still start on one.
 */
export const MIN_NODE: Version = { major: 22, minor: 18, patch: 0 };

/**
 * The oldest git teamrig runs on: the secret scan reads what a merge's resolution added with
 * `git log --diff-merges=remerge` (git 2.36), and every checkout read runs `git rev-parse --path-format` (git 2.31).
 * Below it each git read fails its own way, so the requirements check names it once, up front (#1566).
 */
export const MIN_GIT: Version = { major: 2, minor: 36, patch: 0 };

export interface Version {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

/** `22.18`, `v22.19.0` or `2.1.300` as a version; undefined for anything else. */
export function parseVersion(text: string): Version | undefined {
  const match = /^v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(text.trim());
  return match === null ? undefined : { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3] ?? '0') };
}

export function versionText(version: Version): string {
  return `${version.major}.${version.minor}.${version.patch}`;
}

export function isOlder(version: Version, minimum: Version): boolean {
  const order = version.major - minimum.major || version.minor - minimum.minor || version.patch - minimum.patch;
  return order < 0;
}

/** What teamrig needs beside itself: the AI CLI it runs in is named by its own name in the lines. */
export type Requirement = 'git' | 'Node.js' | 'the AI CLI';

/**
 * - `git-missing`: no git on PATH;
 * - `git-old` / `node-old`: the running version, under the minimum;
 * - `node-insecure`: the running Node.js is supported but misses its major's latest security release, `fixed`;
 * - `host-old`: the running AI CLI's version under its adapter's floor, with the step that updates it;
 * - `check-failed`: the check itself failed, so it is unknown.
 */
export type RequirementProblem =
  | { readonly kind: 'git-missing' }
  | { readonly kind: 'git-old'; readonly running: string }
  | { readonly kind: 'host-old'; readonly host: string; readonly running: string; readonly minimum: string; readonly update: string }
  | { readonly kind: 'node-old'; readonly running: string }
  | { readonly kind: 'node-insecure'; readonly running: string; readonly fixed: string; readonly released: string }
  | { readonly kind: 'check-failed'; readonly requirement: Requirement; readonly reason: string };

/** Whether teamrig runs all the same with `problem`: it is worth a warning, and never fails an install (T7510). */
export function isAdvice(problem: RequirementProblem): boolean {
  return problem.kind === 'node-insecure';
}

/** The AI CLI a run works in: its name, and its steps when its adapter has them. */
export interface RunningHost {
  readonly name: string;
  readonly steps: HostSteps | undefined;
}

/**
 * What the requirements check reads: the variables, the operating system, the files on PATH, the running Node.js,
 * the version of the git on PATH and the AI CLI the run works in.
 */
export interface RequirementDeps extends PathSearchDeps {
  /** `process.versions.node` of the process running teamrig. */
  readonly nodeVersion: string;
  /** Each Node.js major's latest security release this teamrig knows. */
  readonly nodeSecurity: readonly NodeSecurityRow[];
  /** The version `git version` names, such as `2.43.0` or `2.45.1.windows.1`; undefined when git could not tell. */
  readonly gitVersion: () => Promise<string | undefined>;
  /** The AI CLI the run works in; undefined when no adapter names it. */
  readonly host: () => RunningHost | undefined;
}

/** The requirements check as a port. `problems` never rejects: a check that fails is a `check-failed` problem. */
export interface RequirementsCheck {
  problems(): Promise<readonly RequirementProblem[]>;
}

/** A version under its minimum as a problem; none when the version is unknown. */
function tooOld(running: Version | undefined, minimum: Version, problem: (running: string) => RequirementProblem): RequirementProblem | undefined {
  return running === undefined || !isOlder(running, minimum) ? undefined : problem(versionText(running));
}

/**
 * The running AI CLI under its adapter's floor; none when no adapter names it, it declares no floor or it tells no
 * running version. A floor that is no version is the adapter's fault, so the check fails and says so.
 */
function hostTooOld(host: RunningHost | undefined, env: Env): RequirementProblem | undefined {
  const floor = host?.steps?.version;
  if (host === undefined || host.steps === undefined || floor === undefined) {
    return undefined;
  }
  const minimum = parseVersion(floor.minimum);
  if (minimum === undefined) {
    throw new Error(`${host.name}'s adapter names ${JSON.stringify(floor.minimum)} as its oldest version, which is no version`);
  }
  const update = host.steps.updateHost;
  return tooOld(parseVersion(floor.running(env) ?? ''), minimum, (running) => ({ kind: 'host-old', host: host.name, running, minimum: versionText(minimum), update }));
}

/**
 * A supported Node.js older than its major's latest security release; none for a major the table lacks, as a teamrig
 * release cannot judge a line newer than itself.
 */
function nodeInsecure(running: Version | undefined, table: readonly NodeSecurityRow[]): RequirementProblem | undefined {
  const row = table.find(({ major }) => major === running?.major);
  const fixed = row === undefined ? undefined : parseVersion(row.version);
  return row === undefined || fixed === undefined ? undefined : tooOld(running, fixed, (text) => ({ kind: 'node-insecure', running: text, fixed: row.version, released: row.released }));
}

/** The running Node.js under teamrig's minimum, else behind on security fixes: one problem at most. */
function nodeProblem(running: Version | undefined, table: readonly NodeSecurityRow[]): RequirementProblem | undefined {
  return tooOld(running, MIN_NODE, (text) => ({ kind: 'node-old', running: text })) ?? nodeInsecure(running, table);
}

const CHECKS: ReadonlyArray<readonly [Requirement, (deps: RequirementDeps) => Promise<RequirementProblem | undefined>]> = [
  ['git', async (deps) => ((await findProgram('git', deps)) === undefined ? { kind: 'git-missing' } : tooOld(parseVersion((await deps.gitVersion()) ?? ''), MIN_GIT, (running) => ({ kind: 'git-old', running })))],
  ['the AI CLI', async (deps) => hostTooOld(deps.host(), deps.env)],
  ['Node.js', async (deps) => nodeProblem(parseVersion(deps.nodeVersion), deps.nodeSecurity)],
];

/**
 * What is missing or too old, each check on its own: one that throws is a `check-failed` problem and the
 * others still run. It reads variables and stats files on PATH; the only process it starts is `git version`, and
 * only when git is on PATH.
 */
export async function requirementProblems(deps: RequirementDeps): Promise<RequirementProblem[]> {
  const found = await Promise.all(
    CHECKS.map(async ([requirement, check]): Promise<RequirementProblem | undefined> => {
      try {
        return await check(deps);
      } catch (error) {
        return { kind: 'check-failed', requirement, reason: errorMessage(error) };
      }
    }),
  );
  return found.filter((problem): problem is RequirementProblem => problem !== undefined);
}

export function requirementsCheck(deps: RequirementDeps): RequirementsCheck {
  return { problems: () => requirementProblems(deps) };
}

/** Who a requirement line speaks for and to: the CLI's name, and the AI CLI the person restarts (undefined: none known). */
export interface RequirementWords {
  readonly command: string;
  readonly host: string | undefined;
}

/**
 * The step that makes a fix reach teamrig: the AI CLI started teamrig's processes with the PATH it had, so a program
 * installed since is seen only after it restarts; with no AI CLI known, a new terminal reads the new PATH.
 */
function restartStep(host: string | undefined): string {
  return host === undefined ? 'open a new terminal' : `restart ${host}`;
}

/** One plain line: what is wrong, then how to fix it. */
export function describeRequirement(problem: RequirementProblem, words: RequirementWords): string {
  const { command } = words;
  const restart = restartStep(words.host);
  switch (problem.kind) {
    case 'git-missing':
      return `git is not installed or not on PATH, and ${command} needs it: install it from git-scm.com, then ${restart}.`;
    case 'git-old':
      return `git ${problem.running} is older than ${command} needs (${versionText(MIN_GIT)} or later): install a newer git from git-scm.com, then ${restart}.`;
    case 'host-old':
      return `${problem.host} ${problem.running} is older than ${command} needs (${problem.minimum} or later): run ${problem.update}, then ${restartStep(problem.host)}.`;
    case 'node-old':
      return `Node.js ${problem.running} is older than ${command} supports (${versionText(MIN_NODE)} or later): install the current LTS from nodejs.org, then ${restart}.`;
    case 'node-insecure':
      return `Node.js ${problem.running} misses the security fixes of ${problem.fixed} (${problem.released}): let running turns and queued steps end, install Node.js ${problem.fixed} or a later release of its line from nodejs.org, then ${restart}.`;
    case 'check-failed':
      return `The ${command} check for ${problem.requirement} failed (${problem.reason}).`;
  }
}
