import { join } from 'node:path';
import { isOverAction } from "../config/types.js";
import { isRecord, numberField, recordField, stringField } from "../core/guards.js";
/**
 * How old a status line context may be and still be shown (T6808). The meeting mark and the rush segment change with
 * the clock as well as with their files (a meeting's phase, a booked meeting coming on, a rush ending), so a context
 * whose files are unchanged still goes stale: this bounds how long such a mark can lag, to one slow refresh a minute.
 */
export const CONTEXT_MAX_AGE_MS = 60_000;
/** A session's context file no refresh rewrote in this long belongs to a closed session: the first write of a session removes it. */
export const CONTEXT_PRUNE_AGE_MS = 60 * 60_000;
const CONTEXT_FORMAT = 1;
/** The folder of the kit home the sessions' status line contexts are kept in. */
export function contextDirOf(kitHome) {
    return join(kitHome, 'statusline');
}
/** The context file of host session `sessionId`, an id the status input's snapshot already checked as a file name. */
export function contextPathOf(kitHome, sessionId) {
    return join(contextDirOf(kitHome), `${sessionId}.json`);
}
/** A folder's entry names, sorted and joined, so two listings compare as text. */
export function listingText(names) {
    return [...names].sort().join('\n');
}
/** The pace part as kept: the budget's pace fields alone, though a caller may pass the team's whole budget. */
function keptPace(pace) {
    if (pace === undefined) {
        return null;
    }
    const { targetPct, paceEndHoursBeforeReset, quietHours } = pace.budget;
    return { budget: { targetPct, paceEndHoursBeforeReset, ...(quietHours === undefined ? {} : { quietHours }) }, teamWeekPath: pace.teamWeekPath };
}
export function formatContext(context) {
    return JSON.stringify({
        v: CONTEXT_FORMAT,
        cwd: context.cwd,
        writtenAt: new Date(context.writtenAt).toISOString(),
        snapshotDir: context.snapshotDir,
        show: context.show,
        pace: keptPace(context.pace),
        meeting: context.meeting ?? null,
        rush: context.rush ?? null,
        stamps: context.stamps,
        listings: context.listings,
    });
}
function isStatusLineConfig(value) {
    return isRecord(value) && typeof value['folder'] === 'boolean' && typeof value['branch'] === 'boolean' && typeof value['pace'] === 'boolean';
}
function quietHoursOf(value) {
    if (!isRecord(value)) {
        return undefined;
    }
    const startUtc = stringField(value, 'startUtc');
    const endUtc = stringField(value, 'endUtc');
    const action = value['action'];
    const paceWeight = numberField(value, 'paceWeight');
    if (startUtc === undefined || endUtc === undefined || !isOverAction(action) || (value['paceWeight'] !== undefined && paceWeight === undefined)) {
        return undefined;
    }
    return { startUtc, endUtc, action, ...(paceWeight === undefined ? {} : { paceWeight }) };
}
/** The pace part of a context; undefined for a broken one, which `parseContext` refuses whole. */
function paceOf(record) {
    const budget = recordField(record, 'budget');
    const teamWeekPath = stringField(record, 'teamWeekPath');
    const targetPct = budget === undefined ? undefined : numberField(budget, 'targetPct');
    const paceEndHoursBeforeReset = budget === undefined ? undefined : numberField(budget, 'paceEndHoursBeforeReset');
    if (budget === undefined || teamWeekPath === undefined || targetPct === undefined || paceEndHoursBeforeReset === undefined) {
        return undefined;
    }
    const rawQuiet = budget['quietHours'];
    const quietHours = quietHoursOf(rawQuiet);
    if (rawQuiet !== undefined && quietHours === undefined) {
        return undefined;
    }
    return { budget: { targetPct, paceEndHoursBeforeReset, ...(quietHours === undefined ? {} : { quietHours }) }, teamWeekPath };
}
function meetingOf(value) {
    if (!isRecord(value)) {
        return undefined;
    }
    const colour = stringField(value, 'colour');
    const title = stringField(value, 'title');
    if (colour === undefined || title === undefined) {
        return undefined;
    }
    if (value['kind'] === 'tab') {
        return { kind: 'tab', colour, title };
    }
    const text = stringField(value, 'text');
    return value['kind'] === 'other' && text !== undefined ? { kind: 'other', colour, text, title } : undefined;
}
function stampsOf(value) {
    if (!isRecord(value)) {
        return undefined;
    }
    const entries = Object.entries(value);
    return entries.every(([, stamp]) => stamp === null || typeof stamp === 'string') ? Object.fromEntries(entries.map(([path, stamp]) => [path, typeof stamp === 'string' ? stamp : null])) : undefined;
}
function listingsOf(value) {
    if (!isRecord(value)) {
        return undefined;
    }
    const listings = {};
    for (const [path, listing] of Object.entries(value)) {
        if (typeof listing !== 'string') {
            return undefined;
        }
        listings[path] = listing;
    }
    return listings;
}
/** A context file's text as `formatContext` wrote it; undefined for any other text, which a refresh treats as no context. */
export function parseContext(text) {
    let raw;
    try {
        raw = JSON.parse(text);
    }
    catch {
        return undefined;
    }
    if (!isRecord(raw) || raw['v'] !== CONTEXT_FORMAT) {
        return undefined;
    }
    const cwd = stringField(raw, 'cwd');
    const writtenAtText = stringField(raw, 'writtenAt');
    const writtenAt = writtenAtText === undefined ? Number.NaN : Date.parse(writtenAtText);
    const snapshotDir = stringField(raw, 'snapshotDir');
    const show = raw['show'];
    const rawPace = raw['pace'];
    const pace = isRecord(rawPace) ? paceOf(rawPace) : undefined;
    const rawMeeting = raw['meeting'];
    const meeting = meetingOf(rawMeeting);
    const rawRush = raw['rush'];
    const stamps = stampsOf(raw['stamps']);
    const listings = listingsOf(raw['listings']);
    const broken = cwd === undefined ||
        Number.isNaN(writtenAt) ||
        snapshotDir === undefined ||
        !isStatusLineConfig(show) ||
        (rawPace !== null && pace === undefined) ||
        (rawMeeting !== null && meeting === undefined) ||
        (rawRush !== null && typeof rawRush !== 'string') ||
        stamps === undefined ||
        listings === undefined;
    if (broken) {
        return undefined;
    }
    return { cwd, writtenAt, snapshotDir, show, pace, meeting, rush: typeof rawRush === 'string' ? rawRush : undefined, stamps, listings };
}
/**
 * Whether `context` still holds for a refresh in `cwd` at `now`: the same folder, written under `CONTEXT_MAX_AGE_MS`
 * ago (and not ahead of `now`), and every file and folder it read unchanged. A file that could not be stamped counts
 * as changed, so the refresh reads the team again.
 */
