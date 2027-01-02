import { errorMessage } from '../core/guards.ts';
import { ENV, KIT_NAME } from '../core/home.ts';
import { TEAM_POINTER } from '../core/team.ts';
import { KIT_VERSION } from '../core/version.ts';
import { isPersonWriter, isSettingsWriter, personWriteRefusal, settingsWriteRefusal, WRITE_SWITCH } from '../core/settings-writers.ts';
import { ADVISORY_ACCEPT_COMMAND, ADVISORY_COLLABORATORS_COMMAND, DISCUSSION_CREATE_COMMAND } from '../composition/connector-commands.ts';
import { refuseUnlessPerson } from './agent-run.ts';
import { ASK_SWITCH, mayAskYes } from './terminal-yes.ts';
import { cutLineMessage, shimArgs } from './cmd-shim.ts';
import { MERGE_FLAGS, MERGE_SWITCHES } from './commands/merge-args.ts';
import { QUEUE_FLAGS, QUEUE_SWITCHES } from './commands/queue-args.ts';
import { CommandHelp } from './help.ts';
import { isHookCommand, runHook } from './hook-run.ts';
import { effectOfLine, HELP, parseArgs, UsageError, VERSION, type CommandEffect, type CommandEffects, type CommandFlags, type CommandRest, type CommandSwitches, type ParsedArgs } from './args.ts';
import { RENAMED } from './renamed.ts';
import { EXIT, RefusedError, type CliRuntime, type ProcessExit } from './runtime.ts';
import { guardInputGate } from './hook-input-gate.ts';
import { hookLockDeadline } from './hook-timeouts.ts';
import { chooseHost, UnlistedHostError } from './host-choice.ts';
import type { CommandTable } from '../slash/plan.ts';

type Command = (args: ParsedArgs, runtime: CliRuntime) => Promise<ProcessExit>;

interface CommandSpec {
  readonly flags: readonly string[];
  /** Flags that take no value, such as `--ready`. */
  readonly switches?: readonly string[];
  /** The command runs a command line, given after `--`. */
  readonly rest?: boolean;
  /** What running it does: `/teamrig` runs a `read` at once, a `write` only when the person typed it, never an `internal` one (src/cli/commands/slash.ts). */
  readonly effect: CommandEffect;
  /** The switches that make a line of a `read` command a `write` (`recall --rebuild`); each is in `switches` too. */
  readonly writeSwitches?: readonly string[];
  /**
   * The command binds the tab to the session it names and keeps its own bind-once rule (T3081): a tool call cannot move
   * a bound tab, the person can. The tab-session gate (T3082) leaves it to that rule rather than refusing the person.
   */
  readonly bindsTab?: boolean;
  /**
   * The internal command starts one of a team's sessions (a terminal's `launch`, the idle pass's reopen). It is no
   * write, so the act log skips it, yet the session it starts works the team, so a team moved to another machine has
   * it refused like a write (T6844).
   */
  readonly startsSession?: boolean;
  /**
   * The settings writer asks its person a yes in their own terminal after its preview (src/cli/terminal-yes.ts), so a
   * run there without --yes may write: it is logged and checked as a write, not run as a preview.
   */
  readonly terminalYes?: true;
  /** Commands load on first use, so a hook that runs on every tool call loads only its own code. */
  readonly load: () => Promise<Command>;
}

const registerCommands = () => import('./commands/register.ts');
const weekTrimCommands = () => import('./commands/week-trim.ts');
const tabSessionCommands = () => import('./commands/tab-session.ts');
const checkCommands = () => import('./commands/check.ts');
const statsCommands = () => import('./commands/stats.ts');
const reportCommands = () => import('./commands/report.ts');
const goalCommands = () => import('./commands/goal.ts');
const caseCommands = () => import('./commands/case.ts');
const recallCommands = () => import('./commands/recall.ts');
const inboxCommands = () => import('./commands/inbox.ts');
const repliesCommands = () => import('./commands/replies.ts');
const overviewCommand = () => import('./commands/overview.ts');
const configCommands = () => import('./commands/config.ts');
const stepsCommands = () => import('./commands/steps.ts');
const hookCommands = () => import('./commands/hook.ts');
const pushGuardCommand = () => import('./commands/hook-push-guard.ts');
const packageGuardCommand = () => import('./commands/hook-package-guard.ts');
const secretGuardCommand = () => import('./commands/hook-secret-guard.ts');
const dbWriteGuardCommand = () => import('./commands/hook-db-write-guard.ts');
const execGuardCommand = () => import('./commands/hook-exec-guard.ts');
const passRecordGuardCommand = () => import('./commands/hook-pass-record-guard.ts');
const installGuardCommand = () => import('./commands/hook-install-guard.ts');
const serviceRoleGuardCommand = () => import('./commands/hook-service-role-guard.ts');
const loopNudgeCommand = () => import('./commands/hook-loop-nudge.ts');
const secretRedactCommand = () => import('./commands/hook-secret-redact.ts');
const refreshWakeCommand = () => import('./commands/hook-refresh-wake.ts');
const droppedEditCommand = () => import('./commands/hook-dropped-edit.ts');
const restoreTrackCommand = () => import('./commands/hook-restore-track.ts');
const effortWritebackCommand = () => import('./commands/hook-effort-writeback.ts');
const tabStatusCommand = () => import('./commands/hook-tab-status.ts');
const toolEndCommand = () => import('./commands/hook-tool-end.ts');
const readonlyAllowCommand = () => import('./commands/hook-readonly-allow.ts');
const pickerGuardCommand = () => import('./commands/hook-picker-guard.ts');
const guardSetCommand = () => import('./commands/hook-guard-set.ts');
const afterSetCommand = () => import('./commands/hook-after-set.ts');
const promptRefuseCommand = () => import('./commands/hook-prompt-refuse.ts');
const routeAllowCommand = () => import('./commands/hook-route-allow.ts');
const missingCliCommand = () => import('./commands/hook-missing-cli.ts');
const helperStartCommand = () => import('./commands/hook-helper-start.ts');
const clearCommands = () => import('./commands/hook-clear.ts');
const wakeCommands = () => import('./commands/hook-wake.ts');
const askedLinesCommands = () => import('./commands/hook-asked-lines.ts');
const handTraceCommand = () => import('./commands/hook-hand-trace.ts');
const meetingDueCommand = () => import('./commands/hook-meeting-due.ts');
const needsYouCommands = () => import('./commands/hook-needs-you.ts');
const meetingPanelCommand = () => import('./commands/hook-meeting-panel.ts');
const updateCommands = () => import('./commands/hook-update.ts');
const refreshModCommands = () => import('./commands/hook-refresh-mod.ts');
const teamCommands = () => import('./commands/team.ts');
const sessionsCommands = () => import('./commands/sessions.ts');
const closeCommands = () => import('./commands/close.ts');
const holdCommands = () => import('./commands/hold.ts');
const commitsCommands = () => import('./commands/commits.ts');
const policyCommands = () => import('./commands/policy.ts');
const policySetCommand = () => import('./commands/policy-set.ts');
const policyLogCommand = () => import('./commands/policy-log.ts');
const changesCommands = () => import('./commands/changes.ts');
const secretsCommands = () => import('./commands/secrets.ts');
const publicTextCommands = () => import('./commands/public-text.ts');
const stampCommands = () => import('./commands/stamp.ts');
const doctorCommands = () => import('./commands/doctor.ts');
const pageCommands = () => import('./commands/page.ts');
const filesCommands = () => import('./commands/files.ts');
const resultCommand = () => import('./commands/result.ts');
const uiCommands = () => import('./commands/ui.ts');
const worktreeCommands = () => import('./commands/worktree.ts');
const branchCommands = () => import('./commands/branch.ts');
const refreshCommands = () => import('./commands/refresh.ts');
const setupCommands = () => import('./commands/setup.ts');
const teamSplitCommand = () => import('./commands/team-split.ts');
const teamExportCommand = () => import('./commands/team-export.ts');
const teamImportCommand = () => import('./commands/team-import.ts');
const teamDetachCommand = () => import('./commands/team-detach.ts');
const teamMovedCommands = () => import('./commands/team-moved.ts');
const compactCommands = () => import('./commands/compact.ts');
const rulesCommands = () => import('./commands/rules.ts');
const ruleConflictCommands = () => import('./commands/rule-conflicts.ts');
const skillsCommands = () => import('./commands/skills.ts');
const skillStepCommand = () => import('./commands/skill-step.ts');
const memoryCommands = () => import('./commands/memory.ts');
const openCommands = () => import('./commands/open.ts');
const meetCommands = () => import('./commands/meet.ts');
const ownerCommands = () => import('./commands/owner.ts');
const ownerPinCommands = () => import('./commands/owner-pin.ts');
const ownerWakeCommands = () => import('./commands/owner-wake.ts');
const ownerEnrolCommands = () => import('./commands/owner-enrol.ts');
const delegationCommands = () => import('./commands/delegation.ts');
const restartCommands = () => import('./commands/restart.ts');
const idleActCommands = () => import('./commands/idle-act.ts');
const budgetCommands = () => import('./commands/budget.ts');
const budgetSetupCommands = () => import('./commands/budget-setup.ts');
const budgetRollupCommands = () => import('./commands/budget-rollup.ts');
const burstCommands = () => import('./commands/burst.ts');
const scheduleCommands = () => import('./commands/schedule.ts');
const statuslineCommands = () => import('./commands/statusline.ts');
const channelCommands = () => import('./commands/channel.ts');
const automodeCommands = () => import('./commands/automode.ts');
const permissionsCommands = () => import('./commands/permissions.ts');
const setupScanCommand = () => import('./commands/setup-scan.ts');
const testCommand = () => import('./commands/test.ts');
const redactExecCommand = () => import('./commands/redact-exec.ts');
const runOverlayCommand = () => import('./commands/run-overlay.ts');
const overlayInstallCommand = () => import('./commands/overlay-install.ts');
const ghCommand = () => import('./commands/gh.ts');
const conformanceCommand = () => import('./commands/conformance.ts');
const conformanceClientCommand = () => import('./commands/conformance-client.ts');
const gitCredentialCommand = () => import('./commands/git-credential.ts');
const keyCommands = () => import('./commands/key.ts');
const kitCommands = () => import('./commands/kit.ts');
const kitSweepCommands = () => import('./commands/kit-sweep.ts');
const kitSelfInstallCommands = () => import('./commands/kit-self-install.ts');
const queueCommand = () => import('./commands/queue.ts');
const withdrawCommand = () => import('./commands/withdraw.ts');
const stepAsideCommands = () => import('./commands/step-aside.ts');
const pipelineCommand = () => import('./commands/pipeline.ts');
const mergeCommand = () => import('./commands/merge.ts');
const deployCommand = () => import('./commands/deploy.ts');
const freezeCommands = () => import('./commands/freeze.ts');
const pipelineFreezeCommands = () => import('./commands/pipeline-freeze.ts');
const pipelineFrontCommand = () => import('./commands/pipeline-front.ts');
const stablePeriodsCommand = () => import('./commands/stable-periods.ts');
const jobCommands = () => import('./commands/job.ts');
const deployStatusCommand = () => import('./commands/deploy-status.ts');
const issueSyncCommands = () => import('./commands/issue-sync.ts');
const followCommands = () => import('./commands/follow.ts');
const issueWatchCommands = () => import('./commands/issue-watch.ts');
const issueMigrateCommands = () => import('./commands/issue-migrate.ts');
const issueCommands = () => import('./commands/issue.ts');
const issueIntakeCommands = () => import('./commands/issue-intake.ts');
const prCommands = () => import('./commands/pr.ts');
const ciCommands = () => import('./commands/ci.ts');
const issueLinksCommands = () => import('./commands/issue-links.ts');
const advisoryCommands = () => import('./commands/advisory.ts');
const discussionCommands = () => import('./commands/discussion.ts');
const startCommands = () => import('./commands/start.ts');
const meetingCommands = () => import('./commands/meeting.ts');
const meetingsCommands = () => import('./commands/meetings.ts');
const decisionsCommands = () => import('./commands/decisions.ts');
const hireCommands = () => import('./commands/hire.ts');
const retireCommands = () => import('./commands/retire.ts');
const promoteCommands = () => import('./commands/promote.ts');
const rolesCommands = () => import('./commands/roles.ts');
const stackCheckCommands = () => import('./commands/stack-check.ts');
const slashCommands = () => import('./commands/slash.ts');
const restoreCommands = () => import('./commands/restore.ts');
const restoreInstallCommands = () => import('./commands/restore-install.ts');
const cleanupCommands = () => import('./commands/cleanup.ts');
const execCommands = () => import('./commands/exec.ts');
const refsCommands = () => import('./commands/refs.ts');
const sweepCommands = () => import('./commands/sweep.ts');
const setupBackupCommands = () => import('./commands/setup-backup.ts');
const setupHooksCommand = () => import('./commands/setup-hooks.ts');
const setupSkillsCommand = () => import('./commands/setup-skills.ts');
const setupHostsCommand = () => import('./commands/setup-hosts.ts');
const installCommand = () => import('./commands/install.ts');
const auditCommand = () => import('./commands/audit.ts');
const readCommand = () => import('./commands/read.ts');
const viewCommand = () => import('./commands/view.ts');
const eventsCommand = () => import('./commands/events.ts');
const serveCommand = () => import('./commands/serve.ts');

const TASK_FIELDS = ['title', 'description', 'owner', 'ref', 'priority', 'due', 'goals', 'week', 'after', 'size', 'type', 'class', 'level'];
/** The parts of a bug's review `set` gives (register/review.ts REVIEW_FLAGS). */
const REVIEW_FLAGS = ['cause', 'how', 'prevent', 'harden', 'missed-test', 'missed-monitor', 'missed-log'];

