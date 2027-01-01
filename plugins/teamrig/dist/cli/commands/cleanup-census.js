import { LeadTree } from "../../config/lead-tree.js";
import { launcherCensus } from "../../open/launcher-census.js";
import { isDispatcherLine } from "./queue-dispatch.js";
/**
 * A dispatcher started this long ago or less may not have written its record yet (it writes it once it holds the
 * folder, or waits to take it over), so the census never calls it stale.
 */
export const DISPATCHER_SETTLE_MS = 30_000;
const ORPHAN_TEXT = {
    'starter-gone': 'its terminal has ended',
    'starter-reused': 'its terminal has ended and a later process holds its id',
};
/** Whose what a launcher runs is: its session's, or none's where its command line names no team. */
export function ownerOfLaunch({ session, team }) {
    return team === undefined ? { kind: 'none' } : { kind: 'session', team, session };
}
function launcherRow(launcher, own) {
    return {
        pid: launcher.pid,
        kind: 'launcher',
        owner: ownerOfLaunch(launcher),
        state: launcher.orphaned === undefined ? 'live' : 'stale',
        reason: launcher.orphaned === undefined ? 'its tab is open' : ORPHAN_TEXT[launcher.orphaned],
        startedMs: launcher.startedMs,
        own: own.has(launcher.pid),
        launcher,
    };
}
function teamsOf(folders) {
    return [...new Set(folders.flatMap((folder) => folder.teams))].sort();
}
/** The console host Windows runs beside a console program: its child, but no step. */
const CONSOLE_HOST = /^conhost\.exe$/i;
/**
 * Whether a process the dispatcher started still runs. A dispatcher of another kit home on this host (a trial's) is
 * named by no folder read here, so only its step's process shows it busy. A listed child older than the dispatcher is
 * another's: Windows reuses ids.
 */
function runsAChild(pid, startedMs, listed) {
    return listed.some((entry) => entry.info.parentPid === pid &&
        entry.info.pid !== pid &&
        !CONSOLE_HOST.test(entry.info.name) &&
        !(startedMs !== undefined && entry.startedMs !== undefined && entry.startedMs < startedMs));
}
/** Where a dispatcher stands by the folders' facts, what it runs, its start and the caller's lineage. */
export function dispatcherStand(pid, startedMs, input) {
    const holding = input.folders.filter((folder) => folder.holders.has(pid));
    if (holding.length > 0) {
        return { owner: { kind: 'teams', teams: teamsOf(holding) }, state: 'holds', reason: 'it holds a step: a newer dispatcher adopts its waiting steps, so it is never stopped' };
    }
    const naming = input.folders.filter((folder) => folder.named.has(pid));
    if (naming.length > 0) {
        return { owner: { kind: 'teams', teams: teamsOf(naming) }, state: 'live', reason: 'its detached folder names it' };
    }
    if (input.own.has(pid)) {
        return { owner: { kind: 'none' }, state: 'live', reason: 'this command runs under it' };
    }
    if (runsAChild(pid, startedMs, input.listed)) {
        return { owner: { kind: 'none' }, state: 'holds', reason: 'a process it started still runs, so it is never stopped' };
    }
    if (startedMs !== undefined && input.nowMs - startedMs < DISPATCHER_SETTLE_MS) {
        return { owner: { kind: 'none' }, state: 'live', reason: 'it started under 30 s ago, before its record' };
    }
    if (input.unread.length > 0) {
        return { owner: { kind: 'none' }, state: 'live', reason: `the folder of ${input.unread.join(', ')} could not be read, as its config did not load` };
    }
    return { owner: { kind: 'none' }, state: 'stale', reason: "no team's detached folder names it" };
}
/**
 * Every teamrig process on this host a cleanup weighs: each `teamrig launch` (a tab's root, stale once its terminal
 * ended) and each queue dispatcher (`queue --dispatch`). A dispatcher holding a step is never stale, as a newer
 * dispatcher adopts its waiting steps; one its folder names, or started in the last 30 s, is live; one no team's
 * folder names is stale, owned by none: the root lead's.
 */
export function cleanupCensus(input) {
    const launchers = launcherCensus(input.listed, input.own).launchers.map((launcher) => launcherRow(launcher, input.own));
    const dispatchers = input.listed
        .filter((entry) => isDispatcherLine(entry.info.commandLine))
        .map((entry) => ({
        pid: entry.info.pid,
        kind: 'dispatcher',
        ...dispatcherStand(entry.info.pid, entry.startedMs, input),
        startedMs: entry.startedMs,
        own: input.own.has(entry.info.pid),
    }));
    return [...launchers, ...dispatchers];
}
/** The caller's scope on its team: by its team's lead tree, and the team tree for a lead's teams below. */
export function scopeOf(caller, team, config, tree) {
    if (config.roles.lead === caller) {
        return { kind: 'tree', teams: new Set([team, ...tree.descendantsOf(team)]), unowned: tree.parentOf(team) === undefined };
    }
    const leads = new LeadTree(config);
    return { kind: 'sessions', team, sessions: new Set([caller, ...(leads.isLeader(caller) ? leads.groupOf(caller) : [])]) };
}
/** Whether what `owner` has is the caller's to stop by its scope. */
export function inScope(owner, scope) {
    if (scope.kind === 'sessions') {
        return owner.kind === 'session' && owner.team === scope.team && scope.sessions.has(owner.session);
    }
    switch (owner.kind) {
        case 'session':
            return scope.teams.has(owner.team);
        case 'teams':
            return owner.teams.some((team) => scope.teams.has(team));
        case 'none':
            return scope.unowned;
    }
}
/** The owner as a census line says it. */
export function ownerText(owner) {
    switch (owner.kind) {
        case 'session':
            return `${owner.team}/${owner.session}`;
        case 'teams':
            return owner.teams.join(',');
        case 'none':
            return '(no team)';
    }
}
