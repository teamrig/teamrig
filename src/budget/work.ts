import { isRightNow, priorityLevels } from '../config/priorities.ts';
import type { PriorityConfig } from '../config/types.ts';
import { splitAddress } from '../core/address.ts';
import type { Files } from '../core/files.ts';
import { isRecord, recordField } from '../core/guards.ts';
import { parseObject, recordVersion, VERSION_FIELD } from '../core/jsonl.ts';
import { readAudit } from '../exec/audit.ts';
import { awaitingReview, nextReviewClose } from '../exec/review.ts';
import { answerTo } from '../register/approval.ts';
import { isItemType, parseSizeBase, type SizeBase } from '../register/events.ts';
import type { Task } from '../register/fold.ts';
import { layoutPaths } from '../register/layout.ts';
import { BLOCKER_PRIORITY_ID, isTaskStatus, type TaskStatus } from '../register/model.ts';
import { likeTasksOf, type LikeTask } from '../register/ranking.ts';
import { JsonlEventLog } from '../register/store.ts';

/** The statuses whose tasks are a session's queued work: what it can work on now. */
const QUEUED: ReadonlySet<TaskStatus> = new Set<TaskStatus>(['open', 'in-progress']);

/** A session's queued work: its weight by priority id, so a short day can fund it in priority order. */
export type WorkByPriority = ReadonlyMap<number, number>;

/** A session's top queued task as `workWeights` weighs it. */
interface TopTask {
  readonly priority: number;
  readonly weight: number;
}

/**
 * Each session's queued work, the weight of its part of the team's daily budget: its top queued (open or in-progress)
 * task alone, weighed by its priority, p0 as many as there are levels (teamrig's p0 and the config's) and the last 1
 * (p0..p5: 6..1), under that priority's id. A priority the config does not list weighs 1; of two tasks that weigh the
 * same, the lower priority id is the top. A session works one task at a time, so how many it has queued does not raise
 * what it spends: a session with 40 queued p1 tasks weighs as one with a single p1, and one whose most important work
 * is low priority weighs low (T1588). A session with no queued work is not in the map.
 */
export function workWeights(tasks: Iterable<Pick<Task, 'owner' | 'status' | 'priority'>>, priorities: readonly PriorityConfig[]): ReadonlyMap<string, WorkByPriority> {
  const ranked = priorityLevels(priorities).map((priority) => priority.id).sort((a, b) => a - b);
  const weightOf = (priority: number): number => {
    const rank = ranked.indexOf(priority);
    return rank === -1 ? 1 : ranked.length - rank;
  };
  const tops = new Map<string, TopTask>();
  for (const task of tasks) {
    if (!QUEUED.has(task.status)) {
      continue;
    }
    const weight = weightOf(task.priority);
    const top = tops.get(task.owner);
    if (top === undefined || weight > top.weight || (weight === top.weight && task.priority < top.priority)) {
      tops.set(task.owner, { priority: task.priority, weight });
    }
  }
  return new Map([...tops].map(([owner, top]): [string, WorkByPriority] => [owner, new Map([[top.priority, top.weight]])]));
}

/** A session's queued work weighed whole: its weights summed over its priorities (from `workWeights`, its top task's alone), 0 with none. */
export function workWeightOf(work: WorkByPriority | undefined): number {
  let sum = 0;
  for (const weight of work?.values() ?? []) {
    sum += weight;
  }
  return sum;
}

