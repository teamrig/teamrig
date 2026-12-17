import { errorMessage } from "../core/guards.js";
import { samePath } from "../core/paths.js";
import { customTitleOf } from "../names/title.js";
import { CARRY_TAIL_BYTES } from "../refresh/carry.js";
import { turnRunning } from "../refresh/turn.js";
import { ARCHIVE_KEEP_MS } from "./archive.js";
import { chooseMode, CLOSED_KEEP_MS, continuePrompt, diedAt, endFactsOf, HUNG_AFTER_MS, judgeEntry, lastRecordedEffort, lostWorkOf, nearestExistingFolder, placeByEntry, selectRestorePlan, summarizeRestore, } from "./plan.js";
import { teamSessionOf } from "./teams.js";
import { KIND_TAIL_BYTES, transcriptKindOf } from "./transcript-kind.js";
/** How long the person has to start, idle or cancel the restore before it starts on its own. */
export const COUNTDOWN_SECONDS = 60;
/** The pause after each reopened tab, so the terminal and Claude Code start it before the next. */
export const TAB_STAGGER_MS = 4_000;
/** How long a tab the host has no room for waits between looks at the room. */
export const ROOM_POLL_MS = 15_000;
/**
 * The config's `launch.<id>.effort` wins once set, so a restore after a config change brings the session back on the
 * new level, not the old one its transcript ran at (T2440); a session the config leaves unset comes back at its last.
 */
function reopenEffortOf(reader, team, text) {
    if (team?.effort !== undefined) {
        return { level: team.effort, from: 'config' };
    }
    const last = reader === undefined ? undefined : lastRecordedEffort(reader, text);
    return last === undefined ? undefined : { level: last, from: 'last run' };
}
/** The effort in words for the preview and the log: `high (config)`, `max (last run)` or `default`. */
function effortWords(effort) {
    return effort === undefined ? 'default' : `${effort.level} (${effort.from})`;
}
/** What the machine says of each recorded session: still running, where its transcript is and what it says. */
async function factsOf(deps, entries, since) {
    const running = new Set();
    const transcripts = new Map();
    const kinds = new Map();
    const stalled = new Set();
    const unread = new Map();
    const now = deps.clock.now();
    // One at a time: on Windows each process check starts a program.
    for (const entry of entries) {
        const live = await deps.stillRunning(entry);
        if (live) {
            running.add(entry.hostSession);
        }
        const host = deps.hostOf(entry);
        if (host.kind === 'unread') {
            unread.set(entry.hostSession, host.why);
            continue;
        }
        const transcript = await host.transcriptOf(entry);
        if (transcript !== undefined) {
            transcripts.set(entry.hostSession, transcript);
            const tail = await deps.readTail(transcript, KIND_TAIL_BYTES);
            if (tail !== undefined) {
                kinds.set(entry.hostSession, transcriptKindOf(host.reader, tail));
                if (live && turnRunning(host.reader, tail) && (await stalledSince(deps, transcript, now))) {
                    stalled.add(entry.hostSession);
                }
            }
        }
    }
    const closedByTeamrig = new Set(deps.teams.flatMap((team) => [...team.closed]));
    const movedTo = movedToOf(entries, deps.teams);
    const placeOf = (entry) => {
        const host = deps.hostOf(entry);
        return host.kind === 'read' ? placeByEntry(host.placeOf)(entry) : undefined;
    };
    return { now, since, shutdown: await deps.shutdowns.lastShutdown(), running, stalled, transcripts, kinds, placeOf, unread, closedByTeamrig, movedTo };
}
/**
 * Each entry's host session whose team moved to another machine, with where it moved. A moved team stays in the
 * teams read: dropped, its sessions would read as no team's and be reopened like any tab (T6844).
 */
