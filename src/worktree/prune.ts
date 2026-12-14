import { dirname, join } from 'node:path';
import { errorMessage } from '../core/guards.ts';
import type { HostBranchPulls } from '../issues/host.ts';
import type { PullState } from '../issues/pull.ts';
import { bundleName, deleteLandedBranch, type PlannedBranch } from './branch-delete.ts';
import type { WorktreeFiles } from './files.ts';
import type { LocalBranch, LoggedCommit, WorktreeEntry, WorktreeGit } from './git.ts';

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
 * worktree, a branch with a commit whose subject the base lacks, and one git cannot place on the base's history. The
 * branches on origin are judged by the same steps (judgeBranches) from their remote-tracking refs (T6932, below).
 */

/** Why a branch is kept, in the order a summary counts them. */
const KEEP_ORDER = ['base', 'protected', 'checked-out', 'open-pull', 'pulls-unread', 'unlanded', 'subject-only', 'no-archive', 'no-shared-history'] as const;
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

/** A branch with no commit off its base: it goes as it is. */
const AS_IS = { kind: 'as-is' } as const;

/**
 * What happens to one branch that is neither the base nor checked out: deleted as is, kept, or matched by subject for
 * its patches to settle. The base commits searched for a subject are those listed before the oldest fork, newest first
 * in topological order: every commit built on it, so every commit that can have landed the branch's work (and, where
 * the base merged a side line, a few beside it, whose patch must still match).
 */