/** The sessions' queued work: what weighs each one's part of the daily budget, and the p0 work that goes on past it. */
export interface QueuedWork {
  /** Each session's top queued task's weight under its priority (`workWeights`); a session with no queued work is not in it. */
  readonly weights: ReadonlyMap<string, WorkByPriority>;
  /** Each session's queued p0 and blocker task ids, in the register's order; a session with none is not in it. */
  readonly urgent: ReadonlyMap<string, readonly string[]>;
  /**
   * Each session's queued blocker task ids, the part of `urgent` at blocker priority, in the register's order; a
   * session with none is not in it. Past the week's stop line (`budget.targetPct`, T5393) only these run.
   */
  readonly blockers: ReadonlyMap<string, readonly string[]>;
  /**
   * Each session's answers another session waits on (`awaitedAnswers`, and with the team's `AskSources` the asks from
   * below it and its pending exec reviews, T3143), which go on past the daily stop as p0 work does.
   */
  readonly awaited: ReadonlyMap<string, readonly string[]>;
  /**
   * Each sized task's size base by its id, whatever its status, since a finished task's spend counts from its base too.
   * It rides here, not being queued work, so that a budget hook, which runs every turn, gets it from the one replay per
   * register change that `cachedWork` already pays for.
   */
  readonly sizeBases: ReadonlyMap<string, SizeBase>;
  /**
   * The tasks that measure their like tasks (src/register/ranking.ts `likeTasksOf`), as of the reading, for the medians
   * a budget hook keeps beside the tasks' spend (src/budget/task-week-file.ts). They ride here as the size bases do; a
   * reading kept since still gives the medians the register gives, as `likeTasksOf` says.
   */
  readonly likeTasks: readonly LikeTask[];
}

/** No queued work: every part falls back to its session's `share`, no session has p0 work, and no task has a size base or measures another. */
export const NO_WORK: QueuedWork = { weights: new Map(), urgent: new Map(), blockers: new Map(), awaited: new Map(), sizeBases: new Map(), likeTasks: [] };

/** What `queuedWork` reads of a task. */
export type WorkTask = Pick<Task, 'id' | 'owner' | 'status' | 'statusAt' | 'priority' | 'sizeBase' | 'workClass' | 'type' | 'waits' | 'answer'>;

/**
 * True when a waiting task's owner can take it up again (T4388): every reason it waits for is an approval its giver
 * answered (either way, as `waitsLetGoOn` reads it: an approval sends the owner to merge, a decline back to work) or a
 * task that finished, one no read holds counting as finished. A p0 the lead approved is the owner's next step, so the
 * daily stop must not hold it. A time wait never counts here: the work cache is keyed by register writes alone, so a
 * time passing would not reach a cached reading; such a task is held until its owner sets it going again.
 */
function waitIsOver(task: WorkTask, statuses: ReadonlyMap<string, TaskStatus>): boolean {
  return (
    task.status === 'waiting' &&
    task.waits.length > 0 &&
    task.waits.every((reason) => {
      if (reason.kind === 'task') {
        const status = statuses.get(reason.id);
        return status === undefined || status === 'done' || status === 'dropped';
      }
      return answerTo(task, reason) !== undefined;
    })
  );
}

function appended(map: Map<string, string[]>, session: string, id: string): void {
  const ids = map.get(session) ?? [];
  if (!ids.includes(id)) {
    map.set(session, [...ids, id]);
  }
}

/**
 * Each session's answers another session waits on (T2656: a wait on it is a blocker, so the budget never
 * holds it): its own queued task another owner's waiting task names (`task:<id>`), and another owner's waiting task
 * that names it for an approval or a decision. A task that is itself waiting gives its owner nothing to do yet, and a
 * session's wait on its own work is no other session's block, so neither counts. Ids in the register's order.
 */
export function awaitedAnswers(all: readonly WorkTask[]): Map<string, string[]> {
  const byId = new Map(all.map((task) => [task.id, task]));
  const awaited = new Map<string, string[]>();
  for (const waiter of all) {
    if (waiter.status !== 'waiting') {
      continue;
    }
    for (const reason of waiter.waits) {
      if (reason.kind === 'task') {
        const needed = byId.get(reason.id);
        if (needed !== undefined && QUEUED.has(needed.status) && needed.owner !== waiter.owner) {
          appended(awaited, needed.owner, needed.id);
        }
      } else if ((reason.kind === 'approval' || reason.kind === 'decision') && reason.who !== waiter.owner) {
        appended(awaited, reason.who, waiter.id);
      }
    }
  }
  return awaited;
}

