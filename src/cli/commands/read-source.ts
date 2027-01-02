import { basename, dirname, isAbsolute, relative, sep } from 'node:path';
import { MS_PER_DAY } from '../../core/time.ts';
import type { Roster } from '../../config/roster.ts';
import type { KitConfig } from '../../config/types.ts';
import type { StampedMarks } from '../../inbox/stamped-marks.ts';
import type { Files } from '../../core/files.ts';
import type { TeamPaths } from '../../core/home.ts';
import type { RevisionParts, SessionPlace, TasksPage } from '../../interface/index.ts';
import type { Task } from '../../register/fold.ts';
import type { RegisterEvent } from '../../register/events.ts';
import type { StatsRange } from '../../register/stats.ts';
import { layoutPaths, MissingSegmentError, readHistory, readWorkingSet, type LayoutPaths } from '../../register/layout.ts';
import { lacksEventsOf, windowOpensAfter, type RegisterSnapshot } from '../../register/snapshot.ts';
import type { Kit, LoadedConfig } from '../kit.ts';
import type { CliRuntime } from '../runtime.ts';
import type { KitTree } from '../tree.ts';

/** What every document of one run of `teamrig read` is read from. */
export interface ReadScope {
  readonly runtime: CliRuntime;
  /** The caller's own team; `kit` is another's when `--team` names one above it. */
  readonly own: string;
  readonly kit: Kit;
  readonly config: KitConfig;
  readonly roster: Roster;
  /** The one session whose tasks are served, by id; null serves every session's. */
  readonly owner: string | null;
  /**
   * The session asking, as typed (an id or a name); null when the run names none. The document that needs it reads
   * it against the roster, so a stale session variable never refuses a document that does not.
   */
  readonly asker: string | null;
  /** The host's conversation the run was asked from (`--conversation`); null when it names none. */
  readonly conversation: string | null;
  /** The session that conversation runs in, among the tree's teams; null with no conversation, or one no session holds. */
  readonly self: SessionPlace | null;
  /** Every team of the kit home, read once for the whole run by whichever part asks first. */
  readonly tree: () => Promise<KitTree>;
  readonly sinceHours: number;
  /** The task whose history is served (`--task`); null when the run names none, which only `history` minds. */
  readonly task: string | null;
  /** The calendar days `stats` counts over (`--range`); `7d` when the run names none, which only `stats` minds. */
  readonly range: StatsRange;
  /** The one page of `tasks` asked (`--max-bytes`, `--after`); null serves every task, which only `tasks` minds. */
  readonly page: TasksPage | null;
  /**
   * How many days back `tasks` and `meetings` serve finished ones (`--finished-within`); with null `tasks` serves
   * every one and `meetings` none.
   */
  readonly finishedWithinDays: number | null;
  /** The team's read marks, one reader for every inbox of the scope, so a look over them all reads the log once. */
  readonly marks: StampedMarks;
  /** What the config's own read has to tell: every document is read through it, so each carries these. */
  readonly warnings: readonly string[];
}

/** A document's own fields, and what could only partly be served. */
export interface Built {
  readonly body: object;
  readonly problems: readonly string[];
}

/** Checks whether any file or folder a loaded scope read has moved since it was loaded (optionally limited to `onlyFolders`). */
export type ScopeMoved = (files?: Pick<Files, 'stamp' | 'list'>, onlyFolders?: ReadonlySet<string>) => Promise<boolean>;

function sameNames(one: readonly string[], other: readonly string[]): boolean {
  return one.length === other.length && one.every((name, index) => name === other[index]);
}

/**
 * Records every file read and folder listed while opening a scope (and while its lazy `tree()` runs), along with each
 * file's stamp and each folder's listing before it was read. Comparing those against the files now tells a long-lived
 * follower or publisher whether its loaded settings moved, using stamps and listings only and opening no file while idle.
 */
export class ScopeInputs {
  private readonly files = new Map<string, string | null>();
  private readonly dirs = new Map<string, readonly string[]>();
  private readonly inner: Files;

  constructor(inner: Files) {
    this.inner = inner;
  }

