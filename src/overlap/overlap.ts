import type { AreaMap } from '../config/areas.ts';
import type { Task } from '../register/fold.ts';

/**
 * Other live work in the same area or files as a task (T3190): two sessions changing one file, or one area, at once
 * conflict, and naming it before work goes on lets their owners agree which goes first. A task's files are what its
 * branches change (task-files.ts); its areas are the `github.areaPaths` labels that hold one of them.
 */

/** The paths one branch of a task changes, in the repository GitHub names `owner/name`. */
export interface WorkFiles {
  readonly repo: string;
  readonly paths: readonly string[];
}

/** The task fields an overlap reads. */
export type OverlapTask = Pick<Task, 'id' | 'owner' | 'status' | 'after' | 'waits'>;

/** Another task sharing files or areas with the one asked about: the files both change and the areas both touch. */
export interface Overlap<T extends OverlapTask = OverlapTask> {
  readonly task: T;
  /** `owner/name:path` for each file both change. */
  readonly files: readonly string[];
  readonly areas: readonly string[];
}

/** How many shared files a line names before it counts the rest. */
const SHOWN_FILES = 3;

/** The files and areas two tasks share, as one line names them: `files a, b, c and 2 more; areas x`. */
export function sharedText(overlap: Pick<Overlap, 'files' | 'areas'>): string {
  const parts: string[] = [];
  if (overlap.files.length > 0) {
    const more = overlap.files.length - SHOWN_FILES;
    parts.push(`files ${overlap.files.slice(0, SHOWN_FILES).join(', ')}${more > 0 ? ` and ${more} more` : ''}`);
  }
  if (overlap.areas.length > 0) {
    parts.push(`areas ${overlap.areas.join(', ')}`);
  }
  return parts.join('; ');
}

/** Whether one of the two tasks plans after the other or waits on it: their owners have agreed an order. */
export function haveOrder(a: OverlapTask, b: OverlapTask): boolean {
  const follows = (later: OverlapTask, first: OverlapTask): boolean =>
    later.after.includes(first.id) || later.waits.some((wait) => wait.kind === 'task' && wait.id === first.id);
  return follows(a, b) || follows(b, a);
}

/** Each changed file once, as `owner/name:path` with the repository in lowercase. */
function fileKeys(work: readonly WorkFiles[]): Set<string> {
  return new Set(work.flatMap((files) => files.paths.map((path) => `${files.repo.toLowerCase()}:${path}`)));
}

function areaSet(work: readonly WorkFiles[], areas: AreaMap): Set<string> {
  return new Set(work.flatMap((files) => files.paths.flatMap((path) => areas.areasOf(files.repo, path))));
}

/**
 * The tasks of `others` that share a file or an area with `task`, with no agreed order between them, in the order
 * given. A task with no files shares nothing.
 */
export function overlapsOf<T extends OverlapTask>(task: OverlapTask, others: Iterable<T>, filesOf: ReadonlyMap<string, readonly WorkFiles[]>, areas: AreaMap): Overlap<T>[] {
  const own = filesOf.get(task.id) ?? [];
  const ownFiles = fileKeys(own);
  const ownAreas = areaSet(own, areas);
  if (ownFiles.size === 0) {
    return [];
  }
  const found: Overlap<T>[] = [];
  for (const other of others) {
    if (other.id === task.id || haveOrder(task, other)) {
      continue;
    }
    const theirs = filesOf.get(other.id) ?? [];
    const files = [...fileKeys(theirs)].filter((key) => ownFiles.has(key));
    const shared = [...areaSet(theirs, areas)].filter((label) => ownAreas.has(label));
    if (files.length > 0 || shared.length > 0) {
      found.push({ task: other, files, areas: shared });
    }
  }
  return found;
}