/** A register of a team below the asking one (T3143): its waits may name a session of the asking team by `<team>/<id>`. */
export interface RegisterBelow {
  readonly team: string;
  readonly events: string;
}

/**
 * A team's exec audit log whose security reviewer is a session of the asking team (T3143): the asking team's own, or
 * one below it whose roles.securityReviewer names a session above it by `<team>/<id>`.
 */
export interface ExecLogFor {
  readonly team: string;
  readonly path: string;
  /** The reviewer as the log's team names it (its roles.securityReviewer), which its requests are judged against. */
  readonly security: string;
  /** The reviewer's id on the asking team, whose answers the log's pending reviews are. */
  readonly reviewer: string;
}

/**
 * Where else a team's sessions are asked for answers, beside the team's own register (T3143): the registers of the
 * teams below it and the exec audit logs its sessions review. src/cli/tree-asks.ts `askSourcesOf` finds them.
 */
export interface AskSources {
  readonly team: string;
  readonly below: readonly RegisterBelow[];
  readonly execLogs: readonly ExecLogFor[];
}

/** A register below the asking team as `readTreeAsks` read it. */
export interface TasksBelow {
  readonly team: string;
  readonly tasks: readonly WorkTask[];
}

/** What `readTreeAsks` read of a team's `AskSources`: the tasks of each register below, and each reviewer's pending exec reviews. */
export interface TreeAsks {
  readonly team: string;
  readonly below: readonly TasksBelow[];
  /** Each reviewer's pending exec reviews (src/exec/review.ts `awaitingReview`), each as `<team> exec <id>`. */
  readonly reviews: ReadonlyMap<string, readonly string[]>;
  /** When the first of those reviews' windows closes (src/exec/review.ts `nextReviewClose`), after which they read otherwise; undefined when none has one. */
  readonly until?: number;
}

/**
 * The answers sessions of `team` are waited on for from the registers below it (T3143): a waiting task there that names
 * one of them by `<team>/<id>` for an approval or a decision, and a wait there on a queued task of `own`, which counts
 * for that task's owner. A wait on a task the register below holds itself is its own. Ids in the registers' order.
 *
 * Task waits name a bare id. One numbering issues every new id of a tree (src/register/numbering.ts) and a moved task
 * leaves its old register's working set, so an id names one task; yet two teams numbered apart and joined later (a
 * parent config made after its child, an import placed under a team here) can each hold one id. The child then reads
 * its wait as the first register from the root that holds the id (src/cli/tree-tasks.ts), which is this team's before
 * any register below it, so the wait is counted here too (T7148).
 */
export function askedFromBelow(team: string, own: readonly WorkTask[], below: readonly TasksBelow[]): Map<string, string[]> {
  const queued = new Map(own.filter((task) => QUEUED.has(task.status)).map((task) => [task.id, task]));
  const asked = new Map<string, string[]>();
  for (const register of below) {
    const held = new Set(register.tasks.map((task) => task.id));
    for (const waiter of register.tasks) {
      if (waiter.status !== 'waiting') {
        continue;
      }
      for (const reason of waiter.waits) {
        if (reason.kind === 'task') {
          const needed = held.has(reason.id) ? undefined : queued.get(reason.id);
          if (needed !== undefined) {
            appended(asked, needed.owner, needed.id);
          }
        } else if (reason.kind === 'approval' || reason.kind === 'decision') {
          const address = splitAddress(reason.who);
          if (address?.team === team) {
            appended(asked, address.session, waiter.id);
          }
        }
      }
    }
  }
  return asked;
}

/** `into` with each id of `more` appended to its session's, once. */
function merged(into: Map<string, string[]>, more: ReadonlyMap<string, readonly string[]>): Map<string, string[]> {
  for (const [session, ids] of more) {
    for (const id of ids) {
      appended(into, session, id);
    }
  }
  return into;
}