  /** A `Files` view that records every read and folder listing into this tracker. */
  tracker(): Files {
    const inner = this.inner;
    const trackFile = async (path: string): Promise<void> => {
      if (!this.files.has(path)) {
        this.files.set(path, (await inner.stamp(path)) ?? null);
      }
    };
    const trackDir = async (dir: string): Promise<string[]> => {
      const names = await inner.list(dir);
      if (!this.dirs.has(dir)) {
        this.dirs.set(dir, [...names].sort());
      }
      return names;
    };
    return {
      read: async (path) => {
        await trackFile(path);
        return inner.read(path);
      },
      readTail: async (path, maxBytes) => {
        await trackFile(path);
        return inner.readTail(path, maxBytes);
      },
      readHead: async (path, maxBytes) => {
        await trackFile(path);
        return inner.readHead(path, maxBytes);
      },
      append: (path, text) => inner.append(path, text),
      write: (path, text) => inner.write(path, text),
      writeWhile: (path, text, may) => inner.writeWhile(path, text, may),
      createExclusive: (path, text) => inner.createExclusive(path, text),
      list: trackDir,
      makeFolder: (path) => inner.makeFolder(path),
      remove: (path) => inner.remove(path),
      removeWhile: (path, may) => inner.removeWhile(path, may),
      removeFolder: (path) => inner.removeFolder(path),
      move: (from, to) => inner.move(from, to),
      stamp: (path) => inner.stamp(path),
      modifiedAt: (path) => inner.modifiedAt(path),
      size: (path) => inner.size(path),
      realPath: (path) => inner.realPath(path),
      isPlainFile: (path) => inner.isPlainFile(path),
    };
  }

  /**
   * Whether any tracked file's stamp or tracked folder's listing differs from when it was loaded, returning as soon as
   * one entry differs. Stamps through `files` (so a `ReachedFolders` wrapper watches every scope folder too). When
   * `onlyFolders` is given, checks only tracked entries under those folders. Stamp or list errors propagate to the caller.
   */
  async moved(files: Pick<Files, 'stamp' | 'list'> = this.inner, onlyFolders?: ReadonlySet<string>): Promise<boolean> {
    for (const [path, recorded] of this.files) {
      if (onlyFolders !== undefined && !onlyFolders.has(dirname(path))) {
        continue;
      }
      const now = (await files.stamp(path)) ?? null;
      if (now !== recorded) {
        return true;
      }
    }
    for (const [dir, recorded] of this.dirs) {
      if (onlyFolders !== undefined && !onlyFolders.has(dir)) {
        continue;
      }
      const now = [...(await files.list(dir))].sort();
      if (!sameNames(now, recorded)) {
        return true;
      }
    }
    return false;
  }
}

/**
 * One document: what its revision is made of, and its answer. `parts` is asked first and reads file stamps, and beside
 * them only what a file that many documents share holds of this one (`inbox`: its session's mark). A write landing
 * while `build` reads so leaves the answer newer than its revision, never older: the reader's next comparison then
 * sees a change and reads again.
 */
export interface DocumentSource {
  parts(): Promise<RevisionParts>;
  build(): Promise<Built>;
}

/**
 * Where `--finished-within <days>` reaches back to now: the start of the UTC day that many days before today's, as an
 * ISO instant; null when the run named no days. A source asks at each `parts` and `build` and never keeps the answer:
 * a publisher's sources live for days, and a kept one would hold its window at the day it started.
 */
export function finishedSinceOf(scope: Pick<ReadScope, 'runtime' | 'finishedWithinDays'>): string | null {
  const days = scope.finishedWithinDays;
  return days === null ? null : new Date((Math.floor(scope.runtime.clock.now() / MS_PER_DAY) - days) * MS_PER_DAY).toISOString();
}

/** Each path's stamp, in order; null for a file that is not there. */
export async function stampsOf(runtime: CliRuntime, paths: readonly string[]): Promise<(string | null)[]> {
  const stamps: (string | null)[] = [];
  for (const path of paths) {
    stamps.push((await runtime.files.stamp(path)) ?? null);
  }
  return stamps;
}

