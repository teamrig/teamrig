import * as nodePath from 'node:path';
import { connectorsFolder } from "../cli/connector-state.js";
import { lineFrontPath } from "../delivery/line-front-store.js";
import { layoutPaths } from "../register/layout.js";
const team = (folder = false) => ({ side: 'team', folder });
const machine = (folder = false) => ({ side: 'machine', folder });
/**
 * Every team path's side. A Record over every key, so a new TeamPaths entry does not compile until it declares one.
 * Inside a folder the longest entry wins: the budget logs below `usage/` are the team's although the meter files
 * beside them are the machine's.
 */
export const TEAM_FILES = {
    config: team(),
    teamRules: team(),
    backups: machine(true),
    events: team(),
    eventsLock: machine(),
    published: machine(true),
    publisherLock: machine(),
    goals: team(),
    goalsLock: machine(),
    idsLock: machine(),
    inbox: team(true),
    inboxMarks: team(),
    inboxShown: machine(),
    inboxShownLock: machine(),
    bindHints: machine(),
    bindHintsLock: machine(),
    archive: team(true),
    coldSends: machine(),
    meeting: team(),
    meetingBreakthrough: machine(),
    meetingSpotlit: machine(),
    meetings: team(),
    meetingsLock: machine(),
    daySchedule: team(),
    decisionsAsked: team(),
    ruleVerdicts: team(),
    taskFilesCache: machine(),
    renames: team(),
    renamesLock: machine(),
    stepBackups: machine(),
    stepBackupsLock: machine(),
    ownerProofNonces: machine(),
    ownerProofNoncesLock: machine(),
    // It travels with the config's pins, so a moved team whose pins are later emptied still reads turned down.
    ownerProofEnrolment: team(),
    // The owner's signed acts are the team's record, as its grants are; each proof names the host it was signed on, so on
    // a new machine they read unproven until the owner signs them again there, as a moved grant does.
    ownerActs: team(),
    ownerActsLock: machine(),
    // The owner's grants are the team's record, so they move with it; their lock is this machine's.
    delegations: team(),
    delegationsLock: machine(),
    skills: team(true),
    refresh: machine(true),
    handover: team(true),
    tasks: team(true),
    cases: team(true),
    notes: team(true),
    // Built from the team's files, so a moved team builds its own.
    recall: machine(true),
    verifyNotices: machine(),
    modelNotices: machine(true),
    leaderDigest: machine(true),
    effortWriteback: machine(true),
    effortChanges: team(),
    replies: team(),
    seen: team(true),
    unownedNotices: machine(),
    unownedNoticesLock: machine(),
    checkSeen: machine(true),
    usage: machine(true),
    configDirRecord: machine(),
    skillsScorecard: machine(),
    period: machine(),
    meterLog: machine(),
    extraLog: machine(),
    teamWeek: machine(),
    rollup: machine(true),
    sessionsWeek: machine(),
    tasksWeek: machine(),
    lifts: team(),
    cuts: team(),
    bursts: team(),
    hires: team(),
    stackChecks: team(),
    configLock: machine(),
    lastTaskAsks: machine(true),
    keepWorkingAsks: machine(true),
    keepWorkingPushes: machine(true),
    warn: machine(true),
    logs: machine(true),
    hookless: machine(),
    hooklessLock: machine(),
    idlePass: machine(),
    idlePassLock: machine(),
    idlePassLog: machine(),
    idlePassLogLock: machine(),
    wake: machine(true),
    wakeAsks: machine(true),
    wakeLog: machine(),
    wakeLogLock: machine(),
    handTraceLog: machine(),
    handTraceLock: machine(),
    launchSettings: machine(true),
    promptAnswers: team(),
    promptAnswersLock: machine(),
    acts: team(),
    actsLock: machine(),
    rulesChanges: team(),
    rulesChangesLock: machine(),
    turnLog: machine(true),
    sessions: machine(true),
    tabs: machine(true),
    tabAsks: machine(),
    needsYouSent: machine(),
    needsYouLock: machine(),
    needsYouWatch: machine(),
    promptHoldsPaged: machine(),
    sessionLog: machine(),
    closing: machine(true),
    // A leader's hold is the team's decision, so a team moved mid-hold stays held until the end it set.
    holds: team(),
    // An applied trim's record moves with the register it retagged, so an undo still finds its moves.
    weekTrims: team(true),
    secretIncidents: { side: 'private', folder: false },
    secretIncidentsLock: machine(),
    execAudit: machine(),
    execAuditLock: machine(),
    execOut: machine(true),
};
function isTeamFileKey(key) {
    return Object.hasOwn(TEAM_FILES, key);
}
/**
 * The team's inventory: every TeamPaths entry, then the state files their own modules name outside TeamPaths (the
 * register's snapshot, the run line's front, the connectors' state, the delivery folder).
 */
export function teamInventory(paths, places) {
    const declared = Object.keys(TEAM_FILES).filter(isTeamFileKey).map((key) => ({ path: paths[key], kind: TEAM_FILES[key] }));
    return [
        ...declared,
        { path: layoutPaths(paths.events).snapshot, kind: team() },
        { path: lineFrontPath(paths.state), kind: machine() },
        { path: connectorsFolder(paths), kind: team(true) },
        { path: places.deliveryDir, kind: machine(true) },
    ];
}
/** The entry's length when `file` is the entry or lies inside a folder entry, so the longest match wins; else undefined. */
function matchLength(entry, file, rules) {
    const rel = rules.relative(entry.path, file);
    if (rel === '') {
        return entry.path.length;
    }
    const outside = rel === '..' || rel.startsWith(`..${rules.sep}`) || rules.isAbsolute(rel);
    return entry.kind.folder && !outside ? entry.path.length : undefined;
}
/**
 * The side of one file of the team: the longest entry that is the file or a folder holding it, with the OS's own path
 * rules (case on Windows, either slash), else `unknown`.
 */
export function sideOf(inventory, file, rules = nodePath) {
    let best;
    for (const entry of inventory) {
        const length = matchLength(entry, file, rules);
        if (length !== undefined && (best === undefined || length > best.length)) {
            best = { length, side: entry.kind.side };
        }
    }
    return best?.side ?? 'unknown';
}
