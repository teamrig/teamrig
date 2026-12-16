import { AreaMap, type AreaConfig } from '../../config/areas.ts';
import type { KitConfig } from '../../config/types.ts';
import type { TeamPaths } from '../../core/home.ts';
import { overlapFlags } from '../../overlap/overlap-flags.ts';
import { OPEN_WORK, overlapsOf, sharedText, sharingWork, type Overlap, type WorkFiles } from '../../overlap/overlap.ts';
import { CommittedPathsCache } from '../../overlap/committed-cache.ts';
import { taskFilesOf, teamReposOf, type TaskFiles, type TaskFilesAsk, type TaskRepo } from '../../overlap/task-files.ts';
import type { Flag } from '../../register/check.ts';
import type { Task } from '../../register/fold.ts';
import type { CliRuntime } from '../runtime.ts';
import { tellLine, type Team } from './register-team.ts';

/** No task's uncommitted paths: a check or an intake reads only what is committed, a start only its own task's worktree. */
const COMMITTED_ONLY: ReadonlySet<string> = new Set();

/**
 * `taskFilesOf` over the team's cache of committed paths in `paths.taskFilesCache`, written back when it changed. The
 * cache only saves git reads: one that cannot be written is a WARN, and the next read does those git reads again.
 */
async function readTaskFiles(runtime: Pick<CliRuntime, 'taskFiles' | 'files' | 'out'>, paths: Pick<TeamPaths, 'taskFilesCache'>, repos: readonly TaskRepo[], ask: TaskFilesAsk): Promise<TaskFiles> {
  const cache = CommittedPathsCache.parse(await runtime.files.read(paths.taskFilesCache));
  const found = taskFilesOf(repos, ask, runtime.taskFiles, cache);
  if (cache.changed) {
    try {
      await runtime.files.write(paths.taskFilesCache, cache.format());
    } catch (error) {
      runtime.out.stderr(`WARN the cache of task files was not written: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return found;
}

/**
 * The OVERLAP flags of a team's in-progress tasks (overlap-flags.ts), read from the branches named for each in the
 * worktrees of its `delivery.repos`. A repository or worktree it cannot read gives no flag: each start warns of it.
 */
export async function teamOverlapFlags(runtime: Pick<CliRuntime, 'taskFiles' | 'files' | 'out'>, config: Pick<KitConfig, 'delivery'> & AreaConfig, paths: Pick<TeamPaths, 'home' | 'taskFilesCache'>, tasks: readonly Task[]): Promise<Flag[]> {
  const started = tasks.filter((task) => task.status === 'in-progress');
  if (started.length < 2) {
    return [];
  }
  const { files } = await readTaskFiles(runtime, paths, teamReposOf(config.delivery.repos, paths), { ids: new Set(started.map((task) => task.id)), withUncommitted: COMMITTED_ONLY });
  return overlapFlags(started, files, AreaMap.of(config));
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
  const { files, unread } = await readTaskFiles(runtime, team.paths, repos, { ids: new Set(open.map((task) => task.id)), withUncommitted: COMMITTED_ONLY });
  for (const problem of unread) {
    runtime.out.stderr(`WARN open work not read for ${problem}`);
  }
  return sharingWork(work, open, files, AreaMap.of(team.config));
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
  // Only the starting task's own worktree is read for uncommitted work: the others' would cost a `git status` each.
  const ask = { ids: new Set([task.id, ...others.map((other) => other.id)]), withUncommitted: new Set([task.id]) };
  const { files, unread } = await readTaskFiles(runtime, team.paths, repos, ask);
  for (const problem of unread) {
    runtime.out.stderr(`WARN overlap with ${task.id} not read for ${problem}`);
  }
  const first = before === null || before.status === 'open';
  for (const overlap of overlapsOf(task, others, files, AreaMap.of(team.config))) {
    const { id, owner } = overlap.task;
    const shared = sharedText(overlap);
    runtime.out.stderr(`NOTE ${task.id} shares ${shared} with ${id} (owner ${owner}); agree an order: one sets --after on the other, or waits on it`);
    if (first && owner !== by) {
      await tellLine(runtime, team, by, owner, `${task.id} (${task.owner}) started and shares ${shared} with your ${id}; agree an order with ${task.owner}: one sets --after on the other, or waits on it`, `${owner} was not told of the overlap with ${id}`);
    }
  }
}