/** The team a problem's file is named under, and the folder its name is counted from. */
export type ServedFolder = Pick<TeamPaths, 'team' | 'home'>;

/**
 * How a problem names a file: from the team's folder down, as `app/state/events.jsonl`, with `/` on every OS. Its
 * place on the disk is never served: it holds the user's home. A file the config moved out of the team's folder
 * (`paths`) is named by its own name alone, which is teamrig's.
 */
export function servedPathOf(folder: ServedFolder, path: string): string {
  return [folder.team, ...(belowOf(folder, path) ?? ['(moved)', basename(path)])].join('/');
}

/** The folders and the file that lead from the team's folder down to `path`; undefined for a path not inside it. */
export function belowOf(folder: ServedFolder, path: string): string[] | undefined {
  const below = relative(folder.home, path);
  const inside = below !== '' && !below.startsWith('..') && !isAbsolute(below);
  return inside ? below.split(sep) : undefined;
}

/**
 * The lines of a log that were left out of its read, a line per kind. Every problem a document carries is such a
 * fixed text: a file's served name, a count and a kind, never a parser's own message, which quotes the damaged
 * line, and that line was never scanned for a secret.
 */
export function skippedOf(folder: ServedFolder, path: string, read: { readonly unreadable: number; readonly newer: number }): string[] {
  const name = servedPathOf(folder, path);
  return [
    ...(read.unreadable > 0 ? [`${name}: ${read.unreadable} unreadable line(s) left out`] : []),
    ...(read.newer > 0 ? [`${name}: ${read.newer} line(s) from a newer teamrig left out; update teamrig`] : []),
  ];
}

/** A register's working set as a document reads it: the tasks by id, and what could not be read of them. */
export interface WorkingSet {
  readonly tasks: ReadonlyMap<string, Task>;
  /** How many finished tasks a compaction left to the archive, every owner's: 0 for a register never compacted. */
  readonly retired: number;
  readonly problems: readonly string[];
}

/**
 * The register's tasks and what could not be read of them. An archive with a segment gone serves no task and says
 * why, where a text command refuses: one broken document must not take down the others asked in the same run.
 */
export async function workingSetOf(runtime: CliRuntime, folder: ServedFolder, layout: LayoutPaths): Promise<WorkingSet> {
  try {
    const snapshot = await readWorkingSet(runtime.files, layout);
    return { tasks: snapshot.state.tasks, retired: snapshot.retired?.count ?? 0, problems: damageOf(snapshot, folder, layout.tail) };
  } catch (error) {
    if (error instanceof MissingSegmentError) {
      const segment = servedPathOf(folder, error.path);
      return { tasks: new Map(), retired: 0, problems: [`${segment}: missing, so the register's archive is incomplete and its tasks cannot be read`] };
    }
    throw error;
  }
}

/** One task's events as a document reads them, and what could not be read of the register. */
export interface TaskEvents {
  readonly events: readonly RegisterEvent[];
  readonly problems: readonly string[];
}

/**
 * Every event the register holds of task `id`, in the order they were written, as `show` reads them: from the
 * working set where it holds them all, else from the whole history, whose cost grows with the archive. An archive
 * with a segment gone serves no event and says why, as {@link workingSetOf} does: half a history would read as a
 * whole one.
 */
export async function taskEventsOf(runtime: CliRuntime, folder: ServedFolder, layout: LayoutPaths, id: string): Promise<TaskEvents> {
  try {
    const recent = await readWorkingSet(runtime.files, layout);
    const snapshot = lacksEventsOf(recent, id) ? await readHistory(runtime.files, layout) : recent;
    return { events: snapshot.read.events.filter((event) => event.id === id), problems: damageOf(snapshot, folder, layout.tail) };
  } catch (error) {
    if (error instanceof MissingSegmentError) {
      const segment = servedPathOf(folder, error.path);
      return { events: [], problems: [`${segment}: missing, so the register's archive is incomplete and the task's history cannot be read`] };
    }
    throw error;
  }
}

