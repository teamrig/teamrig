import { TERMINAL_IDS } from "../composition/adapters.js";
/** The config format this code reads and writes. Older files are migrated in memory on load. */
export const CONFIG_VERSION = 11;
export const VERIFY_GATES = ['refuse', 'warn'];
export function isVerifyGate(value) {
    return VERIFY_GATES.some((gate) => gate === value);
}
export const GOALS_MODES = ['free', 'checked', 'required'];
export function isGoalsMode(value) {
    return GOALS_MODES.some((mode) => mode === value);
}
export const REVIEW_MODES = ['refuse', 'warn', 'off'];
export function isReviewMode(value) {
    return REVIEW_MODES.some((mode) => mode === value);
}
export const CONFLICT_WINNERS = ['local', 'teamrig'];
export function isConflictWinner(value) {
    return CONFLICT_WINNERS.some((winner) => winner === value);
}
/**
 * How a launched session's Claude Code lists a skill of another session's area, as its `skillOverrides` setting takes
 * it: `on` in full, `name-only` without its description, `user-invocable-only` only as a `/name` command the model is
 * not shown, `off` not at all.
 */
export const OTHER_AREA_LISTINGS = ['on', 'name-only', 'user-invocable-only', 'off'];
export function isOtherAreaListing(value) {
    return OTHER_AREA_LISTINGS.some((listing) => listing === value);
}
export const PUSH_TO_PROTECTED = ['ask', 'allow', 'lead', 'gated'];
export function isPushToProtected(value) {
    return PUSH_TO_PROTECTED.some((choice) => choice === value);
}
export const REVIEW_PATH_MODES = ['always', 'check'];
export function isReviewPathMode(value) {
    return REVIEW_PATH_MODES.some((mode) => mode === value);
}
export const REVIEW_CLASSES = ['security', 'leader'];
export function isReviewClass(value) {
    return REVIEW_CLASSES.some((reviewer) => reviewer === value);
}
/**
 * How a database program takes the code it runs: `document-shell` (`--eval` code, `-f` files, a positional script
 * file; document methods), `key-value-cli` (a command word, `EVAL` scripts, `--eval` files, stdin lines),
 * `sql-command` (`-c`, `-f`, stdin), `sql-execute` (`-e`, stdin) or `sql-database-file` (a database file, then SQL;
 * `-cmd`, stdin).
 */