const COMMANDS: Readonly<Record<string, CommandSpec>> = {
  add: { effect: 'write', flags: ['session', 'source', 'team', ...TASK_FIELDS, 'issue', 'issue-body', 'issue-repo', 'local', 'issue-later'], switches: ['critical', 'dry-run'], load: async () => (await registerCommands()).add },
  set: { effect: 'write', flags: ['session', 'status', 'note', 'evidence', 'skill', 'followups', 'waits', 'question', 'options', 'recommend', 'default', 'why-ask', 'gate', 'affects', 'commit', 'run', 'proof', 'watch', 'met', 'due', 'ask', 'text', ...REVIEW_FLAGS], switches: ['one-commit', 'security', 'drop-approval'], load: async () => (await registerCommands()).set },
  // --prepares and --design-file only here: they mark a task that exists, so `add` (which shares TASK_FIELDS) never takes them.
  update: { effect: 'write', flags: ['session', 'note', 'why', 'later', 'answers', 'prepares', 'design-file', ...TASK_FIELDS, 'question', 'options', 'recommend', 'default', 'why-ask', 'gate', 'affects', 'commit', 'run'], switches: ['pin', 'unpin', 'exempt', 'not-exempt', 'critical', 'not-critical', 'decided', 'security'], load: async () => (await registerCommands()).update },
  'refs apply': { effect: 'write', flags: ['session'], switches: ['yes'], load: async () => (await refsCommands()).apply },
  // No register changes, but --out writes the path the line names: a line no person typed must not reach that.
  sweep: { effect: 'write', flags: ['session', 'out'], switches: ['tree'], load: async () => (await sweepCommands()).sweep },
  'sweep apply': { effect: 'write', flags: ['session'], switches: ['apply'], load: async () => (await sweepCommands()).apply },
  approve: { effect: 'write', flags: ['session', 'note'], switches: ['decline'], load: async () => (await registerCommands()).approve },
  audit: { effect: 'write', flags: ['session', 'file', 'verdict', 'note', 'team'], load: async () => (await auditCommand()).audit },
  list: {
    effect: 'read',
    flags: ['session', 'status', 'source', 'priority', 'due-before', 'week', 'goal', 'type'],
    switches: ['tree', 'all', 'parked', 'untriaged'],
    load: async () => (await registerCommands()).list,
  },
  // --session names the caller on every task and inbox command, so a session can always pass it.
  show: { effect: 'read', flags: ['session'], switches: ['tree', 'history'], load: async () => (await registerCommands()).show },
  check: { effect: 'read', flags: ['session', 'week'], switches: ['tree', 'all', 'new'], load: async () => (await checkCommands()).check },
  plan: { effect: 'read', flags: ['session', 'week'], switches: ['tree', 'by-slice'], load: async () => (await registerCommands()).plan },
  trim: { effect: 'read', flags: ['session'], load: async () => (await weekTrimCommands()).trim },
  // The trim's writes take their own rows, never the read row's route (tr-security verdict, T7488).
  'trim apply': { effect: 'write', flags: ['session', 'keep', 'card'], switches: ['keep-all'], load: async () => (await weekTrimCommands()).trimApply },
  'trim day': { effect: 'write', flags: ['session'], load: async () => (await weekTrimCommands()).trimDay },
  'trim undo': { effect: 'write', flags: ['session'], switches: ['yes'], load: async () => (await weekTrimCommands()).trimUndo },
  verify: { effect: 'read', flags: ['session'], load: async () => (await registerCommands()).verify },
  stats: { effect: 'read', flags: ['session', 'range'], switches: ['tree'], load: async () => (await statsCommands()).stats },
  'report done': { effect: 'read', flags: ['session', 'day'], switches: ['all'], load: async () => (await reportCommands()).reportDone },
  'case confirm': { effect: 'write', flags: ['session', 'why'], load: async () => (await caseCommands()).caseConfirm },
  'case drop': { effect: 'write', flags: ['session', 'why'], load: async () => (await caseCommands()).caseDrop },
  recall: { effect: 'read', writeSwitches: ['rebuild'], flags: ['session'], switches: ['json', 'rebuild'], load: async () => (await recallCommands()).recall },
  'goal add': { effect: 'write', flags: ['session', 'title', 'start', 'target', 'parent'], load: async () => (await goalCommands()).goalAdd },
  'goal set': { effect: 'write', flags: ['session', 'target', 'title', 'slice', 'note'], load: async () => (await goalCommands()).goalSet },
  'goal slice': { effect: 'write', flags: ['session', 'title', 'owner', 'ship', 'proof', 'tasks', 'size', 'proven', 'note'], load: async () => (await goalCommands()).goalSlice },
  'goal rank': { effect: 'write', flags: ['session'], load: async () => (await goalCommands()).goalRank },
  'goal list': { effect: 'read', flags: ['session'], load: async () => (await goalCommands()).goalList },
  'goal show': { effect: 'read', flags: ['session'], load: async () => (await goalCommands()).goalShow },
  files: { effect: 'write', flags: ['session'], switches: ['notes'], load: async () => (await filesCommands()).files },
  // The call the sandbox writer rewrites a model's teamrig line to: only that hook sends it, so `/teamrig` never runs it.
  result: { effect: 'internal', flags: ['session'], load: async () => (await resultCommand()).result },
  'inbox read': { effect: 'write', bindsTab: true, flags: ['session'], load: async () => (await inboxCommands()).read },
  'inbox status': { effect: 'read', flags: ['session'], load: async () => (await inboxCommands()).status },
  'inbox add': { effect: 'write', flags: ['session', 'from', 'to', 'text', 'wake', 'wake-by'], load: async () => (await inboxCommands()).add },
  replies: { effect: 'read', flags: ['session'], switches: ['all'], load: async () => (await repliesCommands()).replies },
  overview: { effect: 'read', flags: ['since'], switches: ['json'], load: async () => (await overviewCommand()).overview },
  'replies assign': { effect: 'write', flags: ['session', 'to'], load: async () => (await repliesCommands()).assign },
  'exec request': { effect: 'write', flags: ['session', 'file'], load: async () => (await execCommands()).request },
  'exec dry-run': { effect: 'write', flags: [], load: async () => (await execCommands()).dryRun },
  'exec approve': { effect: 'write', flags: ['session', 'note', 'team'], load: async () => (await execCommands()).approve },
  'exec refuse': { effect: 'write', flags: ['session', 'note', 'team'], load: async () => (await execCommands()).refuse },
  'exec escalate': { effect: 'write', flags: ['session', 'note', 'team'], load: async () => (await execCommands()).escalate },
  'exec run': { effect: 'write', flags: [], load: async () => (await execCommands()).run },
  'exec status': { effect: 'read', flags: ['team'], load: async () => (await execCommands()).status },
  'exec node-pin': { effect: 'write', flags: ['session'], load: async () => (await execCommands()).nodePin },
  'team create': { effect: 'write', flags: ['sessions', 'lead', 'parent', 'project', 'sandbox', 'approval', 'network'], switches: ['new', 'dry-run'], load: async () => (await setupCommands()).teamCreate },
  'team export': { effect: 'write', flags: ['session', 'team', 'out', 'skip', 'skip-file', 'reviewed'], switches: ['subtree', 'include-private', 'yes'], load: async () => (await teamExportCommand()).teamExport },
  'team import': { effect: 'write', flags: ['session', 'layout', 'map', 'drop-keys', 'manifest-sha', 'undo'], switches: ['yes'], load: async () => (await teamImportCommand()).teamImport },
  'team detach': { effect: 'write', flags: ['session', 'role'], switches: ['yes'], load: async () => (await teamDetachCommand()).teamDetach },
  'team moved': { effect: 'write', flags: ['session', 'to'], switches: ['yes'], load: async () => (await teamMovedCommands()).teamMoved },
  'team unmove': { effect: 'write', flags: ['session'], switches: ['yes'], load: async () => (await teamMovedCommands()).teamUnmove },
  'team split': { effect: 'write', flags: ['session', 'lead', 'sessions'], switches: ['dry-run'], load: async () => (await teamSplitCommand()).teamSplit },
  'team tree': { effect: 'read', flags: [], load: async () => (await teamCommands()).teamTree },
  rules: { effect: 'read', flags: ['session'], load: async () => (await rulesCommands()).rules },
  'rules write': { effect: 'write', flags: ['session', 'text'], switches: ['yes'], load: async () => (await rulesCommands()).write },
  'rules scan': { effect: 'read', flags: ['kind'], switches: ['all'], load: async () => (await ruleConflictCommands()).scan },
  'rules keep': { effect: 'write', flags: ['session', 'rule', 'wins', 'reason'], switches: ['yes'], load: async () => (await ruleConflictCommands()).keep },
  'rules forget': { effect: 'write', flags: ['session'], switches: ['yes'], load: async () => (await ruleConflictCommands()).forget },
  'rules clear': { effect: 'write', flags: ['session', 'kind', 'seen', 'except'], switches: ['all', 'yes'], load: async () => (await ruleConflictCommands()).clear },
  'skills scorecard': {
    effect: 'read',
    flags: ['from', 'to', 'baseline-from', 'baseline-to'],
    load: async () => (await skillsCommands()).scorecard,
  },
  'skills step': { effect: 'read', flags: ['for'], load: async () => (await skillStepCommand()).skillStep },
  'memory audit': { effect: 'read', flags: ['days'], switches: ['json'], load: async () => (await memoryCommands()).memoryAudit },
  start: { effect: 'write', flags: ['session'], switches: ['all'], load: async () => (await startCommands()).start },
  'meeting start': { effect: 'write', flags: ['session', 'about', 'meets', 'minutes', 'with', 'tasks', 'brief'], switches: ['switch'], load: async () => (await meetingCommands()).meetingStart },
  'meeting agenda': { effect: 'write', flags: ['session'], load: async () => (await meetingCommands()).meetingAgenda },
  'meeting end': { effect: 'write', flags: ['session', 'note'], switches: ['owner-left'], load: async () => (await meetingCommands()).meetingEnd },
  'meeting schedule': { effect: 'write', flags: ['session', 'meets', 'at', 'about', 'minutes', 'with', 'tasks', 'brief'], load: async () => (await meetingsCommands()).meetingSchedule },
  'meeting list': { effect: 'read', flags: ['session'], switches: ['all', 'json'], load: async () => (await meetingsCommands()).meetingList },
  'meeting move': { effect: 'write', flags: ['session', 'at', 'in', 'note'], load: async () => (await meetingsCommands()).meetingMove },
  'meeting drop': { effect: 'write', flags: ['session', 'note'], load: async () => (await meetingsCommands()).meetingDrop },
  'meeting postpone': { effect: 'write', flags: ['session', 'in', 'at', 'note'], switches: ['tomorrow', 'owner-left'], load: async () => (await meetingCommands()).meetingPostpone },
  decisions: { effect: 'read', flags: ['session'], load: async () => (await decisionsCommands()).decisions },
  'decisions asked': { effect: 'write', flags: ['session'], load: async () => (await decisionsCommands()).decisionsAsked },
  open: { effect: 'write', flags: ['prompt', 'terminal', 'project'], switches: ['resume', 'fresh'], load: async () => (await openCommands()).open },
  meet: { effect: 'write', flags: ['session', 'terminal', 'project'], switches: ['cards'], load: async () => (await meetCommands()).meet },
  // No --session: the owner's actions are always written as register.ownerSource; a hook refuses them from an agent's
  // tool call (src/hooks/exec-guard.ts), and their writes refuse themselves in an agent's run (commands/owner.ts).
  'owner note': { effect: 'write', flags: ['text'], load: async () => (await ownerCommands()).ownerNote },
  'owner next': { effect: 'write', flags: [], switches: ['preview'], load: async () => (await ownerCommands()).ownerNext },
  'owner decide': { effect: 'write', flags: ['option', 'read'], switches: ['approve', 'decline'], load: async () => (await ownerCommands()).ownerDecide },
  'owner later': { effect: 'write', flags: ['until'], load: async () => (await ownerCommands()).ownerLater },
  'owner pin': { effect: 'write', flags: [], switches: ['preview', 'rollback'], load: async () => (await ownerPinCommands()).ownerPin },
  'owner wake': { effect: 'write', flags: ['terminal', 'project'], load: async () => (await ownerWakeCommands()).ownerWake },
  'owner enrol': { effect: 'write', flags: ['adapter', 'key'], switches: ['yes'], load: async () => (await ownerEnrolCommands()).ownerEnrol },
  // Grant and revoke act as the owner: refused under a host's agent mark and off a terminal (commands/delegation.ts, T2879).
  'delegation grant': {
    effect: 'write',
    flags: ['gate', 'conditions', 'until', 'evidence', 'to', 'trial-uses', 'veto-hours'],
    load: async () => (await delegationCommands()).delegationGrant,
  },
  'delegation revoke': { effect: 'write', flags: ['note'], load: async () => (await delegationCommands()).delegationRevoke },
  'delegation list': { effect: 'read', flags: [], load: async () => (await delegationCommands()).delegationList },
  launch: { effect: 'internal', startsSession: true, flags: ['team', 'project', 'home', 'encoded-prompt', 'resume', 'effort', 'ended', 'started-at'], switches: ['no-prompt', 'step'], load: async () => (await openCommands()).launch },
  restore: { effect: 'read', flags: [], load: async () => (await restoreCommands()).restorePreview },
  'restore run': { effect: 'write', flags: ['since', 'terminal', 'home'], switches: ['tab'], load: async () => (await restoreCommands()).restoreRun },
  'restore check': { effect: 'write', flags: ['terminal', 'home'], load: async () => (await restoreCommands()).restoreCheck },
  'restore install': { effect: 'write', flags: [], switches: ['yes'], load: async () => (await restoreInstallCommands()).restoreInstall },
  'restore uninstall': { effect: 'write', flags: [], switches: ['yes'], load: async () => (await restoreInstallCommands()).restoreUninstall },
  'restore resume': { effect: 'internal', flags: ['project', 'home', 'effort', 'encoded-prompt', 'ended', 'started-at'], switches: ['step'], load: async () => (await restoreCommands()).restoreResume },
  'kit versions': { effect: 'read', flags: [], load: async () => (await kitCommands()).kitVersions },
  'kit use': { effect: 'write', flags: [], switches: ['latest', 'yes'], load: async () => (await kitCommands()).kitUse },
  'kit prune': { effect: 'write', flags: [], switches: ['yes'], load: async () => (await kitCommands()).kitPrune },
  'kit install': { effect: 'write', flags: ['tag', 'commit'], switches: ['yes'], load: async () => (await kitCommands()).kitInstall },
  'kit update': { effect: 'write', flags: ['channel'], switches: ['no-attestation', 'yes'], load: async () => (await kitCommands()).kitUpdate },
  'kit auto-update': { effect: 'write', flags: ['channel'], switches: ['yes'], load: async () => (await kitCommands()).kitAutoUpdate },
  'kit auto-install': { effect: 'internal', flags: [], load: async () => (await kitCommands()).kitAutoInstall },
  'kit self-install': { effect: 'internal', flags: [], load: async () => (await kitSelfInstallCommands()).kitSelfInstall },
  'kit uninstall': { effect: 'write', flags: [], switches: ['yes'], load: async () => (await kitCommands()).kitUninstall },
  'kit sweep': { effect: 'write', flags: [], switches: ['yes'], load: async () => (await kitSweepCommands()).kitSweep },
  restart: { effect: 'internal', flags: ['team', 'at', 'project'], load: async () => (await restartCommands()).restart },
  'idle-close': { effect: 'internal', flags: ['team', 'project'], load: async () => (await idleActCommands()).idleClose },
  'idle-open': { effect: 'internal', startsSession: true, flags: ['team', 'project'], load: async () => (await idleActCommands()).idleOpen },
  who: { effect: 'read', flags: [], load: async () => (await teamCommands()).who },
  read: { effect: 'read', flags: ['session', 'team', 'owner', 'since', 'conversation', 'unless', 'interface', 'task', 'range', 'max-bytes', 'after', 'finished-within'], switches: ['json'], load: async () => (await readCommand()).read },
  view: { effect: 'read', flags: ['session', 'lines', 'grep'], load: async () => (await viewCommand()).view },
  // A follower a program starts and reads until one of the two ends: `/teamrig` would wait on it for good, so it is no `read`.
  events: { effect: 'internal', flags: ['documents', 'session', 'team', 'owner', 'since', 'conversation', 'task', 'range', 'finished-within'], switches: ['json', 'publish'], load: async () => (await eventsCommand()).events },
  // The local service the app reads, which runs until it is ended: like `events`, no `read` a slash command could wait on.
  serve: { effect: 'internal', flags: ['port'], switches: ['open'], load: async () => (await serveCommand()).serve },
  sessions: { effect: 'read', flags: ['project'], switches: ['pass'], load: async () => (await sessionsCommands()).sessions },
  hold: { effect: 'write', flags: ['session', 'until', 'reason'], switches: ['end'], load: async () => (await holdCommands()).hold },
  close: { effect: 'write', flags: ['session', 'project'], switches: ['yes'], load: async () => (await closeCommands()).close },
  cleanup: { effect: 'write', flags: ['session', 'pid'], switches: ['yes'], load: async () => (await cleanupCommands()).cleanup },
  'cleanup runaway': { effect: 'write', flags: ['session'], switches: ['yes'], load: async () => (await cleanupCommands()).cleanupRunaway },
  rename: { effect: 'write', flags: ['session'], load: async () => (await teamCommands()).rename },
  hire: {
    effect: 'write',
    flags: ['session', 'scope', 'reason', 'role', 'name', 'model', 'effort', 'review', 'approved-by'],
    switches: ['yes', 'burst'],
    load: async () => (await hireCommands()).hire,
  },
  retire: { effect: 'write', flags: ['session', 'to', 'no-handover', 'reason'], switches: ['yes'], load: async () => (await retireCommands()).retire },
  promote: { effect: 'write', flags: ['session', 'members'], switches: ['yes'], load: async () => (await promoteCommands()).promote },
  demote: { effect: 'write', flags: ['session'], switches: ['yes'], load: async () => (await promoteCommands()).demote },
  'roles grant': { effect: 'write', flags: ['holder', 'commands'], switches: ['yes'], load: async () => (await rolesCommands()).grant },
  'roles revoke': { effect: 'write', flags: ['holder'], switches: ['yes'], load: async () => (await rolesCommands()).revoke },
  'roles list': { effect: 'read', flags: [], load: async () => (await rolesCommands()).list },
  'stack-check': { effect: 'write', flags: ['session', 'findings', 'note'], switches: ['done'], load: async () => (await stackCheckCommands()).stackCheck },
  refresh: { effect: 'write', flags: ['session'], switches: ['ready'], load: async () => (await refreshCommands()).refresh },
  doctor: { effect: 'read', flags: [], load: async () => (await doctorCommands()).doctor },
  ui: { effect: 'write', flags: ['session', 'team', 'mode', 'home'], load: async () => (await uiCommands()).ui },
  'page test': { effect: 'write', flags: [], load: async () => (await pageCommands()).pageTest },
  compact: { effect: 'write', flags: [], switches: ['dry-run', 'from-history'], load: async () => (await compactCommands()).compact },
  'issue sync': { effect: 'write', flags: ['repo'], switches: ['yes', 'auto', 'push', 'fields'], load: async () => (await issueSyncCommands()).issueSync },
  'issue watch': { effect: 'internal', flags: [], load: async () => (await issueWatchCommands()).issueWatch },
  'issue migrate': { effect: 'write', flags: ['session', 'out'], switches: ['yes'], load: async () => (await issueMigrateCommands()).issueMigrate },
  'issue reply': {
    effect: 'write',
    flags: ['session', 'body-file', 'status', 'pr', 'followup', 'followup-body-file', 'assign', 'note', 'evidence', 'skill', 'followups', 'waits', 'proof'],
    load: async () => (await issueCommands()).issueReply,
  },
  'issue read': { effect: 'write', flags: ['session'], load: async () => (await issueCommands()).issueRead },
  'issue edit': { effect: 'write', flags: ['session', 'body-file', 'comment'], switches: ['yes'], load: async () => (await issueCommands()).issueEdit },
  'issue close': { effect: 'write', flags: ['session', 'comment', 'reason', 'duplicate-of'], load: async () => (await issueCommands()).issueClose },
  'issue reopen': { effect: 'write', flags: ['session', 'comment'], load: async () => (await issueCommands()).issueReopen },
  'issue transfer': { effect: 'write', flags: ['session', 'to'], switches: ['yes'], load: async () => (await issueCommands()).issueTransfer },
  'issue label': { effect: 'write', flags: ['session', 'add', 'remove'], load: async () => (await issueCommands()).issueLabel },
  'issue similar': { effect: 'read', flags: [], load: async () => (await issueCommands()).issueSimilar },
  'issue search': { effect: 'read', flags: ['session', 'repo', 'state', 'kind'], load: async () => (await issueCommands()).issueSearch },
  'issue show': { effect: 'read', flags: ['session'], switches: ['comments'], load: async () => (await issueCommands()).issueShow },
  'issue open': { effect: 'write', flags: ['session', 'repo', 'title', 'body-file', 'label'], load: async () => (await issueCommands()).issueOpen },
  'issue assign': { effect: 'write', flags: ['session', 'add', 'remove'], load: async () => (await issueCommands()).issueAssign },
  'issue intake': { effect: 'write', flags: ['session', 'priority', 'due', 'goals'], load: async () => (await issueIntakeCommands()).issueIntake },
  'pr conflicts': { effect: 'write', flags: ['base'], load: async () => (await prCommands()).prConflicts },
  'pr approve': { effect: 'write', flags: ['session', 'head'], switches: ['check'], load: async () => (await prCommands()).prApprove },
  'pr merge': { effect: 'write', flags: ['session', 'head'], switches: ['check'], load: async () => (await prCommands()).prMerge },
  'ci rerun': { effect: 'write', flags: ['session', 'run'], load: async () => (await ciCommands()).ciRerun },
  'issue links': { effect: 'write', flags: ['repo', 'task'], switches: ['yes'], load: async () => (await issueLinksCommands()).issueLinks },
  [ADVISORY_COLLABORATORS_COMMAND]: {
    effect: 'write',
    flags: ['session', 'add', 'remove', 'advisory', 'repo', 'task'],
    switches: ['yes'],
    load: async () => (await advisoryCommands()).advisoryCollaborators,
  },
  [ADVISORY_ACCEPT_COMMAND]: {
    effect: 'write',
    flags: ['session', 'advisory', 'repo', 'task'],
    switches: ['yes'],
    load: async () => (await advisoryCommands()).advisoryAccept,
  },
  [DISCUSSION_CREATE_COMMAND]: { effect: 'write', flags: ['session', 'category', 'title', 'body-file'], load: async () => (await discussionCommands()).discussionCreate },
  follow: { effect: 'write', flags: ['session'], switches: ['list'], load: async () => (await followCommands()).follow },
  unfollow: { effect: 'write', flags: ['session'], load: async () => (await followCommands()).unfollow },
  budget: { effect: 'read', flags: ['day', 'task', 'by', 'range', 'session'], switches: ['loops', 'burn', 'misses', 'all', 'usage', 'json', 'tree'], load: async () => (await budgetCommands()).budget },
  'budget lift': {
    effect: 'write',
    flags: ['session', 'part', 'stop-pct', 'until', 'reason'],
    switches: ['group', 'reserve'],
    load: async () => (await budgetCommands()).lift,
  },
  'budget cut': { effect: 'write', flags: ['session', 'until', 'reason'], switches: ['stop'], load: async () => (await budgetCommands()).cut },
  'budget extra': { effect: 'write', flags: ['session', 'add', 'spent'], load: async () => (await budgetCommands()).extra },
  'budget setup': {
    effect: 'write',
    flags: ['session', 'over', 'escalate', 'quiet', 'quiet-action'],
    switches: ['yes', 'off'],
    load: async () => (await budgetSetupCommands()).setup,
  },
  'budget rollup': { effect: 'write', flags: ['from', 'to'], switches: ['apply', 'rewrite'], load: async () => (await budgetRollupCommands()).rollup },
  schedule: { effect: 'read', flags: ['session', 'day'], load: async () => (await scheduleCommands()).show },
  'schedule set': { effect: 'write', flags: ['session', 'day', 'start'], load: async () => (await scheduleCommands()).set },
  burst: { effect: 'read', flags: [], load: async () => (await burstCommands()).burst },
  'burst start': {
    effect: 'write',
    flags: ['session', 'reason', 'sessions', 'helpers', 'hires', 'stop-pct', 'by', 'task', 'goal', 'approved-by'],
    switches: ['yes'],
    load: async () => (await burstCommands()).start,
  },
  'burst end': { effect: 'write', flags: ['session', 'reason'], load: async () => (await burstCommands()).end },
  statusline: { effect: 'internal', flags: [], switches: ['pass'], load: async () => (await budgetCommands()).statusline },
  'statusline install': { effect: 'write', flags: [], switches: ['yes'], load: async () => (await statuslineCommands()).install },
  'statusline uninstall': { effect: 'write', flags: [], switches: ['yes'], load: async () => (await statuslineCommands()).uninstall },
  channel: { effect: 'read', flags: [], load: async () => (await channelCommands()).show },
  'channel stable': { effect: 'write', flags: [], switches: ['yes'], load: async () => (await channelCommands()).stable },
  'channel preview': { effect: 'write', flags: [], switches: ['yes'], load: async () => (await channelCommands()).preview },
  'automode install': { effect: 'write', flags: [], switches: ['yes'], load: async () => (await automodeCommands()).install },
  'automode uninstall': { effect: 'write', flags: [], switches: ['yes'], load: async () => (await automodeCommands()).uninstall },
  'permissions trim': { effect: 'write', flags: [], switches: ['all', 'yes'], load: async () => (await permissionsCommands()).trim },
  'setup backup': { effect: 'write', flags: ['project'], load: async () => (await setupBackupCommands()).backup },
  'setup restore': { effect: 'write', flags: [], switches: ['yes', 'remove-new'], load: async () => (await setupBackupCommands()).restore },
  'setup scan': { effect: 'read', flags: ['project', 'days', 'max-mb'], switches: [], load: async () => (await setupScanCommand()).scan },
  'setup hooks': { effect: 'write', flags: ['host'], switches: ['yes'], load: async () => (await setupHooksCommand()).hooks },
  'setup skills': { effect: 'write', flags: ['host'], switches: ['yes'], load: async () => (await setupSkillsCommand()).skills },
  'setup hosts': { effect: 'write', flags: [], switches: ['yes'], load: async () => (await setupHostsCommand()).hosts },
  install: { effect: 'write', flags: ['tag', 'commit', 'host'], switches: ['yes', ASK_SWITCH], terminalYes: true, load: async () => (await installCommand()).install },
  'config get': { effect: 'read', flags: ['team'], switches: ['json'], load: async () => (await configCommands()).get },
  'config set': { effect: 'write', flags: ['session'], switches: ['unset', 'yes'], load: async () => (await configCommands()).set },
  'config validate': { effect: 'read', flags: ['team'], load: async () => (await configCommands()).validate },
  'config migrate': { effect: 'write', flags: [], switches: ['yes'], load: async () => (await configCommands()).migrate },
  steps: { effect: 'read', flags: [], load: async () => (await stepsCommands()).list },
  'steps run': { effect: 'write', flags: [], switches: ['yes'], load: async () => (await stepsCommands()).run },
  'commits check': { effect: 'read', flags: ['base', 'tip'], load: async () => (await commitsCommands()).check },
  policy: { effect: 'read', flags: [], load: async () => (await policyCommands()).policy },
  'policy set': {
    effect: 'write',
    flags: ['area', 'kind', 'model', 'model-usual', 'pin', 'effort', 'effort-usual', 'reason'],
    switches: ['user', 'project', 'clear', 'yes'],
    load: async () => (await policySetCommand()).policySet,
  },
  'policy log': { effect: 'read', flags: [], load: async () => (await policyLogCommand()).policyLog },
  changes: { effect: 'read', flags: ['since', 'until', 'file', 'area'], load: async () => (await changesCommands()).changes },
  'secrets staged': { effect: 'read', flags: [], load: async () => (await secretsCommands()).staged },
  'secrets message': { effect: 'read', flags: [], load: async () => (await secretsCommands()).message },
  'secrets file': { effect: 'read', flags: [], load: async () => (await secretsCommands()).file },
  'secrets pushed': { effect: 'read', flags: [], load: async () => (await secretsCommands()).pushed },
  'public-text check': { effect: 'read', flags: [], load: async () => (await publicTextCommands()).check },
  'stamp commit': { effect: 'write', flags: [], load: async () => (await stampCommands()).commit },
  'worktree add': { effect: 'write', flags: ['repo', 'task', 'type'], load: async () => (await worktreeCommands()).add },
  'worktree remove': { effect: 'write', flags: ['base', 'session'], switches: ['delete-branch', 'dry-run'], load: async () => (await worktreeCommands()).remove },
  'branch prune': { effect: 'write', flags: ['repo', 'base'], switches: ['yes'], load: async () => (await branchCommands()).prune },
  test: { effect: 'write', flags: ['session', 'local-why'], rest: true, load: async () => (await testCommand()).test },
  'redact-exec': { effect: 'write', flags: ['session', 'shell', 'encoded-command'], rest: true, load: async () => (await redactExecCommand()).redactExec },
  run: { effect: 'write', flags: ['session'], rest: true, load: async () => (await runOverlayCommand()).runOverlay },
  'overlay install': { effect: 'write', flags: [], switches: ['yes'], load: async () => (await overlayInstallCommand()).overlayInstall },
  gh: { effect: 'write', flags: [], rest: true, load: async () => (await ghCommand()).gh },
  'conformance terminal': { effect: 'write', flags: ['program', 'sha256', 'args'], load: async () => (await conformanceCommand()).conformanceTerminal },
  'conformance client': { effect: 'write', flags: ['script', 'home', 'steps'], load: async () => (await conformanceClientCommand()).conformanceClient },
  'git-credential': { effect: 'internal', flags: [], load: async () => (await gitCredentialCommand()).gitCredential },
  'key list': { effect: 'read', flags: [], load: async () => (await keyCommands()).keyList },
  // add and remove run only in the person's own terminal (C7), never from /teamrig, which has none.
  'key add': { effect: 'internal', flags: [], load: async () => (await keyCommands()).keyAdd },
  'key remove': { effect: 'internal', flags: [], load: async () => (await keyCommands()).keyRemove },
  'key check': { effect: 'read', flags: [], load: async () => (await keyCommands()).keyCheck },
  queue: { effect: 'write', flags: QUEUE_FLAGS, switches: QUEUE_SWITCHES, rest: true, load: async () => (await queueCommand()).queue },
  withdraw: { effect: 'write', flags: ['session', 'what'], switches: ['all'], load: async () => (await withdrawCommand()).withdraw },
  'step-away': { effect: 'write', flags: [], load: async () => (await stepAsideCommands()).stepAway },
  'step-back': { effect: 'write', flags: [], load: async () => (await stepAsideCommands()).stepBack },
  pipeline: { effect: 'read', flags: [], load: async () => (await pipelineCommand()).pipeline },
  'pipeline freeze': { effect: 'write', flags: ['session', 'from', 'to', 'reason', 'kinds'], switches: ['while'], rest: true, load: async () => (await pipelineFreezeCommands()).pipelineFreeze },
  'pipeline unfreeze': { effect: 'write', flags: ['session'], load: async () => (await pipelineFreezeCommands()).pipelineUnfreeze },
  'pipeline front': { effect: 'write', flags: ['session'], switches: ['off'], load: async () => (await pipelineFrontCommand()).pipelineFront },
  merge: { effect: 'write', flags: MERGE_FLAGS, switches: MERGE_SWITCHES, load: async () => (await mergeCommand()).merge },
  deploy: { effect: 'write', flags: ['session', 'repo', 'targets', 'what'], rest: true, load: async () => (await deployCommand()).deploy },
  freeze: { effect: 'write', flags: ['session', 'targets', 'metric', 'why', 'for'], load: async () => (await freezeCommands()).freeze },
  unfreeze: { effect: 'write', flags: ['session'], load: async () => (await freezeCommands()).unfreeze },
  'stable-periods': { effect: 'read', flags: ['targets', 'since', 'until', 'settle', 'min'], load: async () => (await stablePeriodsCommand()).stablePeriods },
  job: { effect: 'write', flags: ['session', 'what', 'targets', 'at'], load: async () => (await jobCommands()).job },
  'job end': { effect: 'write', flags: ['session', 'id', 'at'], load: async () => (await jobCommands()).jobEnd },
  'deploy-status': { effect: 'read', flags: [], load: async () => (await deployStatusCommand()).deployStatus },
  'hook guards': { effect: 'internal', flags: [], load: async () => (await guardSetCommand()).guardSet({ table: COMMAND_TABLE, run: runCli }) },
  'hook after': { effect: 'internal', flags: [], load: async () => (await afterSetCommand()).hookAfter },
  'hook push-guard': { effect: 'internal', flags: [], load: async () => (await pushGuardCommand()).pushGuard },
  'hook package-guard': { effect: 'internal', flags: [], load: async () => (await packageGuardCommand()).packageGuard },
  'hook secret-guard': { effect: 'internal', flags: [], load: async () => (await secretGuardCommand()).secretGuard },
  'hook db-write-guard': { effect: 'internal', flags: [], load: async () => (await dbWriteGuardCommand()).dbWriteGuard },
  'hook exec-guard': { effect: 'internal', flags: [], load: async () => (await execGuardCommand()).execGuard },
  'hook pass-record-guard': { effect: 'internal', flags: [], load: async () => (await passRecordGuardCommand()).passRecordGuard },
  'hook install-guard': { effect: 'internal', flags: [], load: async () => (await installGuardCommand()).installGuard },
  'hook service-role-guard': { effect: 'internal', flags: [], load: async () => (await serviceRoleGuardCommand()).serviceRoleGuard },
  'hook cold-send': { effect: 'internal', flags: [], load: async () => (await hookCommands()).coldSend },
  'hook failed-send': { effect: 'internal', flags: [], load: async () => (await hookCommands()).failedSend },
  'hook missing-cli': { effect: 'internal', flags: [], load: async () => (await missingCliCommand()).missingCli },
  'hook route-reminder': { effect: 'internal', flags: [], load: async () => (await hookCommands()).routeReminder },
  'hook loop-nudge': { effect: 'internal', flags: [], load: async () => (await loopNudgeCommand()).loopNudge },
  'hook secret-redact': { effect: 'internal', flags: [], load: async () => (await secretRedactCommand()).secretRedact },
  'hook helper-gate': { effect: 'internal', flags: [], load: async () => (await hookCommands()).helperGateHook },
  'hook inbox-reminder': { effect: 'internal', flags: [], load: async () => (await hookCommands()).inboxReminder },
  'hook session-start': { effect: 'internal', flags: [], load: async () => (await hookCommands()).sessionStart },
  'hook stop': { effect: 'internal', flags: [], load: async () => (await hookCommands()).stop },
  'hook subagent-start': { effect: 'internal', flags: [], load: async () => (await helperStartCommand()).subagentStart },
  'hook subagent-stop': { effect: 'internal', flags: [], load: async () => (await droppedEditCommand()).subagentStop },
  'hook refresh-wake': { effect: 'internal', flags: [], load: async () => (await refreshWakeCommand()).refreshWake },
  'hook restore-track': { effect: 'internal', flags: [], load: async () => (await restoreTrackCommand()).restoreTrack },
  'hook effort-writeback': { effect: 'internal', flags: [], load: async () => (await effortWritebackCommand()).effortWritebackHook },
  'hook tab-status': { effect: 'internal', flags: [], load: async () => (await tabStatusCommand()).tabStatus },
  'hook tool-end': { effect: 'internal', flags: [], load: async () => (await toolEndCommand()).toolEnd },
  'hook readonly-allow': { effect: 'internal', flags: [], load: async () => (await readonlyAllowCommand()).readonlyAllow },
  'hook picker-guard': { effect: 'internal', flags: [], load: async () => (await pickerGuardCommand()).pickerGuard },
  'hook prompt-refuse': { effect: 'internal', flags: [], load: async () => (await promptRefuseCommand()).promptRefuse({ table: COMMAND_TABLE }) },
  'hook route-allow': { effect: 'internal', flags: [], load: async () => (await routeAllowCommand()).routeAllow({ table: COMMAND_TABLE }) },
  'hook clear-dir': { effect: 'internal', flags: [], load: async () => (await clearCommands()).clearDir },
  'hook clear-claim': { effect: 'internal', flags: ['why', 'helpers-since'], switches: ['hold', 'end'], load: async () => (await clearCommands()).clearClaim },
  'hook wake-check': { effect: 'internal', flags: [], load: async () => (await wakeCommands()).wakeCheck },
  'hook wake-dropped': { effect: 'internal', flags: [], load: async () => (await wakeCommands()).wakeDropped },
  'hook wake-lines': { effect: 'internal', flags: [], load: async () => (await askedLinesCommands()).wakeLines },
  'hook hand-trace': { effect: 'internal', flags: [], load: async () => (await handTraceCommand()).handTrace },
  'hook meeting-due': { effect: 'internal', flags: [], load: async () => (await meetingDueCommand()).meetingDue },
  'hook needs-you': { effect: 'internal', flags: [], load: async () => (await needsYouCommands()).needsYou },
  'hook needs-you-focus': { effect: 'internal', flags: [], load: async () => (await needsYouCommands()).needsYouFocus },
  'hook meeting-panel': { effect: 'internal', flags: [], load: async () => (await meetingPanelCommand()).meetingPanel },
  'hook update-check': { effect: 'internal', flags: [], load: async () => (await updateCommands()).updateCheck },
  'hook update-dismiss': { effect: 'internal', flags: [], load: async () => (await updateCommands()).updateDismiss },
  'hook update-apply': { effect: 'internal', flags: [], load: async () => (await updateCommands()).updateApply },
  'hook refresh-mid': { effect: 'internal', flags: [], load: async () => (await refreshModCommands()).refreshMid },
  'hook compact-check': { effect: 'internal', flags: [], load: async () => (await refreshModCommands()).compactCheck },
  'hook pre-compact': { effect: 'internal', flags: [], load: async () => (await refreshModCommands()).preCompact },
  'hook slash-command': {
    effect: 'internal',
    flags: [],
    load: async () =>
      (await slashCommands()).slashCommand({
        table: COMMAND_TABLE,
        help: COMMAND_HELP,
        run: runCli,
      }),
  },
};

