import type { HeldRun, HeldRunApproval, IssueTarget } from '../issues/host.ts';
import { targetText } from '../issues/host.ts';
import { reviewPathMatcher } from '../push-guard/review-paths.ts';

/**
 * The paths beside the host's own CI paths (HeldRunApproval.ciPaths) whose change keeps `pr run-approve` from
 * approving a pull request's held runs, whatever the team adds: the package manifests, lockfiles and registry settings
 * an install in CI runs code from. Globs as review paths read them (push-guard/review-paths.ts): one with no slash
 * names a file at any depth, case ignored.
 */
export const RUN_APPROVE_REFUSE_PATHS: readonly string[] = [
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  '.npmrc',
  '.yarnrc*',
  '.pnpmfile.cjs',
];

/** A head as a person names it: 7 to 40 hex digits, a prefix of the full sha. */
const HEAD_PREFIX = /^[0-9a-f]{7,40}$/iu;

/** Whether `text` names a commit as `approveHeldRuns` takes a head: 7 to 40 hex digits, in any case. */
export function isHeadPrefix(text: string): boolean {
  return HEAD_PREFIX.test(text);
}

/** Each of `paths` that one of `globs` covers, in the order of `paths`, each once. */
export function refusedFiles(paths: readonly string[], globs: readonly string[]): string[] {
  const matchers = globs.map(reviewPathMatcher);
  return [...new Set(paths.filter((path) => matchers.some((matches) => matches(path))))];
}

/** How `approveHeldRuns` ended: approved (with the held runs of that head left as not its own), refused unwritten, or failed after approving `approved`. */
export type RunApproveEnd =
  | { readonly kind: 'approved'; readonly head: string; readonly runs: readonly HeldRun[]; readonly passed: number }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'failed'; readonly reason: string; readonly approved: readonly HeldRun[] };

/** `n` things as one word or a count: "a file" or "3 files". */
function counted(n: number, one: string, many: string): string {
  return n === 1 ? `a ${one}` : `${n} ${many}`;
}

/**
 * Approves the runs of pull request `target` that the code host holds for a maintainer, as it holds an outside
 * author's (T3200), once it is open, its head is the commit `head` names (a prefix of 7 to 40 hex digits), every file
 * it changes was read as a plain path and none is a refused path (the host's `ciPaths`, RUN_APPROVE_REFUSE_PATHS and
 * `extraPaths`, a renamed file by its earlier path too) and at least one run waits. Only a run of that exact head from
 * the pull request's own head repository that is not privileged is approved: a privileged run would run with the
 * repository's secrets, which a pull request's author must never reach. A run that fails to approve stops the rest,
 * naming those approved before it.
 */
export async function approveHeldRuns(host: HeldRunApproval, target: IssueTarget, head: string, extraPaths: readonly string[]): Promise<RunApproveEnd> {
  const shown = targetText(target);
  if (!isHeadPrefix(head)) {
    return { kind: 'refused', reason: `${head} is no commit id: name the pull request's head by 7 to 40 hex digits` };
  }
  const read = await host.heldRunPull(target);
  if (read.kind === 'failed') {
    return { kind: 'failed', reason: read.reason, approved: [] };
  }
  if (read.kind === 'missing') {
    return { kind: 'refused', reason: `the code host shows no pull request ${shown}` };
  }
  const pull = read.pull;
  if (!pull.open) {
    return { kind: 'refused', reason: `${shown} is closed: a closed pull request's runs are not approved` };
  }
  if (!pull.head.startsWith(head.toLowerCase())) {
    return { kind: 'refused', reason: `${shown}'s head is ${pull.head.slice(0, 12)} now, not ${head}: read its new commits, then name that head` };
  }
  if (pull.headRepo === undefined) {
    return { kind: 'refused', reason: `the repository ${shown}'s head comes from is gone, so no run can be matched to it` };
  }
  if (pull.changedFiles > host.filesMax) {
    return { kind: 'refused', reason: `${shown} changes ${pull.changedFiles} files, more than the ${host.filesMax} the code host lists, so they cannot all be checked: approve its runs on the host by hand, or not at all` };
  }
  const files = await host.allPullFiles(target, pull.changedFiles);
  if (files.kind === 'failed') {
    return { kind: 'failed', reason: files.reason, approved: [] };
  }
  if (files.leftOut > 0) {
    return { kind: 'refused', reason: `${shown} changes ${counted(files.leftOut, 'file', 'files')} whose name is no plain path, which cannot be checked: approve its runs on the host by hand, or not at all` };
  }
  if (files.listed !== pull.changedFiles) {
    return { kind: 'failed', reason: `the code host listed ${files.listed} of the ${pull.changedFiles} files ${shown} changes, so they cannot all be checked`, approved: [] };
  }
  const hits = refusedFiles(files.paths, [...host.ciPaths, ...RUN_APPROVE_REFUSE_PATHS, ...extraPaths]);
  if (hits.length > 0) {
    const them = hits.length === 1 ? 'it' : 'them';
    return { kind: 'refused', reason: `${shown} changes ${counted(hits.length, 'file', 'files')} its CI would run as the pull request wrote ${them} (${hits.join(', ')}): read ${them}, then approve its runs on the host by hand, or not at all` };
  }
  const held = await host.heldRuns(target.repo, pull.head);
  if (held.kind === 'failed') {
    return { kind: 'failed', reason: held.reason, approved: [] };
  }
  const runs = held.runs.filter((run) => run.head === pull.head && run.headRepo === pull.headRepo && !run.privileged);
  if (runs.length === 0) {
    const other = held.runs.length === 0 ? '' : ` (${counted(held.runs.length, 'held run', 'held runs')} of that commit ${held.runs.length === 1 ? 'is' : 'are'} left: privileged, or not the pull request's own)`;
    return { kind: 'refused', reason: `no run of ${shown} at head ${pull.head.slice(0, 12)} waits for approval${other}` };
  }
  const approved: HeldRun[] = [];
  for (const run of runs) {
    const end = await host.approveRun(target.repo, run.id);
    if (end.kind === 'failed') {
      return { kind: 'failed', reason: end.reason, approved };
    }
    approved.push(run);
  }
  return { kind: 'approved', head: pull.head, runs: approved, passed: held.runs.length - runs.length };
}
