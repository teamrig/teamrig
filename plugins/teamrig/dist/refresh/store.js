import { join } from 'node:path';
import { writableObject } from "../core/jsonl.js";
import { formatCarriedJobs, parseCarriedJobs } from "./carry.js";
import { formatRestartHold, holdAlive, parseRestartHold } from "./helper-hold.js";
import { RestartLog } from "./restart-log.js";
import { formatParkedRestart, formatRefreshRequest, formatRefreshState, formatRestartCancel, formatRestartRequest, parseParkedRestart, parseRefreshRequest, parseRefreshState, parseRefreshWindow, parseRestartCancel, parseRestartRequest, REFRESH_STATE_FORMAT, } from "./state.js";
/**
 * Each session's refresh files. The state (`<id>.json`) is written only by the session itself, from
 * its commands and hooks; the lead's request (`<id>.request.json`) is a file of its own, so neither
 * write ever overwrites the other's; so is the automatic restart (`<id>.restart.json`), which the
 * session's hooks, its restart and `teamrig launch` share, and the restart held back until work comes
 * (`<id>.parked.json`), which its Stop hook writes and its wake check arms; what cancelled a pending restart
 * (`<id>.cancel.json`) is written by its prompt hook for the restart's runner to log; a runner that the session's
 * helpers hold says in `<id>.hold.json` that it still runs. The jobs a /clear left live in the session's process
 * (`<id>.carried.json`) are written by its SessionStart hook. A late take of the refresh holds
 * `<id>.late-take-<ms>.json` while it runs (`late-take.ts`). Ids are session ids, checked by the roster, so they
 * are safe in a path.
 */