/**
 * The sessions' queued work at `now`: `workWeights`, each session's p0 and blocker tasks it can work on (open, in
 * progress, or waiting with every wait over, `waitIsOver`), the answers others wait on it for, every task's size
 * base, and the like tasks. With `tree`, the answers awaited also hold the asks from the registers below the team
 * (`askedFromBelow`) and the exec reviews pending on its sessions, after its own register's (T3143).
 */
export function queuedWork(tasks: Iterable<WorkTask>, priorities: readonly PriorityConfig[], now: number, tree?: TreeAsks): QueuedWork {
  const all = [...tasks];
  const queued = all.filter((task) => QUEUED.has(task.status));
  const statuses = new Map(all.map((task) => [task.id, task.status]));
  const urgent = new Map<string, string[]>();
  const blockers = new Map<string, string[]>();
  for (const task of all) {
    if (isRightNow(task.priority) && (QUEUED.has(task.status) || waitIsOver(task, statuses))) {
      appended(urgent, task.owner, task.id);
      if (task.priority === BLOCKER_PRIORITY_ID) {
        appended(blockers, task.owner, task.id);
      }
    }
  }
  const sizeBases = new Map<string, SizeBase>();
  for (const { id, sizeBase } of all) {
    if (sizeBase !== null) {
      sizeBases.set(id, sizeBase);
    }
  }
  const awaited = awaitedAnswers(all);
  if (tree !== undefined) {
    merged(merged(awaited, askedFromBelow(tree.team, all, tree.below)), tree.reviews);
  }
  return { weights: workWeights(queued, priorities), urgent, blockers, awaited, sizeBases, likeTasks: likeTasksOf(all, now) };
}

/** The tasks of the register's working set at `eventsPath`; undefined when it cannot be read, so a damaged register never stops the budget. */
export async function readTasks(files: Files, eventsPath: string): Promise<readonly Task[] | undefined> {
  try {
    const { state } = await new JsonlEventLog(files, eventsPath).read();
    return [...state.tasks.values()];
  } catch {
    return undefined;
  }
}

/**
 * The pending exec reviews at `now` of the log at `path` that wait on `security`, and when the first of their windows
 * closes; none when the log is missing, cannot be read or its chain is broken.
 */
async function reviewsIn(files: Files, path: string, security: string, now: number): Promise<{ readonly ids: readonly string[]; readonly until?: number }> {
  const text = await files.read(path).catch(() => undefined);
  const read = text === undefined ? undefined : readAudit(text);
  if (read?.ok !== true) {
    return { ids: [] };
  }
  const ids = awaitingReview(read.state, security, now);
  const until = nextReviewClose(read.state, ids, now);
  return until === undefined ? { ids } : { ids, until };
}

/**
 * The asks `sources` hold (T3143): each register below's tasks and each reviewer's pending exec reviews, read-only. A
 * register or a log that cannot be read holds none, as with `readTasks`, so another team's folder never stops the budget.
 */
export async function readTreeAsks(files: Files, sources: AskSources, now: number): Promise<TreeAsks> {
  const below: TasksBelow[] = [];
  for (const { team, events } of sources.below) {
    const tasks = await readTasks(files, events);
    if (tasks !== undefined) {
      below.push({ team, tasks });
    }
  }
  const reviews = new Map<string, string[]>();
  let until: number | undefined;
  for (const log of sources.execLogs) {
    const pending = await reviewsIn(files, log.path, log.security, now);
    for (const id of pending.ids) {
      appended(reviews, log.reviewer, `${log.team} exec ${id}`);
    }
    if (pending.until !== undefined) {
      until = until === undefined ? pending.until : Math.min(until, pending.until);
    }
  }
  return until === undefined ? { team: sources.team, below, reviews } : { team: sources.team, below, reviews, until };
}

/**
 * The sessions' queued work at `now`, read from the register at `eventsPath`, with the asks `sources` hold when given;
 * none when the register cannot be read, so every part falls back to its session's `share`.
 */
export async function readWork(files: Files, eventsPath: string, priorities: readonly PriorityConfig[], now: number, sources?: AskSources): Promise<QueuedWork> {
  const tasks = await readTasks(files, eventsPath);
  if (tasks === undefined) {
    return NO_WORK;
  }
  return queuedWork(tasks, priorities, now, sources === undefined ? undefined : await readTreeAsks(files, sources, now));
}

