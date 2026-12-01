import { join } from 'node:path';
import { bundleName, deleteLandedBranch, type PlannedBranch } from './branch-delete.ts';
import type { WorktreeFiles } from './files.ts';
import type { LocalBranch, LoggedCommit, WorktreeGit } from './git.ts';

/**
 * `teamrig branch prune`: delete the local branches whose work is on the base (T4636). Three reads of git answer for
 * every branch at once (the local branches, the commits they hold that the base does not, the base's own history),
 * since a `git cherry` per branch takes about a second each and a long-lived repository holds hundreds of branches.
 *
 * A branch with no commit off the base (merged, or never committed to) goes as it is. A branch whose every commit
 * carries the patch of a base commit with its subject, one the base gained after the branch parted from it, as a rebase
 * merge leaves it, is saved as a git bundle first (worktree/branch-delete.ts) as a backstop, then deleted; without a
 * folder to save it in it is kept. A subject alone proves nothing (the lead, 12-01): generic ones such as
 * `build: rebuild the plugin dist` recur, so a branch on the base by subject but not by patch is kept. The patches are
 * read only for those branches and for the base commits sharing their subjects, so a patch the base took under a new
 * subject keeps its branch, which errs toward keeping. Kept always: the base's own branch, a branch checked out in any
 * worktree, a branch with a commit whose subject the base lacks, and one git cannot place on the base's history.
 */

/** Why a branch is kept, in the order a summary counts them. */
const KEEP_ORDER = ['base', 'checked-out', 'unlanded', 'subject-only', 'no-archive', 'no-shared-history'] as const;
export type KeepReason = (typeof KEEP_ORDER)[number];

export interface KeptBranch {
  readonly name: string;
  readonly why: KeepReason;
}

export interface PruneRequest {
  /** The main checkout of the repository, where git runs. */
  readonly mainDir: string;
  /** The branch work lands on; default the one `origin/HEAD` names. */
  readonly base: string | undefined;
  /** The folder a branch on its base by subject is saved to before its delete; undefined keeps such a branch. */
  readonly branchArchive?: string;
}

export interface PrunePlan {
  readonly mainDir: string;
  readonly base: string;
  /** The branches to delete, by name. */
  readonly deletions: readonly PlannedBranch[];
  /** The branches kept, by name, each with why. */
  readonly kept: readonly KeptBranch[];
}

export type PruneDecision = { readonly kind: 'ready'; readonly plan: PrunePlan } | { readonly kind: 'refused'; readonly reason: string };

export interface PrunePorts {
  readonly git: WorktreeGit;
  readonly files: WorktreeFiles;
}

/** The commits of one branch that its base lacks, and the base commits its history parts from. */
interface OwnHistory {
  readonly own: readonly LoggedCommit[];
  /** The ids of the base commits the branch is built on, where its history parts from the base's. */
  readonly forks: readonly string[];
}

/** Walks back from `tip` through the commits off the base: those it reaches are its own, the parents it reaches on the base its forks. */
function ownHistory(tip: string, offBase: ReadonlyMap<string, LoggedCommit>): OwnHistory {
  const own: LoggedCommit[] = [];
  const forks = new Set<string>();
  const seen = new Set<string>();
  const queue = [tip];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const commit = offBase.get(id);
    if (commit === undefined) {
      forks.add(id);
      continue;
    }
    own.push(commit);
    queue.push(...commit.parents);
  }
  return { own, forks: [...forks] };
}

/** A base commit that is no merge, and where it sits in the base's history (0 the newest). */
interface PlacedCommit {
  readonly id: string;
  readonly place: number;
}

/** The base's history read for subjects: where each commit sits, and the non-merge commits of each subject. */
interface BaseIndex {
  readonly place: ReadonlyMap<string, number>;
  readonly bySubject: ReadonlyMap<string, readonly PlacedCommit[]>;
}

function baseIndex(log: readonly LoggedCommit[]): BaseIndex {
  const place = new Map<string, number>();
  const bySubject = new Map<string, PlacedCommit[]>();
  log.forEach((commit, index) => {
    place.set(commit.id, index);
    if (commit.parents.length <= 1) {
      const same = bySubject.get(commit.subject) ?? [];
      same.push({ id: commit.id, place: index });
      bySubject.set(commit.subject, same);
    }
  });
  return { place, bySubject };
}