export const DB_PROGRAM_SHAPES = ['document-shell', 'key-value-cli', 'sql-command', 'sql-execute', 'sql-database-file'];
/** The write vocabulary of a Node client: a document store's methods, or a key-value store's commands. */
export const DB_CLIENT_VOCABULARIES = ['document', 'key-value'];
export const AD_HOC_RUNNERS = ['deny', 'ask', 'allow'];
export function isAdHocRunners(value) {
    return AD_HOC_RUNNERS.some((choice) => choice === value);
}
export const PACKAGE_INSTALLS = ['deny', 'ask', 'allow'];
export function isPackageInstalls(value) {
    return PACKAGE_INSTALLS.some((choice) => choice === value);
}
export const SKIP_HOOKS = ['deny', 'ask', 'allow'];
export function isSkipHooks(value) {
    return SKIP_HOOKS.some((choice) => choice === value);
}
export const HOOK_ASKS = ['ask', 'refuse'];
export function isHookAsks(value) {
    return HOOK_ASKS.some((choice) => choice === value);
}
export const ROUTE_ALLOWS = ['on', 'off'];
export function isRouteAllow(value) {
    return ROUTE_ALLOWS.some((choice) => choice === value);
}
export const REFUSAL_TRIAGES = ['on', 'off'];
export function isRefusalTriage(value) {
    return REFUSAL_TRIAGES.some((choice) => choice === value);
}
export const SECRET_READS = ['deny', 'ask', 'allow'];
export function isSecretReads(value) {
    return SECRET_READS.some((choice) => choice === value);
}
export const SECRET_WRITES = ['deny', 'ask', 'allow'];
export function isSecretWrites(value) {
    return SECRET_WRITES.some((choice) => choice === value);
}
export const DB_WRITES = ['deny', 'ask', 'allow'];
export function isDbWrites(value) {
    return DB_WRITES.some((choice) => choice === value);
}
export function isDbProgramShape(value) {
    return DB_PROGRAM_SHAPES.some((shape) => shape === value);
}
export function isDbClientVocabulary(value) {
    return DB_CLIENT_VOCABULARIES.some((vocabulary) => vocabulary === value);
}
export const COMMIT_GATES = ['off', 'warn', 'refuse'];
export function isCommitGate(value) {
    return COMMIT_GATES.some((gate) => gate === value);
}
export const CO_AUTHOR_CHOICES = ['keep', 'drop'];
export function isCoAuthorChoice(value) {
    return CO_AUTHOR_CHOICES.some((choice) => choice === value);
}
export const UI_MODES = ['terminal', 'window', 'both'];
export function isUiMode(value) {
    return UI_MODES.some((mode) => mode === value);
}
/** The release channels a team may suggest to its members, as `teamrig kit auto-update on --channel` names them. */
export const UPDATE_CHANNELS = ['stable', 'preview'];
export function isUpdateChannel(value) {
    return UPDATE_CHANNELS.some((channel) => channel === value);
}
/** The kinds of issue a task's issue is typed as (T3406): a design issue, a goal (a task planned after its parts), a bug, else a task. */
export const ISSUE_KINDS = ['task', 'bug', 'goal', 'design'];
export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export function isWeekday(value) {
    return WEEKDAYS.some((day) => day === value);
}
export const OVER_ACTIONS = ['warn', 'ask-lead', 'ask', 'block'];
export function isOverAction(value) {
    return OVER_ACTIONS.some((action) => action === value);
}
export const WEEK_TRIMS = ['off', 'ask', 'auto'];
export function isWeekTrimMode(value) {
    return WEEK_TRIMS.some((mode) => mode === value);
}
export const WEEK_TRIM_DEFAULTS = ['apply', 'skip'];
export function isWeekTrimDefault(value) {
    return WEEK_TRIM_DEFAULTS.some((choice) => choice === value);
}
export const ESCALATIONS = ['session', 'session-and-fleet'];
export function isEscalation(value) {
    return ESCALATIONS.some((escalation) => escalation === value);
}
/**
 * The resets the account holds beside its weekly one: `fable` refills the Fable bar and gives back what Fable used of the
 * weekly limit, `full` clears all of the week's usage. Both come as grants that expire.
 */
export const EXPIRING_RESET_KINDS = ['fable', 'full'];
/**
 * `account`: the person's other Claude accounts (T939). teamrig never switches accounts; the user signs
 * in to the next one, and to the meter that looks like a full reset. Each comes back a week after its use, as that
 * account's own week runs from about then, so a stock of them never expires.
 */
export const RESET_KINDS = [...EXPIRING_RESET_KINDS, 'account'];
export function isResetKind(value) {
    return RESET_KINDS.some((kind) => kind === value);
}
export function isExpiringResetKind(value) {
    return EXPIRING_RESET_KINDS.some((kind) => kind === value);
}
/**
 * The budget keys of the account's week, and whether the budget is on: a team under another (`team.parent`) that
 * leaves one unset takes the team above's, unless it names another account (src/cli/kit.ts openKit), so the teams of
 * a tree read one week alike without a copy that drifts.
 */
export const ACCOUNT_BUDGET_KEYS = ['enabled', 'account', 'accountLead', 'weeklyLimitW', 'pinRateToLimit', 'homePartPct', 'subagentWeight', 'modelWeights', 'extraWPerUsd', 'reset', 'resets'];
/** `refresh.autoRestart`: on or off for every session, or on for the team's lead only. */
export const AUTO_RESTART_LEAD = 'lead';
/**
 * What the automatic restart does once live helpers held it for `refresh.helperHoldMaxMinutes`: `ask` tells the
 * session's leader once and goes on waiting; `clear` runs the /clear, which ends the helpers.
 */
