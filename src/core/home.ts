import { isAbsolute, join } from 'node:path';
import { ID_PATTERN } from './ids.ts';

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
} as const;

/**
 * The prefix of a connector's off switch, `TEAMRIG_CONNECTOR_<ID>`: a setting of this machine, which turns that
 * connector off whatever the team config says (connector-off.ts).
 */
export const CONNECTOR_OFF_PREFIX = 'TEAMRIG_CONNECTOR_';

export type Env = Readonly<Record<string, string | undefined>>;

/**
 * The kit home is the machine root: each team keeps its config, rules and state in its own folder
 * under `teams/`, so teams on one machine never share a file. It lives outside the plugin folders,
 * which a plugin update replaces and an uninstall deletes, so a team's register survives both.
 */
export function resolveKitHome(env: Env, userHome: string): string {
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
export const KIT_INSTALL_ENTRIES: readonly string[] = ['versions', 'bin', 'current', 'current.json', 'installs.json', KIT_INSTALL_RECORD];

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
export const KIT_SECRET_ENTRIES: readonly string[] = [SERVE_RECORD, SERVE_HOOK_KEY];

/**
 * The kit home's folder of teamrig's release clones (T5714): the install script's (`install/teamrig`,
 * src/install/install-teamrig.ts), which `teamrig kit install` copies into `versions` and whose bin an install before
 * T5734 put on PATH by hand, and `teamrig kit update`'s staging clone. Code a person runs comes from there, so only the
 * install script and teamrig write it and the install guard keeps it from sessions.
 */
export const KIT_CLONES_FOLDER = 'install';

/**
 * Folders a team may move in the config: `paths`, and `refresh.handoverDir` for the handover. A
 * relative path is resolved against the team home; unset, state, inbox and handover stay under the
 * team home and skills is the host's skills folder (`teamPaths`).
 */
export interface PathOverrides {
  readonly state?: string;
  readonly inbox?: string;
  readonly skills?: string;
  readonly handover?: string;
}

export interface TeamPaths {
  readonly kitHome: string;
  readonly team: string;
  /** `<kit home>/teams/<team>`: the team's config, rules and state. */
  readonly home: string;
  readonly config: string;
  readonly teamRules: string;
  readonly backups: string;
  readonly state: string;
  readonly events: string;
  readonly eventsLock: string;
  /** `events --publish` writes each team-wide document here as `<document>.json`, with an `index.json`, so tabs read
   * one built copy instead of each spawning its own read (T5655). */
  readonly published: string;
  /** Held by the one `events --publish` serving the team, refreshed with its index heartbeat. */
  readonly publisherLock: string;
  /** The team's goal records, beside the events (register/goals.ts GOALS_FILE, T1730). */
  readonly goals: string;
  /** Held while a lead appends a goal record, so two writes never both pass one check. */
  readonly goalsLock: string;
  /** A tree's root team's: taken by every task created in the tree, so one number is issued once (T1139). */
  readonly idsLock: string;
  readonly inbox: string;
  readonly inboxMarks: string;
  /** What the prompt hook showed each Claude Code session of its inbox, so each line is shown once. */
  readonly inboxShown: string;
  /** Taken by every write of `inboxShown`, which archives its records older than a week (core/aged-log.ts). */
  readonly inboxShownLock: string;
  /** The hints the hooks gave each Claude Code session (bind hints, missing requirements), so each is given once. */
  readonly bindHints: string;
  /** Taken by every write of `bindHints`, which archives its records older than a week (core/aged-log.ts). */
  readonly bindHintsLock: string;
  /** The state archive: the register's segments and the aged logs' old records, never deleted. */
  readonly archive: string;
  /** The SendMessage calls the cold-send hook held, so the same tab's next send to that session goes through. */
  readonly coldSends: string;
  /** The owner's latest daily meeting with the lead (src/meeting/state.ts); the cold-send hook holds messages to the lead while it is open. */
  readonly meeting: string;
  /**
   * The last CRITICAL message the meeting hold let through to the lead (src/meeting/breakthrough.ts); the spotlight
   * lifts for a while after it.
   */
  readonly meetingBreakthrough: string;
  /** The scheduled meeting the spotlight frames, started or ended (src/meeting/spotlit.ts). */
  readonly meetingSpotlit: string;
  /** The owner's scheduled meetings with one session each (src/meeting/schedule.ts), rewritten under meetingsLock. */
  readonly meetings: string;
  readonly meetingsLock: string;
  /**
   * The lead's day schedule (src/wake/schedule-store.ts): each day's start per team or session, read only in the root
   * team of a tree; written under daySchedule + '.lock'.
   */
  readonly daySchedule: string;
  /** The last batch of the owner's decisions the lead asked (src/decisions/store.ts). */
  readonly decisionsAsked: string;
  /** The candidate lines `rules clear` recorded as not conflicting with a core rule (src/rules/verdicts.ts). */
  readonly ruleVerdicts: string;
  /** The paths each worktree head commits, by head and base (src/overlap/committed-cache.ts): a cache a start or a check rewrites. */
  readonly taskFilesCache: string;
  /** The append-only log of session renames, so every name a session has had still finds it. */
  readonly renames: string;
  readonly renamesLock: string;
  /** The backups a step took before it ran (src/steps/backups.ts): the only files a step's cleanup removes. */
  readonly stepBackups: string;
  readonly stepBackupsLock: string;
  /** The ledger of the owner-proof nonces the team issued and spent (owner-proof/nonce-store.ts), so a proof is one use. */
  readonly ownerProofNonces: string;
  readonly ownerProofNoncesLock: string;
  /** The record that the owner once enrolled a key (owner-proof/enrolment.ts), so a config that lost its pins turns the proof down, not off. */
  readonly ownerProofEnrolment: string;
  /** The owner-only acts the owner's key signed, append-only (src/owner-acts/log.ts, T7521), so a reader checks the config still holds them. */
  readonly ownerActs: string;
  readonly ownerActsLock: string;
  /** The owner's delegations of an owner gate's class to a leader, append-only (src/delegations/log.ts, T2879). */
  readonly delegations: string;
  readonly delegationsLock: string;
  /** The skills folder the skills lint and `--skill` checks read: the host's own, unless the config moves it. */
  readonly skills: string;
  /** Each session's context-refresh state, one small file per session. */
  readonly refresh: string;
  /** Each session's marks of the issues and pull requests it read, `<id>.json` each, which a write checks first (src/issues/seen-store.ts). */
  readonly seen: string;
  /**
   * The handover notes a session writes before a refresh, each in the session's own folder (`<id>/<id>.md`), and what
   * the owner typed in a refreshed session, `<id>.owner.md` here, outside every session's folder (T6412).
   */
  readonly handover: string;
  /** Each task's files (design, build notes, plan, evidence), `T<id>/` each: see {@link taskFolder} (T1457). */
  readonly tasks: string;
  /** Each session's notes that belong to no task (research, boards, drafts), `<session>/` each (T1457). */
  readonly notes: string;
  /** The team's case records, `C<n>-<slug>.md` each (src/cases/store.ts, #2539). */
  readonly cases: string;
  /** The recall index's files, its pointer and its build lock (src/recall/index-folder.ts, #2539): derived, so safe to delete. */
  readonly recall: string;
  /** The verify-loop notices given today (a held start's inbox line, a verify-by reminder), so each is given once a day. */
  readonly verifyNotices: string;
  /** The model notices each session's Stop hook already showed, `<id>.json` each. */
  readonly modelNotices: string;
  /** How far each leader's prompt digest has read the register (hooks/leader-digest.ts), `<id>.json` each. */
  readonly leaderDigest: string;
  /** How far each session's typed `/effort` lines were written back to its `launch` entry, `<id>.json` each (T2441). */
  readonly effortWriteback: string;
  /** One line per effort a typed `/effort` wrote back to the config: who, from, to, and the old config's copy. */
  readonly effortChanges: string;
  /** The response clock of each tracker thread waiting on an answer of ours (sync/clock.ts, T5796). */
  readonly replies: string;
  /** The answers posted in private advisories' threads, by code and never their text (issues/answer-record.ts), so none is posted twice. */
  readonly advisoryAnswers: string;
  readonly advisoryAnswersLock: string;
  /** The warnings no session owns the lead was told of, with when a start last saw each, so each is told once while it stands (T951). */
  readonly unownedNotices: string;
  /** Held while a start tells the lead of those warnings, so two starts never tell one twice. */
  readonly unownedNoticesLock: string;
  /** What `start` and `check --new` last showed each session of the check flags, `<id>.json` each (T2536). */
  readonly checkSeen: string;
  /** Each session's metered use, `<id>.json` each, and the use outside the team in its own folder (budget/measure.ts `outsideUsageDir`). */
  readonly usage: string;
  /** The Claude config dir the team's sessions last started in, recorded at each start (budget/config-dir.ts). */
  readonly configDirRecord: string;
  /** The skills scorecard's per-day counts and transcript positions (`teamrig skills scorecard`). */
  readonly skillsScorecard: string;
  /** The week's period: its start, its end and the latest use read in it (budget/period.ts). */
  readonly period: string;
  /** Each percent of the week the status line passed and the W metered for it, an append-only log (budget/calibration.ts). */
  readonly meterLog: string;
  /** The extra-usage pool's adds and spent readings, an append-only log (budget/extra.ts). */
  readonly extraLog: string;
  /** The team's used and planned part of the week, for readers that show it (budget/team-week-summary.ts `TEAM_WEEK_IN_STATE`). */
  readonly teamWeek: string;
  /** The folder of the team's usage rollup, a file per closed UTC day (budget/rollup-file.ts `ROLLUP_IN_STATE`). */
  readonly rollup: string;
  /** Each session's use of the week and its hours with work, for readers that show them (budget/session-week-summary.ts `SESSIONS_WEEK_IN_STATE`). */
  readonly sessionsWeek: string;
  /** What each task has cost, for readers that rank tasks without metering them (budget/task-week-summary.ts `TASKS_WEEK_IN_STATE`). */
  readonly tasksWeek: string;
  /** The leaders' budget lifts, an append-only log. */
  readonly lifts: string;
  /** The leaders' budget cuts, an append-only log (budget/cut.ts). */
  readonly cuts: string;
  /** The leaders' holds on their groups, an append-only log (sessions/hold.ts). */
  readonly holds: string;
  /** The applied week trims, `<team day>.json` each (register/week-trim-record.ts), which `trim undo` reads (T7480). */
  readonly weekTrims: string;
  /** The lead's bursts and their ends, an append-only log. */
  readonly bursts: string;
  /** The team's hires and retires, an append-only log. */
  readonly hires: string;
  /** The security reviewer's stack-check runs, an append-only log (src/security/stack-check.ts). */
  readonly stackChecks: string;
  /**
   * The team config's lock (src/config/config-lock.ts), also held while a hire or a retire writes the hire log, so no
   * two changes interleave. Still named `hires.lock` from when only those took it, so an older teamrig mid-run shares it.
   */
  readonly configLock: string;
  /** Each hired session's due ask to write its handover (hiring/last-task-ask.ts), `<id>.json` each. */
  readonly lastTaskAsks: string;
  /** Each session's due ask to keep working while a task of it waits (wake/keep-working.ts), `<id>.json` each. */
  readonly keepWorkingAsks: string;
  /** Each session's last keep-working push, the task and when (wake/keep-working.ts, T2538), `<id>.json` each. */
  readonly keepWorkingPushes: string;
  /** What the budget warning already showed each session, `<id>.json` each. */
  readonly warn: string;
  /** The full output of each `teamrig test` run, `test-<session>-<n>.log` each. */
  readonly logs: string;
  /** The hookless-tab check's last run and the tabs it named (restore/hookless.ts). */
  readonly hookless: string;
  /** Held while a hook runs the hookless-tab check. */
  readonly hooklessLock: string;
  /** The idle pass's last run and each session's step then (src/cli/idle-pass-log.ts). */
  readonly idlePass: string;
  /** Held while a wake check runs the idle pass. */
  readonly idlePassLock: string;
  /** Each idle pass that changed a session's step, and each new failure of one; records over 14 days old move to the archive. */
  readonly idlePassLog: string;
  /** Taken by every write of `idlePassLog`, which archives its records older than 14 days (core/aged-log.ts). */
  readonly idlePassLogLock: string;
  /**
   * What the wake check kept for each session (src/wake/), `<id>.json` each, its lock, `<id>.lock`, and its last
   * wake's prompt until the turn log takes it, `<id>.prompt.json`, with the asks that wake took, `<id>.asks.json`
   * (src/wake/prompts.ts).
   */
  readonly wake: string;
  /** The lines waiting to wake each session at its next wake check (src/wake/asks.ts), `<id>/<at>-<n>.json` each. */
  readonly wakeAsks: string;
  /** Every wake and every wake Claude Code dropped, with its cost; records over 14 days old move to the archive. */
  readonly wakeLog: string;
  /** Taken by every write of `wakeLog`, which archives its records older than 14 days (core/aged-log.ts). */
  readonly wakeLogLock: string;
  /** Each mod hand's tick that threw or stayed unsettled past its limit (src/mod/hand-watch.ts); records over a week old move to the archive. */
  readonly handTraceLog: string;
  /** Taken by every write of `handTraceLog`, which archives its records older than a week (core/aged-log.ts). */
  readonly handTraceLock: string;
  /** The settings `teamrig launch` passes each session's host (src/cli/skill-listing.ts): its attribution and skill listing, `<id>.settings.json` each. */
  readonly launchSettings: string;
  /** Each permission prompt the prompt refusal answered and how (hooks/prompt-refuse.ts); records over a week old move to the archive. */
  readonly promptAnswers: string;
  /** Taken by every write of `promptAnswers`, which archives its records older than a week (core/aged-log.ts). */
  readonly promptAnswersLock: string;
  /** Every write command run for the team, refusals too (src/acts/act-log.ts); records over 30 days old move to the archive. */
  readonly acts: string;
  /** Taken by every write of `acts`, which archives its records older than 30 days (core/aged-log.ts). */
  readonly actsLock: string;
  /** Each rules.md change `rules write` made, with its whole text before and after (src/rules/changes.ts), an append-only log. */
  readonly rulesChanges: string;
  /** Taken by every `rules write`, around its read of rules.md, its log append and its write. */
  readonly rulesChangesLock: string;
  /** Each session's prompts and replies for the task pane (src/turn-log/), `<id>/<UTC hour>.jsonl` each. */
  readonly turnLog: string;
  /** Where each session last started: its Claude Code process and session, `<id>.json` each (src/sessions/record.ts). */
  readonly sessions: string;
  /** What each session's tab shows and what it asks the user, `<id>.json` each, for the needs-you band (src/tabs/need.ts). */
  readonly tabs: string;
  /** Written whenever a tab's ask begins, changes or ends, and at no other change of a tab, for a reader that watches for asks (src/tabs/need.ts). */
  readonly tabAsks: string;
  /** Each asking tab's ask the OS notification told of, so one tab of the team sends it (src/tabs/needs-you.ts). */
  readonly needsYouSent: string;
  /** Held while a tab marks the asks it sends the OS notification of. */
  readonly needsYouLock: string;
  /** Which tab looks for asking tabs that ended, and the proof that each still runs (src/tabs/ask-watch.ts). */
  readonly needsYouWatch: string;
  /** Each tab held on a permission prompt the owner was paged of, so each hold pages once (src/tabs/prompt-hold.ts). */
  readonly promptHoldsPaged: string;
  /** Each session `teamrig close` ended and `teamrig open` started again, an append-only log (src/sessions/log.ts). */
  readonly sessionLog: string;
  /** The close a closer is about to make of each session, `<id>.json` each, so its tab's launcher tells it from a crash (src/sessions/close-mark.ts). */
  readonly closing: string;
  /** Each kind of secret a tool's result held and the task that has it rotated, an append-only audit log nothing trims (src/secret-guard/incidents.ts). */
  readonly secretIncidents: string;
  /** Held while the secret redactor reads the incident log, files a rotation task and appends the incident. */
  readonly secretIncidentsLock: string;
  /** Every privileged command's request, review and run, a hash-chained append-only log (src/exec/audit.ts); kept in the team folder, out of reach of a state override. */
  readonly execAudit: string;
  /** Held while a command appends to the exec audit log. */
  readonly execAuditLock: string;
  /** Each privileged command's redacted output, `R<n>-dry.log` for its dry run and `R<n>-run.log` for its run (src/exec/runner.ts). */
  readonly execOut: string;
}

/** The team's folder. The id is checked here too, since it becomes part of a path. */
export function teamHome(kitHome: string, team: string): string {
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
export function taskFolder(kitHome: string, team: string, id: string): string {
  return join(tasksFolder(kitHome, team), id);
}

/** The folder holding every task folder of the team. */
export function tasksFolder(kitHome: string, team: string): string {
  return join(teamHome(kitHome, team), TASKS_FOLDER);
}

/** A team's config file, which tells the rest of its paths: found with no other path of the team known. */
export function teamConfigFile(kitHome: string, team: string): string {
  return join(teamHome(kitHome, team), 'config.json');
}

/**
 * The team's paths. `hostSkills` is the folder the run's host loads a person's skills from, the default skills
 * folder; with none known, the team keeps its skills in its own folder.
 */
export function teamPaths(kitHome: string, team: string, hostSkills: string | undefined, overrides: PathOverrides = {}): TeamPaths {
  const home = teamHome(kitHome, team);
  const inHome = (path: string | undefined): string | undefined =>
    path === undefined || isAbsolute(path) ? path : join(home, path);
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
    meetings:join(state, 'meetings.jsonl'),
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
    advisoryAnswers: join(state, 'advisory-answers.json'),
    advisoryAnswersLock: join(state, 'advisory-answers.lock'),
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