/** One commit of a branch, no merge, and the base commits with its subject that the base gained after the branch parted. */
interface SubjectTwins {
  readonly id: string;
  readonly twins: readonly string[];
}

/** A branch whose every commit has a subject the base gained after it parted: it goes only once each commit's patch is on the base too. */
interface SubjectMatch {
  readonly branch: LocalBranch;
  readonly commits: readonly SubjectTwins[];
}

/** The place of the oldest of `forks` in the base's history; undefined when there is none (a branch with a root of its own) or one is not there. */
function oldestPlace(forks: readonly string[], index: BaseIndex): number | undefined {
  let oldest: number | undefined;
  for (const fork of forks) {
    const place = index.place.get(fork);
    if (place === undefined) {
      return undefined;
    }
    oldest = oldest === undefined ? place : Math.max(oldest, place);
  }
  return oldest;
}

/**
 * What happens to one branch that is neither the base nor checked out: deleted as is, kept, or matched by subject for
 * its patches to settle. The base commits searched for a subject are those listed before the oldest fork, newest first
 * in topological order: every commit built on it, so every commit that can have landed the branch's work (and, where
 * the base merged a side line, a few beside it, whose patch must still match).
 */
function decide(branch: LocalBranch, base: string, offBase: ReadonlyMap<string, LoggedCommit>, index: BaseIndex): PlannedBranch | KeepReason | SubjectMatch {
  const { own, forks } = ownHistory(branch.tip, offBase);
  if (own.length === 0) {
    return { name: branch.name, base };
  }
  const oldestFork = oldestPlace(forks, index);
  if (oldestFork === undefined) {
    return 'no-shared-history';
  }
  const commits: SubjectTwins[] = [];
  // A merge commit brings in other commits, each judged on its own; its own subject says nothing.
  for (const commit of own.filter((one) => one.parents.length <= 1)) {
    const twins = (index.bySubject.get(commit.subject) ?? []).filter((twin) => twin.place < oldestFork).map((twin) => twin.id);
    if (twins.length === 0) {
      return 'unlanded';
    }
    commits.push({ id: commit.id, twins });
  }
  return { branch, commits };
}

/**
 * Whether each commit of `match` carries the patch of a base commit with its subject; one whose diff is empty, so with
 * no patch, changes nothing and counts as landed.
 */
function landedByPatch(match: SubjectMatch, patches: ReadonlyMap<string, string>): boolean {
  return match.commits.every(({ id, twins }) => {
    const patch = patches.get(id);
    return patch === undefined || twins.some((twin) => patches.get(twin) === patch);
  });
}

function isSubjectMatch(outcome: PlannedBranch | KeepReason | SubjectMatch): outcome is SubjectMatch {
  return typeof outcome !== 'string' && 'commits' in outcome;
}

/** What happens to a branch matched by subject, once its patches are read: saved first and deleted, or kept. */
function settle(match: SubjectMatch, request: PruneRequest, base: string, patches: ReadonlyMap<string, string>): PlannedBranch | KeepReason {
  if (!landedByPatch(match, patches)) {
    return 'subject-only';
  }
  if (request.branchArchive === undefined) {
    return 'no-archive';
  }
  return { name: match.branch.name, base, bundle: join(request.branchArchive, bundleName(match.branch.name, match.branch.tip)) };
}