export const HELPER_HOLD_ACTIONS = ['ask', 'clear'];
export function isHelperHoldAction(value) {
    return HELPER_HOLD_ACTIONS.some((action) => action === value);
}
/**
 * Who may hire a session onto the team (`teamrig hire`): `off` nobody; `owner` a lead (the lead, or a sub-lead
 * into its own group), once the owner approved (`--approved-by`, kept with the hire), or once an owner key is enrolled
 * (`owner.proof`) by the owner's own run, the key signing the hire; `lead` a lead; `automatic` as
 * `lead`, and a hired session whose last open task closes is asked to write its handover (hiring/last-task-ask.ts).
 * Under every policy only a lead over a session retires it (`teamrig retire`).
 */
export const HIRING_POLICIES = ['off', 'owner', 'lead', 'automatic'];
export function isHiringPolicy(value) {
    return HIRING_POLICIES.some((policy) => policy === value);
}
/**
 * Who may start a burst (`teamrig burst start`), a time-boxed scale-out onto helpers and hired sessions
 * that spends more of the week: `off` nobody; `owner` the lead, once the owner approved (`--approved-by`,
 * kept with the burst), or once an owner key is enrolled (`owner.proof`) the owner in their own run, the
 * key's proof approving it; `lead` the lead, within the caps. No policy starts a burst on its own: it spends
 * more of the week, a decision the owner gates, so a person always starts it by command.
 */
export const BURST_POLICIES = ['off', 'owner', 'lead'];
export function isBurstPolicy(value) {
    return BURST_POLICIES.some((policy) => policy === value);
}
/**
 * Where `teamrig open` opens a session's tab: `auto` picks tmux inside tmux, else the platform's
 * terminal; `headless` runs the session with no window, an opt-in `auto` never picks (T5093); `print` opens nothing
 * and prints the command to run. Between them, each terminal of the adapter table, in its order (T6335).
 */
export const TERMINALS = ['auto', ...TERMINAL_IDS, 'print'];
export function isTerminalChoice(value) {
    return TERMINALS.some((terminal) => terminal === value);
}
/**
 * What the idle pass does with a session it would close or reopen (src/cli/idle-pass.ts): `off` runs no pass,
 * `dry-run` logs each step it would take and takes none, `on` also starts each close and reopen its steps ask for.
 */
export const IDLE_MODES = ['off', 'dry-run', 'on'];
export function isIdleMode(value) {
    return IDLE_MODES.some((mode) => mode === value);
}
/**
 * Which leads the idle pass never closes for being quiet: `root`, the lead of the tree's root team alone (a child
 * team's lead and a sub-lead close like any session once nothing waits on them and no session they lead is open), or
 * `all`, every team's lead (T3387).
 */
export const IDLE_LEADER_KEEPS = ['root', 'all'];
export function isIdleLeaderKeep(value) {
    return IDLE_LEADER_KEEPS.some((keep) => keep === value);
}
/**
 * The sandboxes a start can ask a host for, in teamrig's words: commands write only where the host lets them read
 * (`read-only`), in the workspace too (`workspace-write`), or anywhere (`none`). A host spells each its own way.
 */
export const LAUNCH_SANDBOXES = ['read-only', 'workspace-write', 'none'];
export function isLaunchSandbox(value) {
    return LAUNCH_SANDBOXES.some((sandbox) => sandbox === value);
}
/** What the WIP rule does to a start it holds (`priorities.startHold.mode`): refuse it, let it through with a warning, or nothing. */
export const WIP_MODES = ['refuse', 'warn', 'off'];
export function isWipMode(value) {
    return WIP_MODES.some((mode) => mode === value);
}
/**
 * When the WIP rule holds a class past its share of the week (`priorities.allocationPolicy`, #2769): `work-conserving`
 * only while its owner has work of a class under its share that can move, so a session never idles on a plan for the
 * week; `fixed` until the week resets, whatever else its owner can do.
 */
export const ALLOCATION_POLICIES = ['work-conserving', 'fixed'];
export function isAllocationPolicy(value) {
    return ALLOCATION_POLICIES.some((policy) => policy === value);
}
/** Claude Code's effort levels, lowest first: what `claude --effort` and `/effort` take. */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
export function isEffortLevel(value) {
    return EFFORT_LEVELS.some((level) => level === value);
}
/** The kinds of work a model and effort range may set apart; a session's own turns are always `work`. */
export const WORK_KINDS = ['work', 'research', 'checklist', 'lookup'];
export function isWorkKind(value) {
    return WORK_KINDS.some((kind) => kind === value);
}