function movedToOf(entries, teams) {
    const movedTo = new Map();
    for (const entry of entries) {
        const teamId = teamSessionOf(entry, teams)?.team;
        const moved = teams.find((team) => team.team === teamId)?.moved;
        if (moved !== undefined) {
            movedTo.set(entry.hostSession, moved.to);
        }
    }
    return movedTo;
}
/** Whether the transcript was last written HUNG_AFTER_MS ago or more: a live turn writes it at each step. */
async function stalledSince(deps, transcript, now) {
    const modifiedAt = await deps.modifiedAt(transcript);
    return modifiedAt !== undefined && now - modifiedAt >= HUNG_AFTER_MS;
}
/** What a session of a host whose transcripts are not read leaves running, as far as the restore can tell: nothing. */
const NOTHING_READ = { background: 0, crons: 0, wake: false };
/**
 * The label is the team session's name, else the title the person gave the session, else its short id. Each is read
 * through the reader of the host the session ran in; a host teamrig cannot read tells only what its entry kept.
 */
async function itemOf(deps, facts, judged) {
    const { entry } = judged;
    const host = deps.hostOf(entry);
    const read = host.kind === 'read' ? host : undefined;
    const transcript = read === undefined ? undefined : facts.transcripts.get(entry.hostSession);
    const text = (transcript === undefined ? undefined : await deps.readTail(transcript, CARRY_TAIL_BYTES)) ?? '';
    const lost = read === undefined ? NOTHING_READ : lostWorkOf(read.reader, text, Buffer.byteLength(text, 'utf8') >= CARRY_TAIL_BYTES, diedAt(entry, facts.shutdown?.start));
    const team = teamSessionOf(entry, deps.teams);
    const title = read === undefined ? undefined : customTitleOf(read.reader, text);
    const label = team?.name ?? title ?? `session ${entry.hostSession.slice(0, 8)}`;
    const resumeFolder = read === undefined || transcript === undefined ? undefined : read.resumeFolderOf(transcript, text, entry.projectDir);
    return { ...judged, transcript, resumeFolder, label, team, lost, effort: reopenEffortOf(read?.reader, team, text), ...chooseMode(entry, lost, team?.isLead === true) };
}
/**
 * The folder a restored session reopens in: the one `claude --resume` finds its transcript from, since Claude Code
 * files a session that went into a worktree under that worktree's project folder and resumes it from there alone
 * (T1426); else the folder it started in, or the nearest existing parent of it when that is gone, or the home folder.
 */
async function reopenFolderOf(deps, item) {
    const { resumeFolder, entry } = item;
    if (resumeFolder !== undefined && (await deps.probe.kind(resumeFolder)) === 'folder') {
        const moved = !samePath(resumeFolder, entry.projectDir, deps.platform);
        return { folder: resumeFolder, note: moved ? `resumed in ${resumeFolder}, the folder its transcript is filed under` : undefined };
    }
    const folder = (await nearestExistingFolder(entry.projectDir, deps.probe)) ?? deps.home;
    return { folder, note: folder === entry.projectDir ? undefined : `${entry.projectDir} is gone; opened in ${folder}` };
}
async function itemsOf(deps, facts, restore) {
    const items = [];
    for (const judged of restore) {
        items.push(await itemOf(deps, facts, judged));
    }
    return items;
}
function modeWords(item) {
    return item.mode === 'continue' ? `continue: ${item.why}` : 'idle';
}
/** How the other sessions of a lead's team come back, for the lead's first prompt. */
function leadSummaryOf(lead, items) {
    const others = items.filter((item) => item !== lead && item.team?.team === lead.team?.team);
    return summarizeRestore(others.map(({ label, mode, why }) => ({ label, mode, why })));
}
const ARCHIVE_KEEP_DAYS = ARCHIVE_KEEP_MS / 86_400_000;
/**
 * Moves each entry no restore needs to the archive, then deletes the archived ones past ARCHIVE_KEEP_MS. The copy is
 * written before the entry is removed, so a run stopped between the two leaves it in both, never in neither.
 */