/** Each command's flags that take a value. The LLM guide test (tools/docs/llm-guide.test.ts) checks the guide documents exactly these. */
export const COMMAND_FLAGS: CommandFlags = Object.fromEntries(Object.entries(COMMANDS).map(([name, spec]) => [name, spec.flags]));
/** Each command's flags that take no value, checked by the LLM guide test like `COMMAND_FLAGS`. */
export const COMMAND_SWITCHES: CommandSwitches = Object.fromEntries(Object.entries(COMMANDS).map(([name, spec]) => [name, spec.switches ?? []]));
/** Each command's effect, so `/teamrig` knows what runs at once, what only when the person typed it, and what never. */
export const COMMAND_EFFECTS: CommandEffects = Object.fromEntries(Object.entries(COMMANDS).map(([name, spec]) => [name, spec.effect]));
/** Each command's switches that make its line a write, for a command that is a read without them. */
export const COMMAND_WRITE_SWITCHES: CommandSwitches = Object.fromEntries(Object.entries(COMMANDS).flatMap(([name, spec]) => (spec.writeSwitches === undefined ? [] : [[name, spec.writeSwitches]])));
/** The commands that take a command line after `--`. */
export const COMMAND_REST: CommandRest = new Set(Object.entries(COMMANDS).flatMap(([name, spec]) => (spec.rest === true ? [name] : [])));
/** The table a line is read with, and each command's effect: what `/teamrig` plans a line from (src/slash/plan.ts). */
export const COMMAND_TABLE: CommandTable = { flags: COMMAND_FLAGS, switches: COMMAND_SWITCHES, renamed: RENAMED, rest: COMMAND_REST, effects: COMMAND_EFFECTS, writeSwitches: COMMAND_WRITE_SWITCHES };

