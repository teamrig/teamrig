import { basename, dirname, isAbsolute, relative, sep } from 'node:path';
import { MS_PER_DAY } from "../../core/time.js";
import { layoutPaths, MissingSegmentError, readHistory, readWorkingSet } from "../../register/layout.js";
import { lacksEventsOf, windowOpensAfter } from "../../register/snapshot.js";
function sameNames(one, other) {
    return one.length === other.length && one.every((name, index) => name === other[index]);
}
/**
 * Records every file read and folder listed while opening a scope (and while its lazy `tree()` runs), along with each
 * file's stamp and each folder's listing before it was read. Comparing those against the files now tells a long-lived
 * follower or publisher whether its loaded settings moved, using stamps and listings only and opening no file while idle.
 */
export class ScopeInputs {
    files = new Map();
    dirs = new Map();
    inner;
    constructor(inner) {
        this.inner = inner;
    }
    /** A `Files` view that records every read and folder listing into this tracker. */
    tracker() {
        const inner = this.inner;
        const trackFile = async (path) => {
            if (!this.files.has(path)) {
                this.files.set(path, (await inner.stamp(path)) ?? null);
            }
        };
        const trackDir = async (dir) => {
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
            createExclusive: (path, text) => inner.createExclusive(path, text),
            list: trackDir,
            makeFolder: (path) => inner.makeFolder(path),
            remove: (path) => inner.remove(path),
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
    async moved(files = this.inner, onlyFolders) {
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
 * Where `--finished-within <days>` reaches back to now: the start of the UTC day that many days before today's, as an
 * ISO instant; null when the run named no days. A source asks at each `parts` and `build` and never keeps the answer:
 * a publisher's sources live for days, and a kept one would hold its window at the day it started.
 */
export function finishedSinceOf(scope) {
    const days = scope.finishedWithinDays;
    return days === null ? null : new Date((Math.floor(scope.runtime.clock.now() / MS_PER_DAY) - days) * MS_PER_DAY).toISOString();
}
/** Each path's stamp, in order; null for a file that is not there. */
export async function stampsOf(runtime, paths) {
    const stamps = [];
    for (const path of paths) {
        stamps.push((await runtime.files.stamp(path)) ?? null);
    }
    return stamps;
}
/**
 * How a problem names a file: from the team's folder down, as `app/state/events.jsonl`, with `/` on every OS. Its
 * place on the disk is never served: it holds the user's home. A file the config moved out of the team's folder
 * (`paths`) is named by its own name alone, which is teamrig's.
 */
export function servedPathOf(folder, path) {
    return [folder.team, ...(belowOf(folder, path) ?? ['(moved)', basename(path)])].join('/');
}
/** The folders and the file that lead from the team's folder down to `path`; undefined for a path not inside it. */
export function belowOf(folder, path) {
    const below = relative(folder.home, path);
    const inside = below !== '' && !below.startsWith('..') && !isAbsolute(below);
    return inside ? below.split(sep) : undefined;
}
/**
 * The lines of a log that were left out of its read, a line per kind. Every problem a document carries is such a
 * fixed text: a file's served name, a count and a kind, never a parser's own message, which quotes the damaged
 * line, and that line was never scanned for a secret.
 */
export function skippedOf(folder, path, read) {
    const name = servedPathOf(folder, path);
    return [
        ...(read.unreadable > 0 ? [`${name}: ${read.unreadable} unreadable line(s) left out`] : []),
        ...(read.newer > 0 ? [`${name}: ${read.newer} line(s) from a newer teamrig left out; update teamrig`] : []),
    ];
}
/**
 * The register's tasks and what could not be read of them. An archive with a segment gone serves no task and says
 * why, where a text command refuses: one broken document must not take down the others asked in the same run.
 */
export async function workingSetOf(runtime, folder, layout) {
    try {
        const snapshot = await readWorkingSet(runtime.files, layout);
        return { tasks: snapshot.state.tasks, retired: snapshot.retired?.count ?? 0, problems: damageOf(snapshot, folder, layout.tail) };
    }
    catch (error) {
        if (error instanceof MissingSegmentError) {
            const segment = servedPathOf(folder, error.path);
            return { tasks: new Map(), retired: 0, problems: [`${segment}: missing, so the register's archive is incomplete and its tasks cannot be read`] };
        }
        throw error;
    }
}
/**
 * Every event the register holds of task `id`, in the order they were written, as `show` reads them: from the
 * working set where it holds them all, else from the whole history, whose cost grows with the archive. An archive
 * with a segment gone serves no event and says why, as {@link workingSetOf} does: half a history would read as a
 * whole one.
 */
export async function taskEventsOf(runtime, folder, layout, id) {
    try {
        const recent = await readWorkingSet(runtime.files, layout);
        const snapshot = lacksEventsOf(recent, id) ? await readHistory(runtime.files, layout) : recent;
        return { events: snapshot.read.events.filter((event) => event.id === id), problems: damageOf(snapshot, folder, layout.tail) };
    }
    catch (error) {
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
export async function wholeHistoryOf(runtime, folder, layout) {
    try {
        const snapshot = await readHistory(runtime.files, layout);
        return { events: snapshot.read.events, problems: damageOf(snapshot, folder, layout.tail) };
    }
    catch (error) {
        if (error instanceof MissingSegmentError) {
            const segment = servedPathOf(folder, error.path);
            return { events: [], problems: [`${segment}: missing, so the register's archive is incomplete and its numbers cannot be counted`] };
        }
        throw error;
    }
}
/**
 * The register's events from `since` (epoch ms) on, with what they fold onto: from the working set where its event
 * window opens at or before `since`, else from the whole history, whose cost grows with the archive. An archive with
 * a segment gone serves no event and says why, as {@link workingSetOf} does.
 */
export async function eventsSinceOf(runtime, folder, layout, since) {
    try {
        const recent = await readWorkingSet(runtime.files, layout);
        const snapshot = windowOpensAfter(recent, since) ? await readHistory(runtime.files, layout) : recent;
        return { atStart: snapshot.window?.tasks ?? new Map(), events: snapshot.read.events, tasks: snapshot.state.tasks, problems: damageOf(snapshot, folder, layout.tail) };
    }
    catch (error) {
        if (error instanceof MissingSegmentError) {
            const segment = servedPathOf(folder, error.path);
            return { atStart: new Map(), events: [], tasks: new Map(), problems: [`${segment}: missing, so the register's archive is incomplete and its calls cannot be read`] };
        }
        throw error;
    }
}
/** Damaged or newer lines never stop a read; each kind left out is one line, so a reader shows which it is. */
function damageOf(snapshot, folder, path) {
    const { orphans } = snapshot.state;
    const unowned = orphans > 0 ? [`${servedPathOf(folder, path)}: ${orphans} event(s) naming no task left out`] : [];
    return [...skippedOf(folder, path, snapshot.read), ...unowned, ...snapshotSkipOf(snapshot, folder, path)];
}
/**
 * A snapshot the read did not use, as a fixed text: its reason can quote the snapshot's own fields, which were never
 * scanned for a secret, so it stays out of a served document.
 */
function snapshotSkipOf({ skippedSnapshot }, folder, path) {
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
export function configProblemsOf(folder, load) {
    const name = servedPathOf(folder, load.path);
    const { newerVersion, issues } = load;
    return [
        ...(newerVersion === undefined ? [] : [`${name}: config version ${newerVersion}, from a newer teamrig, read best-effort; update teamrig`]),
        ...(issues.length === 0 ? [] : [`${name}: ${issues.length} problem(s), defaults used; run: teamrig config validate`]),
    ];
}