async function prune(deps, discard) {
    const now = deps.clock.now();
    for (const { entry, reason } of discard) {
        await deps.archive.put({ entry, archivedAt: now, reason });
        await deps.registry.remove(entry.hostSession);
        await deps.log(`archived ${entry.hostSession} (${reason})`);
    }
    const purged = await deps.archive.purge(now);
    if (purged.length > 0) {
        await deps.log(`archive: deleted ${purged.length} archived ${ARCHIVE_KEEP_DAYS} days ago or earlier`);
    }
}
async function planOf(deps, since) {
    const entries = await deps.registry.list();
    const facts = await factsOf(deps, entries, since);
    return { entries, facts, plan: selectRestorePlan(entries, facts) };
}
function printJudged(deps, verdict, list) {
    for (const { entry, reason } of list) {
        deps.print(`${verdict.padEnd(8)} ${entry.hostSession}  ${reason}  ${entry.projectDir}`);
    }
}
function printItems(deps, verdict, items) {
    for (const item of items) {
        deps.print(`${verdict.padEnd(8)} ${item.entry.hostSession}  ${item.label}  ${item.reason}; ${modeWords(item)}; effort ${effortWords(item.effort)}  ${item.entry.projectDir}`);
    }
}
/** `restore`: what a restore now would do with each recorded session, changing nothing. */
export async function previewRestore(deps) {
    const { entries, facts, plan } = await planOf(deps, deps.clock.now());
    if (entries.length === 0) {
        deps.print('No AI CLI session is recorded.');
        return;
    }
    const items = await itemsOf(deps, facts, plan.restore);
    printItems(deps, 'RESTORE', items);
    printItems(deps, 'CLOSED', await itemsOf(deps, facts, plan.closed));
    printItems(deps, 'HUNG', await itemsOf(deps, facts, plan.hung));
    printJudged(deps, 'KEEP', plan.keep);
    printJudged(deps, 'DISCARD', plan.discard);
    for (const lead of items.filter((item) => item.team?.isLead === true)) {
        const summary = leadSummaryOf(lead, items);
        deps.print(`Lead ${lead.label} hears: ${summary === '' ? 'no other session of its team' : summary}`);
    }
}
/**
 * `restore check` at logon: drops the entries no restore needs; the count of sessions to restore and the logon time.
 * The count leaves out the tabs closed outside a shutdown: they are kept for a `restore run` the person starts, and
 * open no restore tab by themselves.
 */
export async function checkRestore(deps) {
    const since = deps.clock.now();
    const { plan } = await planOf(deps, since);
    await prune(deps, plan.discard);
    await deps.log(`check: ${plan.restore.length} to restore, ${plan.keep.length} kept, ${plan.closed.length} closed, ${plan.hung.length} hung`);
    return { since, count: plan.restore.length };
}
function progressWords({ opened, skipped, failed, total }) {
    return `${opened} opened, ${skipped} skipped, ${failed} failed of ${total}`;
}
function printGroup(deps, heading, items) {
    deps.print(heading);
    for (const item of items) {
        deps.print(`  ${item.label}   [${item.reason}; ${modeWords(item)}]   ${item.entry.projectDir}`);
    }
}
const KEEP_HOURS = CLOSED_KEEP_MS / 3_600_000;
/**
 * Reopens the sessions the last shutdown killed, after a countdown the person may cut short, turn into an
 * idle reopen of all, or cancel. The tabs closed outside a shutdown are listed apart and reopen only with `a`,
 * unless no session is to restore: then they are what the person ran it for, and the countdown takes them. A tab
 * still running but hung mid-turn is listed apart too and, only with `k`, its process is ended and it reopens (T1744).
 * Each is judged again just before its tab opens, since a second run or the person may have reopened it
 * meanwhile. Its entry counts the attempt before the tab opens, so a session that keeps failing to resume is
 * dropped after MAX_RESTORE_ATTEMPTS; a tab that did not open takes the count back. The log says when the
 * reopening starts and ends, and how far it got when its tab is closed meanwhile, so a run that stopped short is
 * never mistaken for one that finished (T1439).
 */