/** The work cache's file in the usage folder: a name no session id can have, so it is never taken for a session's usage file. */
export const WORK_CACHE_FILE = 'work.cache.json';
/**
 * The work cache's format (2: with each session's p0 ids; 3: each session's weights by priority id; 4: its top task's
 * weight only, T1588, so a format-3 cache of every task's weights is read again; 5: with each task's size base, T2141;
 * 6: with the like tasks, T2194; 7: with the answers awaited, T2656; 8: its p0 ids with the waiting ones whose waits
 * are over, T4388; 9: with its blocker ids apart, T5393; 10: keyed by the asks' sources too, T3143); a cache in any other
 * reads as missing and is written again.
 */
const WORK_CACHE_FORMAT = 10;

/** A file the asks were read from (`AskSources`), what it was read as, and its stamp then, null for a missing file. */
interface AskStamp {
  /** What the file was read as: `below <team>` for a register's file, `exec <team> <security> <reviewer>` for a log. */
  readonly as: string;
  readonly path: string;
  readonly stamp: string | null;
}

/**
 * What a reading of the work was read from: the stamps of the register files the working set folds, the priority ids
 * that weighed it, and the team and stamps of the asks' sources, null and none without them.
 */
interface WorkKey {
  readonly tail: string | null;
  readonly snapshot: string | null;
  readonly priorities: readonly number[];
  readonly team: string | null;
  readonly asks: readonly AskStamp[];
}

interface CachedWork {
  readonly key: WorkKey;
  readonly work: QueuedWork;
  /** When the reading goes stale with no file written (`TreeAsks.until`, an exec request's window closing), null for never. */
  readonly until: number | null;
}

function sameAsks(a: readonly AskStamp[], b: readonly AskStamp[]): boolean {
  return a.length === b.length && a.every((stamp, index) => stamp.as === b[index]?.as && stamp.path === b[index]?.path && stamp.stamp === b[index]?.stamp);
}

function sameKey(a: WorkKey, b: WorkKey): boolean {
  return (
    a.tail === b.tail &&
    a.snapshot === b.snapshot &&
    a.priorities.length === b.priorities.length &&
    a.priorities.every((id, index) => id === b.priorities[index]) &&
    a.team === b.team &&
    sameAsks(a.asks, b.asks)
  );
}

/** A stored stamp: its text, or null for a file that was missing; undefined when the value is neither. */
function storedStamp(value: unknown): string | null | undefined {
  return value === null || typeof value === 'string' ? value : undefined;
}

function isNumberArray(value: unknown): value is readonly number[] {
  return Array.isArray(value) && value.every((each) => typeof each === 'number');
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((each) => typeof each === 'string');
}

/** A stored stamp of an asks' source; undefined when the value is not one. */
function storedAskStamp(value: unknown): AskStamp | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { as, path } = value;
  const stamp = storedStamp(value['stamp']);
  return typeof as === 'string' && typeof path === 'string' && stamp !== undefined ? { as, path, stamp } : undefined;
}

/** The stored stamps of the asks' sources; undefined when the value is not a list of them. */
function storedAskStamps(value: unknown): readonly AskStamp[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const stamps: AskStamp[] = [];
  for (const stored of value) {
    const stamp = storedAskStamp(stored);
    if (stamp === undefined) {
      return undefined;
    }
    stamps.push(stamp);
  }
  return stamps;
}

/** The stored task ids by session (p0 or awaited); undefined when any entry is not a list of ids. */
function storedIdsBySession(value: Record<string, unknown>): ReadonlyMap<string, readonly string[]> | undefined {
  const urgent = new Map<string, readonly string[]>();
  for (const [session, ids] of Object.entries(value)) {
    if (!isStringArray(ids)) {
      return undefined;
    }
    urgent.set(session, ids);
  }
  return urgent;
}