export const USAGE = `${KIT_NAME} <command> ...   (the caller: --session <id|name>, else $${ENV.session}; every command takes --session <id|name> and --team <team>, and --host <id> for the host it runs in, else the first in hosts)
  team create <team> --sessions <id,id> [--lead <id>] [--project <dir>] [--parent <team>] [--sandbox <kind>] [--approval <word>] [--network on|off] [--new] [--dry-run]
      writes the team config, ties the project folder to the team (the lead defaults to lead) and
      starts a root team's lead on its first task, setting the team up; --parent hangs it under
      that team's lead in a tree of teams; --new refuses a team whose config is already there;
      --sandbox and --approval write the new team's open.restriction, refused when this AI CLI cannot pass them
  team export <team[,team]> --out <dir> [--team <team>] [--subtree] [--include-private]
      [--skip <paths>] [--skip-file <file>] [--reviewed <file>@<sha256>,...] [--yes]
      the lead's dry run of a team move's bundle: walks each team's folder, never into a link, keeps
      the team's files, a binary one byte for byte, and the AI CLIs' own files a move needs
      (each project's memory, the teams' own skills), and the rules and week keys of each team above
      that stays behind, rewrites machine paths to tokens, lists
      paths under no root (carried as written) and prints what the bundle would hold; exit 2 on
      a file holding a secret or one it cannot read (--skip leaves out any file or folder, --skip-file each path it
      lists, one per line, # comments ignored; --reviewed carries a file you read and found holding
      none, pinned to the sha256 its refusal names, refused again once its bytes change); --yes,
      the owner's alone, writes the bundle, its manifest last, and prints the manifest's sha256
      for the import; in the person's own terminal it needs no session, and --team keeps it to
      that team's tree
  team import <dir> [--layout <team>=root|<parent>,...] [--map <token>=<path>,...]
      [--drop-keys <team>=<key>+<key>,...] [--yes --manifest-sha <sha256>]
      the lead's dry run of a team move's import: checks every entry of the bundle against its
      manifest, places each team (one whose parent stayed behind becomes a root, planned as team
      detach plans it, from the rules and week keys the bundle holds of the teams above), each token and each AI CLI file's folder here, reads each config as this
      teamrig does and lists what does not cross; a team hung under a new parent lists the week keys
      it sets that the parent would supply, kept unless --drop-keys names them (budget.<key>); exit 2
      on any refusal, an AI CLI file already there too; --yes, the owner's alone, writes the teams of
      the bundle whose manifest has the sha256 team export printed, each staged first, then moved
      into place with its import record, then the AI CLIs' files, never over one, then the
      .teamrig.json of each --map project:<name> folder, tying it to its team (MARKER on the dry
      run; one already there stays, another team's a WARN); in the
      person's own terminal it and --undo need no session or team here, as on a fresh machine
  team import --undo <team> [--yes]
      the lead's dry run of taking an import back by the record it left in the team's folder: lists
      each file it wrote, the AI CLIs' too, to remove, changed since (kept) or gone, and what it did
      not write (kept);
      --yes, the owner's alone, removes the unchanged ones, then the record and the emptied folders
      when nothing was kept
  team detach <team> [--role <role>=<session>,...] [--yes]
      the lead's dry run of making its team, or one below it with no team below, a root team of
      its own: the roles a team above held go to its lead or the --role session, the week keys it
      inherited and the rules above it are written into it, its ids go on past the tree's; exit 2
      on a refusal; --yes, the owner's alone, writes its rules.md and then its config
  team moved <team> --to <machine> [--yes]
      the lead's dry run of freezing its team, or one below it with no team below, once it was
      imported on another machine: every write of the team here is then refused, naming the
      machine, and no launch, idle reopen, logon restore or issue watch starts its sessions or
      imports for it (close still runs), while its files stay for a rollback; exit 2 on a refusal;
      --yes, the owner's alone, writes team.moved into its config
  team unmove <team> [--yes]
      the lead's dry run of thawing a team marked moved, so it takes writes here again; exit 2 on
      a refusal; --yes, the owner's alone, drops team.moved from its config
  team split <team> --lead <id> --sessions <id,id> [--dry-run]
      moves sessions of the lead's team, with the tasks they own, into a new child team under it:
      the child's config and register, their files and renames, the parent's config trimmed; refused
      while a moved session's AI CLI runs or a staying task waits on a moved session's decision
      or approval; --dry-run prints the plan, with what crosses the new border, and writes nothing
  team tree                    the tree of teams this team is in, with each team's lead and sessions
  open <id|name|team/id> [--prompt "<first prompt>"] [--terminal <name>] [--project <dir>] [--resume|--fresh]
      a new terminal tab running that session (team/id: another team of the tree) in the host it last
      started in, a Codex CLI session in Codex CLI, unless --host names one;
      it takes no --session, as the session it opens is its argument; --terminal print opens no tab
      and prints the command to run, as open does when no terminal it tries opens (exit 3);
      a rehired session reads the handover it left first, or,
      with --resume, goes on in its last AI CLI session when that is small and recent enough,
      as does one whose tab ended outside teamrig (a crash or reboot), on a prompt to re-read its list;
      a session teamrig close ended goes on in its last one by those limits, else opens fresh (on its
      handover while its refresh is ready, as a resume never takes it); --fresh opens it fresh whatever
      its state, in your environment, so it leaves the host modes its last session ran in (Code Mode)
      or a context too big to go on in; any
      session but the lead is refused while the host has no room for one more (open.headroom), and each
      tab opened holds its MB for open.headroom.loadMinutes while it loads, counted by every team's next
      open and queued step
  meet <id|name> [--terminal <name>] [--project <dir>]   the owner meets one session on its cards
      waiting on them: a running one's tab comes to the front and gets an inbox line that wakes it
      at once (none more while that ask waits), any other opens fresh in a new tab; refused when none
      waits on the owner now (it names those put off with update --later)
  meet --cards [--session <id|name>]   the session's cards due on the owner, as card facts, and how
      to bring them one at a time and record each answer
  owner note <[team/]T<id>> --text "<what the owner tells its session>"   the owner's Note from the pane:
      kept in the task's history as the owner's and sent to the task's session as an inbox line, which
      wakes it while the task is in progress; refused on a done or dropped task, and where Claude Code
      sets $CLAUDECODE (an agent's tool call, a script it runs, a hook)
  owner next <[team/]T<id>> [--preview]   the owner puts a task next from the pane: pins it above every
      other task on its session's list (moving that session's earlier pin), wakes the session to start
      it once the step in hand is done, and tells the lead; refused on a done, dropped or in-progress
      task, and where Claude Code sets $CLAUDECODE; --preview prints what it would do and writes nothing
  owner decide <[team/]T<id>> --option <n>|--approve|--decline [--read <digest>]   the owner answers a
      card from the pane: kept in the task's history as the owner's decision, naming the option chosen
      or yes or no, which ends the task's wait on the owner and wakes its session to go on from it;
      --read binds the answer to the card read (its cardDigest); refused on a task that waits on no
      decision or approval of the owner, an option its card lacks, yes or no to a decision, an option
      to an approval, a --read the card no longer matches, a security card without its current
      verdict, and where Claude Code sets $CLAUDECODE; once the owner enrolled a key (owner.proof), the
      answer needs --read and the key's signature after the owner's gesture, kept on the decision, and a
      proof not made, declined or not verified refuses it, the card staying in the decision queue; before
      the key's prompt, teamrig prints the act and the challenge's short code on stderr, and a key prompt
      not started there is to be declined
  owner later <[team/]T<id>> --until in-<n>h|tomorrow|monday|<time>   the owner puts a card off from
      the pane: to n hours from now, 09:00 on the team's clock tomorrow or next Monday, or a time; kept
      in the task's history as the owner's, the session told with no wake; refused on a task that
      waits on no decision or approval of the owner, a time gone by, and where Claude Code sets $CLAUDECODE
  owner pin <host> [--preview] [--rollback]   the owner pins an outside terminal host (terminalHosts) to its
      files as they are now, or with --rollback back to the pin before it: shows the two versions and the
      files that differ, runs that version once for its capabilities, and refuses one that does not answer
      or speaks no interface teamrig needs; shows and pins the variables the host says hold a secret of
      its own; the pin replaced is kept to go back to; --preview pins nothing;
      every form is refused where an agent runs it, as each runs code not pinned yet
  owner wake <[team/]id|name> [--terminal <name>] [--project <dir>]   the owner wakes one session from the
      pane: a running idle tab gets an inbox line that wakes it at once to work its list (none more while
      that ask waits), a closed one opens in a new tab; refused on a tab in a turn, at a tool call or with
      a decision put to the person, where wake.enabled is false, and where Claude Code sets $CLAUDECODE
  owner enrol --adapter <id> [--key <name>] [--yes]   the owner's one gesture makes the key that signs
      their acts (owner.proof): the adapter (windows-hello, touch-id, polkit, security-key) makes the key
      named --key (default teamrig-owner) and its public key is pinned in owner.proof.pins with
      owner.proof.adapter, the old config kept; without --yes it shows what it would do and asks nothing;
      refused when a key is pinned already or was ever enrolled, the adapter cannot make a key on this
      system, the gesture is declined, and with --yes where Claude Code sets $CLAUDECODE
  delegation grant <class> --gate "<owner gate>" --conditions <file> --until <YYYY-MM-DD> --evidence <a,b>
      [--to lead|<id|name>] [--trial-uses <n>] [--veto-hours <n>]   the owner lets a leader (default the
      lead) approve one named class of an owner gate in their place, under the conditions doc, until the
      day given (at most 90 days off; granting again renews it); each use carries the evidence files
      named, and the first --trial-uses (default 3) wait --veto-hours (default 24) for the owner's veto;
      an edit of the doc suspends the grant; permissions and budget are never delegated; refused where
      an AI CLI's agent mark is set and unless typed at a terminal; once an owner key is enrolled, the
      key signs the grant, and every read checks that proof
  delegation revoke <class> [--note "<why>"]   the owner ends a grant at once, no key asked; refused
      like grant
  delegation list              each class the owner granted and where it stands: ACTIVE, CHANGED (its
      conditions doc was edited), LAPSED, REVOKED or INVALID (fails a check on read, such as a grant
      the enrolled owner key did not sign), and SUSPENDED for all when the log holds a line the command
      never writes
  restore                      what a restore would do now with each AI CLI session this machine
      recorded: RESTORE (how it comes back, at which effort), CLOSED (kept, reopened only on ask), HUNG
      (still running but mid-turn with its transcript unwritten 3 h, ended and reopened only on ask),
      KEEP or DISCARD (a tab teamrig closed, as the idle pass does, until teamrig reopens it; a team
      session's older conversation, superseded by its newest), and why; it only reads
  restore run [--since <time>] [--terminal <name>] [--home <dir>] [--tab]   reopens the AI CLI
      sessions the last shutdown killed, after a 60 s countdown (Enter: now, i: all with no prompt,
      a: also the tabs closed outside a shutdown in the last 48 h, k: also end and reopen the tabs
      hung mid-turn, q: cancel), else those closed ones: a team session through launch, any other
      resumed as it ran, each at the effort its team config sets, else at its last; one mid-turn or
      with work live at the shutdown, and a lead, get a prompt to carry on; a team session that already
      runs is skipped; exit 1 when one did not reopen
  restore check [--terminal <name>] [--home <dir>]   at logon: drops what no restore needs and, when
      the shutdown killed sessions, opens a tab running restore run for them
  restore install [--yes]      has the system run restore check at each logon (Windows: a Run key
      value naming a launcher in the kit home) and adds the Start-menu shortcut "Restore Claude
      Sessions" that runs restore run by hand; without --yes it shows the change and writes nothing
  restore uninstall [--yes]    stops both: removes the logon entry and the shortcut, then the launchers
  kit versions                 the teamrig versions kept in the kit home, newest first: the one it names
      current (pinned when kit use pinned it) and those past the rollback window
  kit use <version>|--latest [--yes]   moves which kept version the kit home names current (hosts run it once
      their hooks point at the kit home), refusing one whose files no longer match its integrity list; a named
      version is pinned, so a newer plugin's session start leaves it current, and --latest moves to the newest
      kept one and clears the pin; then it writes the kit launcher of the version it moved to, so teamrig on
      PATH runs that version; without --yes it shows the move and writes nothing; only the person writes
      it, never an agent's tool call; it waits up to 30 s for a session start's copy and is refused past that
  kit prune [--yes]            removes the kept versions past the rollback window (all but the current one,
      the newest newer one and the two before it) and what stopped installs left; without --yes it names
      them and removes nothing; one a running process holds stays for the next prune (exit 1)
  kit install --tag <tag> --commit <sha> [--yes]   copies the running teamrig, a clone of the release
      branch at that tag and commit, into the kit home and names it current (unless a pin or a newer version
      holds it), then writes the kit launcher hook lines run and puts teamrig on the user's PATH as a session
      start does; before the copy it makes the kit home your account's alone (0700 on macOS and Linux, as each
      session start does too); the teamrig install script runs it for a host with no teamrig plugin; without
      --yes it shows the copy and the PATH steps and writes nothing; only the person writes it
  kit update [--channel stable|preview] [--no-attestation] [--yes]   installs the newest release of the
      channel (default stable): the release tag at the head of its branch, cloned by that tag and checked to
      be the tag's commit, its integrity list checked to be one the release workflow attested under the tag's
      name (the attestation read from the repository host's API and verified by teamrig itself, no gh needed),
      then copied in as kit install does; --no-attestation skips that check and says what it skips; refuses a
      release older than current (only kit use goes down) and changes no hooks file; without --yes it shows the
      release and writes nothing; only the person writes it
  kit auto-update [on [--channel stable|preview] | off] [--yes]   whether a session start installs the
      channel's newest release by itself (on for stable until you choose; on takes stable unless --channel names preview), held
      to the same tag and attestation checks as kit update, never moving current down nor past a kit use pin;
      bare, it says the choice; without --yes it shows the change and writes nothing; only the person writes it
  kit auto-install   started hidden by a session start while kit auto-update is on, at most every 6 hours: installs
      the chosen channel's newest release as kit update --yes does, always with the attestation check (fails
      when it cannot be read or verified), never moving current down nor past a kit use pin, logs the outcome to the restore log, and
      the next session start says what it installed and how to go back
  kit self-install   started hidden by a session start whose plugin is missing from the kit home, damaged there or not
      yet current: copies it into versions/<v> under the install lock as kit install does, names it current unless a
      pin or a newer version holds it, writes the kit launcher, and logs the copy, its outcome and any failure to the
      restore log
  kit uninstall [--yes]        takes teamrig's handlers out of each hooks file of yours whose host runs the
      kit launcher, only those running this kit home's (your own and another kit home's stay, the old file is
      backed up), then the secret deny lines and git hook blocks the install record says install added,
      only those (a block you changed stays), then removes the launcher, its shims, the current records and every kept version, and last
      takes the bin folder off your PATH; teams, backups and the install clone stay; without --yes it counts
      what would go and removes nothing; a hooks file it cannot edit refuses the run first; only the person
      runs it; a file a running process holds stays (exit 1)
  kit sweep [--yes]            ends the task pane watchers and UIs an older teamrig version left running,
      each with every process it started; only the version the kit home names current ends any, never its
      own; hooks start it after an update; without --yes it names them and ends nothing; each end goes to
      the restore log; exit 1 when one could not be ended or the processes could not be listed
  rules [--session <id|name>]  the team rules and who the session is, as a session start gives them
  rules write --text "<text>" [--yes]   (the lead only) replaces the whole of its own team's rules.md with
      the text, refusing one blank, over the size a session start shows in full or holding a secret; the
      text before and after goes to the team's rules change log, which the next daily meeting lists;
      without --yes it shows the change and writes nothing
  rules scan [--kind <kind>] [--all]   every place a local rule can override a core rule (CLAUDE.md files,
      rules files, skills, memory, rules.md, hook scripts, settings autoMode lines), the kept rules, and the
      lines that touch a core rule for the model to judge, but those cleared before while they and the rules
      they touch are unchanged (--all lists them too); it only reads; over 150 lines, one kind at a time
  rules keep <path>:<line> --rule <n|key> --wins local|teamrig [--reason "<why>"] [--yes]
      (the lead only) keeps a local rule that conflicts with a core rule: local wins as a named exception,
      or teamrig wins and the line stays; without --yes it shows the record and writes nothing
  rules forget <n> [--yes]     (the lead only) drops kept rule n, as rules scan numbers them
  rules clear [--kind <kind>] [--all] --seen <digest> [--except <path>:<line>,...] [--yes]
      (the lead only) records the lines that scan listed, but --except's, as not conflicting, so a rescan
      lists only new or changed ones; --seen is the digest the scan printed; without --yes writes nothing
  skills scorecard [--from <day>] [--to <day>] [--baseline-from <day>] [--baseline-to <day>]   per skill:
      loads, missed uses (a call matching its "Signature: \`<regex>\`" line with no load before it), calls
      and errors per run, against a baseline (default: the last 7 UTC days, and the 7 before); each run
      reads only what the transcripts gained since the last one
  skills step <step id> [--for <ref>]   prints how the tool in use does one step a skill names (such as
      tracker.link-child): a host step's text is the running host's; a connector step's is the connector
      whose prefix starts --for's ref (gh:owner/name#12), else each one the team config uses; with none
      serving it, the step's neutral line and the adapters that would serve it
  memory audit [--days <n>] [--json]   the host's memory files for this project that no transcript read in
      n days (default memory.auditDays), repeat a loaded rule or skill line, name one task or are past
      their end date, hold steps read often (a skill would serve them), or no index line links; the
      orphan index lines and the index size against its budget; it only reads; --json prints a prune plan
  start [--session <id|name>] [--all]   the start of a work block in one call: the team's time, how far
      the checkout is behind origin's main as last fetched (only when it is), today's scheduled meetings
      it is in (the lead: all), the replies it owes (only when it owes any), the unread inbox lines
      (marked read), the session's tasks, the other sessions' tasks waiting on it, the check flags it acts on (the lead: all) and the week's use
      (not measured on a host whose transcripts it cannot read); first re-wires a team repository's
      git credential helper still naming an old teamrig; --all: the tasks and flags in full,
      and every task waiting on it
  meeting start | meeting agenda | meeting end [--session <id|name>]   the lead's daily meeting with
      the owner: start holds messages to the lead until its end (one starting CRITICAL goes; the hook
      tells each sender, so no session is told) and prints the agenda: the stats' Health, flow and
      limit lines over the last 7 days, the owner's decisions as card facts, the late tasks, what
      finished since the last meeting, the leaders' calls since then (as overview lists them), the
      branches merged with no approval (under pushToProtected gated), the lead's inbox and the
      week's use and fit; agenda prints it again; end tells each
      session the owner's answers recorded on its tasks (update --decided or --later) by one inbox
      line, and no other session, and carries each card asked with no answer to the next meeting, whose
      agenda asks it first; in a tree of teams each team's lead holds its own, and its stats,
      decisions and end cover every team under it; a card decided there leaves the root's agenda. Start is
      refused while another meeting is on in the tree, as meeting start <id> is (--switch)
  meeting schedule --meets <id|name|team/id> --at <time> --about "<one line>" [--minutes <n>] [--with a,b]
      [--tasks T1,T2] [--brief <path>]   books the owner's meeting with one session at a set time, apart
      from the daily one: it prints its id (M3) and tells the session met and those joining by one inbox
      line; the lead or the session met books, moves, ends and drops one
  meeting list [--all] [--json]   the scheduled and started meetings by time, one line each, a scheduled
      one past its slot shown as missed, a started one by when it was held and its booked slot after;
      --all: those done or dropped in the last week too; --json: as JSON, for the task pane
  meeting move <id> --at <time>|--in <minutes> [--note "<why>"]   a new time for a scheduled meeting, or
      one N minutes from now; those it meets are told
  meeting start <id> [--switch]   the owner starts a scheduled meeting, from any session: the session met
      gets its opening prompt (the topic, tasks, brief and those joining), its running tab brought to the
      front and woken once idle or a closed one opened, and those joining are told by one inbox line;
      started by the session met's own agent in its tab, the prompt prints there instead. Refused
      while another meeting is on in the tree, naming both: remind with meeting move <id> --in
      <minutes>, or --switch ends the team's live booked one first (a daily meeting or another team's
      ends in its own team)
  meeting start --about "<one line>" [--meets <id|name|team/id>] [--minutes <n>] [--with a,b] [--tasks T1,T2]
      [--brief <path>] [--switch]   the owner's meeting on the spot with any session, a worker too: the
      caller's own, else --meets's; booked and started at once (M3), refused while another is on, as above.
      While a meeting is on, its tab is in meeting mode: messages to its session are held but CRITICAL
      ones, the question picker asks in plain text and its status line leads with Meeting: <its title>
  meeting end <id> [--note "<what came of it>"] [--owner-left] | meeting drop <id> --note "<why>"
      the meeting was held, or will not be; those it meets are told what came of it, or why; meeting
      end with no id ends the meeting on in the caller's tab (the lead's daily one first); while the
      owner prompted in the meeting's tab under meeting.ownerLeftMinutes ago, an end from a turn
      teamrig started (a reopen note, a wake) is refused, the daily meeting's too; --owner-left ends
      it anyway
  meeting postpone (--in <n>m|<n>h | --at <time> | --tomorrow) [--owner-left] [--session <id|name>]
      the lead stops the daily meeting before its cards are done: it ends as meeting end does, the open
      cards carried to the next daily meeting; --in or --at also books the rest with the lead (M<n>) on
      the open cards of the lead's own team, none when every card got an answer; while the owner is in
      it, refused as meeting end is, a booked one's postpone too; --owner-left postpones it anyway
  meeting postpone <id> (--in <n>m|<n>h | --at <time>) [--note "<why>"] [--owner-left]   a booked
      meeting later: a scheduled one moves; a started one goes back to scheduled with only its tasks
      that got no Decided or Later since its start, and a note of the part held; those it meets are told
  decisions | decisions asked [--session <id|name>]   the owner's decisions the lead asks in batches:
      decisions prints the waits on the owner not yet asked and the asked ones past due, as card facts,
      and whether a batch is due (a wait due before the next batch, decisions.batchAt not yet asked, or a
      decisions.batchTimesUtc time passed) or when the next is; a wait that frees only Improvements work
      is held, on an IMPROVEMENTS line, until priorities.improvementsDay; decisions asked (the lead's) records
      the batch asked, as a meeting start does; in a tree of teams the root lead's batch holds every
      team's waits under it, and a child team's decisions prints its own and its teams' waits, naming
      that lead
  add --title "<one line>" --description "<what and why>" --priority p<n>|blocker [--ref <where it was asked>]
      [--owner <session>] [--source <session>|<owner source>] [--due <date>] [--goals a,b|none]
      [--week <date>] [--after T5,T6] [--size <pct>] [--type task|bug|design] [--critical]
      [--class <name>] [--level feature] [--dry-run]
      --priority: p0 (urgent, right now), a level of register.priorities, or blocker, above p0: its owner
      drops everything and fixes it now; a blocker says why in its description and follows no task but a blocker
      --description: what the task is and why, in plain words for a person (newlines kept, at most 2,000
      characters), needed unless register.requireDescription is off; show prints it under the title.
      Write it in sections, "What: <one plain sentence> Why: .. Done when: <the proof> Details: ..":
      add and update print a NOTE naming the ones it lacks, and show prints each as its own block
      --after: the tasks to finish before this one starts; its line shows "after T5"
      --size: what the task still costs, in percent of the weekly usage limit (1.5 or 1.5%); plan sums
      the week's sizes against what is left of the limit
      --type: what the item is, a task (the default), a bug (a fix, incident, failure investigation or
      problem design) or a design (a technical design the security reviewer approves); --critical marks
      a bug in a critical area; its line shows "bug", "critical bug" or "design"; a task with no type
      whose title or description matches register.review.hintPattern prints a hint to mark it, here and
      when it starts; one whose title opens with Design or Technical design is asked to be marked a design
      --class: the work class, one of priorities.classes in any case, stored as configured (Roadmap, Maintenance,
      Improvements by default); a task without one counts as priorities.defaultClass
      --level feature: a feature, the whole its parts make: its parts are the tasks it is planned after
      (--after); it is never next work nor STALE for itself, and is ready to close once its parts are done;
      list prints its listed parts under it, show each part's status
      [--issue "<public title>" --issue-body "<public text>" [--issue-repo <owner/repo>] | --local "<why>" | --issue-later "<why>"]
      --issue: opens the task's GitHub issue with this public wording, labelled by --type and --priority, in
      --issue-repo, else github.issueAtAdd, else the one repo of github.repos, and points the task's ref at it
      (no task id, secret, private data, session name, publicText word or undrawn character, and no second
      line in the title; a role phrase such as "the lead" gets a NOTE); the task is written once its issue
      opened, so a failure writes neither
      --local: why the task gets no issue, written as its ref "local: <why>"; a security hole is always added
      with --local, and only the task's owner or a leader lifts that mark
      --issue-later: why its issue opens later, written as its ref "issue later: <why>": the holder of the
      service role giving issue migrate may open it and link it, and check flags NO-ISSUE until then
      while github.issueAtAdd is set, an add gives --issue, --local or --issue-later (or a --ref to an issue),
      else it is refused
      an add prints a NOTE for each active task (up to 3) whose title and description score at or above
      register.similarThreshold against the new one: drop or merge the new task if it is the same work
      --dry-run: prints those NOTE lines (or that none is that close) and writes nothing: no task, no issue,
      no inbox line; not with --team
  add --team <team> [--owner <s>] [--source owner] --title .. --description .. --priority p<n>|blocker [...]   asks a team of your tree for work
      --source owner: the lead of a team above <team> relays the owner's order, sourced owner there
  set <id> --status open|in-progress|verifying|waiting|done|dropped [--note "<what/why>"] [--evidence <proof>]
      [--skill <name>|none] [--followups T<id>,...|none] [--waits decision:<who>,approval:<who>,task:T<id>,time:<date>|none]
      [--question ".." --options "<a> | <b>" --recommend ".." --default ".." --why-ask ".." --gate ".." --affects ".." --commit <sha>]
      [--proof "<what proves it>"] [--watch "<what a sighting shows>"] [--met "<what shows it>"] [--due <date>]
      [--ask <session> --text "<the work>"] [--one-commit] [--run <path>] [--security] [--drop-approval]
      [--cause ".." --how ".." --prevent ".." --harden ".." --missed-test ".." --missed-monitor ".." --missed-log ".."]
      verifying needs --proof: what will prove the shipped change works; --due sets the date to verify by
      --watch (with done only, and evidence given or kept): a change tests or a dry run proved, whose live
      proof is a sighting to come; verify lists it until you set it done again without --watch, or reopen it
      a start that a verifying task it needs holds goes through with --met: what shows that task's proof
      exists; its owner gets an inbox line to set it done or reopen it
      the WIP rule (priorities.startHold) holds a start of work outside the Roadmap and Maintenance classes while its
      owner holds Roadmap work that can move, or once its class has spent its share (priorities.allocation):
      while its owner holds work under its class's share that can move (priorities.allocationPolicy
      work-conserving), or until the week resets (fixed); and any start past priorities.startHold.maxInProgress tasks
      in progress;
      the share holds no task another session waits on, and nothing holds a reopen of a verifying or done
      task; --one-commit starts a one-commit fix all the same, and show keeps the mark on its status line
      verifying and done need --followups: the tasks the work leaves (a finding, a next step), or none
      (register.requireFollowupsOn); show lists them
      waiting needs --waits: the lead's or the owner's decision or approval, a task to finish first
      (only once started) or a time; check flags it READY once its tasks finished and its time passed
      --ask (with waiting only): adds the work as that session's task and waits on it; --due is then the
      asked task's due date
      a task your leader approved keeps the approval only to verifying, done or dropped, or waiting on it
      again, alone or behind a task, a time or another person's step, with a note naming no new head; any
      other set is refused, since a merge on it would be: record progress with update --note, or give the
      approval up for a new ask with --drop-approval
      verifying needs --waits for when its proof runs: a time, or a task in progress or verifying, or an open one of your own (the
      owner's approval may stand beside one); set verifying again without --waits keeps them, --waits none clears them
      a wait on the owner's decision or approval needs a card the owner decides from alone
      (register.requireDecisionCard): --question "<what is decided>" --options "<a, its numbers> | <b>"
      --recommend "<which, and why>" --default "<what happens with no answer>"; each part at least 3 words
      besides task ids; a later set changes one part alone
      a task the owner ordered asks the owner only with --why-ask "<how the order must change, what new it
      needs, or why only the owner can see the result>"; check flags it OWNER-ORDERED without one
      a wait on the owner's decision names what makes it the owner's: --gate "<an owner gate (ownerGates)
      or business>"; any other question is yours or your leader's: decide it, or wait on your leader;
      check flags it UNGATED without one
      a card asking the owner about a test, measure or proof (a back-test, trial, dry run, benchmark) asks
      only with --affects "<the approved number it changes, the money it spends or the data it writes>":
      one of approved work that does none of those goes ahead, and you tell your leader; check flags it
      OWNER-PROOF without one
      --commit <sha> (with a wait on the owner's approval only): the full 40-hex commit the approval covers,
      lower-cased; the card prints it, and drops it once no wait is on the owner's approval
      --run <path> (with a wait on the owner's decision or approval): the hand step file the owner runs,
      refused unless an audit (teamrig audit) pins it at its sha256 now; the card prints its run line
      a card on a gate in securityGates (permissions by default), or marked --security, reaches the owner
      only with the security verdict on it (teamrig audit --verdict): set it on your leader's wait first,
      then move the wait to the owner with the card unchanged; the card prints the verdict; check flags
      SECURITY-UNREVIEWED an owner card naming a guard, permission, secret or the like with no verdict
      a bug gives its review (register.review): --cause "<the root cause, at its source>"
      --how "<the change or assumption that let it in>" --prevent "<what stops it coming back>", and
      --missed-test, --missed-monitor and --missed-log "<a follow-up task that adds it, or why none can catch it>";
      a critical one (--critical, or an owner in criticalOwners) --harden "<past the direct guard>" too;
      each part at least 3 words besides task ids, kept across sets; tasks a missed part names join
      --followups; verifying and done need every part (requireOn; mode refuse, warn or off)
  update <id> [--title ..] [--description ..|none] [--owner ..] [--priority p<n>|blocker] [--ref ..|none]
      [--due <date>|none [--why ..]] [--goals a,b|none] [--week <date>|none] [--after T5,T6|none]
      [--size <pct>|none] [--type task|bug|design] [--class <name>|none] [--critical|--not-critical]
      [--pin|--unpin] [--exempt|--not-exempt] [--prepares <goal>:<slice>|none] [--level feature|none]
      [--design-file <path>|none] [--note ..]
      the lead may change owner, priority, due, week, after, size, type, class, critical, pin, exempt and
      level on any task; --level none makes a feature a plain task again
      --design-file <path>|none: the file a design task's text is in, set by the task's owner alone; none
      goes back to the default, design.md in the task's folder
      --exempt: a held owner still wakes for the task past the daily cap or a plain budget cut, never a stop,
      and it starts past its class's spent share; set only by a leader above the owner (the lead on its own
      tasks too)
      --pin: puts the task above every other task on its owner's list, set by the owner's leaders (the lead
      on its own tasks too); it moves the owner's earlier pin, and handing the task on clears it
      --prepares <goal>:<slice>|none: marks a design, study or prep plan for that slice of a goal, set only by
      a leader above the owner (the lead on its own tasks too); while the slice is the goal's open one or the
      next, the task runs outside the slice cap; none clears it
      a --note from the task's owner also replaces the note show and the waiting text print
      --due on a p1 or higher task is refused more than a day past the latest due of a task it comes after or
      waits on, or with none, more than a day past its old due, unless --why "<what holds it later>" says why;
      the reason joins the note
  update <id> --later <date>|none --note ..   puts a card waiting on the owner off to that time, out of the
      meeting's DECISIONS and the batches until then (its owner or a leader above it); none brings it back
  update <id> --decided --note "<owner> decided: .."   records the owner's answer to a card: drops its wait on
      the owner, so it leaves the agenda, and marks it decided (READY) for its owner to act on and set its next
      status (its owner or a leader above it); refused once an owner key is enrolled: the owner answers with
      owner decide
  update <id> --decided --note "<leader> decided: .." [--answers <leader>|owner]   a leader answers a task's
      wait on its own decision (--waits decision:<leader>, e.g. a go to re-queue): drops that wait alone, marks
      it decided by that leader (READY once nothing else waits) and wakes the task's owner; a leader above the
      owner may answer a lower leader's wait. Never the task's own owner, and never a wait on the security
      reviewer (an approval it answers with approve). --answers names the decision when more than one waits
  update <id> --question .. [--options ..] [--recommend ..] [--default ..] [--why-ask ..] [--gate ..]
      [--affects ..] [--commit <sha>] [--run <path>] [--security] [--note ..]   edits the card of a task
      waiting on the owner, its status and waits unchanged (its owner or a leader above it): the parts given
      replace the card's and are checked as a set's are, so a new question, options or recommendation on a
      security-related card needs a new verdict; the task's owner gets an inbox line naming the editor
  update <team>/<id> --note .. [--later <date>|none|--decided [--answers <leader>|owner]]   the lead at a team
      tree's root, who asks the owner the decisions of the teams under it, notes their tasks, puts a card off or
      records the owner's or its own answer, named as its batch prints them: web/T12
  refs apply <file> [--yes]   points the refs of your team's tasks at notes that moved, from a JSON list of
      {team, id, oldRef, newRef} rows: a dry run names each row's fate, --yes writes each task that still
      reads oldRef as update <id> --ref would; rows of another team, moved, changed since or refused are left
  sweep [--tree] [--session <id>] [--out <file>]   proposes each active task's class, objective and size as
      JSONL rows with confirm empty, writing to no register: rows on stdout and counts on stderr, or with --out
      the rows in that file and the counts on stdout; --session narrows it to that owner's tasks, but with
      --tree, for a team's lead, it names the caller
  sweep apply <file> [--apply]   writes the class, goal and size of each row whose confirm is yes, as its task's
      owner or a leader over it, a size only when it differs from the row's proposedSize: a dry run names each
      row's fate, --apply writes; never deletes, never parks
  approve <id> --note "<what you checked, or why not>" [--decline]   a leader above the task's owner (the
      lead or a sub-lead), or roles.securityReviewer on a task not its own: answers a task waiting on
      its approval (approval:<lead>); its owner gets an inbox line, which wakes its idle tab, to push or
      merge (or to fix the note's point and ask again), and check flags the approved task READY
  approve <team>/<id> --note .. [--decline]   the lead of a team's parent team answers a task of that
      team's lead waiting on its approval (approval:app/lead), named as its inbox line prints it: web/T3
  audit T<n> --file <path> [--note "<what you checked>"] [--team <child>]   the security reviewer
      (roles.securityReviewer; with none set, any session but the task's owner) pins a hand step file
      (.ps1, .sh, .md, .py, or .mjs, .mts, .js, .ts run by Node) for a task still to finish at the
      sha256 of its bytes now (core rule 11), so a card may hand it to the owner; an edit needs a new
      audit; the task's owner gets an inbox line; REFUSED for a file that calls gh, or a git command
      reaching a remote (push, fetch, pull, clone, ls-remote, remote update, submodule update), on the
      human's own login, naming each call (a git call whose own options blank every credential helper
      and ssh, -c credential.helper= -c protocol.ssh.allow=never, logs in only by a token typed at
      git's prompt and passes), for one that installs or upgrades Node in place with no line saying
      every session stops, or in a script no prompt before the install, and for a Node step that
      loads anything but a node: built-in named by a literal, naming each load; each Node call that
      runs other code (child_process, vm,
      eval, createRequire) is printed for the reader to clear;
      --team <child>: the reviewer on a team above audits a task of that team below
  audit T<n> --verdict "<what the review found>" [--note ..] [--team <child>]   the security reviewer
      gives its verdict on the task's card (core rule 9), pinned with the question, options and
      recommendation it read; a card edited after it prints the verdict stale; the owner gets an inbox line
  list [--session <owner>] [--status a,b|all] [--source <s>] [--priority p1,p2] [--due-before <date>]
      [--week <date>|none] [--goal <tag>] [--type task,bug] [--parked|--untriaged] [--tree] [--all]
      short rows within 3,000 characters; --all: every field of every task. A task takes the earlier due
      of a task that needs it ("due 01-12 (from T9)"), and a row names another session's task needing it.
      --parked: only the quiet tasks the park rule leaves out of a list; --untriaged: only the tasks that
      wait for a leader to class them
  show <id> [<id> ...] [--tree] [--history]   every field, the last 3 history events and the inbox lines naming
      it, for each id in order (an unknown one refuses the call); --history: every event; --tree: what it needs
      and what needs it, each with owner, status and due, then the next move (who acts first, on which task)
  check [--week <date>] [--tree] [--all] [--new]   tasks and skills that break a team rule and context
      text over budget, in a short form within 3,000 characters; --all: every flag in full; --new:
      only the flags the session acts on (as start shows them) new since its last start or check --new
  plan [--week <date>] [--tree] [--by-slice]    the week plan (default: the newest week that has
      started); --tree (the lead only): also every team under it, read-only, ids as <team>/T<n>;
      --by-slice: the week's tasks under each slice of the team's goals first, then the rest by band
  trim   the week trim as a dry run, nothing moves: the week's forecast (use so far plus planned
      work), the tasks that would move to next week to bring it under budget.targetPct, lowest
      priority first, and the count a trim never moves (blocker, p0, in progress, waited on, due);
      in a tree of teams on one account, the tree's need split by each team's overrun, the own part moved
  trim apply [--keep <T1,T2> | --keep-all] [--card <T<id>>]   the lead moves the trim's tasks to
      next week, --keep never moving the tasks it names; --card closes the day's trim card it
      answers, --keep-all closing it with nothing moved; the day's record is written first and the
      last line names its undo
  trim day   the day start's run, started hidden by the wake check: settles the open trim cards (an
      earlier day's dropped, one past its deadline lands budget.weekTrimDefault, one the owner
      answered left to the lead), then, once a day
      before the deadline, trims by budget.weekTrim (ask: a card to the owner; auto: moves, cards
      what the owner ordered); in a tree, the root's card asks every team's part, and a sub-team's
      run applies the part the root recorded for it; its lines also go to the runs log
  trim undo [<YYYY-MM-DD>] [--yes]   puts a day's newest trim back (default: the newest day with
      one), a dry run unless --yes (the lead); a task replanned since is skipped, its tag standing
  verify [--session <id|name>]   the session's verifying tasks, oldest first, each with its proof and
      the date to verify by, then its done tasks still watched for a sighting (--watch)
  stats [--range 7d|30d|90d|180d|1y|all] [--session <id|name>] [--tree]   the register's numbers
      over the team's last days (default 7d): the Health tiles with their levels, then flow, new work,
      speed, delays, waits, bugs and people, and last how much of the task work the plan held, by class
      (USE lines); --session: one session's tasks; --tree (the lead only): every team under it
  report done [--day <YYYY-MM-DD>] [--session <id|name>] [--all]   one day of the team's done work
      (default yesterday) in groups: owner asked, each goal, urgent p1, this week's plan, each row shown;
      other work and dropped as one line, or their rows with --all; --session: one owner's tasks
  case confirm <C<n>> --why "<why>"   the owning session confirms a draft case record (one a bug,
      incident, reopened or owner-decided task gets when set done), adding why the case went as it did
  case drop <C<n>> --why "<why not>"   the owning session turns a draft case record down, adding why
      it is no lesson to keep; the file stays, and recall skips it
  recall "<question>" [--json]   up to 5 places the team already wrote about it, best first, from its case
      records, memory notes, skills and task notes: places to look, not answers; it reads the index as built
  recall --rebuild   builds that index anew from its sources, naming each document it left out and why; a
      build that fails leaves an index built before, if any, as it was
  goal add <tag> --title "<title>" --target <YYYY-MM-DD> [--start <YYYY-MM-DD>] [--parent <tag>]
      the lead adds one of the team's goals: a tag (A1, A2.1), a title and its planned window from
      --start (default today) to --target; --parent: the goal it is part of (a key result, refused past
      priorities.maxActiveKeyResults ones with a target of today or later)
  goal set <tag> [--target <YYYY-MM-DD>] [--title "<title>"] [--slice <n>] --note "<why>"   the lead
      moves a goal's target (a slip, kept with its note), renames it or opens its next slice (1 first)
  goal slice <tag> <n> [--title "<title>"] [--owner <session>] [--ship <YYYY-MM-DD>] [--proof "<proof>"]
      [--tasks T1,T2] [--size <pct>] [--proven "<evidence>"] --note "<why>"   the lead adds a shippable
      slice of a goal, naming all but --size and --proven, or changes it (a ship day move is a slip kept
      with its note); the slice's owner records only --proven, once its live proof exists
  goal rank <tag> <n>|none   the lead ranks a goal, 1 first, or takes it off the ranking; goal-first
      ranking gives a task the best rank of its goals and the goals they are part of
  goal list   the team's goals, the ranked ones first, then the rest as a tree, each with its window,
      slips, rank and title
  goal show <tag>   one goal: its window, rank, who added it and when, its parts, each slip with its
      note, and its slices with their ship day moves and proof
  files <id> | files --notes [--session <id|name>]   prints the folder for a task's files (design.md,
      build.md, plan.md, review.md, evidence/, scripts/, out/) in the team that holds it, or for your notes
      that belong to no task; makes it when missing
  result <id> [--session <id|name>]   prints what a teamrig call the sandbox writer ran outside your AI CLI's
      sandbox printed, and ends with its exit code; your own results only, kept 24 hours
  inbox read [--session <area>]     prints the unread lines and marks them read
  inbox status [--session <area>]   unread lines per area
  inbox add --to <id|name|team/id|all|leads|group:<leader>|team:<team>|tree:leads|task:T<n>>[,...] --text "<one line>" [--wake now | --wake-by <time>]
      team/id: any session of another team of your tree; all, leads (the
      lead and the sub-leads) and group:<leader> (it and every session under it) are your own team's;
      team:<team> is every session of a team of your tree and tree:leads every team's lead in it;
      task:T<n> is that task's owner and the owner of each active task of your tree whose ref is T<n>; a
      group leaves you out; a comma-separated list posts the line to each receiver once
      --wake now: also wakes each receiver idle at its prompt within about 3 minutes and says the clock
      time it is due by and what that costs, and to several the host's idle CPU, free memory and waiting
      steps (HOST); a group only from a leader, another team only from a team
      lead: a team below its own, any team's lead, or a session its config names in roles; a receiver
      teamrig closed has its reopen started at once when the host has room (REOPENS), else CLOSED says
      why; a line with neither flag that names an unfinished blocker by id wakes as --wake now, or posts
      with no wake where that gate refuses it, and a NOTE says which; one naming p0 work does not; to
      many receivers it wakes only the blocker's owner and the owners of work it waits on, the rest read
      it at their prompt; a --wake now line that says "No reply needed" and asks nothing else (no Ask:,
      verdict or order to the receiver) posts with no wake and a NOTE, unless it names a blocker
      --wake-by <time>: wakes each receiver at that time instead, only if it has not seen the line by
      then and its tab is idle; the same gate
      --from host:<job>: a line from a host scheduled job, which runs as no session: no --session,
      sessions of the team by id or name only, no wake; ~/.teamrig/bin/inbox-add.mjs runs it
  replies [--all] [--session <id|name>]   the replies you owe on the team's trackers, apart from your task
      list, first due first: each thread's ref, kind, title, author, how long it waited and when its answer
      target falls (LATE once past it); --all every session's, the lead's view; a sync keeps them
  replies assign <ref> --to <id|name>   that session answers the thread's wait in place of its routed owner
      until the wait ends (our answer in words), and gets one unwoken inbox line; --to its routed owner
      gives it back; a leader's call: the lead moves any wait, a sub-lead only among the sessions it
      leads; refuses anyone else and a ref no clock runs on
  overview [--since meeting|24h|7d|<time>] [--json]   the owner's decisions and the leaders' calls on this
      team's register, each with what it changed, why and the task's status now; a leader's call on what
      the owner set first (!), approvals as one count line; --since meeting (the default) from the last
      meeting's end, the last 7 days when none has ended; --json the decisions document's body; a team
      with sub-leads opens with one line per group: each leader and the sessions it leads directly
  exec request --file <request.json>   asks to run a privileged command: the JSON names the command, its
      code binding, variables, dry run or preview, purpose, expected effect and rollback; logged as R<n>
  exec dry-run R<n>    runs the request's read-only dry run, logged for the reviewer
  exec status [R<n>|P<n>] [--team <child>]   each request's and runtime pin's stage; with an id, the whole of
      it as the reviewer reads it
  exec approve R<n> [--note "<why>"] [--team <child>]   the security reviewer (roles.securityReviewer) or the
      owner approves one run; an owner-gated request only the owner. approve|refuse P<n> settles a runtime pin
  exec refuse R<n> --note "<why>" [--team <child>]     refuses the request; the note names the safe alternative
  exec escalate R<n> --note "<why>" [--team <child>]   the security reviewer hands an owner-gated request to the owner
      --team <child>: a request of a team below yours, whose roles.securityReviewer names you as <team>/<id>
  exec run R<n>        runs an approved request once, before its approval expires
  exec node-pin        files the Node.js runtime this client runs under (real path, SHA-256 of its binary,
      version) as P<n>; once approved, dry runs and runs start only under it. Any session or the owner files
      it, again after a Node.js upgrade; the security reviewer or the owner approves it
  who [<id|name|role|team/id>] the name to message a session by (no argument: every session of yours,
      as the lead tree when the team has sub-leads)
  read <document>... --json [--session <id|name>] [--conversation <id>] [--team <id>] [--owner <id|name>]
      [--task T<id>] [--range 7d|30d|90d|180d|1y|all] [--since <hours>]
      [--unless <document>=<revision>[,...]] [--max-bytes <n> [--after T<id>]] [--finished-within <days>]
      [--interface <major.minor>]   the public interface's read side, for a program: each document
      asked is one JSON line on stdout, in the order asked, with its revision and what could not be
      served (problems); a refusal goes to stderr, so stdout holds answers only.
      Documents: tasks (the register's working set; --owner keeps one session's), plan (the team's
      active tasks in plan order, each with the keys of that order, what it needs, who needs it and
      who moves next, as teamrig's own lists place it; --owner keeps one session's; of another team's
      task only the id, team, owner and status), goals (the goals a task of the team may serve, its
      own and those of the teams above it, the ranked ones first: each one's title, rank, open slice,
      window and every move of its target day), history (every event the register holds of the one
      task --task names, the oldest first: its creation, each status set, each change of its fields
      and a move to another team), stats (the register's numbers over --range of the team's days,
      as teamrig stats counts them, with their Health levels, each count's tasks by id; --owner keeps
      one session's; validUntil says when a number counted in days of age next goes stale), steps
      (the steps teamrig needs its person to take, as teamrig steps lists them: each one's title, why,
      what it changes and what the person types), replies (the replies the team owes on its trackers,
      as teamrig replies lists them, first due first: each thread's ref and page, title, author, owner,
      assignee and due time; --owner keeps the ones one session answers), decisions (the owner's
      decisions and the leaders' calls since the last meeting or the last week, the earlier: each
      one's task, who, when, what it changed from and to, why, and the task's status now), usage (where
      the --range's W went, from the daily rollups, cut by session, project folder and task at once, as
      teamrig budget --usage shows each cut, with W per percent of one account's week up to 7d; --owner
      keeps one session's rows), owner-batch (the owner's batch that holds the team's waits on the
      owner, as teamrig decisions reads it: those not yet asked and those asked and past due, in the
      order the lead asks them, then those held for the Improvements day, left to a dedicated
      session's meeting or put off, each with its card, a run file by its name and pinned sha256
      only; --owner keeps one session's; validUntil says when the batch next turns with no file
      moved), budget
      (the team's budget as teamrig budget judges it, as of the last stored measure: the week's use,
      pace and forecast, today against its allowance, each work class's spend and hold, the five-hour
      window and its warn, and every tree team's week and task counts; its parts are null with the
      budget off; a read measures and writes nothing; the pace, the allowance, the forecast and the
      elapsed percents are as of at, and validUntil says when any other number next moves by the
      clock), inbox (--session's own
      lines, marking none read: the unread ones and the read ones of the last --since hours, 24
      unless given), sessions (every
      session of your tree of teams: its place, hire, state and unread count; a hire's and a
      retirement's words only for your own team and the teams above it), meetings (the team's
      scheduled and started meetings by time, as meeting list --json prints them, and with
      --finished-within the ended and dropped ones of those days too), config (the team, its zone,
      its priorities and every key of the team config as config get --json reads it, a key
      naming where a secret is kept without its value; with no team here config alone is answered,
      with the teams of this machine to join).
      --conversation: the host's id of the conversation the program runs in; sessions then names the
      session holding it (self), and inbox serves that session's when no --session is given. --team: a
      team above yours, for tasks, plan, goals, history, stats, meetings and config. --task: the one
      task history is asked of. --range: the days stats counts over, 7d unless given. --unless: the
      revision you hold of a document asked; one still at that revision is answered with unchanged:
      true in place of its body, from its files' stamps alone. --max-bytes: serve tasks a page at a
      time, as many tasks as fit in that many bytes of their JSON and at least one; next names the
      last task served while more remain, null on the last page. --after: the next a page gave, the
      task the next page starts after; every page carries the same revision while nothing changed.
      --finished-within: serve tasks with only the done and dropped tasks of the last that many whole
      days, and meetings with the ended and dropped ones of those days too, counted from the start of
      today's UTC day; finishedSince names that moment.
      --interface: the version you speak, refused when this teamrig does not serve it. It writes nothing
  events --json [--documents <document>[,...]] [--session <id|name>] [--conversation <id>] [--team <id>]
      [--owner <id|name>] [--since <hours>] [--task <id>] [--range <days>] [--finished-within <days>]
      [--publish]   the public interface's
      events side, for a program that starts it and reads its stdout: one JSON line a frame, first
      hello with every followed document's revision, then a changed frame naming the documents whose
      revision moved, at most one a second (with --publish, one for each document as its file is
      written). A frame holds documents and revisions only: read --unless
      serves what changed. --documents: the documents to follow (every one unless given, history
      only with --task); the other flags are read's, and so are its refusals, on stderr before the
      first frame. It ends with exit 0 once the
      program that started it is gone or reads its stdout no more. It writes nothing, but with
      --publish: it then also writes tasks, sessions, config, plan, steps, meetings and replies,
      team-wide, to the team's state/documents folder, the inbox of each session with an open tab to
      inbox/<session>.json there, marking none read, and an index.json of their revisions and every
      session's inbox revision, rewritten at least every 30 s; tasks with the last 8 days' finished ones
      and meetings with those days' ended and dropped ones, unless --finished-within says otherwise.
      It holds state/publisher.lock while it runs: a second one ends with an ENDED line and exit 0.
      --publish refuses --documents, --team, --owner, --conversation, --task and --range
  serve [--port <port>] [--open]   the local service the teamrig app reads: read's and events' answers
      over HTTP on 127.0.0.1 only, for every team under the kit home, built once per revision. One per
      machine: a start that finds a recorded service proving it holds its token prints its address and
      ends. It records itself user-only in serve.json under the kit home, a secret to the guards, and
      prints its address alone, never its token. --port: the port to listen on, any free one when left
      out; a taken one is refused. --open: opens the app in your browser with a one-time code good for
      60 s, never the token. It ends on Ctrl-C, a kill signal, or once a newer teamrig is current
  view <path> [--lines <first>-<last>] [--grep <pattern>] [--session <id|name>]   prints a file, or a
      folder's entry names, in a place teamrig's guards keep a shell line from naming (the install, a
      team's config and exec log, its terminal host copies, the pass records), as numbered lines with
      secrets masked; at most 2000 lines or 256 KB a run, then a line naming the --lines to read on.
      --lines: only those lines, counted from 1. --grep: only the lines matching that pattern, case
      ignored. A path in none of those places is REFUSED (your AI CLI's own file tool reads it), and so
      is a link in one that leads out of it. It writes nothing
  sessions [--pass] [--project <dir>]   each session: running (and the MB its AI CLI's processes
      hold), closed or never recorded; then the host's free memory and commit charge. --pass: what an
      idle pass would close and reopen (one reopen a pass, with room on the host) and why it keeps or
      leaves each other session; it changes nothing
  hold [<leader>] --until <HH:MM|date> --reason "<why>" | hold [<leader>] --end --reason "<why>"
      (the leader or a leader above it) holds the leader's group, the lead's by default (the whole team
      but the lead): the idle pass neither wakes nor reopens its sessions for work until --until, an
      urgent line still reopening one; a newer hold of the same group replaces it; --end ends it now
  close <id|name> [--project <dir>] [--yes]   (the lead) ends an idle session's AI CLI and its tab
      to free the host, logged, so teamrig open resumes it; it refuses the lead, the delivery owner,
      a session with an urgent line waiting to wake it or work it can start (until a wake by the
      idle pass went unanswered) or a time wait ending within 30 min, quiet under
      open.headroom.closeIdleMinutes (the line, the work and the quiet minutes skipped once its
      refresh is ready: its reopen starts fresh on its handover and takes them), in a turn, at a tool call or waiting on a decision it put to the
      person, running background work or shells, or too big or old to resume with no refresh ready;
      without --yes it shows the close and ends nothing
  cleanup [--yes] [--pid <n>]  lists each teamrig process on this host: each launch (a tab's root, which
      runs its AI CLI; stale once its terminal ended) and each queue dispatcher (stale once no team's
      detached folder names it), whose it is and which are yours to stop: a lead's whole team and the
      teams below, a sub-lead's group, else your own; without --yes it ends nothing, --yes ends each
      stale one of yours, --pid ends that one of yours even when live; a dispatcher holding a step
      and its own tab are never ended
  cleanup runaway [--yes]      lists the processes on this host past register.check.runawayCpuMinutes of CPU
      time that run under an AI CLI, a shell whose starter is gone or no starter, no queued step
      among them, and which are yours to end: the scope cleanup has, by the session whose launch
      runs the AI CLI, and an orphaned shell is the root lead's; without --yes it ends nothing,
      with --yes it ends each one of yours and what it started; one under an AI CLI no launch runs
      or with no starter, and the line it runs on itself, are never ended
  rename <id|name> <new-name>  records a session's new name; its old names keep finding it
      (the session itself or the lead); then prints the follow-up steps under the new name
  hire <id> --scope "<its job>" --reason "<why>" [--name <name>] [--model <model>] [--effort <level>]
      [--review <YYYY-MM-DD>] [--approved-by "<who>"] [--burst] [--yes]
  hire <id> --role security|delivery [--scope "<its job>"] [--reason "<why>"] [...the flags above]
      (a lead: the lead, or a sub-lead into its own group) adds a worker the leader is sure the team needs,
      or hires a retired one back, within hiring.policy, on the team's default model and effort
      (open.model, open.effort), else the lead's, unless given;
      without --yes it shows the hire and writes nothing; under hiring.policy owner once an owner key is
      enrolled, --yes runs only in the owner's own terminal, the owner's key signing the hire;
      --role: a hire for the team's unheld security reviewer or delivery owner, written as its holder
      (roles.securityReviewer, roles.deliveryOwner), its job and reason from the role's brief unless given;
      with no room on the host for one more session it is hired home, left closed until there is room;
      --burst: a hire for the burst in force, within its hires, never a cheaper model or lower effort, due to
      retire when the burst is over (under hiring.policy owner the burst's approver approves it, or once an
      owner key is enrolled the owner's key);
      on a hired session already on the team, --review <YYYY-MM-DD> --reason "<why>" keeps it to that new
      review day instead (a lead over it), which clears its REVIEW-DUE
  retire <id|name> [--to <heir>] [--no-handover "<why>"] [--reason "<why>"] [--yes]
      (a lead over it: the lead, or its sub-lead; never the session itself) takes a session the team no longer
      needs off the team; its open tasks go to --to, and it needs its handover unless --no-handover; its
      tasks and inbox stay readable; without --yes it shows the retire and writes nothing
  promote <id|name> --members <a,b> [--yes]
      (the lead or a sub-lead) makes one of the sessions it leads directly the sub-lead of others it leads
      directly: their decision and approval waits may go to it, and it approves them; without --yes it shows
      the change and writes nothing
  demote <id|name> [--yes]     (its own leader) takes a sub-lead's members back; without --yes it shows it
  roles grant <role> --holder <id|name|team> [--commands <a,b>] [--yes]
      (the owner) lets the holder run a service role's teamrig commands past every permission check, from its
      own tab only: names from teamrig's table (issue close, issue migrate, queue ship, queue merge); team for
      every session only where each command checks its caller; teamrig's guard asks before a session's call;
      once an owner key is enrolled, --yes runs only in your own run, after that key signs it (as revoke);
      without --yes it writes nothing
  roles revoke <role> [--holder <id|name>] [--yes]   (the owner) takes the role off one holder, or off the
      team when no --holder; the next call reads it; it rewrites the team's auto mode lines where they are
      installed in your own settings, else names the install to run; without --yes it shows both, writing nothing
  roles list                   each service role, who holds it and what it runs
  stack-check                  the team's recurring stack check: who runs it (its security reviewer, else the
      lead), the last recorded run and the day the next is due (every stackCheck.everyDays; 0 is off)
  stack-check --done --findings <T<id>,...|none> [--note "<what>"]   (its holder or the lead) records a run
      with the tasks its findings became, which clears STACK-CHECK-DUE in check until the next is due
  refresh <id|name>            the lead asks a session to write its handover when it next sets a task done
  refresh --ready              the handover the turn end asked to fix is complete as it is (the turn end takes one with both sections itself)
  doctor                       names, rename log, inboxes, rules.md, context size and the tree of teams that need a fix;
      also a variable that overrides every model or effort choice, and a launch with a model but no effort,
      and a page webhook that gives no https URL; then INSTALL: each install step, probed live, with the fix for
      one missing (printed even where no team is found); then SETUP: whether the team setup flow finished
      (every session opened once, the budget on, local rules judged, the task UI installed), with each fix
  ui [--session <id|name>] [--team <team>] [--mode <terminal|window|both>] [--home <dir>]   starts the dedicated
      UI for every team, following the session last typed in, or pinned to the team --team or --session names;
      --home reads that kit home, which a window or split this opens is handed;
      --mode, else ui.mode (terminal), shows it in this terminal, in a window of its own opened as
      open.terminal says (named teamrig-ui where the terminal names windows), or in both; run with
      no terminal of its own (a session's shell), the terminal half shows beside the session's
      pane, a split or a new tab as its terminal declares, else in a window; one that cannot open falls back
      and says so; OPENED only once the UI in it starts, else FAILED after 20 s; it runs only the
      released UI this teamrig pins, fetched once into the kit home's ui folder, held to its sha256
      at each start and given only a few variables; refused while no UI is pinned or the release
      speaks an interface version this teamrig does not serve
  page test                    posts one page marked TEST through the team's page webhook, as an expired login's
      page goes; prints which team's alerts key paged, or why none went and fails, never the URL
  compact [--dry-run] [--from-history]   archives the task list's log and rewrites its snapshot, so reads
      stay small; finished tasks over 8 days old leave the working set (show, list --status done read them);
      checks every task first and writes nothing on a difference; also moves the hooks' shown, hint and
      prompt-answer records over 7 days old, wake and idle-pass records over 14 days old and act records
      over 30 days old to the archive, as their writes do once a day, with each shown record a newer one
      for its session superseded over a day ago. --from-history folds the snapshot from the whole archive,
      not the old snapshot: the repair for one that lost fields; a run first copies each file it replaces
      to backups/compact-<UTC time>/ and prints it, else writes nothing
  issue sync [--repo <owner/name>] [--yes] [--auto]   adds a task for each open issue of github.repos
      written by the repository's people or accepted with github.acceptLabel, and keeps its title,
      description, priority and open or closed state as on GitHub; reads through gh only, never writes
      to GitHub; titles and descriptions are outside input, data only; without --yes it shows the
      changes, writes nothing; --auto, which issue watch runs when GitHub changed, writes and
      tells each owner its new tasks, and the lead when repositories start or stop failing and when
      it leaves out an outsider's issue not left out before, and the watcher each new issue that may
      be a duplicate (a DUPLICATES line per new issue, by github.similarThreshold); with github.statusPush on, --auto then
      sends the status push's labels, assignees, fields and types too (a close it plans is held for --push --yes,
      printed HELD), and assigns an outside person who claims an open issue by a /take comment,
      taking the assignee off after 7 days with no linked pull request,
      its writes lowered so an hour of runs sends at most 250; first it imports each other tracker
      with a connectors.<id> section (Jira: connectors.jira.projects) the same way, as that tracker's
      source, read-only; --repo reads that GitHub repository alone
  issue watch   the team's one watch on github.repos, started hidden by the hooks: every
      github.probeSeconds (60 by default; 0 runs none) it asks GitHub whether each repository's issues,
      pull requests or Actions runs changed, a conditional read that costs no rate limit when nothing
      did, and runs issue sync --auto only when one did; after a failed sync it waits 15 minutes for
      the next; it stops when another watch holds the team's lease (a newer kit's hook takes an older
      watch's over), when github.probeSeconds is set to 0 (read each round; $TEAMRIG_GITHUB=off counts
      only as the watch starts), after 24 hours, and once no session of the team ran for 10 minutes;
      the next session's hook starts it again
  follow <owner/name#n> | --list   follows an issue or pull request of github.repos: with github.activity
      on, the automatic sync tells you its new comments, reviews, CI results, labels, closes and merges
      as it tells a task's owner those of the item its task holds; what asks you to act (changes
      requested, a failed check, a question, a mention) wakes you, the rest are quiet inbox lines; at
      most github.followMax items (20 by default; 0 turns following off); --list prints what you follow
  unfollow <owner/name#n>   stops following an issue or pull request
  issue sync --push [--repo <owner/name>] [--yes | --fields]   plans the other way: for each issue a task holds (ref
      gh:), the writes that make it show the task's status: active tasks one label (open status:open,
      status:claimed once it has a due date or an assignee, in-progress status:in progress, waiting
      status:waiting, verifying status:in review, as is an open or in-progress one whose issue an open
      pull request closes; a feature (--level feature), and a design issue, labelled design,
      none), any
      other status: label taken off; done closes it as completed, dropped as not planned; never
      reopens an issue a person closed, and names it; an open issue of a scheduled task (started or
      with a due date), not a design issue, no one is assigned to is assigned to the login
      github.owners maps to its task's session, else the login the sync runs as, never the repository's owner,
      and an open design issue no one is assigned to every login of github.designAssignees; a login the
      repository may not assign takes no write; at most 40 writes a run; without --yes it writes nothing;
      --yes sends them, a repository stopping at its first failed write; a status label the repository
      lacks is made first (MADE); after the labels, each held open issue's github.fields (priority,
      start and target day, score) and type are set where they differ, on a repository that has them;
      --fields previews that field push even with github.fields.push off, every write listed past the
      run's share, none sent, to read before turning it on
  issue migrate <file> [--out <preview.md>] [--yes]   moves the team's tasks to issues of github.repos
      from a JSON-lines file: per task {id, decision "issue", repo, type bug|task|design, priority p1-p3,
      title, body} with its public wording, or {id, decision "local", reason}; without --yes writes
      nothing but the --out preview of every issue in full; --yes opens each issue through gh and
      sets the task's ref to it, so issue sync adds no second task, and assigns a design issue to
      github.designAssignees; a text no issue may hold refuses the whole file; stops at the first
      failure, and a rerun skips each task already holding its issue
  issue reply <owner/name#n> --body-file <path> [--status <status>] [--pr <n>] [--followup <title>
      [--followup-body-file <path>]] [--assign <login,...>]   a maintainer's reply that takes the
      thread's state with its words, on an issue or pull request of the team's repositories
      (github.repos; GitHub is the only host so far), with the token saved for the owner, never the gh
      login: reads first and writes nothing on a refusal, then --status sets the task holding the issue
      (teamrig set, with --note, --evidence, --skill, --followups, --waits, --proof; status words as the
      label shows them, such as 'in review', also go), and it sends the issue's status label and
      assignee from the register, --assign, the --pr link (a closing line in its body, the issue's
      labels on it), the --followup issue (named in the comment), then the comment last; the first
      failure stops it, saying what was done, the comment not posted; a pull request needs labels and
      takes no --status or --pr; refuses an empty text, a secret shape, private data (a home folder
      path, an e-mail address), a task id, a session or role of the team ("the lead"), a publicText
      word, or a character that is not drawn, as a reply speaks as the maintainers; no saved token, or
      one that cannot be read, stops it
  issue read <owner/name#n>   reads one issue or pull request of the team's repositories whole and
      marks it read for your session: prints its state, title, labels, assignees, comment count, a pull
      request's head, base, commits and reviews, what changed since your last read, and the gh line
      that shows its words; issue reply, edit, close, label and assign on it are refused, writing
      nothing, until your session has read it, and again once anyone else changes it (a comment, a
      push, a review, an edit, a label), naming each change; your own writes keep the mark
  issue edit <owner/name#n> --body-file <path> [--comment <id|link> [--yes]]   replaces the body (the
      description) of one issue or pull request of the team's repositories with the file's text, with
      the same access and checks as issue reply (a role phrase in a body gets a NOTE, no refusal); the
      title, state, labels and assignees stay; the host keeps the old body in its edit history; with
      --comment, the file's text replaces that posted comment instead, only one the team's access
      wrote, a dry run without --yes
  issue close <owner/name#n> [--comment <text>] [--reason completed|not-planned|duplicate]
      [--duplicate-of <owner/name#n>]   closes one issue or pull request of the team's repositories,
      first posting --comment when given, with the same checks; a failed comment closes nothing;
      --reason is the one the host shows; --duplicate-of closes it as a duplicate of that issue of the
      same repository, which the host links, and is refused when the host has no such issue
  issue reopen <owner/name#n> [--comment <text>]   reopens one closed issue or pull request of the
      team's repositories, first posting --comment when given, with the same checks; a failed comment
      reopens nothing; refused on a tracker that cannot reopen
  issue transfer <owner/name#n> --to <owner/name> [--yes]   moves one issue to another of the team's
      repositories, with the same checks; without --yes it only says the move; each task holding the
      old ref then holds the new one; refused on a pull request or a tracker that cannot move one
  issue label <owner/name#n> [--add <label,...>] [--remove <label,...>]   adds labels to and takes
      labels off one issue or pull request of the team's repositories, with the same access; each
      label to add must already be one of the repository's, but design (talk only, not work to take
      until agreed), a label the repository's .github/labels.json defines and one the team's
      github.areaOwners names, which it makes first (MADE); the first failure stops it; taking design
      off is refused while the body lacks its Tests and proof or Interfaces section
  issue similar <owner/name#n>   the issues the task list mirrors that may be duplicates of this one,
      best first: at most 3 at or above github.similarThreshold by TF-IDF over their titles and bodies,
      with no model and no GitHub call; reads the task list only, so issue sync must have added the issue
  issue search <words...> --repo <owner/name> [--state open|closed|all] [--kind issue|pull|all]
      the issues of one of the team's repositories whose text holds the words, best match first, at
      most 30 of each kind, through its tracker's own search: open issues unless --state, --kind say
      otherwise; fails when the tracker has no search
  issue show <owner/name#n> [--comments]   one issue or pull request of the team's repositories as
      its tracker holds it now: state, kind, title, labels, assignees, author and body, and a flag
      for each thing an outsider's text hides, offers or presses for; --comments adds its comments,
      oldest first, each read the same way
  issue open --repo <owner/name> --title <text> --body-file <path> [--label <label,...>]
      opens one issue on one of the team's repositories, adding no task: each label must already be
      the repository's, and the title and body pass the checks of every issue teamrig opens; one
      labelled design is assigned to the design assignees
  issue assign <owner/name#n> [--add <login,...>] [--remove <login,...>]   gives one issue or pull
      request of the team's repositories to its takers, with the same access: each login to add is
      read as one the host may assign to that item (access to the repository, or a part in the item,
      such as a comment asking to take it), at most 3 logins in all; refused on a design issue but
      for the logins in github.designAssignees
  issue intake <owner/name#n> --priority <p> [--due <when>] [--goals <tags>]   takes in an outside
      pull request of the team's repositories: reads its changed paths once (one page of 100), asks the
      session owning each area it changes (github.areaPaths, owned through github.areaOwners) a
      best-fix and overlap review task, the security reviewer one too when it changes a guarded path,
      then adds the caller's task to answer its author, planned after every review; writes nothing to
      GitHub; refuses a pull request taken in already while its reply task is not dropped
  pr conflicts <owner/name#n> [--base <branch>]   in a clone of that repository, fetches the pull
      request's head and prints the files it conflicts on against origin's newest base (its default
      branch unless --base) and the rebase it needs; changes no local branch or file of the clone and
      writes nothing to GitHub; refuses a folder whose origin is another repository
  pr approve <owner/name#n> --head <sha> [--check]   approves one pull request of the team's repositories
      at its head, with the token saved for the owner; refused, writing nothing, unless one task holds it
      (its ref), the caller owns that task, the caller's leader approved it with a note naming the full
      40-hex head (a root team's lead needs no one), and the pull request is open, no draft, on its default
      branch and at the full head --head names, or at that head's same commits rebased onto a newer base,
      patch for patch (a CARRIED line says so); with the owner proof on, a task that waited on the
      owner's approval also needs the owner's signed approve of that head or one it carries to;
      --check prints what it would do and writes nothing
  pr merge <owner/name#n> --head <sha> [--check]   lands that pull request with the same gates, also
      refused while it conflicts, is queued already or its head's own checks have not all passed: into its
      merge queue where the repository has one, else merged by rebase, both pinned to the head read
  ci rerun <owner/name> --run <id>   starts the failed jobs of one CI run of one of the team's
      repositories again, with the token saved for its owner (which needs Actions Read and write), for a
      run a glitch on the host's side failed; refused unless the run ended failed, cancelled or timed
      out, was started by a push, pull_request, merge_group or schedule, and ran fewer than 3 times;
      the id is the number after /runs/ in the run's address; changes no code, setting or secret, so
      it needs no task or approval
  issue links [--repo <owner/name>] [--task <id>] [--yes]   puts the task tree on the issues of github.repos: each
      task planned after or waiting on another, both mirrored in one repository, is marked blocked by
      it on GitHub, and a part of one feature (--level feature) becomes its sub-issue; a sub-issue
      under a task that is not a feature and only planned after it comes off; without --yes it reads
      the links GitHub has and shows what it would change, writing nothing; never removes or moves a
      link a person set; --task limits it to the links of that task and the parts under it (a feature's
      parts, and theirs); skips and names a link GitHub refuses as a loop of links and adds the rest;
      any other failure stops a repository, and a rerun adds only what is still missing
  ${ADVISORY_COLLABORATORS_COMMAND} --add <login> | --remove <login> [--advisory <id>] [--repo <owner/name>]
      [--task <id>] [--yes]   gives a person a seat on the private security advisories of
      github.repos still open (in triage or a draft), or takes it away, keeping every other user and team;
      without --yes it reads them and shows what it would change, writing nothing; --advisory limits it
      to one; --add --yes needs --task, a task of yours your leader approved with a note naming the login;
      the token needs Repository security advisories (read to preview, write to change)
  ${ADVISORY_ACCEPT_COMMAND} --advisory <id> [--repo <owner/name>] [--task <id>] [--yes]
      accepts a private vulnerability report still in triage on a listed repository as a draft,
      its text, severity and credits kept; without --yes it finds it and shows what it would do,
      writing nothing; a draft is left as it is; --yes needs --task, a task of yours your leader
      approved with a note naming the advisory id; the token needs Repository security advisories
  ${DISCUSSION_CREATE_COMMAND} <owner/name> --category <name> --title <text> --body-file <path>
      opens one discussion on one of the team's repositories, adding no task: the category is one the
      repository has, by its name in any case, and the title and body pass the checks of a reply;
      the token needs Discussions (read and write)
  budget [<id|name>] [--loops|--burn|--misses] [--day <YYYY-MM-DD>] [--all]
      each session's use today, measured from the Claude Code transcripts, against the week's pace,
      the team's spend by class against priorities.allocation, and the use outside the team by folder;
      <id|name>: that session by day; --loops: the loop patterns by day; --burn: what started the
      turns, cold calls and compactions by day, and the outside use on the day by folder; --misses:
      rule misses out of their chances, per session, or by day for one; --day: a past day recounted
  budget --task <T<n>>
      each session's W on that task by UTC day; a turn's W splits equally over the task ids its calls
      name: T<n> in a command, t<n>- in a branch or path, not one a teamrig text, note, proof or
      follow-up only mentions
  budget [<id|name>] --usage --by session|project|task [--range 7d|30d|90d|180d|1y|all] [--tree] [--json]
      where the range's W went (default 7d, through yesterday), from the daily rollups, against as many
      days before (USAGE lines): per session (W, time, turns, W a turn, coordination and no-task shares, trend,
      top tasks), per project folder (its sessions' sum and top sessions) or per task (its W, trend and the
      sessions that spent it); up to 7d each row in % of one account's week, longer its share of the
      range; <id|name>: that session's rows; --tree (the lead only): every team under it; --json: as one
      JSON object
  budget lift <id|name|team/id> [--group] --part <pct> --stop-pct <pct> --reason "<why>"
      [--until <HH:MM|date>] [--reserve]
      (its leaders; a sub-lead its own too) that session's part of its parent's daily budget (the team's, or its
      sub-lead's group's), in % of that budget, not of the week (the LIFTED line gives the week share it comes to
      now), today, until --until, the day's end or the week reaching --stop-pct; --group: the sub-lead's whole
      group's part; --reserve: above budget.lift.maxStopPct, in the last hour before the reset; team/id: (the lead)
      a session of a team under its own, topped up by a part of its own team's daily budget
  budget cut <id|name> [--until <HH:MM|date>] [--stop] --reason "<why>"
      (its leaders; a sub-lead its own too) holds that session to its own daily budget today, until --until or
      the day's end: past it, it is held whatever room the team has; --stop: held whatever its use, so woken
      and reopened for p0 work only, until --until or the week's reset; under budget.overAction warn either
      only warns; a new lift of it ends the cut
  budget extra [--add <usd>] [--spent <usd>]
      the extra-usage pool past 100% of the week: what is left, in dollars and W; (the lead only) --add: dollars
      put in it, --spent: the dollars claude.ai shows spent from it so far, which teach its W per dollar
  budget setup [--over <action>] [--escalate <mode>] [--quiet <HH:MM-HH:MM>|off]
      [--quiet-action <action>] [--off] [--yes]
      (the lead only) writes the team's budget policy into its config and turns the budget on (--off:
      off); without --yes it shows the change and writes nothing; flags left out keep their values; once the
      owner enrolled a key (owner.proof), --yes runs only in the owner's own run, after that key signs it
  budget rollup [--from <day>] [--to <day>] [--apply] [--rewrite]
      the team's closed UTC days (from the day after the newest on disk, through yesterday) as a file a day of use
      by class and task; without --apply it only counts them; --rewrite also replaces a day that reads differently
  schedule [--day <YYYY-MM-DD>]
      the tree's day schedule for a UTC day (default today): each team's or session's day start, a day not
      written repeating the last one before it; a team with no entry keeps its wake.dayStartUtc
  schedule set --start <team[/session]=HH:MM|none,...> [--day <YYYY-MM-DD>]
      (the root team's lead only) writes a day's starts (UTC; none: no start that day); each start wakes the
      idle sessions it names once; refuses a past day, a name outside the tree and a start in quiet hours
  burst                     the burst policy, the week's use, its projected surplus at the pace end,
      the burst in force and its hires; it only reads
  burst start surplus|deadline|rush --reason "<why>" [--sessions <ids>] [--helpers <n>] [--hires <n>]
      [--stop-pct <pct>] [--by <HH:MM|date>] [--task <ids>] [--goal <tag>] [--approved-by "<who>"] [--yes]
      (the lead only; under burst.policy owner with the owner's approval, or once an owner key is enrolled
      the owner's own --yes, their key signing it) a time-boxed scale-out: each
      session in it gets at least its share of what is left to --stop-pct (at most budget.targetPct) a day
      and runs up to --helpers at once; surplus: the whole team, from burst.surplusHours before the reset
      until the pace end, once the team's part of the week projected unused is burst.minSparePct or more;
      deadline: --task by --by, the tasks' owners unless --sessions, needs --stop-pct; rush: the whole
      team works --goal's tasks first until --by, needs --stop-pct, and the budget's holds only report
      while it runs; without --yes it shows the burst and writes nothing
  burst end --reason "<why>"   (the lead only) ends the burst in force early; its hires are due to retire
  statusline [--pass]          Claude Code's status line (status JSON on stdin): saves the week's use
      for budget and prints the model and its effort, folder, branch, and week's use beside its
      pace line (config statusLine turns parts off); --pass: prints the status JSON again
      instead, for the status line after it in a pipe
  statusline install [--yes]   makes teamrig statusline Claude Code's status line, in front of the one
      already there; without --yes it shows the change and writes nothing
  statusline uninstall [--yes] takes it back out: the status line before it returns
  channel                      the release channel this machine's teamrig install follows: stable or preview
  channel stable [--yes]       moves the install to the stable releases, its marketplace's default branch
  channel preview [--yes]      moves it to every release as it is cut, its marketplace's preview branch; both
      change the marketplace's entry in your user settings and reinstall teamrig through the host's own
      plugin commands; without --yes they show the change and write nothing
  automode install [--yes]     writes the team's lines (protected branches, the register commands, queue and
      test, who removes a worktree, rebasing one's own branch, editing a clean tracked file in one's own
      worktree, delivering one's own work through teamrig's merge, pull request, issue and CI commands on
      the config's repositories, the code host role's replies, closes, labels and status push by
      the serviceRoles holders) into Claude Code's autoMode.environment, the facts auto mode trusts, and
      adds teamrig's own allow rules for the commands that touch only the team's files, taking out only
      rules it wrote that are no longer synced (on a host with no auto mode setting, only the allow
      rules); run it again after a config change or an upgrade (check flags AUTOMODE-STALE until
      then; check, doctor and the session start flag AUTOMODE-MISSING before it ever ran here,
      AUTOMODE-WIPED once the settings file lost them, AUTOMODE-BLOCKED for a rule that stops
      teamrig's commands, named with the settings or rules file holding it); without --yes it
      shows the change and writes nothing
  automode uninstall [--yes]   takes the team's lines back out, leaving every other line and teamrig's
      allow rules
  permissions trim [--all] [--yes]   removes the local allow rules off the config's permissions.keepAllow
      that approve a whole tool or program or hold a credential (--all: every rule) from the team's
      Claude Code settings, its worktrees' too; it counts them by class, never printing a rule; without
      --yes it writes nothing
  setup backup [--project <dir>]   copies your Claude Code setup byte for byte (CLAUDE.md files, settings,
      rules, skills, agents, commands, output styles, the project's memory, the team's own skills folder)
      with a manifest of each file's sha256 into a new folder under your state folder; it counts files,
      never printing one
  setup restore [<stamp>] [--yes] [--remove-new]   lists the backups, or previews putting one back:
      changed and deleted files and files made since; --yes backs the setup up first, then writes and
      prints the restore that undoes it; --remove-new also removes the files made since
  setup hooks --host <name> [--yes]   puts teamrig's hooks into your own hooks file of a host that loads
      no plugin's hooks (an unknown name lists those that do), beside your own handlers, which stay; teamrig's
      earlier ones are replaced, so run it again after every teamrig update (lines that run the kit launcher,
      as Codex's do, last across updates; their --yes is refused until the kit home holds teamrig, which a
      session start or kit install puts there, and while the team's hosts lacks the host they name);
      without --yes it counts what
      it would insert, keep, change and remove and writes nothing; --yes keeps the old file first; a setting
      the hooks need in the host's config file (such as interactive shells off) is set the same way; it never
      trusts the hooks for you: trust them in the host's own hooks review after each write
  setup skills --host <name> [--yes]   copies teamrig's skills into your own skills folder of a host that
      loads no plugin's skills (an unknown name lists those that do), a folder teamrig alone writes, so run
      it again after every teamrig update; without --yes it counts the files it would insert, keep, change
      and remove and writes nothing; --yes moves the old folder into the backups folder first
  install [--tag <tag> --commit <sha>] [--host <id>] [--yes|--ask]   sets teamrig up on this machine in one run:
      checks the prerequisites (Node.js, git, each AI CLI's version), installs the kit as kit install does
      (the running release when it is current, else the release --tag and --commit name), then sets up every
      AI CLI as setup hosts does, or only the one --host names, then gives those AI CLIs the task UI: docked
      where one installs plugins (the old teamrig-pane name uninstalled), else the pinned standalone UI
      fetched into the kit home; then makes teamrig the status line and syncs its allow rules in each AI CLI
      that draws or keeps them, as statusline install and automode install do, adds the secret deny lines
      each one that keeps permission rules lacks to your own file (named in the kit home's install record,
      so kit uninstall takes out only those), adds the secret scan and stamp lines to the hook scripts of
      each repository the team merges into as a marked block (recorded too; a core.hooksPath folder or a
      script that is not sh is left to you, named), turns off the tab title of its own where one writes it, and on Windows sets up the logon check and shortcut as restore install
      does; last it asks what a person chooses or holds: kit auto-update, a key per owner of the team's
      repositories and the owner key, each saved by the system's own prompt, one chosen before left
      as it is; then each AI CLI that can is set to update teamrig's marketplace by itself, as setup hosts
      sets it; without --yes it shows each step and writes nothing, then in your own terminal asks one yes
      and goes on; with --yes it asks nothing, leaves kit auto-update on stable by default and names the rest as PENDING; a
      failed step is named, a writing run stops there and names each later step SKIPPED, the run exits 1 and its last line is its PASS or FAILED verdict; only the
      person writes it, never an agent's tool call; --ask shows and asks the same yes but writes nothing
      and exits 10 on a typed yes (npx teamrig install runs it)
  setup hosts [--yes]   sets teamrig up in every AI CLI it ships an adapter for and finds on PATH: one that
      installs plugins gets teamrig's plugin through its own program (one older than the kit is updated, one
      as new is left as it is) and, where it can, is set to update teamrig's marketplace by itself, unless you chose
      otherwise there, turned kit auto-update off or pinned a version with kit use, or that marketplace is not
      from teamrig's own repository; one that loads none gets setup hooks and setup skills;
      a CLI not on PATH is skipped; without --yes it shows what it would run and write; a CLI whose setup fails is named and the run exits 1
  setup scan [--project <dir>] [--days <n>] [--max-mb <n>]   what the Claude Code setup costs every turn
      in the project (default: the team's, else the working folder) and what to slim: each file and the
      skill and agent type listings a session loads, with chars and tokens; files over 6,000 chars, skill
      descriptions over 250, repeated lines, rule lines that may override a core rule, wide allow rules,
      no deny rule, bypassed prompts, hooks writing into the context, skills and agent types unused in
      --days (default 30) days of this machine's transcripts, read newest first up to --max-mb (default
      1024) MB (one changed within them is not judged), and by Claude Code's /skill-doctor, which also
      counts plugins' skills, and the user's ones used only in other projects; it names the newest setup
      backup, or NO BACKUP; works before a team exists; it only reads
  config get [<key>] [--json] [--team <id>]   every key of the team config, or those at and under <key>: its value
      against its default, and read-only with why (the roster, an owner gate, a folder, a map, a key off
      the lead's list); <key> may name a key under a map entry the file holds
      (delivery.repos.<name>.shipTool), read-only; --json for a screen; --team for another team of your tree,
      or for any team of the kit home where no team is found
  config set <key> <value> | config set <key> --unset [--yes] [--session <id|name>]   the lead only:
      changes one key config get marks editable, the value read by the key's type (a list as JSON or
      a,b); --unset removes it to read its default; without --yes it shows the change; the whole new
      config is checked before it is written, the old one kept as a backup; REFUSED for a read-only key;
      an owner-gated key of one value, once the owner enrolled a key, the owner sets in their own
      terminal, --yes asking that key's proof (REFUSED where an agent runs it)
  config validate [--team <id>] | config migrate [--yes]   validate takes --team as config get does;
      migrate shows an older config rewritten in this format and the first teamrig that reads it, as a
      tab on an older one refuses every write after; --yes writes it
  steps | steps run <id> [--yes]   the one-time steps teamrig needs you to take, such as updating the
      team settings' layout: what each changes and what to type; run without --yes shows the change and
      where its backup goes, --yes takes it after the backup, removing the step's earlier backups; --yes
      is for the person alone, REFUSED where an agent runs it
  commits check --base <ref> [--tip <ref>]   commits in base..tip (default HEAD) over the size rule
      with no reason line; any is REFUSED, for a merge script or CI
  policy   each session's model and effort band from the config's policy rules and your own
      <kit home>/policy.json, naming the rule each end comes from; a band the rules leave empty is
      REFUSED on its line; nothing enforces the band yet
  policy set --user|--project|--area <session> [--kind <kind>] [--model <low>..<high>] [--model-usual <family>]
      [--pin <model>] [--effort <low>..<high>] [--effort-usual <level>] [--clear] --reason "<why>" [--yes]
      changes one range rule, in your own file (--user) or the team config, keeping the ends not given;
      --clear removes the rule; without --yes it shows the change; --yes is for the person alone, REFUSED
      where an agent runs it, and takes the owner's key once one is enrolled; each change is logged
  policy log   every range change policy set wrote on this machine, oldest first: your own and each team's,
      with the rule before and after, whether the owner's key signed it and the reason; a line of the
      log it cannot read prints as WARN
  changes --since <version|date> [--until <version|date>] [--file <path>] [--area <area>]   what changed
      in the team's project, newest release first: its change notes, its tasks and its commits
      (changes.sources); a version it never released is REFUSED with the ones it did
  secrets staged | secrets message <file> | secrets pushed <remote>   for git's pre-commit, commit-msg and
      pre-push hooks: a secret the staged change, the message or the pushed commits and tags add is REFUSED,
      named by place and shape, never by value; default shapes and paths outside a team, plus the team's own
      inside one
  secrets file <file>   a whole file no git hook scans (a fixture, an eval scenario), by the shapes the
      read-time redactor uses, a secret variable's value included; a secret is REFUSED, exit 2, named by line
      and shape, never by value
  public-text check [<file>]   the private text a file, or stdin, holds before it goes to a public place:
      the owner's publicText words, the team's session names, task ids and private shapes (a home path, an
      email, an IP), each named by kind and line:column, never by text; exit 1 on a hit
  stamp commit <file>   for git's commit-msg hook: adds Made-with: teamrig <version> and, in a session,
      Made-by naming its program, model and effort to the commit message; commits.stamp false leaves it as written
  worktree add <branch> | --task <T id> [--type <branch type>] [--repo <name>]   makes a session's new worktree the same way every time: fetches
      the default branch origin/HEAD names, adds the worktree on the new branch from it, in a folder
      named after the branch (each / as -) in delivery.repos.<name>.worktreeFolder (default
      .claude/worktrees in the main checkout), then runs its worktreeSetup there, without a shell and
      with the main checkout's folder in TEAMRIG_MAIN_CHECKOUT; the repository is --repo's, else the
      one it runs in. --task: names the branch from the task by delivery.branches (default
      {type}/{id}-{slug}, such as feat/t12-parse-input: a task's feat, a bug's fix); --type: its
      branch type instead, such as docs or chore. REFUSED before any change for a branch name that
      matches none of the team's patterns (delivery.branches.enforce, default on), a branch or folder
      already there, a task the register lacks, or a pattern word the task has none of; FAILED when
      its setup fails, the worktree kept. Then makes teamrig git-credential git's credential helper
      in the repository's config, for every worktree of it, when origin is an https URL a connector
      serves and the host says the key saved for it can push there (the host's helper list reset
      first, teamrig run by absolute path through the kit launcher, refused from inside a
      worktree); otherwise a NOTE, git left as it was. Undo: git config --local --remove-section credential.https://<host>
  worktree remove <path> [--delete-branch [--base <ref>]] [--dry-run] [--session <id|name>]   removes a linked git worktree:
      unlinks each link in it (such as a node_modules junction) and sees it gone, so git cannot follow
      one and empty its target, then runs git worktree remove; a folder git no longer lists, directly in
      a worktree folder and holding only folders and links (a removal git stopped partway), any session
      clears the same way, its folders removed once empty; REFUSED before any change for the main
      checkout, a dirty tree, a real node_modules folder or another program running inside it (read on
      Linux and macOS; on Windows a rename aside and back fails), and in a team for another session's
      worktree: a session removes its own (its t<id>- branch names a task it owns) and those of the
      sessions it leads, the lead any, and any session one on a detached HEAD whose every commit is on
      the branch origin/HEAD names, as teamrig merge leaves it. --delete-branch: deletes its branch too,
      once every commit of it is on --base (default the branch origin/HEAD names), even when git stops
      partway, as a rerun no longer knows the branch; in a team, one on --base by subject alone (a
      rebase merge changed a patch) is saved as a git bundle in the state archive first; --dry-run:
      prints the steps
  branch prune [--repo <name>] [--base <ref>] [--yes]   deletes the branches whose work is on --base
      (default the branch origin/HEAD names), local and on origin, in the repository --repo names, else
      the one it runs in: a branch with no commit off the base as it is; one whose every commit the base
      gained after the branch parted from it under the same subject and patch (a rebase merge) saved as
      a git bundle in the state archive first, kept outside a team. Always kept: the base, a branch
      checked out in any worktree, one with a commit whose subject the base lacks, one on the base by
      subject but not by patch, one sharing no history with it. On origin, fetched first, the same rule,
      plus a branch whose pull request merged or closed goes, saved first; kept there too: a protected
      branch [pushGuard.protectedBranches], one heading an open pull request, and every branch while the
      code host cannot read its pull requests; each delete is pushed with git's credentials, leased to
      the tip it was judged at. A dry run by default: lists each delete and the counts; --yes deletes
      them. REFUSED when git cannot list the local branches and history; FAILED when a delete failed,
      the rest carried out
  queue --what <label> [--session <id|name>] [--max-minutes <n>] [--kind <kind>] [--task <T id>] [--memory-mb <MB>] [--after T5,T6|none] [--small] [--exclusive] [--light] [--pre-push] [--detach] [--quiet] [--after-run <id>] [--local-why "<reason>: <text>"] -- <command ...> | queue --json   runs one queued step
      (a build, a test run, a database script) in its turn under the host lock, so the host runs only what its memory allows, and at
      below-normal CPU priority (nice 10 on POSIX; a blocker's step at normal), which every process it starts inherits, so your
      terminal and apps win the CPU: waits in line for the lock, kills the step and every process it started after
      delivery.queue.maxRunMinutes (--max-minutes; the time its share is set aside by teamrig step-away does
      not count) and records its start and end in the delivery
      ledger, with its --kind (build, test, lint, push, merge, deploy, other or ship; default read from the
      command; a ship, merge or deploy holds its repository's ship slot: a second one there waits as shipSlot while other steps
      pass it) and --task (default the first task id in --what, else for a ship tool's step the task its worktree's branch
      names); once the shell that started it ends, it kills a running step (exit 129); a
      waiting one goes on as a detached run that keeps its place in line while the tab's AI CLI runs (not a git hook's
      step), its session told, else stops; REFUSED from delivery.schedule.queueCutoffUtc to midnight UTC (a step already in
      line then is held in its place until midnight) and once its line has not moved for delivery.queue.waitMinutes with no step running;
      exit 0 when the command passed, 1 when it failed or was killed. The
      command after -- is read as test reads it: one quoted word runs as a shell line, several as one command
      with each word passed as is. Its processes get $TEAMRIG_HOST_LOCK: a queued step started under a live lock (a git hook's checks
      under queue, merge or deploy) runs at once under it. No --session: $TEAMRIG_SESSION, the
      parent step's session, else the session this AI CLI tab is bound to. Every step, merge and
      deploy waits in its turn for host memory: the least of 3 free-memory reads 1 s apart over
      delivery.queue.memoryFloorMb (an eighth of a smaller host's RAM) plus the MB held for it, for the small steps running and for the tabs
      still loading (at most half the host's RAM), and the commit charge under open.headroom.commitMaxPct
      with its MB and those tabs' counted. A step
      holds the need its latest 20 runs under its session and --what (commit ids, re-run aside) show
      (their most held, one outlier aside, and a quarter, or their median host drop, whichever is
      more; with no such run, its session's runs of the same --kind and size, never other), or
      its --memory-mb when more; at least
      delivery.queue.heavyReserveMb without --small, else with neither delivery.queue.smallReserveMb (a seventh of a smaller host's RAM).
      The wait line says where a learned or declared need came from. --after: the tasks the step
      follows; before it joins the line it waits, holding no place, memory or ship slot, until each has
      landed (verifying, done, or merged since its status last changed), and tells the lead once after
      delivery.queue.afterAlertMinutes; a merge or ship step follows its --task's own after-tasks unless
      delivery.queue.waitOnAfter is false, and --after none follows none. --small (a spec run, a lint):
      shares the host with other small steps, waiting in a line of its own, never behind a heavy step,
      under pipeline at most delivery.queue.maxSmallParallel at once, and is killed after
      delivery.queue.smallMaxRunMinutes (--max-minutes up to it). A step without --small shares the host as a heavy step under
      delivery.queue.admission pipeline (the default), at most delivery.queue.maxHeavyParallel at once,
      joining another only while delivery.queue.heavyIdleCpuPct of the host's CPU is idle, and one of delivery.queue.allCoreKinds never another such step; no step starts while more than
      host.cpuMaxPct of the host's CPU is used, whatever uses it, a --light one neither; a step let in while less than heavyIdleCpuPct is idle gets $TEAMRIG_CPU_WORKERS (how many processes to run at once) and up to 3 times its time limit; a heavy step on an idler host gets it too, at most host.cpuMaxPct of the cores, with its usual time limit; under serial, with --exclusive (a step that must run alone; never with --small), or as a --kind merge, ship or deploy step (never with --small) or a push one (its pre-push gate; not with --small), it takes the whole host and waits for every
      step sharing it to end, and a step waiting behind it is told which. --light (a merge that mostly waits on remote
      checks): starts holding nothing, as if stepped away, once the host's CPU has room; its command runs teamrig step-back before local work,
      which takes the whole host in its turn, and step-away after (never with --small, --exclusive or --pre-push). --pre-push (a git pre-push hook's checks): on a clean tree
      it reuses their pass of the last 24 hours (DONE at once, even from the cutoff on) and records one
      when they pass; when they waited over a minute for the lock it declines the push (REFUSED), whose
      connection may have closed meanwhile: push again, it reuses the pass. --detach (a step longer than a
      Bash tool's wait): prints QUEUED <id> at once and parks the step for the team's one hidden dispatcher
      (queue --dispatch; one of an older release hands it over to a newer parker's), which runs it as queue --detached-run <id> in its own process, so a waiting step
      holds a file, not a node process (set only by --detach and that hand-over, which adds --arrived-at <ms>; the dispatcher adds --claimed, and --arrived-at to a step it adopts from an older one), which outlives its shell, so no shell watch stops it, its output and lines in
      <delivery dir>/detached/<id>.log; its session's inbox gets a line when it starts and a waking one
      when it ends or is refused, or, from the next start or idle pass, when it died with no end of its
      own (queue <id> died ...). Refused with --pre-push and under a live host lock. --after-run <id> (with --detach):
      parks the step until that detached run of its session ends, and runs it only when that run passed, else ends it
      NOT RUN with a line that wakes no one; the run before it ends with a line that wakes no one and names it next,
      so a chain of steps wakes its session only at its last step or its first failure (that run's waking end line
      says the step after it will not run), and also at the pass of a run whose next step is --quiet, as that step
      wakes no one; refused for a run id no run of the session holds. --quiet (with --detach): prints no QUEUED line
      and posts nothing when the step starts or passes; one that fails, is killed, refused, not run or found dead
      leaves one inbox line that wakes no one (a loud step not run after it wakes its session itself). --local-why:
      why a check the repository's CI runs again (delivery.repos.<name>.ciRepeats) must run here, the reason one of
      ci-failure, live-proof, old-code or lead, the text one line of up to 200 characters, kept in the ledger; such a
      step without it is REFUSED before it joins the line (never a push's or merge's own checks, a git hook's or the ship tool's). --json (no
      --what, step flags or command): prints the host queue as one JSON object and runs nothing: the running steps
      with their run limit, an estimate and a merge's read of its checks, the line with what each waits on, the last
      20 ended (docs/queue-json.md)
  withdraw (--what <text> | --all) [--session <id|name>]   takes this session's steps waiting for the
      host lock (queue, merge, deploy) out of its line, and those still waiting on the tasks they
      follow (queue --after) out of that wait, so a re-ordered or abandoned step leaves it:
      --what picks those whose purpose holds the text, or the one step in the detached run of that id.
      Each stops at its next look and runs nothing;
      RUNNING when it took its turn first, LEFT when it left the line first, KEPT when an older
      teamrig queued it (its step runs anyway). With neither flag: lists them, REFUSED. No --session:
      $TEAMRIG_SESSION, else the session this AI CLI tab is bound to; REFUSED for another
      session's steps from a bound tab. A shell outside any tab wakes the session with what it
      withdrew; a session's own withdrawal wakes no one. Exit 0 each withdrawn or none waits, 1 any RUNNING, LEFT, KEPT
  step-away                    run inside a queued step while it only waits on a remote service (a
      merge waiting on its pull request's checks): sets its host share aside, so the ship slot, its
      heavy place and its MB go to the next step in line. AWAY exit 0; KEPT exit 1 for a step holding
      the whole host (the lock file), which it keeps; NONE exit 1 when it holds nothing; refused
      outside a queued step ($TEAMRIG_HOST_LOCK)
  step-back                    takes back in its turn the host share its queued step set aside, at
      the place of its first taking, waiting as queue does. BACK exit 0, or NONE when none is set
      aside; GAVE UP or WITHDRAWN exit 1; refused outside a queued step
  pipeline                    the host's queued steps now, taking nothing: HOST (free memory, RAM,
      the floor, the CPU idle share over 2 s, the commit charge, the MB held for the steps sharing
      the host and for the tabs still loading, what the running steps' process trees use (MB, and
      cores kept busy over the same 2 s), the top memory holders), FROZEN (the pipeline
      freezes not yet ended, each marked when it holds now), RUNNING (the lock's holder and each step
      sharing the host, a heavy one named so: run time, MB held, tree use), WAITING (the line in the
      order steps are let in: how long each waited and what its ticket says it waits on, with that
      wait's numbers), REFUSED (queued steps of the last 24h that waited and did not run)
  pipeline freeze --to <time> --reason "<why>" [--from <time>] [--kinds <a,b>] [--session <id|name>]
      [--while -- <command ...>]
      a pipeline freeze, say for a PC downtime: from --from (default now) to --to, no new step of
      --kinds (build,test,lint,push,merge,deploy,other; default every kind) starts on this host: queue,
      merge and deploy are REFUSED naming its end and id; running steps finish. At most 7 days; the
      lead or the delivery owner only; REFUSED for a start in the past or a secret in the reason.
      --while: from now while <command> runs here (not through the queue, so its own queued steps
      are held too), held by this process: it ends as the command exits or this process dies, and at
      --to at the latest (default 7 days; no --from), where the command is killed; exit 0 when the
      command passed, 1 otherwise
  pipeline unfreeze <id> [--session <id|name>]   ends pipeline freeze <id> (F3) now, or drops one
      still to come; the lead or the delivery owner only
  pipeline front <task>|--off [--session <id|name>]   puts one of the team's active tasks at the
      front of the host line, say a blocker's fix: its queued steps go first, ahead of the steps
      queued before them; a new front replaces the last, --off takes it off. Each team's lead fronts
      only its own team's tasks, two teams' fronts in the order they were put; serial admission
      ignores fronts. The lead only; REFUSED for a task the register lacks or not active
  merge [--session <id|name>] [--keep-remote] [--no-delete-local] [--detach]   merges the branch checked out
      here into origin's default branch: REFUSED for a detached HEAD, the default branch, uncommitted
      changes, nothing new, a dependency change delivery.repos.<name>.dependencyGate holds and
      no dependencyCheck may clear or, where decisionRecordGate is on, a branch whose t<n> task has a
      design note and that adds no decision record to docsFolder/decisions/, from
      delivery.schedule.queueCutoffUtc to midnight UTC and in the
      resetBlackoutHours before the weekly token reset; waits up to delivery.wait.maxMinutes for
      deploy freezes on its deploysOnPush targets and for the host lock (longer while its line moves), rebases, REFUSES
      a package-lock.json that brings in a license the team's licenses do not allow, runs the
      dependencyCheck on a dependency change (REFUSED unless it exits 0), while the owner proof is
      not off REFUSES a branch whose t<n> task waited on approval:<owner> unless the owner's signed
      approve still verifies and its commit's work is what lands, where reviewGate holds a
      change of a review path until its reviewer approves the branch's t<n> task (REFUSED with the
      set command that asks; reviewCheck clears a check path), under pushGuard.pushToProtected gated
      checks the self-merge gates (a live task of its own, a pass record of the rebased tree, commit
      sizes, a test changed with source, reviewGate on: REFUSED on a miss, held for the session's leader
      with the set command that asks, except a task miss; each merge is a line in merges.jsonl)
      and pushes (each a queued step
      in the ledger; again when origin moved meanwhile), or, where delivery.repos.<name>.merge is
      set, runs its command in place of the push (0 merged, once origin holds it; 75 WAITING, say on a
      pull request's checks: run merge again once it merged), records the merge as a deploy of deploysOnPush, deletes the branch on origin
      and here (--keep-remote, --no-delete-local keep them) and, where updateMainCheckout, fast-forwards
      the main checkout; once the shell that started it ends, it stops waiting, or kills the push
      and frees the lock (exit 129). --detach parks the merge for the queue's dispatcher and returns
      QUEUED <id> at once, as queue --detach does: it runs as merge --detached-run <id>, set only by
      --detach (the dispatcher adds --claimed, and --arrived-at <ms> to a merge it adopts), with no shell to watch, its lines in a log and its start and end in the session's
      inbox; exit 0 merged (or parked), 1 failed or stopped, 2 refused, 75 the merge waits
  deploy [--repo <name>] [--session <id|name>]   brings what was pushed to a repository's default
      branch to the running system: pulls its main checkout fast-forward to origin, runs its
      delivery.repos.<name>.deploy dependencyInstall for a dependency change (after its
      dependencyCheck), its afterPull hooks and command (one queued step in the ledger) and records
      the deploy; --repo defaults to the repository of this folder, else the only one with a deploy
      block. REFUSED for a main checkout off its default branch, dirty or ahead of origin, a
      dependency change dependencyGate holds or a check that refuses, while the owner proof is not
      off for a range with a commit of a t<n> task that waited on approval:<owner> unless the
      owner's signed approve still verifies and the commit is that approve's own work, from
      delivery.schedule.queueCutoffUtc to midnight UTC and in the resetBlackoutHours before the
      weekly token reset; waits up to delivery.wait.maxMinutes for deploy freezes on its targets,
      its checks and the host lock (longer while its line moves); nothing pending is DONE with nothing run. A failed dependency
      check or install moves the main checkout back; a failed afterPull hook or deploy command leaves
      nothing pending, so its deploy command is then run by hand; once the shell that started it ends,
      it stops waiting, or kills its hook and frees the lock (exit 129); exit 0 deployed, 1 failed or stopped
  deploy --targets <a,b> --what "<why>" [--repo <name>] [--session <id|name>] -- <command ...>   a
      deploy that pulls nothing, such as a restart onto a rotated secret: runs the command in this folder
      (one queued step in the ledger) and records a deploy of those targets only. REFUSED for a target not
      in the repository's deploy.targets, when a check refuses, from delivery.schedule.queueCutoffUtc
      to midnight UTC and in the resetBlackoutHours before the weekly token reset; waits as a deploy
      does, for deploy freezes on those targets only; its checks and command see TEAMRIG_VERB=redeploy and
      TEAMRIG_DEPLOY_TARGETS; exit 0 deployed, 1 failed or stopped
  freeze --targets <a,b> --metric <m> --why "<why>" --for <span> [--session <id|name>]   a deploy
      freeze: merge and deploy wait while it holds a target they deploy, from now for the span (45m,
      1h30m; at most delivery.freezes.maxMinutes); one per session; REFUSED for a target no
      repository deploys or a secret in the metric or reason
  unfreeze [--session <id|name>]   ends this session's deploy freeze before its time
  stable-periods --targets <a,b> --since <time> [--until <time>] [--settle <span>] [--min <span>]   the
      stable periods of each target from --since to --until (default now): the stretches no deploy of it
      touched (one of its repository, or a deploy --targets naming it; from its start until
      delivery.stablePeriods settle minutes after it deployed; --settle for every target) and no queued
      step, each at least --min (default delivery.stablePeriods.minMinutes) long, each with the declared
      jobs it overlaps. A time is HH:MM (today), YYYY-MM-DD HH:MM or YYYY-MM-DD on the team's clock unless
      marked UTC, or an ISO time with its zone
  job --what "<what>" [--targets <a,b>|host] [--at <time>] [--session <id|name>]   declares a
      background job (a long data script, a backfill) on its targets (default the whole host) in the
      ledger from --at (default now), so stable-periods names it; REFUSED for a start in the future, a
      target no repository deploys or a secret in what it is
  job end --id <id> [--at <time>] [--session <id|name>]   ends this session's job at --at (default
      now); REFUSED for no such open job, another session's, or an end in the future or before its start
  deploy-status                the deploy state now: the host lock's holder, the queue cutoff and the
      reset blackout, the deploy freezes and jobs still open, and what each repository with a deploy block
      has pushed but not deployed (it fetches each main checkout)
  test [--session <id|name>] [--local-why "<reason>: <text>"] -- <command ...>   runs a test command in the shell, writes all it printed
      to a log as it arrives (each session keeps its newest 20) and prints one PASS or FAIL line, then each
      failing test within tests.maxFailureChars; a process the command left holding its output is let go
      2 s after the command ends, and the log says so; in a team through teamrig queue --kind test, one
      node spec file as --small, anything more as a heavy step; a run silent for tests.idleStopSeconds is
      stopped with every process it started and fails; exit 0 when the command passed, 1 otherwise. --local-why: why
      a run the repository's CI repeats must run here, as queue takes it; without it such a run is REFUSED. One
      quoted word runs as a shell line ("npm run build && npm test"); several run as one command, each
      word passed as is, so a word that is only &&, || or ; is REFUSED before anything runs
  redact-exec [--session <id|name>] [--shell <cmd|sh|bash|powershell>] (--encoded-command <text> | -- <command ...>)
      runs a shell command after loading secretGuard config, redacts secret shapes and secret variables from
      merged stdout/stderr before printing, files rotation tasks on a leak, and returns the command's exit code
  run [--session <id|name>] -- <program> [args ...]   runs an AI CLI (any program found on PATH) in this
      terminal with the session's task view one key away (open.overlayKey, Ctrl+] by default, opens and closes it);
      where the view cannot run (its packages are not installed, or this is no terminal a person types
      in) the program runs as usual after a one-line note; exit code is the program's own, 128 + n on
      signal n, 1 when the program is not found on PATH
  overlay install [--yes]      installs the task view's packages (node-pty, @xterm/headless and node-addon-api,
      the exact versions and hashes this teamrig pins) under the kit home's overlay folder, where teamrig
      run loads them; by default only says what it would fetch, its unpacked size, the folder and the npm
      command; --yes runs npm ci (no install scripts; on Linux then npm rebuild node-pty) with the npm
      beside the running Node.js in a staging folder, checks both packages load, then moves it into
      place; exit 0 when installed, 1 when a step failed (its last lines shown), 2 when no npm is found
  gh -- <gh args ...>          runs one gh call with the key saved for the owner of the repository it
      reaches (-R, a gh api repos/, orgs/ or users/ path, a gh repo command's repository, else GH_REPO,
      else the folder's git remotes), never the machine's gh login; REFUSED when it reaches more than
      one owner or none teamrig can tell, for gh auth, config, alias, extension and any alias or
      extension, for a host other than github.com, and for a write on one of the team's github.repos,
      which names the teamrig command to run instead; gh runs up to 60 s and 32 MB of output; exit 0
      when gh did, 1 otherwise, adding a line naming the key when gh says it lacks a right
  conformance terminal --program <absolute path> --sha256 <hex> [--args <a,b>]   runs the terminal
      contract's cases on an outside terminal program over the terminal protocol, a staged copy of the
      file whose bytes hash to --sha256, each case on a new fake terminal of the program's own (kit
      mode), then checks it serves no kit request outside kit mode; prints PASS or FAIL per case, SKIP
      for a case this operating system lacks, LEAK per kit request served; exit 0 when all passed
  conformance client --script <file.json> --home <absolute path> [--steps <n>]   builds a scripted
      team for a UI client's tests: writes the script's team config into a private kit home at --home
      and runs its steps there (add, set, update and inbox add only, on the script's fixed clock, one
      minute apart, with no network, chat, program, shell or wake), so the client runs the real read
      --json and events --json with $TEAMRIG_HOME set to it; --steps stops after step n, and a later run
      with a larger n applies the rest; prints one JSON line (home, team, applied), each step's lines
      on stderr; REFUSED for a folder the kit did not make, another script's home, a smaller --steps,
      or a step running any other command or a flag that reaches past the home (--issue, --team,
      --wake); exit 1 when a step fails
  git-credential get | store | erase
      (run by git as its credential helper for https to github.com: get
      answers with the key saved for the owner in git's repository path, else quit=1 with the reason on
      stderr, so no later helper, prompt or machine login answers; store and erase keep nothing)
  key list                     lists each key the team's github.repos may use, its owner's and each
      repository's own, by credential name, and whether the store holds it; never a key
  key add <owner|owner/name>   (from a person's own terminal only, else REFUSED) saves the key for an
      owner or one repository: the store's own save command asks for it with nothing shown, so the key
      never passes teamrig; says when it replaces a saved one, then reads it back and checks it as key check does
  key check [<owner|owner/name>]   asks GitHub, at its API host over https only, whose each saved key is,
      its kind, rights and expiry, never printing the key; warns on a classic or never-expiring key and
      one expiring within 7 days; fails on a key GitHub refuses
  key remove <owner|owner/name>   (from a person's own terminal only) removes the saved key; revoke it
      at GitHub too, as it says
  hook guards <guard> ... | hook after <hook> ... | hook push-guard | hook package-guard | hook secret-guard | hook db-write-guard | hook exec-guard | hook pass-record-guard | hook install-guard | hook service-role-guard | hook cold-send | hook failed-send | hook missing-cli | hook route-reminder | hook loop-nudge | hook secret-redact | hook helper-gate | hook inbox-reminder | hook session-start | hook stop | hook subagent-start | hook subagent-stop | hook refresh-wake | hook restore-track | hook effort-writeback | hook tab-status | hook pre-compact | hook tool-end | hook readonly-allow | hook picker-guard | hook prompt-refuse | hook route-allow
      (run by the host with --host <id>, hook JSON on stdin; a host whose JSON does not name its event passes
      --host-event <Event>, such as Antigravity's hooks file)
  hook clear-dir | hook clear-claim [--hold [--why <reason>] [--helpers-since <ms>]] [--end]
      (run by the plugin's mod: the automatic restart's /clear in the tab)
  hook wake-check | hook wake-dropped | hook wake-lines
      (run by the plugin's mod: wakes an idle tab when unblocked urgent work is handed to its session, and hands
      a busy tab's asked lines to its next tool call)
  hook hand-trace
      (run by the plugin's mod: logs a hand whose tick threw or stayed unsettled, in state/hand-trace.jsonl)
  hook meeting-due
      (run by the plugin's mod: a scheduled meeting's notices, before, at and past its time)
  hook needs-you | hook needs-you-focus
      (run by the plugin's mod: the band naming another tab that asks the user something, and its Focus)
  hook meeting-panel
      (run by the plugin's mod: the agenda panel beside the chat of the lead's daily meeting or a started M<n>)
  hook update-check | hook update-dismiss | hook update-apply
      (run by the plugin's mod: the band telling of a newer teamrig or teamrig-pane, its Update and Dismiss)
  hook refresh-mid | hook compact-check
      (run by the plugin's mod: asks for the handover within a long turn, and holds a compaction while it is due)
  hook slash-command
      (run by the plugin's mod: /teamrig <command> typed in a Claude Code tab; /teamrig alone tells what it runs)
  launch <id> --team <team> --project <dir> [--home <dir>] [--encoded-prompt <text> | --no-prompt] [--resume <session>] [--effort <level>] [--step [--ended <how> --started-at <ms>]]
      (run by the tab that open starts: sets the session and starts its AI CLI; --step hands one start to the session launcher)
  restore resume <claude-session> --project <dir> [--home <dir>] [--effort <level>] [--encoded-prompt <text>] [--step [--ended <how> --started-at <ms>]]
      (run by the tab restore run starts for a session outside any team: resumes it in its AI CLI)
  restart <id> --team <team> --at <time> --project <dir>
      (run hidden by the Stop hook: starts the session fresh once its handover is written and it is idle)
  idle-close <id> --team <team> --project <dir>
      (run hidden by the idle pass: closes a session it found idle, once weighed again)
  idle-open <id> --team <team> --project <dir>
      (run hidden by the idle pass: reopens a session it closed that work would wake, once judged again)
Team: $${ENV.team}, else the nearest ${TEAM_POINTER} ({"team": "<id>"}) above the current folder,
else above $CLAUDE_PROJECT_DIR.
Sessions: give an id, a current name or a former one; a session never named is <team>-<id>.
Times: YYYY-MM-DD (a day), "YYYY-MM-DD HH:MM" or HH:MM (today), on the team's clock (timeZone, else the
machine's) unless marked UTC; printed zone-marked (01-08 14:00 IST). Kit home: $${ENV.home}, else ~/.${KIT_NAME}.
Exit: 0 done, 1 failed, 2 refused by a team rule, 3 open printed the command to run itself,
4 /teamrig printed a line to agree to before it runs, 64 a command line it cannot read.
One command's help: ${KIT_NAME} <command> --help.`;