/**
 * Every event the register ever held, in write order: the archive's segments, then the live log, as `teamrig stats`
 * reads them, since a count over a range reaches past what a compaction left in the working set. Its cost grows with
 * the archive. An archive with a segment gone serves no event and says why, as {@link workingSetOf} does: numbers
 * counted from half a history would read as the whole one's.
 */
export async function wholeHistoryOf(runtime: CliRuntime, folder: ServedFolder, layout: LayoutPaths): Promise<TaskEvents> {
  try {
    const snapshot = await readHistory(runtime.files, layout);
    return { events: snapshot.read.events, problems: damageOf(snapshot, folder, layout.tail) };
  } catch (error) {
    if (error instanceof MissingSegmentError) {
      const segment = servedPathOf(folder, error.path);
      return { events: [], problems: [`${segment}: missing, so the register's archive is incomplete and its numbers cannot be counted`] };
    }
    throw error;
  }
}

/** The register's events from a time on, the tasks they fold onto, and the tasks now. */
export interface EventsSince {
  /** Each task as it stood before `events`: the working set's window tasks, else none, as the events hold every create. */
  readonly atStart: ReadonlyMap<string, Task>;
  readonly events: readonly RegisterEvent[];
  readonly tasks: ReadonlyMap<string, Task>;
  readonly problems: readonly string[];
}

/**
 * The register's events from `since` (epoch ms) on, with what they fold onto: from the working set where its event
 * window opens at or before `since`, else from the whole history, whose cost grows with the archive. An archive with
 * a segment gone serves no event and says why, as {@link workingSetOf} does.
 */
export async function eventsSinceOf(runtime: CliRuntime, folder: ServedFolder, layout: LayoutPaths, since: number): Promise<EventsSince> {
  try {
    const recent = await readWorkingSet(runtime.files, layout);
    const snapshot = windowOpensAfter(recent, since) ? await readHistory(runtime.files, layout) : recent;
    return { atStart: snapshot.window?.tasks ?? new Map(), events: snapshot.read.events, tasks: snapshot.state.tasks, problems: damageOf(snapshot, folder, layout.tail) };
  } catch (error) {
    if (error instanceof MissingSegmentError) {
      const segment = servedPathOf(folder, error.path);
      return { atStart: new Map(), events: [], tasks: new Map(), problems: [`${segment}: missing, so the register's archive is incomplete and its calls cannot be read`] };
    }
    throw error;
  }
}

/** Damaged or newer lines never stop a read; each kind left out is one line, so a reader shows which it is. */
function damageOf(snapshot: RegisterSnapshot, folder: ServedFolder, path: string): string[] {
  const { orphans } = snapshot.state;
  const unowned = orphans > 0 ? [`${servedPathOf(folder, path)}: ${orphans} event(s) naming no task left out`] : [];
  return [...skippedOf(folder, path, snapshot.read), ...unowned, ...snapshotSkipOf(snapshot, folder, path)];
}

/**
 * A snapshot the read did not use, as a fixed text: its reason can quote the snapshot's own fields, which were never
 * scanned for a secret, so it stays out of a served document.
 */
function snapshotSkipOf({ skippedSnapshot }: RegisterSnapshot, folder: ServedFolder, path: string): string[] {
  if (skippedSnapshot === null) {
    return [];
  }
  const name = servedPathOf(folder, layoutPaths(path).snapshot);
  const fix = skippedSnapshot.newerVersion > 0 ? 'from a newer teamrig; update teamrig' : 'damaged or from an older teamrig';
  return [`${name}: not used (${fix}), so the whole history was read`];
}

/**
 * What the config's own read has to tell, as `configWarnings` tells a person, less the first problem's words: they
 * quote the value found, which no shape was looked for in. `teamrig config validate` prints them to the person.
 */
export function configProblemsOf(folder: ServedFolder, load: LoadedConfig): string[] {
  const name = servedPathOf(folder, load.path);
  const { newerVersion, issues } = load;
  return [
    ...(newerVersion === undefined ? [] : [`${name}: config version ${newerVersion}, from a newer teamrig, read best-effort; update teamrig`]),
    ...(issues.length === 0 ? [] : [`${name}: ${issues.length} problem(s), defaults used; run: teamrig config validate`]),
  ];
}
