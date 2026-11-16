import { AreaMap } from '../../config/areas.ts';
import type { KitConfig } from '../../config/types.ts';
import type { TeamPaths } from '../../core/home.ts';
import { overlapFlags } from '../../overlap/overlap-flags.ts';
import { OPEN_WORK, overlapsOf, sharedText, sharingWork, type Overlap, type WorkFiles } from '../../overlap/overlap.ts';
import { taskFilesOf, teamReposOf } from '../../overlap/task-files.ts';
import type { Flag } from '../../register/check.ts';
import type { Task } from '../../register/fold.ts';
import type { CliRuntime } from '../runtime.ts';
import { tellLine, type Team } from './register-team.ts';

/**
 * The OVERLAP flags of a team's in-progress tasks (overlap-flags.ts), read from the branches named for each in the
 * worktrees of its `delivery.repos`. A repository or worktree it cannot read gives no flag: each start warns of it.
 */
export function teamOverlapFlags(runtime: Pick<CliRuntime, 'taskFiles'>, config: Pick<KitConfig, 'delivery' | 'github'>, paths: Pick<TeamPaths, 'home'>, tasks: readonly Task[]): Flag[] {
  const started = tasks.filter((task) => task.status === 'in-progress');
  if (started.length < 2) {
    return [];
  }
  const { files } = taskFilesOf(teamReposOf(config.delivery.repos, paths), new Set(started.map((task) => task.id)), runtime.taskFiles);
  return overlapFlags(started, files, new AreaMap(config.github));
}

/**
 * The team's tasks with open work sharing a file or an area with `work` (an outside pull request's paths), read from
 * the branches named for each in the worktrees of its `delivery.repos`; none with no delivery repos. A repository or
 * worktree it cannot read is a WARN.
 */
export async function openWorkSharing(runtime: CliRuntime, team: Team, work: readonly WorkFiles[]): Promise<Overlap<Task>[]> {
  const repos = teamReposOf(team.config.delivery.repos, team.paths);
  if (repos.length === 0) {
    return [];
  }
  const { state } = await team.register.snapshot();
  const open = [...state.tasks.values()].filter((task) => OPEN_WORK.has(task.status));
  const { files, unread } = taskFilesOf(repos, new Set(open.map((task) => task.id)), runtime.taskFiles);
  for (const problem of unread) {
    runtime.out.stderr(`WARN open work not read for ${problem}`);
  }
  return sharingWork(work, open, files, new AreaMap(team.config.github));
}

/**
 * When `task` goes in-progress (T3190): a NOTE naming each other task with open work in the same files or areas and no
 * agreed order, read from the branches named for each in every `delivery.repos` worktree; at its first start (from
 * open) each such task's owner other than the caller also gets one inbox line, so both owners agree which goes first
 * before their changes meet. A repository or worktree that cannot be read is a WARN; the status is written either way.
 */
export async function noteOverlaps(runtime: CliRuntime, team: Team, by: string, task: Task, before: Task | null): Promise<void> {
  const repos = teamReposOf(team.config.delivery.repos, team.paths);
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