export async function runRestore(deps, since) {
    const { facts, plan } = await planOf(deps, since);
    await prune(deps, plan.discard);
    if (plan.restore.length === 0 && plan.closed.length === 0 && plan.hung.length === 0) {
        deps.print('No AI CLI sessions to restore.');
        await deps.log('run: nothing to restore');
        return { opened: 0, failed: 0 };
    }
    const restored = await itemsOf(deps, facts, plan.restore);
    const closed = await itemsOf(deps, facts, plan.closed);
    const hung = await itemsOf(deps, facts, plan.hung);
    const first = restored.length > 0 ? restored : closed;
    const extra = restored.length > 0 ? closed : [];
    if (restored.length > 0) {
        printGroup(deps, `Sessions the last shutdown interrupted (${restored.length}):`, restored);
    }
    else if (closed.length > 0) {
        printGroup(deps, `Sessions closed outside a shutdown in the last ${KEEP_HOURS} h (${closed.length}):`, closed);
    }
    if (extra.length > 0) {
        printGroup(deps, `Closed outside a shutdown in the last ${KEEP_HOURS} h (${extra.length}), reopened only with [a]:`, extra);
    }
    // A live process may still be working, so a hung tab is never ended unless the person presses k.
    if (hung.length > 0) {
        printGroup(deps, `Still running but hung mid-turn (${hung.length}), ended and reopened only with [k]:`, hung);
    }
    deps.print('Sessions marked "continue" resume with a message to re-check the state and carry on (mid-turn, an API error, ' +
        'work live at the shutdown, or the lead); the others reopen idle, with no prompt.');
    const progress = { started: false, total: first.length, opened: 0, skipped: 0, failed: 0 };
    const unwatch = deps.stops.watch((signal) => deps.log(`run: interrupted by ${signal} ${progress.started ? `after ${progressWords(progress)}` : 'at the countdown'}`));
    try {
        await reopenAll(deps, facts, { first, extra, hung }, progress);
    }
    finally {
        unwatch();
    }
    return { opened: progress.opened, failed: progress.failed };
}
function takenOf(choice, { first, extra, hung }) {
    if (choice === 'all') {
        return [...first, ...extra];
    }
    return choice === 'kill' ? [...first, ...hung] : first;
}
function howWords(choice, { extra, hung }) {
    if (choice === 'idle') {
        return ', all idle';
    }
    if (choice === 'all') {
        return `, the ${extra.length} closed too`;
    }
    return choice === 'kill' ? `, the ${hung.length} hung too` : '';
}
async function reopenAll(deps, facts, groups, progress) {
    const choice = await deps.countdown.choose(COUNTDOWN_SECONDS, groups.extra.length, groups.hung.length);
    if (choice === 'cancel') {
        deps.print('Cancelled: nothing was reopened. Run "teamrig restore run" to try again.');
        await deps.log('run: cancelled');
        return;
    }
    const taken = takenOf(choice, groups);
    const chosen = choice === 'idle' ? taken.map((item) => ({ ...item, mode: 'idle', why: 'reopened idle' })) : taken;
    progress.started = true;
    progress.total = chosen.length;
    const how = howWords(choice, groups);
    await deps.log(`run: started, ${chosen.length} to reopen${how}`);
    for (const [index, item] of chosen.entries()) {
        const outcome = await reopenItem(deps, facts, item, chosen);
        progress[outcome] += 1;
        if (outcome === 'opened' && index < chosen.length - 1) {
            await deps.sleep(TAB_STAGGER_MS);
        }
    }
    await deps.log(`run: done, ${progressWords(progress)}`);
}
async function reopenItem(deps, facts, item, items) {
    const id = item.entry.hostSession;
    const current = await deps.registry.read(id);
    const recheck = current === undefined ? { verdict: 'discard', reason: 'its entry is gone' } : judgeEntry(current, { ...facts, now: deps.clock.now() });
    // A closed or hung tab the person chose to reopen still judges so; any other verdict means it needs no reopen now.
    if (current === undefined || recheck.verdict === 'keep' || recheck.verdict === 'discard') {
        deps.print(`Skipped ${item.label} (${recheck.reason})`);
        await deps.log(`run: skipped ${id} (${recheck.reason})`);
        return 'skipped';
    }
    // Its team session may run in another conversation, opened by hand or by this run: a tab for this one would be a
    // second run its launch refuses, left open on the refusal (T6992).
    const running = item.team === undefined ? undefined : await deps.teamSessionRun(item.team, current.pid);
    if (running !== undefined) {
        deps.print(`Skipped ${item.label} (${running})`);
        await deps.log(`run: skipped ${id} (${running})`);
        return 'skipped';
    }
    if (recheck.verdict === 'hung') {
        // Its live process holds the session: a resume beside it would run the same session twice.
        const ended = await deps.end(current);
        if (ended.kind === 'failed') {
            deps.print(`FAILED to end hung ${item.label}: ${ended.error}`);
            await deps.log(`run: failed ${id} (could not end its hung process: ${ended.error})`);
            return 'failed';
        }
        await deps.log(`run: ended hung ${id} (${ended.kind})`);
    }
    const { folder, note } = await reopenFolderOf(deps, item);
    const others = item.team?.isLead === true ? leadSummaryOf(item, items) : undefined;
    const prompt = item.mode === 'idle' ? undefined : continuePrompt(endFactsOf(current, facts.shutdown), item.lost, others);
    await deps.registry.write({ ...current, transcriptPath: item.transcript ?? current.transcriptPath, restoreAttempts: current.restoreAttempts + 1, restoredAt: deps.clock.now() });
    const outcome = await reopenWithRoom(deps, item, { hostSession: id, title: item.label, folder, team: item.team, effort: item.effort?.level, prompt, ...(current.host === undefined ? {} : { host: current.host }) });
    if (outcome.kind === 'no-room') {
        await deps.registry.write(current);
        deps.print(`HELD ${item.label}: ${outcome.why}. Run "teamrig restore run" to reopen it once the host has room.`);
        await deps.log(`run: held ${id} (no room on the host)`);
        return 'failed';
    }
    if (outcome.kind === 'failed') {
        await deps.registry.write(current);
        deps.print(`FAILED to reopen ${item.label}: ${outcome.why}`);
        await deps.log(`run: failed ${id} (${outcome.why})`);
        return 'failed';
    }
    if (note !== undefined) {
        deps.print(`  (${note})`);
    }
    deps.print(`Opened ${item.label} (${modeWords(item)})`);
    await deps.log(`run: opened ${id} (${modeWords(item)}) at effort ${effortWords(item.effort)}; ${outcome.launch}`);
    return 'opened';
}
/** One reopen; a throw is a tab that did not open. */
async function reopenOnce(deps, tab) {
    try {
        return await deps.reopen(tab);
    }
    catch (error) {
        return { kind: 'failed', why: errorMessage(error) };
    }
}
/**
 * Reopens the tab, waiting while the host has no room for it (T2283): a restore brings back every session the
 * shutdown killed at once, and tabs opened past the host's memory get Claude Code processes killed by its low-memory
 * reaper. It looks again every ROOM_POLL_MS for `roomWaitMs`, by when the tabs opened before it no longer hold the
 * room they were counted at; with no room even then it gives this tab up and the run goes on with the next.
 */
async function reopenWithRoom(deps, item, tab) {
    const deadline = deps.clock.now() + deps.roomWaitMs;
    let outcome = await reopenOnce(deps, tab);
    if (outcome.kind !== 'no-room') {
        return outcome;
    }
    deps.print(`Waiting up to ${Math.ceil(deps.roomWaitMs / 60_000)} min for room to reopen ${item.label}: ${outcome.why}`);
    await deps.log(`run: waiting for room for ${item.entry.hostSession}`);
    while (outcome.kind === 'no-room' && deps.clock.now() < deadline) {
        await deps.sleep(ROOM_POLL_MS);
        outcome = await reopenOnce(deps, tab);
    }
    return outcome;
}