/** The stored size bases by task id; undefined when any entry is not a size base. */
function storedSizeBases(value: Record<string, unknown>): ReadonlyMap<string, SizeBase> | undefined {
  const sizeBases = new Map<string, SizeBase>();
  for (const [task, stored] of Object.entries(value)) {
    const base = parseSizeBase(stored);
    if (typeof base === 'string') {
      return undefined;
    }
    sizeBases.set(task, base);
  }
  return sizeBases;
}

/** A stored like task; undefined when it is not one. */
function storedLikeTask(value: unknown): LikeTask | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { id, status, statusAt, workClass, type } = value;
  if (typeof id !== 'string' || !isTaskStatus(status) || typeof statusAt !== 'string' || (workClass !== null && typeof workClass !== 'string') || (type !== null && !isItemType(type))) {
    return undefined;
  }
  return { id, status, statusAt, workClass, type };
}

/** The stored like tasks; undefined when the value is not a list of them. */
function storedLikeTasks(value: unknown): readonly LikeTask[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const likeTasks: LikeTask[] = [];
  for (const stored of value) {
    const task = storedLikeTask(stored);
    if (task === undefined) {
      return undefined;
    }
    likeTasks.push(task);
  }
  return likeTasks;
}

/** A session's stored weights by priority id; undefined when it is not a record of whole priority ids to finite weights. */
function storedByPriority(value: unknown): WorkByPriority | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const byPriority = new Map<number, number>();
  for (const [priority, weight] of Object.entries(value)) {
    const id = Number(priority);
    if (!Number.isInteger(id) || String(id) !== priority || typeof weight !== 'number' || !Number.isFinite(weight)) {
      return undefined;
    }
    byPriority.set(id, weight);
  }
  return byPriority;
}

/** The cache file's key and work; undefined when it is missing, damaged or in another format. */
function parseWorkCache(text: string | undefined): CachedWork | undefined {
  const stored = text === undefined ? undefined : parseObject(text);
  const key = stored === undefined ? undefined : recordField(stored, 'key');
  const work = stored === undefined ? undefined : stored['work'];
  const urgentField = stored === undefined ? undefined : recordField(stored, 'urgent');
  const urgent = urgentField === undefined ? undefined : storedIdsBySession(urgentField);
  const blockersField = stored === undefined ? undefined : recordField(stored, 'blockers');
  const blockers = blockersField === undefined ? undefined : storedIdsBySession(blockersField);
  const awaitedField = stored === undefined ? undefined : recordField(stored, 'awaited');
  const awaited = awaitedField === undefined ? undefined : storedIdsBySession(awaitedField);
  const sizeBasesField = stored === undefined ? undefined : recordField(stored, 'sizeBases');
  const sizeBases = sizeBasesField === undefined ? undefined : storedSizeBases(sizeBasesField);
  const likeTasks = stored === undefined ? undefined : storedLikeTasks(stored['likeTasks']);
  if (stored === undefined || recordVersion(stored) !== WORK_CACHE_FORMAT || key === undefined || !isRecord(work) || urgent === undefined || blockers === undefined || awaited === undefined || sizeBases === undefined || likeTasks === undefined) {
    return undefined;
  }
  const tail = storedStamp(key['tail']);
  const snapshot = storedStamp(key['snapshot']);
  const priorities = key['priorities'];
  const team = key['team'];
  const asks = storedAskStamps(key['asks']);
  const until = stored['until'];
  if (tail === undefined || snapshot === undefined || !isNumberArray(priorities) || (team !== null && typeof team !== 'string') || asks === undefined || (until !== null && typeof until !== 'number')) {
    return undefined;
  }
  const weights = new Map<string, WorkByPriority>();
  for (const [session, stored] of Object.entries(work)) {
    const byPriority = storedByPriority(stored);
    if (byPriority === undefined) {
      return undefined;
    }
    weights.set(session, byPriority);
  }
  return { key: { tail, snapshot, priorities, team, asks }, work: { weights, urgent, blockers, awaited, sizeBases, likeTasks }, until };
}