function decide(branch: LocalBranch, offBase: ReadonlyMap<string, LoggedCommit>, index: BaseIndex): typeof AS_IS | KeepReason | SubjectMatch {
  const { own, forks } = ownHistory(branch.tip, offBase);
  if (own.length === 0) {
    return AS_IS;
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

function isSubjectMatch(outcome: typeof AS_IS | KeepReason | SubjectMatch): outcome is SubjectMatch {
  return typeof outcome !== 'string' && 'commits' in outcome;
}

/**
 * One branch judged by its commits: its work on the base (with no commit off it, or each commit's subject and patch
 * there, `bySubject`), or kept and why.
 */
export type Judgement =
  | { readonly kind: 'landed'; readonly branch: LocalBranch; readonly bySubject: boolean }
  | { readonly kind: 'kept'; readonly branch: LocalBranch; readonly why: KeepReason };

/** The commits branches hold off their base, and the base's own history, as git read them for all branches at once. */
export interface BranchHistory {
  readonly offBase: readonly LoggedCommit[];
  readonly baseLog: readonly LoggedCommit[];
}

/**
 * Judges each of `branches`, by name, against the base: `first` keeps a branch before its commits are read (the base
 * itself, one checked out). The patches every subject match needs, its own commits' and their twins' on the base,
 * are read once for all; undefined when git cannot read them.
 */
export function judgeBranches(
  git: Pick<WorktreeGit, 'patchIds'>,
  dir: string,
  branches: readonly LocalBranch[],
  history: BranchHistory,
  first: (branch: LocalBranch) => KeepReason | undefined,
): Judgement[] | undefined {
  const commits = new Map(history.offBase.map((commit) => [commit.id, commit]));
  const index = baseIndex(history.baseLog);
  const decided = [...branches]
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((branch) => ({ branch, first: first(branch) ?? decide(branch, commits, index) }));
  const patchIds = new Set(decided.flatMap(({ first: outcome }) => (isSubjectMatch(outcome) ? outcome.commits.flatMap(({ id, twins }) => [id, ...twins]) : [])));
  const patches = patchIds.size === 0 ? new Map<string, string>() : git.patchIds(dir, [...patchIds]);
  if (patches === undefined) {
    return undefined;
  }
  return decided.map(({ branch, first: outcome }): Judgement => {
    if (typeof outcome === 'string') {
      return { kind: 'kept', branch, why: outcome };
    }
    if (isSubjectMatch(outcome)) {
      return landedByPatch(outcome, patches) ? { kind: 'landed', branch, bySubject: true } : { kind: 'kept', branch, why: 'subject-only' };
    }
    return { kind: 'landed', branch, bySubject: false };
  });
}

/** The base the request names, else the one origin/HEAD names; or why there is none git can take. */
function baseOf(git: WorktreeGit, mainDir: string, given: string | undefined): { readonly base: string } | { readonly refused: string } {
  const base = given ?? git.defaultBase(mainDir);
  if (base === undefined) {
    return { refused: 'origin/HEAD names no branch: give the branch work lands on with --base <ref>' };
  }
  if (base.startsWith('-')) {
    return { refused: `--base ${base} reads as an option to git: give a branch or ref name` };
  }
  return { base };
}

/** Whether `name` is the branch `base` names, as `main` or `origin/main` names `main`. */
function isBaseBranch(name: string, base: string): boolean {
  return base === name || base.endsWith(`/${name}`);
}

/** Which local branches go and which stay, read before anything changes; refused when git cannot answer. */
export function planPrune(git: WorktreeGit, request: PruneRequest): PruneDecision {
  const found = baseOf(git, request.mainDir, request.base);
  if ('refused' in found) {
    return { kind: 'refused', reason: found.refused };
  }
  const { base } = found;
  const branches = git.localBranches(request.mainDir);
  const worktrees = git.worktrees(request.mainDir);
  const offBase = git.commitsOffBase(request.mainDir, base);
  const baseLog = git.baseLog(request.mainDir, base);
  if (branches === undefined || worktrees === undefined || offBase === undefined || baseLog === undefined) {
    return { kind: 'refused', reason: `git cannot list the branches, worktrees and history of ${request.mainDir} against ${base}: check that ${base} exists` };
  }
  const checkedOut = checkedOutIn(worktrees);
  const judged = judgeBranches(git, request.mainDir, branches, { offBase, baseLog }, (branch) => (isBaseBranch(branch.name, base) ? 'base' : checkedOut.has(branch.name) ? 'checked-out' : undefined));
  if (judged === undefined) {
    return { kind: 'refused', reason: `git cannot read the patches of the branches of ${request.mainDir} on ${base} by subject` };
  }
  const deletions: PlannedBranch[] = [];
  const kept: KeptBranch[] = [];
  for (const judgement of judged) {
    const { name, tip } = judgement.branch;
    if (judgement.kind === 'kept') {
      kept.push({ name, why: judgement.why });
    } else if (!judgement.bySubject) {
      deletions.push({ name, base });
    } else if (request.branchArchive === undefined) {
      kept.push({ name, why: 'no-archive' });
    } else {
      deletions.push({ name, base, bundle: join(request.branchArchive, bundleName(name, tip)) });
    }
  }
  return { kind: 'ready', plan: { mainDir: request.mainDir, base, deletions, kept } };
}

/** The branches checked out in any of `worktrees`. */
function checkedOutIn(worktrees: readonly WorktreeEntry[]): Set<string> {
  return new Set(worktrees.flatMap((entry) => (entry.branch === undefined ? [] : [entry.branch])));
}

const KEPT_TEXT: Readonly<Record<KeepReason, string>> = {
  base: 'the base itself',
  protected: 'protected [pushGuard.protectedBranches]',
  'open-pull': 'with an open pull request',
  'pulls-unread': 'whose pull requests could not be read',
  'checked-out': 'checked out in a worktree',
  unlanded: 'with a commit whose subject is not on the base',
  'subject-only': 'on the base by subject but not by patch',
  'no-archive': 'on the base by patch, with no team archive to save them in first',
  'no-shared-history': 'sharing no history with the base',
};

/** The counts a plan ends on: how many go, how many are saved first, and how many stay, by why. */
export function pruneSummary(plan: PrunePlan, done: boolean): string {
  return summaryOf(plan.base, plan.deletions, plan.kept, done);
}

/** `<label>: <n> branch(es) deleted (or to delete), <m> of them saved first; kept <k>: <count> <why>, ...`. */
function summaryOf(label: string, deletions: readonly { readonly bundle?: string }[], keptBranches: readonly KeptBranch[], done: boolean): string {
  const saved = deletions.filter((branch) => branch.bundle !== undefined).length;
  const kept = KEEP_ORDER.flatMap((why) => {
    const count = keptBranches.filter((branch) => branch.why === why).length;
    return count === 0 ? [] : [`${count} ${KEPT_TEXT[why]}`];
  });
  const verb = done ? 'deleted' : 'to delete';
  return `${label}: ${deletions.length} branch(es) ${verb}, ${saved} of them saved first; kept ${keptBranches.length}${kept.length === 0 ? '' : `: ${kept.join(', ')}`}`;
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

/**
 * The branches on the remote (T6932), pruned by the same rule from its remote-tracking refs after a fetch: a branch
 * whose work is on the base, or whose pull request merged or closed, goes; never one heading an open pull request,
 * the base, a protected branch or one checked out in a worktree. A branch whose pull requests the code host cannot
 * read is kept, as none can be shown to have no open one. A branch not on the base by ancestry is saved as a git
 * bundle first, as on the local side; a closed pull request's work most of all, which the base never took.
 */

/** Why a branch on the remote goes. */
export type RemoteWhy = 'landed' | 'merged' | 'closed';

/** A branch on the remote to delete: its name there, the tip it was judged at, why it goes, and the bundle it is saved to first. */
export interface PlannedRemoteBranch {
  readonly name: string;
  readonly tip: string;
  readonly why: RemoteWhy;
  readonly bundle?: string;
}

/** How the pull requests of the remote's branches are read: through the code host, or not, and why. */
export type PullLookup =
  | { readonly kind: 'host'; readonly read: (branches: readonly string[]) => Promise<HostBranchPulls> }
  | { readonly kind: 'none'; readonly why: string };

export interface RemotePruneRequest {
  readonly mainDir: string;
  /** The remote whose branches are read: origin, the one origin/HEAD names the base on. */
  readonly remote: string;
  readonly base: string | undefined;
  readonly branchArchive?: string;
  /** The team's protected branches [pushGuard.protectedBranches]: never deleted. */
  readonly protectedBranches: readonly string[];
  readonly pulls: PullLookup;
}

export interface RemotePlan {
  readonly mainDir: string;
  readonly remote: string;
  readonly base: string;
  readonly deletions: readonly PlannedRemoteBranch[];
  readonly kept: readonly KeptBranch[];
  /** Why no branch's pull requests were read, which keeps each branch that would otherwise be judged; undefined when they were. */
  readonly unread: string | undefined;
}

export type RemoteDecision = { readonly kind: 'ready'; readonly plan: RemotePlan } | { readonly kind: 'refused'; readonly reason: string };

/** The states of the pull requests each branch heads, or why they were not read. */
type PullStates = { readonly kind: 'read'; readonly states: ReadonlyMap<string, readonly PullState[]> } | { readonly kind: 'unread'; readonly why: string };

async function pullStatesOf(lookup: PullLookup, branches: readonly string[]): Promise<PullStates> {
  if (lookup.kind === 'none') {
    return { kind: 'unread', why: lookup.why };
  }
  if (branches.length === 0) {
    return { kind: 'read', states: new Map() };
  }
  const read = await lookup.read(branches);
  return read.kind === 'read' ? read : { kind: 'unread', why: read.reason };
}

/** What happens to one judged branch on the remote, by the pull requests it heads. */
function remoteOutcome(judgement: Judgement, pulls: PullStates, request: RemotePruneRequest): PlannedRemoteBranch | KeepReason {
  const { name, tip } = judgement.branch;
  if (pulls.kind === 'unread') {
    return 'pulls-unread';
  }
  const states = pulls.states.get(name);
  // A branch the read left out is one no read showed to head no open pull request.
  if (states === undefined) {
    return 'pulls-unread';
  }
  if (states.includes('open')) {
    return 'open-pull';
  }
  if (judgement.kind === 'landed' && !judgement.bySubject) {
    return { name, tip, why: 'landed' };
  }
  const why: RemoteWhy | undefined = judgement.kind === 'landed' ? 'landed' : states.includes('merged') ? 'merged' : states.includes('closed') ? 'closed' : undefined;
  if (why === undefined) {
    return judgement.kind === 'kept' ? judgement.why : 'unlanded';
  }
  if (request.branchArchive === undefined) {
    return 'no-archive';
  }
  return { name, tip, why, bundle: join(request.branchArchive, bundleName(`${request.remote}-${name}`, tip)) };
}

/**
 * Which branches on the remote go and which stay: fetched first (with --prune, so a branch deleted there is gone here
 * too), then read from the remote-tracking refs, then the pull requests of every branch not kept before its commits
 * count. Refused when the fetch or a read of git fails; nothing on the remote changes.
 */
export async function planRemotePrune(git: WorktreeGit, request: RemotePruneRequest): Promise<RemoteDecision> {
  const found = baseOf(git, request.mainDir, request.base);
  if ('refused' in found) {
    return { kind: 'refused', reason: found.refused };
  }
  const { base } = found;
  const fetched = git.fetchRemote(request.mainDir, request.remote);
  if (!fetched.ok) {
    return { kind: 'refused', reason: `cannot fetch ${request.remote} to read its branches: ${fetched.reason}` };
  }
  const branches = git.remoteBranches(request.mainDir, request.remote);
  const worktrees = git.worktrees(request.mainDir);
  const offBase = git.remoteCommitsOffBase(request.mainDir, request.remote, base);
  const baseLog = git.baseLog(request.mainDir, base);
  if (branches === undefined || worktrees === undefined || offBase === undefined || baseLog === undefined) {
    return { kind: 'refused', reason: `git cannot list the branches of ${request.remote} and their history against ${base}` };
  }
  const checkedOut = checkedOutIn(worktrees);
  const remoteDefault = git.defaultBase(request.mainDir);
  const protectedNames = new Set(request.protectedBranches);
  const first = (branch: LocalBranch): KeepReason | undefined =>
    isBaseBranch(branch.name, base) || (remoteDefault !== undefined && isBaseBranch(branch.name, remoteDefault))
      ? 'base'
      : protectedNames.has(branch.name)
        ? 'protected'
        : checkedOut.has(branch.name)
          ? 'checked-out'
          : undefined;
  const judged = judgeBranches(git, request.mainDir, branches, { offBase, baseLog }, first);
  if (judged === undefined) {
    return { kind: 'refused', reason: `git cannot read the patches of the branches of ${request.remote} on ${base} by subject` };
  }
  // A branch kept before its commits count (the base, protected, checked out) is never asked about.
  const asked = judged.filter((judgement) => judgement.kind === 'landed' || !FIRST_KEPT.has(judgement.why));
  const pulls = await pullStatesOf(request.pulls, asked.map((judgement) => judgement.branch.name));
  const deletions: PlannedRemoteBranch[] = [];
  const kept: KeptBranch[] = [];
  for (const judgement of judged) {
    const outcome = judgement.kind === 'kept' && FIRST_KEPT.has(judgement.why) ? judgement.why : remoteOutcome(judgement, pulls, request);
    if (typeof outcome === 'string') {
      kept.push({ name: judgement.branch.name, why: outcome });
    } else {
      deletions.push(outcome);
    }
  }
  const unread = pulls.kind === 'unread' && asked.length > 0 ? pulls.why : undefined;
  return { kind: 'ready', plan: { mainDir: request.mainDir, remote: request.remote, base, deletions, kept, unread } };
}

/** The reasons a branch is kept before its commits or pull requests count. */
const FIRST_KEPT: ReadonlySet<KeepReason> = new Set<KeepReason>(['base', 'protected', 'checked-out']);

const REMOTE_WHY_TEXT: Readonly<Record<RemoteWhy, string>> = {
  landed: 'its work is on the base',
  merged: 'its pull request merged',
  closed: 'its pull request closed',
};

/** The counts a remote plan ends on, as pruneSummary counts the local one, under the remote's name. */
export function remoteSummary(plan: RemotePlan, done: boolean): string {
  return summaryOf(`${plan.remote} against ${plan.base}`, plan.deletions, plan.kept, done);
}

/** One line per branch on the remote a dry run would delete, then why no pull request was read when none was. */
export function describeRemotePrune(plan: RemotePlan): string[] {
  const lines = plan.deletions.map((branch) =>
    branch.bundle === undefined
      ? `would delete ${plan.remote}/${branch.name}: ${REMOTE_WHY_TEXT[branch.why]}`
      : `would save ${plan.remote}/${branch.name} to ${branch.bundle}, then delete it: ${REMOTE_WHY_TEXT[branch.why]}`,
  );
  return plan.unread === undefined ? lines : [...lines, `${plan.remote}: no pull request was read (${plan.unread}), so every branch there is kept`];
}

/**
 * Deletes each planned branch on the remote in turn, saving it first when it has a bundle, telling each; a failure is
 * told and the rest go on, and a branch whose save failed is kept. How many failed.
 */
export async function applyRemotePrune(plan: RemotePlan, ports: PrunePorts, tell: (line: string) => void): Promise<number> {
  let failed = 0;
  for (const branch of plan.deletions) {
    const failure = await deleteRemote(ports, plan, branch);
    if (failure !== undefined) {
      failed += 1;
      tell(`FAILED ${failure}`);
    } else {
      tell(branch.bundle === undefined ? `deleted ${plan.remote}/${branch.name}` : `saved ${plan.remote}/${branch.name} to ${branch.bundle}, then deleted it`);
    }
  }
  return failed;
}

async function deleteRemote(ports: PrunePorts, plan: RemotePlan, branch: PlannedRemoteBranch): Promise<string | undefined> {
  const name = `${plan.remote}/${branch.name}`;
  if (branch.bundle !== undefined) {
    try {
      await ports.files.makeFolder(dirname(branch.bundle));
    } catch (error) {
      return `cannot make ${dirname(branch.bundle)} to save ${name} in: ${errorMessage(error)}; the branch is kept`;
    }
    const saved = ports.git.bundleRemote(plan.mainDir, plan.remote, branch.name, plan.base, branch.bundle);
    if (!saved.ok) {
      return `cannot save ${name} to ${branch.bundle}: ${saved.reason}; the branch is kept`;
    }
  }
  const deleted = ports.git.deleteRemoteBranch(plan.mainDir, plan.remote, branch.name, branch.tip);
  return deleted.ok ? undefined : `git push --delete ${name}: ${deleted.reason}`;
}

/** A repository's branches that look landed, as BRANCH-LEFTOVER counts them: how many, and the base they look landed on. */
export interface LeftoverCount {
  readonly base: string;
  readonly count: number;
}

/**
 * How many branches of the repository at `mainDir`, local and on origin as last fetched, look landed on the base
 * origin/HEAD names: no commit off it, or each commit's subject on it (T6932). Cheap enough for every `check`: git's
 * refs and two history reads each side, no fetch and no patch read, so it counts a branch prune may still keep by patch.
 * The base, a protected branch and one checked out in a worktree never count. Undefined when git cannot tell.
 */
export function leftoverCount(git: WorktreeGit, mainDir: string, protectedBranches: readonly string[], remote: string): LeftoverCount | undefined {
  const base = git.defaultBase(mainDir);
  if (base === undefined || base.startsWith('-')) {
    return undefined;
  }
  const worktrees = git.worktrees(mainDir);
  const baseLog = git.baseLog(mainDir, base);
  const local = git.localBranches(mainDir);
  const localOff = git.commitsOffBase(mainDir, base);
  if (worktrees === undefined || baseLog === undefined || local === undefined || localOff === undefined) {
    return undefined;
  }
  // A repository with no origin, or none fetched, has no remote-tracking branch to count.
  const remoteBranches = git.remoteBranches(mainDir, remote) ?? [];
  const remoteOff = remoteBranches.length === 0 ? [] : git.remoteCommitsOffBase(mainDir, remote, base);
  if (remoteOff === undefined) {
    return undefined;
  }
  const index = baseIndex(baseLog);
  const skipped = new Set([...protectedBranches, ...checkedOutIn(worktrees)]);
  const looksLanded = (branches: readonly LocalBranch[], offBase: readonly LoggedCommit[]): number => {
    const commits = new Map(offBase.map((commit) => [commit.id, commit]));
    return branches.filter((branch) => {
      if (isBaseBranch(branch.name, base) || skipped.has(branch.name)) {
        return false;
      }
      const outcome = decide(branch, commits, index);
      return typeof outcome !== 'string';
    }).length;
  };
  return { base, count: looksLanded(local, localOff) + looksLanded(remoteBranches, remoteOff) };
}
