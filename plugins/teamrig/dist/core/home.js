import { isAbsolute, join } from 'node:path';
import { ID_PATTERN } from "./ids.js";
export const KIT_NAME = 'teamrig';
/** Environment variables the kit reads; everything else comes from the config file. */
export const ENV = {
    /**
     * Overrides the kit home folder. It is the only override: a plugin user option would reach the hooks
     * but not the `teamrig` commands Claude runs in its Bash tool, so the two would use different homes.
     */
    home: 'TEAMRIG_HOME',
    /** The team a command or hook runs for; wins over a `.teamrig.json` pointer. */
    team: 'TEAMRIG_TEAM',
    /** The calling session's name when `--session` is not given. */
    session: 'TEAMRIG_SESSION',
    /**
     * The token of the host lock a running step holds (`queue`, `merge`, `deploy`), set for the processes it starts:
     * a `teamrig queue` among them, such as a git hook's checks, runs at once under that lock instead of waiting on its parent.
     */
    hostLock: 'TEAMRIG_HOST_LOCK',
    /**
     * The file a queued step may write its status to, one JSON object (a merge's read of its checks), set for the
     * processes it starts; `teamrig queue --json` shows it while the step runs.
     */
    stepStatus: 'TEAMRIG_STEP_STATUS',
    /**
     * How many processes a queued step should run at once (`CpuFit`), set for the processes it starts: the idle cores for
     * one let in on a host with few, and for a heavy step never more than `host.cpuMaxPct` of the cores. A runner that
     * starts a worker per core reads it. Unset for a small step on an idle host, and where the ceiling limits nothing.
     */
    cpuWorkers: 'TEAMRIG_CPU_WORKERS',
    /**
     * The reason `teamrig test --local-why` was given, set for the `teamrig queue` it starts alone: in the command, one
     * shell line, its text would be read as shell. The queue takes it out of its step's environment.
     */
    localWhy: 'TEAMRIG_LOCAL_WHY',
    /** The session `teamrig launch` runs Claude Code for: it starts Claude Code again after an automatic restart. */
    launched: 'TEAMRIG_LAUNCHED',
    /**
     * How many times longer the kit's wall-clock limits on a child program run, 1 to 20 (time-limit.ts). The check sets
     * it for the specs it runs, so a loaded host slows them without failing them; unset, every limit is as written.
     */
    timeScale: 'TEAMRIG_TIME_SCALE',
};
/**
 * The prefix of a connector's off switch, `TEAMRIG_CONNECTOR_<ID>`: a setting of this machine, which turns that
 * connector off whatever the team config says (connector-off.ts).
 */
export const CONNECTOR_OFF_PREFIX = 'TEAMRIG_CONNECTOR_';
/**
 * The kit home is the machine root: each team keeps its config, rules and state in its own folder
 * under `teams/`, so teams on one machine never share a file. It lives outside the plugin folders,
 * which a plugin update replaces and an uninstall deletes, so a team's register survives both.
 */
export function resolveKitHome(env, userHome) {
    const fromEnv = env[ENV.home]?.trim();
    return fromEnv ? fromEnv : join(userHome, `.${KIT_NAME}`);
}
/** The kit home's record of what `teamrig install` wrote into the person's own files (src/cli/install-record.ts). */
export const KIT_INSTALL_RECORD = 'install-record.json';
/**
 * The kit home's entries that make up teamrig's own install (T5278): the versions it keeps, the pointer to the one in
 * use, the command it puts on PATH and the record of what it installed. Only teamrig writes them, as every session's
 * guards run from them (the install guard, src/hooks/install-guard.ts); `teams/` and the rest stay the teams' own.
 * The install record is one of them: `kit uninstall` writes the person's own files from what it names (T7191 F1 b).
 */
export const KIT_INSTALL_ENTRIES = ['versions', 'bin', 'current', 'current.json', 'installs.json', KIT_INSTALL_RECORD];
/**
 * The kit home's folder of the task view overlay's native packages (T6118): code every session a wrapped AI CLI
 * runs loads, so only `teamrig overlay install` writes it and the install guard keeps it from sessions.
 */
export const KIT_OVERLAY_FOLDER = 'overlay';
/** The kit home's record of the running `teamrig serve`: its port, pid and token (docs/design/serve.md, The shape). */
export const SERVE_RECORD = 'serve.json';
/**
 * The kit home's file of the running `teamrig serve`'s hook key (T7567, M1): the key a hook client signs its call with
 * and checks the answer by, apart from the serve record's token and new at each start.
 */