export async function isContextFresh(files, context, cwd, now) {
    const age = now - context.writtenAt;
    if (context.cwd !== cwd || age < 0 || age >= CONTEXT_MAX_AGE_MS) {
        return false;
    }
    try {
        for (const [path, stamp] of Object.entries(context.stamps)) {
            if (((await files.stamp(path)) ?? null) !== stamp) {
                return false;
            }
        }
        for (const [dir, listing] of Object.entries(context.listings)) {
            if (listingText(await files.list(dir)) !== listing) {
                return false;
            }
        }
    }
    catch {
        return false;
    }
    return true;
}
/**
 * `Files` over another that stamps each path before its first read and keeps each folder's first listing, so what was
 * read can be checked unchanged later (`isContextFresh`). The stamp is taken before the read: a file that changes
 * between the two then reads as changed, never as the old text under the new stamp. Asking about a path (its stamp,
 * size, time, kind or real path) counts as reading it. Writes pass through unrecorded.
 */
export class ReadStampingFiles {
    inner;
    stamps = new Map();
    listings = new Map();
    constructor(inner) {
        this.inner = inner;
    }
    /** Every path stamped and every folder listed so far. */
    recorded() {
        return { stamps: Object.fromEntries(this.stamps), listings: Object.fromEntries(this.listings) };
    }
    read(path) {
        return this.stamped(path, () => this.inner.read(path));
    }
    async stamped(path, reading) {
        if (!this.stamps.has(path)) {
            this.stamps.set(path, (await this.inner.stamp(path)) ?? null);
        }
        return reading();
    }
    readTail(path, maxBytes) {
        return this.stamped(path, () => this.inner.readTail(path, maxBytes));
    }
    readHead(path, maxBytes) {
        return this.stamped(path, () => this.inner.readHead(path, maxBytes));
    }
    append(path, text) {
        return this.inner.append(path, text);
    }
    write(path, text) {
        return this.inner.write(path, text);
    }
    createExclusive(path, text) {
        return this.inner.createExclusive(path, text);
    }
    async list(dir) {
        const names = await this.inner.list(dir);
        if (!this.listings.has(dir)) {
            this.listings.set(dir, listingText(names));
        }
        return names;
    }
    makeFolder(path) {
        return this.inner.makeFolder(path);
    }
    remove(path) {
        return this.inner.remove(path);
    }
    removeFolder(path) {
        return this.inner.removeFolder(path);
    }
    move(from, to) {
        return this.inner.move(from, to);
    }
    stamp(path) {
        return this.stamped(path, () => this.inner.stamp(path));
    }
    modifiedAt(path) {
        return this.stamped(path, () => this.inner.modifiedAt(path));
    }
    size(path) {
        return this.stamped(path, () => this.inner.size(path));
    }
    realPath(path) {
        return this.stamped(path, () => this.inner.realPath(path));
    }
    isPlainFile(path) {
        return this.stamped(path, () => this.inner.isPlainFile(path));
    }
}
/**
 * Writes the session's context and, on the session's first write (no file of its own there yet), removes the
 * contexts no refresh rewrote in `CONTEXT_PRUNE_AGE_MS`: those of closed sessions. A failed removal is left for the
 * next session's first write.
 */
export async function writeContext(files, kitHome, sessionId, context) {
    const path = contextPathOf(kitHome, sessionId);
    const first = (await files.stamp(path)) === undefined;
    await files.write(path, formatContext(context));
    if (!first) {
        return;
    }
    const dir = contextDirOf(kitHome);
    for (const name of await files.list(dir)) {
        const other = join(dir, name);
        const changed = other === path ? undefined : await files.modifiedAt(other);
        if (changed !== undefined && context.writtenAt - changed >= CONTEXT_PRUNE_AGE_MS) {
            await files.remove(other).catch(() => false);
        }
    }
}