/** Which local branches go and which stay, read before anything changes; refused when git cannot answer. */
export function planPrune(git: WorktreeGit, request: PruneRequest): PruneDecision {
  const base = request.base ?? git.defaultBase(request.mainDir);
  if (base === undefined) {
    return { kind: 'refused', reason: 'origin/HEAD names no branch: give the branch work lands on with --base <ref>' };
  }
  if (base.startsWith('-')) {
    return { kind: 'refused', reason: `--base ${base} reads as an option to git: give a branch or ref name` };
  }
  const branches = git.localBranches(request.mainDir);
  const worktrees = git.worktrees(request.mainDir);
  const offBase = git.commitsOffBase(request.mainDir, base);
  const baseLog = git.baseLog(request.mainDir, base);
  if (branches === undefined || worktrees === undefined || offBase === undefined || baseLog === undefined) {
    return { kind: 'refused', reason: `git cannot list the branches, worktrees and history of ${request.mainDir} against ${base}: check that ${base} exists` };
  }
  const checkedOut = new Set(worktrees.flatMap((entry) => (entry.branch === undefined ? [] : [entry.branch])));
  const commits = new Map(offBase.map((commit) => [commit.id, commit]));
  const index = baseIndex(baseLog);
  const decided = [...branches]
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((branch): { readonly branch: LocalBranch; readonly first: PlannedBranch | KeepReason | SubjectMatch } => ({
      branch,
      first: base === branch.name || base.endsWith(`/${branch.name}`) ? 'base' : checkedOut.has(branch.name) ? 'checked-out' : decide(branch, base, commits, index),
    }));
  // One read of the patches every subject match needs: its own commits' and their twins' on the base.
  const patchIds = new Set(decided.flatMap(({ first }) => (isSubjectMatch(first) ? first.commits.flatMap(({ id, twins }) => [id, ...twins]) : [])));
  const patches = patchIds.size === 0 ? new Map<string, string>() : git.patchIds(request.mainDir, [...patchIds]);
  if (patches === undefined) {
    return { kind: 'refused', reason: `git cannot read the patches of the branches of ${request.mainDir} on ${base} by subject` };
  }
  const deletions: PlannedBranch[] = [];
  const kept: KeptBranch[] = [];
  for (const { branch, first } of decided) {
    const outcome = isSubjectMatch(first) ? settle(first, request, base, patches) : first;
    if (typeof outcome === 'string') {
      kept.push({ name: branch.name, why: outcome });
    } else {
      deletions.push(outcome);
    }
  }
  return { kind: 'ready', plan: { mainDir: request.mainDir, base, deletions, kept } };
}

const KEPT_TEXT: Readonly<Record<KeepReason, string>> = {
  base: 'the base itself',
  'checked-out': 'checked out in a worktree',
  unlanded: 'with a commit whose subject is not on the base',
  'subject-only': 'on the base by subject but not by patch',
  'no-archive': 'on the base by patch, with no team archive to save them in first',
  'no-shared-history': 'sharing no history with the base',
};

/** The counts a plan ends on: how many go, how many are saved first, and how many stay, by why. */
export function pruneSummary(plan: PrunePlan, done: boolean): string {
  const saved = plan.deletions.filter((branch) => branch.bundle !== undefined).length;
  const kept = KEEP_ORDER.flatMap((why) => {
    const count = plan.kept.filter((branch) => branch.why === why).length;
    return count === 0 ? [] : [`${count} ${KEPT_TEXT[why]}`];
  });
  const verb = done ? 'deleted' : 'to delete';
  return `${plan.base}: ${plan.deletions.length} branch(es) ${verb}, ${saved} of them saved first; kept ${plan.kept.length}${kept.length === 0 ? '' : `: ${kept.join(', ')}`}`;
}

/** One line per branch a dry run would delete. */
export function describePrune(plan: PrunePlan): string[] {
  return plan.deletions.map((branch) => (branch.bundle === undefined ? `would delete ${branch.name}` : `would save ${branch.name} to ${branch.bundle}, then delete it`));
}

/** Deletes each planned branch in turn, telling each; a failure is told and the rest go on. How many failed. */
export async function applyPrune(plan: PrunePlan, ports: PrunePorts, tell: (line: string) => void): Promise<number> {
  let failed = 0;
  for (const branch of plan.deletions) {
    const failure = await deleteLandedBranch(ports, plan.mainDir, branch);
    if (failure !== undefined) {
      failed += 1;
      tell(`FAILED ${failure}`);
    } else {
      tell(branch.bundle === undefined ? `deleted ${branch.name}` : `saved ${branch.name} to ${branch.bundle}, then deleted it`);
    }
  }
  return failed;
}