/** Each command's own lines of USAGE, for `<command> --help` and a usage error. */
export const COMMAND_HELP = new CommandHelp(USAGE, Object.keys(COMMANDS));

/**
 * Refuses a settings writer's write unless the person runs it (src/core/settings-writers.ts): an agent's run by its
 * host's mark, and any run on a host that tells none from the person's. Its preview runs. A person writer (`key add`),
 * which has no preview, is refused the same way on every run (T5234).
 */
function refuseSettingsWrite(command: string, switches: ReadonlySet<string>, runtime: CliRuntime): void {
  if (switches.has(WRITE_SWITCH) && isSettingsWriter(command)) {
    refuseUnlessPerson(runtime, `\`${KIT_NAME} ${command} --${WRITE_SWITCH}\``, (mark) => settingsWriteRefusal(command, mark));
  }
  if (isPersonWriter(command)) {
    refuseUnlessPerson(runtime, `\`${KIT_NAME} ${command}\``, (mark) => personWriteRefusal(command, mark));
  }
}

export async function runCli(given: readonly string[], runtime: CliRuntime): Promise<ProcessExit> {
  const argv = shimArgs(given, runtime.cmdShimLine);
  if (argv === undefined) {
    runtime.out.stderr(cutLineMessage(runtime.self.script));
    return EXIT.usage;
  }
  const [first] = argv;
  if (first === undefined || HELP.has(first)) {
    runtime.out.stdout(USAGE);
    return first === undefined ? EXIT.usage : EXIT.ok;
  }
  if (VERSION.has(first)) {
    runtime.out.stdout(`${KIT_NAME} ${KIT_VERSION}`);
    return EXIT.ok;
  }

  let named: string | undefined;
  let hostEvent: string | undefined;
  let session: string | undefined;
  // The run in the host it chose, for a failure's line to name that host.
  let ran: CliRuntime = runtime;
  try {
    const args = parseArgs(argv, COMMAND_FLAGS, COMMAND_SWITCHES, RENAMED, COMMAND_REST);
    named = args.command;
    hostEvent = args.hostEvent;
    session = args.flags.get('session') ?? args.common.get('session');
    if (args.help) {
      runtime.out.stdout(COMMAND_HELP.forCommand(args.command));
      return EXIT.ok;
    }
    const spec = COMMANDS[args.command];
    if (spec === undefined) {
      throw new UsageError(`unknown command "${args.command}"`);
    }
    const effect = effectOfLine(spec.effect, spec.writeSwitches ?? [], args.switches);
    const teamFlag = args.flags.get('team') ?? args.common.get('team');
    // Loaded only when the choice needs the team's list (host-choice.ts): a hook loads none of the config code for it.
    const teamHosts = async (): Promise<readonly string[] | undefined> => (await import('./team-hosts.ts')).teamHostsOf(runtime, teamFlag);
    const host = await chooseHost(args.command, args.host, runtime, teamHosts);
    // Every check and the command itself work in the host the run names, never the process's default one.
    const chosen: CliRuntime = host === runtime.host ? runtime : { ...runtime, host };
    const hosted: CliRuntime = args.host === undefined ? chosen : { ...chosen, hostId: args.host };
    ran = hosted;
    const execute = async (run: CliRuntime): Promise<ProcessExit> => {
      refuseSettingsWrite(args.command, args.switches, run);
      if (args.common.size > 0) {
        // Loaded only then, as it reads the team's config: a hook passes neither flag and loads only its own code.
        const common = await import('./common-flags.ts');
        await common.checkCommonFlags(args, run);
      }
      if (effect === 'write' && spec.bindsTab !== true) {
        // A write runs only as the tab's own session, whatever --session says (T3082); a tab's binding has its own rule.
        await (await tabSessionCommands()).refuseAnotherTabSession(args, run);
      }
      const loaded = await spec.load();
      const lockDeadline = hookLockDeadline(args.command, run.clock.now());
      const hookRuntime = lockDeadline === undefined ? run : { ...run, lockDeadline };
      const hostEvent = args.hostEvent;
      const gatedRun: Command = async (given, gateRun) => {
        if (hostEvent === undefined) {
          return await loaded(given, gateRun);
        }
        const gated = await guardInputGate(given.command, { ...gateRun, hostEvent });
        return gated === undefined ? EXIT.ok : await loaded(given, gated);
      };
      // A hook's refusal, the input gate's included, also goes to the security reviewer while asks are refused
      // (hook-run.ts), its report reading the input as the hook did, for the event --host-event names; every other
      // command runs as it is.
      const command: Command = isHookCommand(args.command)
        ? (given, hookRun) => runHook(gatedRun, given, hostEvent === undefined ? hookRun : { ...hookRun, hostEvent })
        : gatedRun;
      return await command(args, hookRuntime);
    };
    // A dry run is no act: it promises to write nothing, the act log included; so is a settings writer's preview, its
    // run without --yes (a team export's line naming its --out folder would stop the next export as a loose path),
    // unless it may ask its person's yes and go on to write; a run that only asks (--ask) never writes.
    const asks = spec.terminalYes === true && mayAskYes(hosted) && !args.switches.has(ASK_SWITCH);
    const preview = isSettingsWriter(args.command) && !args.switches.has(WRITE_SWITCH) && !asks;
    if (effect !== 'write' || args.switches.has('dry-run') || preview) {
      if (spec.startsSession === true) {
        // A session a frozen team's launch would start works that team here, beside its moved copy (T6844).
        await (await import('./moved-guard.ts')).refuseMovedTeam(args, hosted);
      }
      return await execute(hosted);
    }
    // Every write is an act the team's log keeps, its refusals too (T4813); loaded only for a write, so a hook or a
    // read loads none of the log's code. A team moved to another machine takes no write here (T6037), logged as refused.
    const guarded = async (run: CliRuntime): Promise<ProcessExit> => {
      await (await import('./moved-guard.ts')).refuseMovedTeam(args, run);
      return await execute(run);
    };
    return await (await import('./act-record.ts')).recordedRun(argv, args, hosted, guarded);
  } catch (error) {
    if (error instanceof UsageError) {
      runtime.out.stderr(COMMAND_HELP.usageError(error.message, error.command ?? named));
      return EXIT.usage;
    }
    if (error instanceof UnlistedHostError && named !== undefined) {
      // A hook on a host the team does not list answers in that host's words, not as a failed hook (T5735).
      const eventRuntime = hostEvent === undefined ? runtime : { ...runtime, hostEvent };
      const answered = await (await import('./unlisted-host-hook.ts')).answerUnlistedHost(named, error, eventRuntime);
      if (answered !== undefined) {
        return answered;
      }
    }
    if (error instanceof RefusedError) {
      runtime.out.stdout(`REFUSED ${error.message}`);
      return EXIT.refused;
    }
    // A write a declared sandbox refused names the sandbox and its fix (T6110); loaded only on a failure.
    const hint = await (await import('./sandbox-write-hint.ts')).sandboxWriteHint(ran, error, { command: named, session });
    runtime.out.stderr(`FAILED ${errorMessage(error)}${hint === undefined ? '' : `; ${hint}`}`);
    return EXIT.failed;
  }
}