export const SERVE_HOOK_KEY = 'serve-hook.key';
/**
 * The kit home's files whose content is a secret. The serve record holds the token that reads every team under the
 * kit home, so a session reading it would pass its own "own team and above" limit (T7185, C1); its own `teamrig`
 * calls never need it, as the CLI reads the register directly. The hook key would let a tool call forge a guard's
 * answer to a hook client (T7567, M1), and only the hook client the AI CLI starts reads it.
 */
export const KIT_SECRET_ENTRIES = [SERVE_RECORD, SERVE_HOOK_KEY];
/**
 * The kit home's folder of teamrig's release clones (T5714): the install script's (`install/teamrig`,
 * src/install/install-teamrig.ts), which `teamrig kit install` copies into `versions` and whose bin an install before
 * T5734 put on PATH by hand, and `teamrig kit update`'s staging clone. Code a person runs comes from there, so only the
 * install script and teamrig write it and the install guard keeps it from sessions.
 */
export const KIT_CLONES_FOLDER = 'install';
/** The team's folder. The id is checked here too, since it becomes part of a path. */
export function teamHome(kitHome, team) {
    if (!ID_PATTERN.test(team)) {
        throw new Error(`"${team}" is not a team id`);
    }
    return join(kitHome, 'teams', team);
}
const TASKS_FOLDER = 'tasks';
/**
 * The folder of one task's files, in the team whose register holds the task (T1457): its files move with it, and a
 * task's design is found by its id, never by a search.
 */
export function taskFolder(kitHome, team, id) {
    return join(tasksFolder(kitHome, team), id);
}
/** The folder holding every task folder of the team. */
export function tasksFolder(kitHome, team) {
    return join(teamHome(kitHome, team), TASKS_FOLDER);
}
/** A team's config file, which tells the rest of its paths: found with no other path of the team known. */
export function teamConfigFile(kitHome, team) {
    return join(teamHome(kitHome, team), 'config.json');
}
/**
 * The team's paths. `hostSkills` is the folder the run's host loads a person's skills from, the default skills
 * folder; with none known, the team keeps its skills in its own folder.
 */
