import { AreaMap } from '../../config/areas.ts';
import { teamPlace } from '../../delivery/places.ts';
import { overlapsOf, type Overlap } from '../../overlap/overlap.ts';
import { taskFilesOf } from '../../overlap/task-files.ts';
import type { Task } from '../../register/fold.ts';
import type { TaskStatus } from '../../register/model.ts';
import type { CliRuntime } from '../runtime.ts';
import { tellLine, type Team } from './register-team.ts';

/** The statuses whose work is still open on a branch: a verifying task's change has landed. */
const OPEN_WORK: ReadonlySet<TaskStatus> = new Set(['open', 'in-progress', 'waiting']);

/** How many shared files a line names before it counts the rest. */
const SHOWN_FILES = 3;

/** The files and areas two tasks share, as one line names them. */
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

/**
 * When `task` goes in-progress (T3190): a NOTE naming each other task with open work in the same files or areas and no
 * agreed order, read from the branches named for each in every `delivery.repos` worktree; at its first start (from
 * open) each such task's owner other than the caller also gets one inbox line, so both owners agree which goes first
 * before their changes meet. A repository or worktree that cannot be read is a WARN; the status is written either way.
 */
export async function noteOverlaps(runtime: CliRuntime, team: Team, by: string, task: Task, before: Task | null): Promise<void> {
  const repos = Object.entries(team.config.delivery.repos).map(([name, config]) => ({ name, mainDir: teamPlace(team.paths, config.mainCheckout) }));
  if (repos.length === 0) {
    return;
  }
  const { state } = await team.register.snapshot();
  const others = [...state.tasks.values()].filter((other) => other.id !== task.id && OPEN_WORK.has(other.status));
  const { files, unread } = taskFilesOf(repos, new Set([task.id, ...others.map((other) => other.id)]), runtime.taskFiles);
  for (const problem of unread) {
    runtime.out.stderr(`WARN overlap with ${task.id} not read for ${problem}`);
  }
  const first = before === null || before.status === 'open';
  for (const overlap of overlapsOf(task, others, files, new AreaMap(team.config.github))) {
    const { id, owner } = overlap.task;
    const shared = sharedText(overlap);
    runtime.out.stderr(`NOTE ${task.id} shares ${shared} with ${id} (owner ${owner}); agree an order: one sets --after on the other, or waits on it`);
    if (first && owner !== by) {
      await tellLine(runtime, team, by, owner, `${task.id} (${task.owner}) started and shares ${shared} with your ${id}; agree an order with ${task.owner}: one sets --after on the other, or waits on it`, `${owner} was not told of the overlap with ${id}`);
    }
  }
}