export class RefreshStore {
    files;
    paths;
    constructor(files, paths) {
        this.files = files;
        this.paths = paths;
    }
    /**
     * The folder holding the session's handover and no other session's file, nor its `.owner.md`: the one handover
     * folder a write-limited start may be granted (T6381 R1).
     */
    handoverFolder(id) {
        return join(this.paths.handover, id);
    }
    /** Where the session writes its handover before a refresh. */
    handoverPath(id) {
        return join(this.handoverFolder(id), `${id}.md`);
    }
    /**
     * Moves the handover a teamrig before T6412 wrote straight in the handover folder into the session's own folder,
     * so a session refreshed, closed or retired before the upgrade still starts on it. Nothing when there is none, or
     * the session's folder already holds one, which is newer. Of two starts moving it at once, the one that finds it
     * gone does nothing.
     */
    async adoptOlderHandover(id) {
        const path = this.handoverPath(id);
        if ((await this.files.size(path)) !== undefined) {
            return;
        }
        try {
            await this.files.move(this.olderHandoverPath(id), path);
        }
        catch (error) {
            if ((await this.files.size(path)) === undefined) {
                throw error;
            }
        }
    }
    /**
     * The session's handover folder, made now with any older handover moved in, for a start that grants it as a write
     * root: a sandbox grants a folder that is there, so the session can write its handover from its first turn.
     */
    async writableHandoverFolder(id) {
        await this.adoptOlderHandover(id);
        const folder = this.handoverFolder(id);
        await this.files.makeFolder(folder);
        return folder;
    }
    /**
     * Where a handover a record names is now: a retire before T6412 recorded the older path, so its handover is moved
     * into the session's folder and that path given; any other path as recorded.
     */
    async handoverNow(id, recorded) {
        if (recorded !== this.olderHandoverPath(id)) {
            return recorded;
        }
        await this.adoptOlderHandover(id);
        return this.handoverPath(id);
    }
    /** Where a fresh start finds what the owner typed in the session its refresh replaced (owner-turns.ts). */
    ownerTurnsPath(id) {
        return join(this.paths.handover, `${id}.owner.md`);
    }
    /**
     * Where a late take (`late-take.ts`) leaves the rest of the start note its SessionStart hook could not give, for its
     * one-line wake to name: a wake goes out as an inbox line too, which holds no line breaks.
     */
    lateNotePath(id) {
        return join(this.paths.handover, `${id}.start.md`);
    }
    async setLateNote(id, lines) {
        await this.files.write(this.lateNotePath(id), `${lines.join('\n')}\n`);
    }
    /**
     * Where the handover of a session whose refresh is ready is: a start of the session takes it then, so its reopen
     * starts fresh on it (T2354) and the idle pass may close it even when its context is too big to resume (T1248).
     * Undefined in any other phase.
     */
    async readyHandover(id) {
        if ((await this.state(id))?.phase !== 'ready') {
            return undefined;
        }
        await this.adoptOlderHandover(id);
        return this.handoverPath(id);
    }
    /** The handover's text; undefined when the session has not written one. */
    async handover(id) {
        await this.adoptOlderHandover(id);
        return this.files.read(this.handoverPath(id));
    }
    /** The session's state; undefined when it has none, or the file is damaged or from another format. */
    async state(id) {
        const text = await this.files.read(this.statePath(id));
        return text === undefined ? undefined : parseRefreshState(text);
    }
    /**
     * Writes the session's state, keeping the window fields the file holds: a phase change says nothing of the window.
     * Throws NewerDataError when a newer teamrig wrote the file: an older one never overwrites what it cannot read.
     */
    async setState(id, state) {
        const path = this.statePath(id);
        const text = await this.files.read(path);
        writableObject(path, text, REFRESH_STATE_FORMAT);
        await this.files.write(path, formatRefreshState(state, text === undefined ? {} : parseRefreshWindow(text)));
    }
    /**
     * What the session's state file keeps of the context window of its tab on `hostSession`: none when it has no file or
     * the file holds none. A window another tab of the session reported is left out, so it counts as unreported here.
     */
    async window(id, hostSession) {
        const text = await this.files.read(this.statePath(id));
        const { window, windowHostSession, ...kept } = text === undefined ? {} : parseRefreshWindow(text);
        return window === undefined || windowHostSession === undefined || windowHostSession !== hostSession ? kept : { window, windowHostSession, ...kept };
    }
    /**
     * Writes the window fields given over the file's, keeping its state; throws NewerDataError as `setState` does. Both
     * read, merge and write with no lock, so of two hooks writing at one moment the later drops the other's field, which
     * heals itself at the next tick.
     */
    async setWindow(id, window) {
        const path = this.statePath(id);
        const text = await this.files.read(path);
        writableObject(path, text, REFRESH_STATE_FORMAT);
        const state = text === undefined ? undefined : parseRefreshState(text);
        await this.files.write(path, formatRefreshState(state, { ...(text === undefined ? {} : parseRefreshWindow(text)), ...window }));
    }
    async request(id) {
        const text = await this.files.read(this.requestPath(id));
        return text === undefined ? undefined : parseRefreshRequest(text);
    }
    setRequest(id, request) {
        return this.files.write(this.requestPath(id), formatRefreshRequest(request));
    }
    async clearRequest(id) {
        await this.files.remove(this.requestPath(id));
    }
    /** The team's restart log, beside the restart requests. */
    restartLog() {
        return new RestartLog(this.files, this.paths);
    }
    async restart(id) {
        const text = await this.files.read(this.restartPath(id));
        return text === undefined ? undefined : parseRestartRequest(text);
    }
    setRestart(id, request) {
        return this.files.write(this.restartPath(id), formatRestartRequest(request));
    }
    async clearRestart(id) {
        await this.files.remove(this.restartPath(id));
    }
    /** Records what cancelled the pending restart, for its runner to log (#706). */
    async setCancel(id, cancel) {
        await this.files.write(this.cancelPath(id), formatRestartCancel(cancel));
    }
    /**
     * What cancelled the session's restart request of `at`, removed as it is read; undefined when nothing was recorded for
     * it. A record of another request stays for that request's runner (an old runner still waiting must not spend the
     * record of the request that replaced its own); a damaged one is removed.
     */
    async takeCancel(id, at) {
        const text = await this.files.read(this.cancelPath(id));
        if (text === undefined) {
            return undefined;
        }
        const cancel = parseRestartCancel(text);
        if (cancel !== undefined && cancel.at !== at) {
            return undefined;
        }
        await this.files.remove(this.cancelPath(id));
        return cancel;
    }
    /** What a restart held by the session's helpers says of itself; undefined when none, or the file is damaged. */
    async hold(id) {
        const text = await this.files.read(this.holdPath(id));
        return text === undefined ? undefined : parseRestartHold(text);
    }
    /** Whether the restart asked `at` still runs by its hold record (`holdAlive`). */
    async heldRestartAlive(id, at, now) {
        return holdAlive(await this.hold(id), await this.files.modifiedAt(this.holdPath(id)), at, now);
    }
    setHold(id, hold) {
        return this.files.write(this.holdPath(id), formatRestartHold(hold));
    }
    async clearHold(id) {
        await this.files.remove(this.holdPath(id));
    }
    /** The restart held back until work comes; undefined when none, or the file is damaged. */
    async parked(id) {
        const text = await this.files.read(this.parkedPath(id));
        return text === undefined ? undefined : parseParkedRestart(text);
    }
    setParked(id, parked) {
        return this.files.write(this.parkedPath(id), formatParkedRestart(parked));
    }
    async clearParked(id) {
        await this.files.remove(this.parkedPath(id));
    }
    /** The jobs the last /clear left live in the session's process; undefined when none, or the file is damaged. */
    async carried(id) {
        const text = await this.files.read(this.carriedPath(id));
        return text === undefined ? undefined : parseCarriedJobs(text);
    }
    setCarried(id, jobs) {
        return this.files.write(this.carriedPath(id), formatCarriedJobs(jobs));
    }
    async clearCarried(id) {
        await this.files.remove(this.carriedPath(id));
    }
    /**
     * Claims the late take of the refresh made ready at `readyAt` (`late-take.ts`): true for the one caller that created
     * the claim. The claim's name holds that time, so a claim a stopped taker left blocks only that refresh's late take.
     */
    claimLateTake(id, readyAt) {
        return this.files.createExclusive(this.lateTakePath(id, readyAt), `${readyAt}\n`);
    }
    async releaseLateTake(id, readyAt) {
        await this.files.remove(this.lateTakePath(id, readyAt));
    }
    lateTakePath(id, readyAt) {
        return join(this.paths.refresh, `${id}.late-take-${Date.parse(readyAt)}.json`);
    }
    /** Where a teamrig before T6412 wrote the session's handover: straight in the handover folder. */
    olderHandoverPath(id) {
        return join(this.paths.handover, `${id}.md`);
    }
    statePath(id) {
        return join(this.paths.refresh, `${id}.json`);
    }
    requestPath(id) {
        return join(this.paths.refresh, `${id}.request.json`);
    }
    restartPath(id) {
        return join(this.paths.refresh, `${id}.restart.json`);
    }
    cancelPath(id) {
        return join(this.paths.refresh, `${id}.cancel.json`);
    }
    holdPath(id) {
        return join(this.paths.refresh, `${id}.hold.json`);
    }
    parkedPath(id) {
        return join(this.paths.refresh, `${id}.parked.json`);
    }
    carriedPath(id) {
        return join(this.paths.refresh, `${id}.carried.json`);
    }
}