export function teamPaths(kitHome, team, hostSkills, overrides = {}) {
    const home = teamHome(kitHome, team);
    const inHome = (path) => path === undefined || isAbsolute(path) ? path : join(home, path);
    const state = inHome(overrides.state) ?? join(home, 'state');
    return {
        kitHome,
        team,
        home,
        config: teamConfigFile(kitHome, team),
        teamRules: join(home, 'rules.md'),
        backups: join(home, 'backups'),
        state,
        events: join(state, 'events.jsonl'),
        eventsLock: join(state, 'events.lock'),
        published: join(state, 'documents'),
        publisherLock: join(state, 'publisher.lock'),
        goals: join(state, 'goals.jsonl'),
        goalsLock: join(state, 'goals.lock'),
        idsLock: join(state, 'ids.lock'),
        inbox: inHome(overrides.inbox) ?? join(state, 'inbox'),
        inboxMarks: join(state, 'inbox-marks.jsonl'),
        inboxShown: join(state, 'inbox-shown.jsonl'),
        inboxShownLock: join(state, 'inbox-shown.lock'),
        bindHints: join(state, 'bind-hints.jsonl'),
        bindHintsLock: join(state, 'bind-hints.lock'),
        archive: join(state, 'archive'),
        coldSends: join(state, 'cold-sends.jsonl'),
        meeting: join(state, 'meeting.json'),
        meetingBreakthrough: join(state, 'meeting-breakthrough.json'),
        meetingSpotlit: join(state, 'meeting-spotlit.json'),
        meetings: join(state, 'meetings.jsonl'),
        meetingsLock: join(state, 'meetings.lock'),
        daySchedule: join(state, 'day-schedule.json'),
        decisionsAsked: join(state, 'decisions-asked.json'),
        ruleVerdicts: join(state, 'rule-verdicts.json'),
        taskFilesCache: join(state, 'task-files.json'),
        renames: join(state, 'renames.jsonl'),
        renamesLock: join(state, 'renames.lock'),
        stepBackups: join(state, 'step-backups.jsonl'),
        stepBackupsLock: join(state, 'step-backups.lock'),
        ownerProofNonces: join(state, 'owner-proof-nonces.json'),
        ownerProofNoncesLock: join(state, 'owner-proof-nonces.lock'),
        ownerProofEnrolment: join(state, 'owner-proof-enrolment.json'),
        ownerActs: join(state, 'owner-acts.jsonl'),
        ownerActsLock: join(state, 'owner-acts.lock'),
        delegations: join(state, 'delegations.jsonl'),
        delegationsLock: join(state, 'delegations.lock'),
        skills: inHome(overrides.skills) ?? hostSkills ?? join(home, 'skills'),
        refresh: join(state, 'refresh'),
        seen: join(state, 'seen'),
        handover: inHome(overrides.handover) ?? join(home, 'handover'),
        tasks: join(home, TASKS_FOLDER),
        notes: join(home, 'notes'),
        cases: join(home, 'cases'),
        recall: join(state, 'recall'),
        verifyNotices: join(state, 'verify-notices.jsonl'),
        modelNotices: join(state, 'model-notices'),
        leaderDigest: join(state, 'leader-digest'),
        effortWriteback: join(state, 'effort-writeback'),
        effortChanges: join(state, 'effort-changes.jsonl'),
        replies: join(state, 'replies.json'),
        unownedNotices: join(state, 'unowned-notices.json'),
        unownedNoticesLock: join(state, 'unowned-notices.lock'),
        checkSeen: join(state, 'check-seen'),
        usage: join(state, 'usage'),
        configDirRecord: join(state, 'usage', 'claude-config-dir.json'),
        skillsScorecard: join(state, 'skills-scorecard.json'),
        period: join(state, 'usage', 'period.json'),
        meterLog: join(state, 'usage', 'meter-log.jsonl'),
        extraLog: join(state, 'usage', 'extra-log.jsonl'),
        teamWeek: join(state, 'usage', 'team.week.json'),
        rollup: join(state, 'usage', 'rollup'),
        sessionsWeek: join(state, 'usage', 'sessions.week.json'),
        tasksWeek: join(state, 'usage', 'tasks.week.json'),
        lifts: join(state, 'usage', 'lifts.jsonl'),
        cuts: join(state, 'usage', 'cuts.jsonl'),
        holds: join(state, 'holds.jsonl'),
        weekTrims: join(state, 'week-trim'),
        bursts: join(state, 'usage', 'bursts.jsonl'),
        hires: join(state, 'hires.jsonl'),
        stackChecks: join(state, 'stack-checks.jsonl'),
        configLock: join(state, 'hires.lock'),
        lastTaskAsks: join(state, 'last-task-asks'),
        keepWorkingAsks: join(state, 'keep-working-asks'),
        keepWorkingPushes: join(state, 'keep-working-pushes'),
        warn: join(state, 'usage', 'warn'),
        logs: join(state, 'logs'),
        hookless: join(state, 'hookless.json'),
        hooklessLock: join(state, 'hookless.lock'),
        idlePass: join(state, 'idle-pass.json'),
        idlePassLock: join(state, 'idle-pass.lock'),
        idlePassLog: join(state, 'idle-pass.jsonl'),
        idlePassLogLock: join(state, 'idle-pass-log.lock'),
        wake: join(state, 'wake'),
        wakeAsks: join(state, 'wake-asks'),
        wakeLog: join(state, 'wakes.jsonl'),
        wakeLogLock: join(state, 'wakes.lock'),
        handTraceLog: join(state, 'hand-trace.jsonl'),
        handTraceLock: join(state, 'hand-trace.lock'),
        launchSettings: join(state, 'launch'),
        promptAnswers: join(state, 'prompt-answers.jsonl'),
        promptAnswersLock: join(state, 'prompt-answers.lock'),
        acts: join(state, 'acts.jsonl'),
        actsLock: join(state, 'acts.lock'),
        rulesChanges: join(state, 'rules-changes.jsonl'),
        rulesChangesLock: join(state, 'rules-changes.lock'),
        turnLog: join(state, 'turn-log'),
        sessions: join(state, 'sessions'),
        tabs: join(state, 'tabs'),
        tabAsks: join(state, 'tab-asks.stamp'),
        needsYouSent: join(state, 'needs-you-sent.json'),
        needsYouLock: join(state, 'needs-you.lock'),
        needsYouWatch: join(state, 'needs-you-watch.json'),
        promptHoldsPaged: join(state, 'prompt-holds-paged.json'),
        sessionLog: join(state, 'session-log.jsonl'),
        closing: join(state, 'closing'),
        secretIncidents: join(state, 'secret-incidents.jsonl'),
        secretIncidentsLock: join(state, 'secret-incidents.lock'),
        execAudit: join(home, 'exec', 'audit.jsonl'),
        execAuditLock: join(home, 'exec', 'audit.lock'),
        execOut: join(home, 'exec', 'out'),
    };
}