function formatWorkCache(key: WorkKey, work: QueuedWork, until: number | null): string {
  const weights = Object.fromEntries([...work.weights].map(([session, byPriority]) => [session, Object.fromEntries(byPriority)]));
  return JSON.stringify({ [VERSION_FIELD]: WORK_CACHE_FORMAT, key, until, work: weights, urgent: Object.fromEntries(work.urgent), blockers: Object.fromEntries(work.blockers), awaited: Object.fromEntries(work.awaited), sizeBases: Object.fromEntries(work.sizeBases), likeTasks: work.likeTasks });
}

/** The files the asks of `sources` are read from, each with what it is read as. */
function askFilesOf(sources: AskSources | undefined): Omit<AskStamp, 'stamp'>[] {
  if (sources === undefined) {
    return [];
  }
  const registers = sources.below.flatMap(({ team, events }) => {
    const { tail, snapshot } = layoutPaths(events);
    return [tail, snapshot].map((path) => ({ as: `below ${team}`, path }));
  });
  const logs = sources.execLogs.map(({ team, path, security, reviewer }) => ({ as: `exec ${team} ${security} ${reviewer}`, path }));
  return [...registers, ...logs];
}

/** The key of a reading taken now; undefined when a stamp cannot be taken. */
async function workKeyOf(files: Pick<Files, 'stamp'>, eventsPath: string, priorities: readonly PriorityConfig[], sources: AskSources | undefined): Promise<WorkKey | undefined> {
  const { tail, snapshot } = layoutPaths(eventsPath);
  try {
    const asks: AskStamp[] = [];
    for (const file of askFilesOf(sources)) {
      asks.push({ ...file, stamp: (await files.stamp(file.path)) ?? null });
    }
    return { tail: (await files.stamp(tail)) ?? null, snapshot: (await files.stamp(snapshot)) ?? null, priorities: priorities.map((priority) => priority.id), team: sources?.team ?? null, asks };
  } catch {
    return undefined;
  }
}

/**
 * The sessions' queued work as `readWork` reads it, replayed only when it can have changed. The reading is kept
 * at `cachePath` with what it was read from: the stamps (size and change time) of the register's tail and
 * snapshot, which every write and every rotation changes, and the priority ids that weighed it. While they stay
 * the same the cache is the answer, so a hook takes two stamps and reads one small file, however long the
 * register's history. With `sources` (T3143) the asks they hold count too (`readTreeAsks`), and their files' stamps
 * join the key, so a write below the team or to an exec log it reviews is read on the next call; as no write marks
 * an exec request's window closing, a reading is kept no later than the first such close (`TreeAsks.until`). The stamps are taken before the register is read, so a write between the two leaves a
 * newer stamp and the next call reads again. A missing, damaged or other-format cache, or a changed key, reads
 * the register and writes the cache again. A register that cannot be read is no work, as with `readWork`,
 * and is not cached, nor is a reading whose stamps could not be taken; a cache that cannot be read is missing,
 * and one that cannot be written is left for the next call. It never throws, so the cache never stops the budget.
 */
export async function cachedWork(files: Files, eventsPath: string, cachePath: string, priorities: readonly PriorityConfig[], now: number, sources?: AskSources): Promise<QueuedWork> {
  const key = await workKeyOf(files, eventsPath, priorities, sources);
  if (key === undefined) {
    return readWork(files, eventsPath, priorities, now, sources);
  }
  const cached = parseWorkCache(await files.read(cachePath).catch(() => undefined));
  if (cached !== undefined && sameKey(cached.key, key) && (cached.until === null || now < cached.until)) {
    return cached.work;
  }
  const tasks = await readTasks(files, eventsPath);
  if (tasks === undefined) {
    return NO_WORK;
  }
  const tree = sources === undefined ? undefined : await readTreeAsks(files, sources, now);
  const work = queuedWork(tasks, priorities, now, tree);
  await files.write(cachePath, formatWorkCache(key, work, tree?.until ?? null)).catch(() => undefined);
  return work;
}
