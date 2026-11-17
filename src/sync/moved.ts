import type { HostRepoName, Renamable, RepoRenames } from '../issues/host.ts';
import type { HostIssue } from '../issues/issue.ts';
import { refTarget } from '../issues/links.ts';
import type { Task } from '../register/fold.ts';
import { issueRef, type ImportRules, type ImportTracker } from './map.ts';
import { importedTasks, linkedRefs, planSync } from './plan.ts';

/**
 * The repositories, other than the `listed` ones, that the team's tasks hold refs under with a number of `numbers`
 * (the issues a sync would add): names a listed repository may have had before it was renamed or moved, which keep
 * their issue numbers. In lowercase, as the host matches them.
 */
export function formerNames(tasks: readonly Task[], listed: readonly string[], numbers: ReadonlySet<number>): string[] {
  const names = new Set<string>();
  for (const task of tasks) {
    const target = refTarget(task);
    if (target !== undefined && numbers.has(target.number) && !listed.includes(target.repo)) {
      names.add(target.repo);
    }
  }
  return [...names];
}

/**
 * `tasks` with each ref under a former name read as under the listed repository it moved to (`moved`: former name to
 * listed name), so an issue matches the task that held it before the move.
 */
export function underNewNames(tasks: readonly Task[], moved: ReadonlyMap<string, string>): Task[] {
  return tasks.map((task) => {
    const target = refTarget(task);
    const now = target === undefined ? undefined : moved.get(target.repo);
    return target === undefined || now === undefined ? task : { ...task, ref: issueRef(now, target.number) };
  });
}

/** The former names now `repo` goes by, or the read that failed. */
export type MovedRead = { readonly kind: 'read'; readonly moved: ReadonlyMap<string, string> } | { readonly kind: 'failed'; readonly reason: string };

/**
 * Which of `formers` the tracker now knows as `repo`, each read once a run: `names` keeps every answer, so a former
 * name met again for another repository costs no second read. A read that fails fails the whole answer, as an issue
 * the sync cannot tell from one a task holds must not be added.
 */
export async function movedInto(renames: RepoRenames, repo: string, formers: readonly string[], names: Map<string, HostRepoName>): Promise<MovedRead> {
  const moved = new Map<string, string>();
  for (const former of formers) {
    const name = names.get(former) ?? (await renames.repoName(repo, former));
    names.set(former, name);
    if (name.kind === 'failed') {
      return { kind: 'failed', reason: `reading whether ${former} is now ${repo}: ${name.reason}` };
    }
    if (name.kind === 'found' && name.name.toLowerCase() === repo) {
      moved.set(former, repo);
    }
  }
  return { kind: 'read', moved };
}

/**
 * One line per former name now `repo`: how many tasks still hold refs under it, and that `teamrig refs apply` points
 * them at the new name.
 */
export function movedLines(repo: string, moved: ReadonlyMap<string, string>, tasks: readonly Task[]): string[] {
  return [...moved.keys()].map((former) => {
    const held = tasks.filter((task) => refTarget(task)?.repo === former).length;
    return `MOVED ${former} is now ${repo}: its issues match the ${held} task(s) holding refs under ${former}; teamrig refs apply points them at ${repo}`;
  });
}

/** What a repository's issues are matched against: the repository, its issues as read, the tasks, and the repositories the team lists. */
export interface RepoRead {
  readonly repo: string;
  readonly issues: readonly HostIssue[];
  readonly tasks: readonly Task[];
  readonly listed: readonly string[];
}

/** The tasks a repository's issues are planned against (refs under a former name read as the repository's) and its MOVED lines; or a read that failed. */
export type MovedMatch = { readonly kind: 'matched'; readonly tasks: readonly Task[]; readonly lines: readonly string[] } | { readonly kind: 'failed'; readonly reason: string };

/**
 * The tasks to plan a repository's issues against. Only when a plan of every issue read would add one whose number a
 * task holds under a repository the team does not list is that name read (movedInto); when it is the repository now,
 * those tasks are matched as under it, so a renamed or moved repository adds no second task for an issue the team
 * holds. Every issue is planned, not the import scope's alone, so a scope cut later never hides a task's old name. A
 * run that would add nothing, or a tracker without the renames capability, reads nothing more and takes each name as
 * it stands.
 */
export async function matchMoved(tracker: Renamable, read: RepoRead, rules: ImportRules, on: ImportTracker, names: Map<string, HostRepoName>): Promise<MovedMatch> {
  const { repo, issues, tasks, listed } = read;
  const kept: MovedMatch = { kind: 'matched', tasks, lines: [] };
  if (tracker.renames === undefined) {
    return kept;
  }
  const first = planSync(issues, importedTasks(tasks, on.source), rules, on, linkedRefs(tasks));
  const adding = new Set(first.steps.flatMap((step) => (step.kind === 'add' ? [step.ref] : [])));
  const numbers = new Set(issues.filter((issue) => adding.has(issueRef(issue.repo, issue.number))).map((issue) => issue.number));
  const formers = formerNames(tasks, listed, numbers);
  if (formers.length === 0) {
    return kept;
  }
  const moves = await movedInto(tracker.renames, repo, formers, names);
  if (moves.kind === 'failed') {
    return moves;
  }
  if (moves.moved.size === 0) {
    return kept;
  }
  return { kind: 'matched', tasks: underNewNames(tasks, moves.moved), lines: movedLines(repo, moves.moved, tasks) };
}
