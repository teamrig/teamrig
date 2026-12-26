import { HOST_ADAPTERS } from '../composition/adapters.ts';
import { ADMISSION_MODES, isAdmissionMode } from '../delivery/admission.ts';
import { ASSIGNED_SCOPES, isAssignedScope } from '../sync/scope.ts';
import { CHANGE_SOURCE_IDS, isChangeSourceId } from '../changes/ids.ts';
import { deployTargetsOf } from '../delivery/targets.ts';
import { isStepKind, STEP_KINDS, type StepKind } from '../delivery/process-request.ts';
import { ADDRESS_PATTERN, splitAddress } from '../core/address.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { expandHomePath, isHomePath } from './home-path.ts';
import { DELIVERY_NAME, isProjectName } from './project-name.ts';
import { isReservedName, MACHINE_NAME_PATTERN, MACHINE_NAME_RULE, NAME_PATTERN, NAME_RULE, RESERVED_NAMES } from '../core/ids.ts';
import { isMinuteInSpan, parseUtcDeadline, utcMinuteOf } from '../core/time.ts';
import { TimeZone } from '../core/zone.ts';
import { FOLLOWUP_STATUSES, isTaskStatus, LEGACY_WAITING_HINT, LEGACY_WAITING_STATUS, REVIEW_STATUSES, SESSION_NAME, TASK_ID, TASK_STATUSES, WORK_CLASS_NAME, type TaskStatus } from '../register/model.ts';
import { isItemType, ITEM_TYPES, type ItemType } from '../register/events.ts';
import { readLevelNamesSetting } from '../register/level-names.ts';
import { branchPatternProblem, isBranchType } from '../worktree/branch-name.ts';
import { KEEP_RULE_PATTERN } from '../permissions/allow-rules.ts';
import { isServiceCommand, SERVICE_COMMANDS, TEAM_HELD_COMMANDS, type ServiceCommand } from '../permissions/service-commands.ts';
import { PREFIX_PATTERN } from '../readonly-shell/rules.ts';
import { CORE_RULE_KEYS, isCoreRuleKey } from '../rules/keys.ts';
import { isNeedKind, NEED_KINDS, type NeedKind } from '../tabs/need-kind.ts';
import { isNoticeKind, NOTICE_KINDS, type NoticeKind } from '../chat/kind.ts';
import {
  DEFAULT_ALERTS,
  DEFAULT_BUDGET,
  DEFAULT_BURST,
  DEFAULT_RUSH,
  DEFAULT_REPLIES,
  CODE_HOST_TRACKER,
  DEFAULT_LINKED_WORK_EXEMPT_AUTHORS,
  DEFAULT_COMMITS,
  DEFAULT_CONTEXT_FILES,
  DEFAULT_MEMORY,
  DEFAULT_FREEZES,
  DEFAULT_DECISIONS,
  DEFAULT_DELIVERY_WAIT,
  DEFAULT_CHECK_TIMEOUT_SECONDS,
  DEFAULT_PASS_ENV,
  DEFAULT_GITHUB,
  DEFAULT_SYNC,
  DEFAULT_ISSUE_FIELDS,
  DEFAULT_QUEUE,
  DEFAULT_HIRING,
  DEFAULT_EXEC,
  DEFAULT_CHANGES,
  DEFAULT_LEVELS,
  DEFAULT_LICENSES,
  DEFAULT_LOCK,
  DEFAULT_LEAD_BOUNDARY,
  DEFAULT_TURN_LOG,
  DEFAULT_NEEDS_YOU,
  DEFAULT_CHAT,
  DEFAULT_MEETING_NOTICES,
  DEFAULT_GUARDS,
  DEFAULT_LOOPS,
  DEFAULT_MERGE_REMOTE,
  DEFAULT_MERGE_CHECKS,
  DEFAULT_MESSAGES,
  DEFAULT_HEADROOM,
  DEFAULT_IDLE,
  DEFAULT_OPEN,
  DEFAULT_OWNER_GATES,
  DEFAULT_PLUGIN_DIRS,
  DEFAULT_SECURITY_GATES,
  DEFAULT_HOSTS,
  DEFAULT_COMMIT_GUARD,
  DEFAULT_DB_WRITE_GUARD,
  DEFAULT_SECRET_GUARD,
  DEFAULT_PUBLIC_TEXT,
  DEFAULT_PACKAGE_GUARD,
  DEFAULT_PERMISSIONS,
  DEFAULT_POLICY,
  DEFAULT_PROMPTS,
  DEFAULT_PUSH_GUARD,
  DEFAULT_READONLY_SHELL,
  DEFAULT_REFRESH,
  DEFAULT_REGISTER,
  DEFAULT_SCALE_OUT,
  DEFAULT_SESSION_SHARE,
  DEFAULT_SKILLS,
  DEFAULT_STATUS_LINE,
  DEFAULT_PRIORITIES,
  DEFAULT_STACK_CHECK,
  DEFAULT_STEPS,
  DEFAULT_TESTS,
  DEFAULT_WAKE,
  DEFAULT_STABLE_PERIODS,
  DEFAULT_BRANCHES,
  DEFAULT_MEETING,
  QUEUE_TTL_MARGIN_MINUTES,
  DEFAULT_UI,
  DEFAULT_OWNER,
} from './defaults.ts';
import { OWNER_PROOF_ADAPTERS, isOwnerProofAdapterId } from '../owner-proof/port.ts';
import { SIGNATURE_ALGORITHMS, isSignatureAlgorithm, pinKeyProblem, type PinnedKey } from '../owner-proof/pin.ts';
import { isApprovalWord, isEffort, isModel, isSandboxName, isTerminalName } from './launch.ts';
import { overlayKeyOf } from '../overlay/key-name.ts';
import {
  APPLY_FLAG_PATTERN,
  BUDGET_ACCOUNT_MAX_LENGTH,
  CLIENT_RECEIVER_PATTERN,
  CONNECTOR_LIMITS,
  CHAT_LIMITS,
  CONFIG_LIMITS,
  DB_PROGRAM_NAME_PATTERN,
  DB_WRITE_ENTRYPOINT_LIMITS,
  DB_WRITE_NAME_LIMITS,
  GITHUB_LABEL_MAX_LENGTH,
  ISSUE_FIELD_NAME_MAX_LENGTH,
  LICENSE_LIMITS,
  MEETING_COLOUR_PATTERN,
  MEETING_HELD_TEXT_MAX_LENGTH,
  LINKED_WORK_PATTERN_MAX_LENGTH,
  NODE_MODULE_PATTERN,
  REVIEW_PATH_LIMITS,
  RULE_CONFLICT_LIMITS,
  SERVICE_ROLE_LIMITS,
  TERMINAL_HOST_LIMITS,
} from './limits.ts';
import { HIRE_CAP_DROPPED, IDLE_RETIRE_DROPPED, LARGE_WINDOW_DROPPED } from './migrate.ts';
import { ConfigReader, describe, isValidRegex, shortLine, type Check, type ConfigIssue } from './reader.ts';
import { splitAreaGlob } from './areas.ts';
import {
  AUTO_RESTART_LEAD,
  type AutoRestart,
  AD_HOC_RUNNERS,
  PACKAGE_INSTALLS,
  BURST_POLICIES,
  CONFLICT_WINNERS,
  DB_CLIENT_VOCABULARIES,
  DB_PROGRAM_SHAPES,
  DB_WRITES,
  ESCALATIONS,
  GOALS_MODES,
  isDbClientVocabulary,
  isDbProgramShape,
  isDbWrites,
  HELPER_HOLD_ACTIONS,
  HIRING_POLICIES,
  isAdHocRunners,
  isPackageInstalls,
  isBurstPolicy,
  isCommitGate,
  isCoAuthorChoice,
  isConflictWinner,
  isEffortLevel,
  EFFORT_LEVELS,
  type EffortLevel,
  type EffortPart,
  type ModelPart,
  type PolicyRule,
  WORK_KINDS,
  isWorkKind,
  isEscalation,
  isGoalsMode,
  isHelperHoldAction,
  isHiringPolicy,
  isOverAction,
  isWeekTrimDefault,
  isWeekTrimMode,
  isHookAsks,
  isIdleLeaderKeep,
  isIdleMode,
  isOtherAreaListing,
  isPushToProtected,
  isReviewClass,
  isReviewPathMode,
  isRefusalTriage,
  isRouteAllow,
  isSecretReads,
  isSecretWrites,
  isSkipHooks,
  isTerminalChoice,
  isLaunchSandbox,
  isExpiringResetKind,
  isResetKind,
  isReviewMode,
  isVerifyGate,
  isWeekday,
  RESET_KINDS,
  type ModelWeight,
  type ResetStock,
  HOOK_ASKS,
  IDLE_LEADER_KEEPS,
  IDLE_MODES,
  OTHER_AREA_LISTINGS,
  OVER_ACTIONS,
  WEEK_TRIM_DEFAULTS,
  WEEK_TRIMS,
  PUSH_TO_PROTECTED,
  REVIEW_CLASSES,
  REVIEW_PATH_MODES,
  REFUSAL_TRIAGES,
  ROUTE_ALLOWS,
  SECRET_READS,
  SECRET_WRITES,
  SKIP_HOOKS,
  type AlertsConfig,
  type ChangesConfig,
  type LevelsConfig,
  type ContextFilesConfig,
  type MemoryConfig,
  type PolicyConfig,
  type ExecConfig,
  type OtherAreaListing,
  REVIEW_MODES,
  VERIFY_GATES,
  WEEKDAYS,
  type PackageGuardConfig,
  type LicensesConfig,
  type AccountBudget,
  type BudgetConfig,
  type BudgetLiftConfig,
  type BudgetReset,
  type BurstConfig,
  type BranchesConfig,
  type RushConfig,
  type RepliesConfig,
  type LinkedWorkConfig,
  type LinkedWorkTracker,
  isLinkedWorkMode,
  linkedWorkPattern,
  LINKED_WORK_LINK_ID,
  LINKED_WORK_MODES,
  type DeliveryConfig,
  type DeliveryRepoConfig,
  type QueueConfig,
  type MergeConfig,
  type MergeChecks,
  type DeployConfig,
  type DeployCheckConfig,
  type CommitsConfig,
  type GithubConfig,
  type SyncConfig,
  type IssueFieldsConfig,
  type IssueKind,
  type HiringConfig,
  type RuleConflict,
  type ServiceRoleConfig,
  type LeadBoundaryConfig,
  type KitConfig,
  type LaunchConfig,
  type LaunchRestriction,
  type HeadroomConfig,
  type IdleConfig,
  type OpenConfig,
  type RestrictionConfig,
  type OwnerConfig,
  type PathsConfig,
  type PermissionsConfig,
  type PushToProtected,
  type ReviewPath,
  type PromptsConfig,
  type QuietHours,
  type SecretGuardConfig,
  type PublicTextConfig,
  type DbWriteEntrypoint,
  type DbWriteGuardConfig,
  type DbWriteNodeClient,
  type DbWriteProgram,
  type SkipHooks,
  type ReadonlyShellConfig,
  type ScaleOutConfig,
  type RefreshConfig,
  type RegisterConfig,
  type SessionBudget,
  type SkillsConfig,
  type StatusLineConfig,
  type PrioritiesConfig,
  type PrioritiesScoreConfig,
  isWipMode,
  WIP_MODES,
  ALLOCATION_POLICIES,
  isAllocationPolicy,
  type MeetingConfig,
  type PriorityConfig,
  type TeamDetached,
  type TeamMoved,
  type TeamLink,
  type PinnedHost,
  type TerminalHostPin,
  type TurnLogConfig,
  type UiConfig,
  UI_MODES,
  isUiMode,
  type AutoUpdateConfig,
  UPDATE_CHANNELS,
  isUpdateChannel,
  type NeedsYouConfig,
  type ChatConfig,
  type ChatSender,
  type MeetingNoticesConfig,
  type WakeConfig,
  type StablePeriodsConfig,
} from './types.ts';

export interface ConfigParse {
  /** Always filled: invalid fields take their defaults so read-only commands keep working. */
  readonly config: KitConfig;
  readonly issues: readonly ConfigIssue[];
  /** Values left out that a newer teamrig may read; they keep writes running (#1478). */
  readonly warnings: readonly ConfigIssue[];
}

const isSessionName: Check<string> = (name) =>
  SESSION_NAME.test(name) ? undefined : 'expected a lowercase name: a letter, then letters, digits or -, at most 32';

/** A role a team may leave to a team above it (ANCESTOR_ROLES): one of its sessions, or `<team>/<id>` (T1143). */
const isRoleHolder: Check<string> = (holder) =>
  SESSION_NAME.test(holder) || ADDRESS_PATTERN.test(holder) ? undefined : 'expected a session id of the team, or <team>/<id> of a team above it';

const isTimeZone: Check<string> = (name) => (TimeZone.of(name) === undefined ? 'expected an IANA time zone name such as Asia/Jerusalem' : undefined);

const isUtcTime: Check<string> = (time) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? undefined : 'expected a UTC time as HH:MM');

/** A repository as GitHub names it: an owner login, a slash, then letters, digits, `.`, `_` or `-`. */
const isRepoName: Check<string> = (repo) =>
  /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]{1,100}$/i.test(repo) ? undefined : 'expected a GitHub repository as owner/name';

/** A GitHub login: letters, digits or -, starting with a letter or digit, at most 39 characters. */
const isGithubLogin: Check<string> = (login) => (/^[a-z0-9][a-z0-9-]{0,38}$/i.test(login) ? undefined : 'expected a GitHub login: letters, digits or -, at most 39 characters');

const BRANCH_NAME: Check<string> = (name) => (/^[^\s~^:?*[\\]+$/.test(name) ? undefined : 'not a valid branch name');

/**
 * A path absolute from a drive or the root (`C:/tools`, `C:\tools`, `/usr/bin`, `\srv\app`, `\\host\share`) on any
 * host, as Windows' `isAbsolute` takes it, without `node:path`: the read entry parses the config where Node's
 * built-ins are missing.
 */
const ABSOLUTE_PATH = /^(?:[A-Za-z]:)?[\\/]/;

/**
 * An `exec.path` folder: absolute ({@link ABSOLUTE_PATH}), never against the cwd, and with no `;` or `:` past the
 * drive, so joining the list into one PATH cannot split a folder or add one.
 */
const EXEC_DIRECTORY: Check<string> = (folder) => {
  if (!ABSOLUTE_PATH.test(folder)) {
    return 'expected an absolute folder, such as C:/tools or /usr/bin';
  }
  return /^(?:[A-Za-z]:)?[^;:]*$/.test(folder) ? undefined : 'expected no ; or : past the drive';
};

/** An environment variable's name, such as `EXEC_WEBHOOK_URL`: what a config key names in place of a secret value. */
const ENV_VARIABLE: Check<string> = (name) =>
  /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name) ? undefined : 'expected a variable name: a letter or _, then at most 63 letters, digits or _';

/** A key in a secrets file of many, such as `PAGE_WEBHOOK_URL`: a Kubernetes secret's keys may also hold . and -. */
const SECRET_KEY: Check<string> = (name) =>
  /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(name) ? undefined : 'expected a key name: a letter or _, then at most 63 letters, digits, _, . or -';

/** The key shape the skills lint recognises in frontmatter. */
const isFrontmatterKey: Check<string> = (key) => (/^[A-Za-z0-9_-]+$/.test(key) ? undefined : 'expected a frontmatter key: letters, digits, _ or -');

/** A git trailer key, such as `Large-commit`. */
const isTrailerKey: Check<string> = (key) =>
  /^[A-Za-z][A-Za-z0-9-]{0,39}$/.test(key) ? undefined : 'expected a trailer key: a letter, then at most 39 letters, digits or -';

const isDisplayName: Check<string> = (name) => {
  if (!NAME_PATTERN.test(name)) {
    return `expected a name: ${NAME_RULE}`;
  }
  return isReservedName(name) ? `expected a name Claude Code does not keep for itself (${RESERVED_NAMES.join(', ')}): a message to one never reaches a session` : undefined;
};

/**
 * `names`: only sessions on the team, each name unique, never another session's id and never one Claude Code reserves,
 * so a command or a message given a name finds exactly one session.
 */
function readNames(read: ConfigReader, raw: JsonRecord, sessions: readonly string[]): Record<string, string> {
  const names: Record<string, string> = {};
  const holders = new Map<string, string>();
  for (const id of Object.keys(raw)) {
    const name = read.optionalString(raw, id, 'names', isDisplayName);
    if (name === undefined) {
      continue;
    }
    if (!sessions.includes(id)) {
      read.report(`names.${id}`, 'is not one of the sessions');
      continue;
    }
    const holder = holders.get(name);
    if (holder !== undefined || (name !== id && sessions.includes(name))) {
      read.report(`names.${id}`, `${describe(name)} is already ${holder === undefined ? 'a session id' : `the name of ${holder}`}`);
      continue;
    }
    holders.set(name, id);
    names[id] = name;
  }
  return names;
}

/** Why a member cannot be listed under `subLead`, or undefined; `leaderOf` holds the members listed so far. */
function memberProblem(member: string, subLead: string, sessions: readonly string[], lead: string, leaderOf: ReadonlyMap<string, string>): string | undefined {
  if (!sessions.includes(member)) {
    return `${describe(member)} is not one of the sessions`;
  }
  if (member === lead) {
    return `${describe(member)} is the lead, which no one leads`;
  }
  if (member === subLead) {
    return `${describe(member)} is the sub-lead itself`;
  }
  const leader = leaderOf.get(member);
  return leader === undefined ? undefined : `${describe(member)} is already led by ${leader}; a session has one leader`;
}

/** The sub-lead's leaders upward through `leaderOf`, stopping at the first repeat; it is a cycle when that is `subLead`. */
function leadsItself(subLead: string, leaderOf: ReadonlyMap<string, string>): boolean {
  const seen = new Set<string>();
  for (let leader = leaderOf.get(subLead); leader !== undefined && !seen.has(leader); leader = leaderOf.get(leader)) {
    if (leader === subLead) {
      return true;
    }
    seen.add(leader);
  }
  return false;
}

/**
 * `leads`: each sub-lead's members (T781). The tree stays whole: a sub-lead and its members are sessions, the lead is
 * neither, a session is listed once, and no sub-lead leads itself, even through others. A wrong member is reported and
 * left out, and so is a sub-lead left with none or caught in a cycle, so those sessions stay with the leader above.
 */
function readLeads(read: ConfigReader, raw: JsonRecord, sessions: readonly string[], lead: string): Record<string, string[]> {
  const leads = new Map<string, string[]>();
  const leaderOf = new Map<string, string>();
  for (const subLead of Object.keys(raw)) {
    const path = `leads.${subLead}`;
    const listed = read.list(raw, subLead, 'leads', [], (value, itemPath) => read.stringItem(value, itemPath, isSessionName));
    if (!sessions.includes(subLead) || subLead === lead) {
      read.report(path, subLead === lead ? 'is the lead, which leads every session no sub-lead lists; list sub-leads only' : 'is not one of the sessions');
      continue;
    }
    const members: string[] = [];
    for (const member of listed) {
      const problem = memberProblem(member, subLead, sessions, lead, leaderOf);
      if (problem === undefined) {
        members.push(member);
        leaderOf.set(member, subLead);
      } else {
        read.report(path, problem);
      }
    }
    if (members.length === 0) {
      read.report(path, 'lists no member; a sub-lead leads at least one session');
      continue;
    }
    leads.set(subLead, members);
  }
  for (const [subLead, members] of [...leads]) {
    if (leadsItself(subLead, leaderOf)) {
      read.report(`leads.${subLead}`, 'leads itself through its members; a sub-lead cannot be under its own group');
      for (const member of members) {
        leaderOf.delete(member);
      }
      leads.delete(subLead);
    }
  }
  return Object.fromEntries(leads);
}

/** Whether `text` is one line naming a path in full: absolute, or from the home folder (`~/…`, `expandConfigHomePaths`). */
function isFullPathLine(text: string): boolean {
  return !/[\r\n]/.test(text) && (ABSOLUTE_PATH.test(text) || isHomePath(text));
}

/** A folder named in full, on one line: a relative one would turn on whichever folder a command runs in. */
const isAbsoluteFolder: Check<string> = (text) => (isFullPathLine(text) ? undefined : 'expected an absolute folder path, or one from ~/, on one line');

/**
 * The plugin folders a config file's raw JSON names, for a config that does not load: each string item that passes
 * the key's own check, `~/` read from `home`. The install guard keeps them guarded while the config is broken for a
 * reason outside `pluginDirs` (an unusable `configVersion`, say), as a broken config leaves the kit places on and the
 * host loads the folders again once it is fixed. None when the text is no JSON object.
 */
export function rawPluginDirsOf(text: string, home: string): string[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  const list = isRecord(raw) ? raw['pluginDirs'] : undefined;
  return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string' && isAbsoluteFolder(item) === undefined).map((dir) => expandHomePath(dir, home)) : [];
}

/** A file named in full, on one line: a hook reads it from whichever folder its session runs in. */
const isAbsoluteFile: Check<string> = (text) => (isFullPathLine(text) ? undefined : 'expected an absolute file path, or one from ~/, on one line');

/**
 * A project folder named in full, on one line (a relative one would turn on whichever folder a command runs in), or by
 * its repository's name in `delivery.repos` (`resolveProjectNames`, T5943).
 */
const isProjectFolder: Check<string> = (text) =>
  isFullPathLine(text) || isProjectName(text) ? undefined : 'expected an absolute folder path, one from ~/, or the name of a repository in delivery.repos, on one line';

/** The owner gate `typed` names, as `ownerGates` spells it, case aside; undefined when it names none. */
function ownerGateNamed(typed: string, ownerGates: readonly string[]): string | undefined {
  const key = typed.trim().toLowerCase();
  return ownerGates.find((gate) => gate.toLowerCase() === key);
}

/**
 * `securityGates` (T2761): the owner gates whose cards need the security reviewer's verdict, each spelt as
 * `ownerGates` spells it. A gate that is no owner gate is an issue and dropped; with the key absent, the default
 * gates the team's ownerGates names, so a team that renamed its gates is not reported for a key it never wrote.
 */
function readSecurityGates(read: ConfigReader, raw: JsonRecord, ownerGates: readonly string[]): readonly string[] {
  const fallback = DEFAULT_SECURITY_GATES.map((gate) => ownerGateNamed(gate, ownerGates)).filter((gate): gate is string => gate !== undefined);
  const { maxItems, maxLength } = CONFIG_LIMITS.securityGates;
  return read.list(
    raw,
    'securityGates',
    '',
    fallback,
    (value, itemPath) => {
      const typed = read.stringItem(value, itemPath, shortLine(maxLength));
      if (typed === undefined) {
        return undefined;
      }
      const gate = ownerGateNamed(typed, ownerGates);
      if (gate === undefined) {
        read.report(itemPath, `"${typed}" is not one of ownerGates`);
      }
      return gate;
    },
    maxItems,
  );
}

/**
 * `hosts` (T4752): the hosts the team's sessions run on, each a shipped host adapter's id. An unknown id or a repeat
 * is an issue and dropped, so the list kept is bounded by the shipped adapters; a list left empty takes the default,
 * since a team runs on at least one host.
 */
function readHosts(read: ConfigReader, raw: JsonRecord): readonly string[] {
  const shipped = Object.keys(HOST_ADAPTERS);
  const seen = new Set<string>();
  const hosts = read.list(
    raw,
    'hosts',
    '',
    DEFAULT_HOSTS,
    (value, itemPath) => {
      const host = read.stringItem(value, itemPath, oneOf(shipped));
      if (host === undefined) {
        return undefined;
      }
      if (seen.has(host)) {
        read.report(itemPath, `"${host}" is listed twice`);
        return undefined;
      }
      seen.add(host);
      return host;
    },
  );
  if (hosts.length === 0) {
    read.report('hosts', 'expected at least one host');
    return DEFAULT_HOSTS;
  }
  return hosts;
}

/**
 * `launch`: a model, an effort and a project folder for sessions on the team. A wrong field is reported and
 * left out, so the session starts on Claude Code's own choice (or, for the lead, the lead's default) for it,
 * and in the team's folder.
 */
function readLaunch(read: ConfigReader, raw: JsonRecord, sessions: readonly string[]): Record<string, LaunchConfig> {
  const launch: Record<string, LaunchConfig> = {};
  for (const [id, value] of Object.entries(raw)) {
    const path = `launch.${id}`;
    const entry = read.objectItem(value, path);
    if (entry === undefined) {
      continue;
    }
    if (!sessions.includes(id)) {
      read.report(path, 'is not one of the sessions');
      continue;
    }
    const model = read.optionalString(entry, 'model', path, isModel);
    const effort = read.optionalString(entry, 'effort', path, isEffort);
    const project = read.optionalString(entry, 'project', path, isProjectFolder);
    const terminal = read.optionalString(entry, 'terminal', path, isTerminalName);
    launch[id] = {
      ...(model === undefined ? {} : { model }),
      ...(isEffortLevel(effort) ? { effort } : {}),
      ...(project === undefined ? {} : { project }),
      ...(isTerminalChoice(terminal) ? { terminal } : {}),
    };
  }
  return launch;
}

/**
 * `team`: the team's id and its parent's, both ids, and its project folder. Only the shape is checked here;
 * whether the id matches the team's folder and the parent exists is the tree's to judge, as it sees every team,
 * and whether the project folder exists is `doctor`'s.
 */
function readTeam(read: ConfigReader, raw: JsonRecord): TeamLink | undefined {
  const value = raw['team'];
  const section = read.section(raw, 'team', '');
  if (!isRecord(value)) {
    return undefined;
  }
  const id = read.requiredString(section, 'id', 'team', isSessionName);
  const parent = read.optionalString(section, 'parent', 'team', isSessionName);
  const project = read.optionalString(section, 'project', 'team', isProjectFolder);
  if (id === '') {
    return undefined;
  }
  const detached = readDetached(read, section);
  const moved = readMoved(read, section);
  const where = {
    ...(project === undefined ? {} : { project }),
    ...(detached === undefined || parent !== undefined ? {} : { detached }),
    ...(moved === undefined ? {} : { moved }),
  };
  if (detached !== undefined && parent !== undefined) {
    read.report('team.detached', 'is set beside team.parent; a detached team is a root team: drop one of them');
  }
  if (parent === id) {
    read.report('team.parent', 'is the team itself; a root team has no parent');
    return { id, ...where };
  }
  return { id, ...(parent === undefined ? {} : { parent }), ...where };
}

/** `team.detached` (T5469): the parent left, the first id the team issues, and the ids of the tree it waited on. */
function readDetached(read: ConfigReader, team: JsonRecord): TeamDetached | undefined {
  const value = team['detached'];
  const section = read.section(team, 'detached', 'team');
  if (!isRecord(value)) {
    return undefined;
  }
  const issues = read.issues.length;
  const from = read.requiredString(section, 'from', 'team.detached', isSessionName);
  const firstId = read.optionalInteger(section, 'firstId', 'team.detached', { min: 1 });
  if (section['firstId'] === undefined) {
    read.report('team.detached.firstId', 'is required');
  }
  const away = read.stringList(section, 'away', 'team.detached', [], (id) => (TASK_ID.test(id) ? undefined : 'expected a task id such as T12'), CONFIG_LIMITS.detachedAway.maxItems);
  return read.issues.length > issues || firstId === undefined ? undefined : { from, firstId, away };
}

/** The UTC time `team moved` writes: a full ISO 8601 time, as `Date.prototype.toISOString` prints it. */
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/** `team.moved` (T6037): the machine the team moved to and when it was frozen here. */
function readMoved(read: ConfigReader, team: JsonRecord): TeamMoved | undefined {
  const value = team['moved'];
  const section = read.section(team, 'moved', 'team');
  if (!isRecord(value)) {
    return undefined;
  }
  const issues = read.issues.length;
  const to = read.requiredString(section, 'to', 'team.moved', (name) => (MACHINE_NAME_PATTERN.test(name) ? undefined : `expected a machine name: ${MACHINE_NAME_RULE}`));
  const at = read.requiredString(section, 'at', 'team.moved', (time) => (ISO_UTC.test(time) && !Number.isNaN(Date.parse(time)) ? undefined : 'expected a UTC time such as 2026-12-04T13:00:00.000Z'));
  return read.issues.length > issues ? undefined : { to, at };
}

/**
 * Validates a migrated config object against the current format; `above` is the team above's budget keys of the
 * account's week, for those it leaves unset (`AccountBudget`).
 */
export function parseConfig(raw: JsonRecord, above?: AccountBudget): ConfigParse {
  const read = new ConfigReader();
  const sessions = read.list(raw, 'sessions', '', [], (value, path) => read.stringItem(value, path, isSessionName));
  if (raw['sessions'] === undefined) {
    read.report('sessions', 'is required: list every session id on the team');
  }
  const rolesRaw = read.section(raw, 'roles', '');
  const lead = read.requiredString(rolesRaw, 'lead', 'roles', isSessionName);
  reportRenamedKey(read, rolesRaw, 'roles', 'coordinatorOwner', 'deliveryOwner');
  const deliveryOwner = read.optionalString(rolesRaw, 'deliveryOwner', 'roles', isRoleHolder);
  const securityReviewer = read.optionalString(rolesRaw, 'securityReviewer', 'roles', isRoleHolder);
  for (const [key, name] of [
    ['lead', lead],
    ['deliveryOwner', deliveryOwner],
    ['securityReviewer', securityReviewer],
  ] as const) {
    // A holder on a team above is the tree's to check (tree-role), as only the tree sees that team.
    if (name !== undefined && name !== '' && sessions.length > 0 && !ADDRESS_PATTERN.test(name) && !sessions.includes(name)) {
      read.report(`roles.${key}`, `${describe(name)} is not one of the sessions`);
    }
  }
  if (new Set(sessions).size !== sessions.length) {
    read.report('sessions', 'lists a session more than once');
  }
  const names = readNames(read, read.section(raw, 'names', ''), sessions);
  const leads = readLeads(read, read.section(raw, 'leads', ''), sessions, lead);
  const launch = readLaunch(read, read.section(raw, 'launch', ''), sessions);
  const codeHost = parseGithub(read, read.section(raw, 'github', ''), sessions);
  const connectors = parseConnectors(read, read.section(raw, 'connectors', ''));
  const team = readTeam(read, raw);
  for (const [key, holder] of [
    ['deliveryOwner', deliveryOwner],
    ['securityReviewer', securityReviewer],
  ] as const) {
    const at = holder === undefined ? undefined : splitAddress(holder)?.team;
    if (at !== undefined && at === team?.id) {
      read.report(`roles.${key}`, `names its own team ${at}: write the bare id`);
    }
  }
  const timeZone = read.optionalString(raw, 'timeZone', '', isTimeZone);

  const messages = read.section(raw, 'messages', '');
  const pushGuard = read.section(raw, 'pushGuard', '');
  const lock = read.section(raw, 'lock', '');
  const tabStatus = read.section(raw, 'tabStatus', '');
  const pickerGuard = read.section(raw, 'pickerGuard', '');
  const cliOnPath = read.section(raw, 'cliOnPath', '');
  const budget = parseBudget(read, read.section(raw, 'budget', ''), sessions, above);
  const decisions = read.section(raw, 'decisions', '');
  // T2256: the question picker stopped the lead's session in the meeting too; the meeting asks only in plain text.
  read.dropped(decisions, 'askWith', 'decisions', 'the daily meeting asks the owner each decision in plain text, the picker guard refusing the question picker to the lead too');
  reportRenamedKey(read, raw, '', 'coordinator', 'delivery');
  reportRenamedKey(read, raw, '', 'focus', 'priorities');
  const ownerGates = read.stringList(
    raw,
    'ownerGates',
    '',
    DEFAULT_OWNER_GATES,
    shortLine(CONFIG_LIMITS.ownerGates.maxLength),
    CONFIG_LIMITS.ownerGates.maxItems,
  );

  const config: KitConfig = {
    configVersion: read.integer(raw, 'configVersion', '', 1, { min: 1 }),
    ...(team === undefined ? {} : { team }),
    ...(timeZone === undefined ? {} : { timeZone }),
    sessions,
    names,
    roles: {
      lead,
      ...(deliveryOwner === undefined ? {} : { deliveryOwner }),
      ...(securityReviewer === undefined ? {} : { securityReviewer }),
    },
    leads,
    ownerGates,
    pluginDirs: read.stringList(raw, 'pluginDirs', '', DEFAULT_PLUGIN_DIRS, shortLine(CONFIG_LIMITS.pluginDirs.maxLength, isAbsoluteFolder), CONFIG_LIMITS.pluginDirs.maxItems),
    securityGates: readSecurityGates(read, raw, ownerGates),
    hosts: readHosts(read, raw),
    ruleConflicts: read.list(
      raw,
      'ruleConflicts',
      '',
      [],
      (value, itemPath) => parseRuleConflict(read, value, itemPath),
      CONFIG_LIMITS.ruleConflicts.maxItems,
    ),
    messages: {
      maxLines: read.integer(messages, 'maxLines', 'messages', DEFAULT_MESSAGES.maxLines, CONFIG_LIMITS.maxLines),
      coldAfterMinutes: read.integer(messages, 'coldAfterMinutes', 'messages', DEFAULT_MESSAGES.coldAfterMinutes, CONFIG_LIMITS.coldAfterMinutes),
    },
    register: parseRegister(read, read.section(raw, 'register', '')),
    levels: parseLevels(read, read.section(raw, 'levels', '')),
    skills: parseSkills(read, read.section(raw, 'skills', '')),
    contextFiles: parseContextFiles(read, read.section(raw, 'contextFiles', '')),
    memory: parseMemory(read, read.section(raw, 'memory', '')),
    lock: {
      ttlMs: read.integer(lock, 'ttlMs', 'lock', DEFAULT_LOCK.ttlMs, { min: 1_000 }),
      pollMs: read.integer(lock, 'pollMs', 'lock', DEFAULT_LOCK.pollMs, { min: 10 }),
      waitMs: read.integer(lock, 'waitMs', 'lock', DEFAULT_LOCK.waitMs, { min: 0 }),
    },
    exec: parseExec(read, read.section(raw, 'exec', '')),
    changes: parseChanges(read, read.section(raw, 'changes', '')),
    pushGuard: {
      protectedBranches: read.stringList(
        pushGuard,
        'protectedBranches',
        'pushGuard',
        DEFAULT_PUSH_GUARD.protectedBranches,
        shortLine(CONFIG_LIMITS.protectedBranches.maxLength, BRANCH_NAME),
        CONFIG_LIMITS.protectedBranches.maxItems,
      ),
      pushToProtected: parsePushToProtected(read, pushGuard),
      reviewPaths: read.list(
        pushGuard,
        'reviewPaths',
        'pushGuard',
        DEFAULT_PUSH_GUARD.reviewPaths,
        (value, itemPath) => parseReviewPath(read, value, itemPath),
        CONFIG_LIMITS.reviewPaths.maxItems,
      ),
      lowRiskPaths: read.stringList(
        pushGuard,
        'lowRiskPaths',
        'pushGuard',
        DEFAULT_PUSH_GUARD.lowRiskPaths,
        shortLine(CONFIG_LIMITS.lowRiskPaths.maxLength),
        CONFIG_LIMITS.lowRiskPaths.maxItems,
      ),
      sensitivePaths: read.stringList(
        pushGuard,
        'sensitivePaths',
        'pushGuard',
        DEFAULT_PUSH_GUARD.sensitivePaths,
        shortLine(CONFIG_LIMITS.sensitivePaths.maxLength),
        CONFIG_LIMITS.sensitivePaths.maxItems,
      ),
    },
    packageGuard: parsePackageGuard(read, read.section(raw, 'packageGuard', '')),
    licenses: parseLicenses(read, read.section(raw, 'licenses', '')),
    commitGuard: { skipHooks: parseSkipHooks(read, read.section(raw, 'commitGuard', '')) },
    prompts: parsePrompts(read, read.section(raw, 'prompts', '')),
    secretGuard: parseSecretGuard(read, read.section(raw, 'secretGuard', '')),
    publicText: parsePublicText(read, read.section(raw, 'publicText', '')),
    dbWriteGuard: parseDbWriteGuard(read, read.section(raw, 'dbWriteGuard', '')),
    commits: parseCommits(read, read.section(raw, 'commits', '')),
    delivery: parseDelivery(read, read.section(raw, 'delivery', '')),
    budget,
    policy: parsePolicy(read, read.section(raw, 'policy', ''), sessions),
    leadBoundary: parseLeadBoundary(read, read.section(raw, 'leadBoundary', '')),
    loops: {
      chainNudgeAt: read.integer(read.section(raw, 'loops', ''), 'chainNudgeAt', 'loops', DEFAULT_LOOPS.chainNudgeAt, CONFIG_LIMITS.chainNudgeAt),
    },
    wake: parseWake(read, read.section(raw, 'wake', ''), budget.quietHours),
    tests: {
      maxFailureChars: read.integer(read.section(raw, 'tests', ''), 'maxFailureChars', 'tests', DEFAULT_TESTS.maxFailureChars, CONFIG_LIMITS.maxFailureChars),
      idleStopSeconds: read.integer(read.section(raw, 'tests', ''), 'idleStopSeconds', 'tests', DEFAULT_TESTS.idleStopSeconds, CONFIG_LIMITS.idleStopSeconds),
    },
    steps: {
      backupDays: read.integer(read.section(raw, 'steps', ''), 'backupDays', 'steps', DEFAULT_STEPS.backupDays, CONFIG_LIMITS.stepBackupDays),
    },
    stackCheck: {
      everyDays: read.integer(read.section(raw, 'stackCheck', ''), 'everyDays', 'stackCheck', DEFAULT_STACK_CHECK.everyDays, CONFIG_LIMITS.stackCheckEveryDays),
    },
    github: codeHost,
    sync: parseSync(read, read.section(raw, 'sync', '')),
    serviceRoles: parseServiceRoles(read, read.section(raw, 'serviceRoles', ''), sessions),
    connectors,
    terminalHosts: parseTerminalHosts(read, read.section(raw, 'terminalHosts', '')),
    // The connectors section as written: parseConnectors reports its shape once.
    chat: parseChat(read, read.section(raw, 'chat', ''), isRecord(raw['connectors']) ? raw['connectors'] : {}),
    alerts: parseAlerts(read, read.section(raw, 'alerts', '')),
    decisions: {
      batchTimesUtc: read.stringList(decisions, 'batchTimesUtc', 'decisions', DEFAULT_DECISIONS.batchTimesUtc, isUtcTime, CONFIG_LIMITS.decisionBatchTimes.maxItems),
      batchAt: read.integer(decisions, 'batchAt', 'decisions', DEFAULT_DECISIONS.batchAt, CONFIG_LIMITS.decisionBatchAt),
      dedicatedOwners: read.stringList(decisions, 'dedicatedOwners', 'decisions', DEFAULT_DECISIONS.dedicatedOwners, isSessionName, CONFIG_LIMITS.dedicatedOwners.maxItems),
      ownMeetingTeams: read.stringList(decisions, 'ownMeetingTeams', 'decisions', DEFAULT_DECISIONS.ownMeetingTeams, isSessionName, CONFIG_LIMITS.ownMeetingTeams.maxItems),
    },
    tabStatus: { enabled: read.boolean(tabStatus, 'enabled', 'tabStatus', false) },
    needsYou: parseNeedsYou(read, read.section(raw, 'needsYou', '')),
    pickerGuard: { enabled: read.boolean(pickerGuard, 'enabled', 'pickerGuard', true) },
    guards: {
      answerSeconds: read.integer(read.section(raw, 'guards', ''), 'answerSeconds', 'guards', DEFAULT_GUARDS.answerSeconds, CONFIG_LIMITS.guardAnswerSeconds),
    },
    cliOnPath: { enabled: read.boolean(cliOnPath, 'enabled', 'cliOnPath', true) },
    autoUpdate: parseAutoUpdate(read, read.section(raw, 'autoUpdate', '')),
    meeting: parseMeeting(read, read.section(raw, 'meeting', '')),
    turnLog: parseTurnLog(read, read.section(raw, 'turnLog', '')),
    ui: parseUi(read, read.section(raw, 'ui', '')),
    owner: parseOwner(read, read.section(raw, 'owner', '')),
    meetingNotices: parseMeetingNotices(read, read.section(raw, 'meetingNotices', '')),
    readonlyShell: parseReadonlyShell(read, read.section(raw, 'readonlyShell', '')),
    permissions: parsePermissions(read, read.section(raw, 'permissions', '')),
    refresh: parseRefresh(read, read.section(raw, 'refresh', ''), sessions),
    hiring: parseHiring(read, read.section(raw, 'hiring', '')),
    burst: parseBurst(read, read.section(raw, 'burst', '')),
    rush: parseRush(read, read.section(raw, 'rush', '')),
    replies: parseReplies(read, read.section(raw, 'replies', '')),
    linkedWork: parseLinkedWork(read, read.section(raw, 'linkedWork', ''), codeHost.repos.length > 0, Object.keys(connectors)),
    open: parseOpen(read, read.section(raw, 'open', ''), sessions),
    statusLine: parseStatusLine(read, read.section(raw, 'statusLine', '')),
    priorities: parsePriorities(read, read.section(raw, 'priorities', '')),
    launch,
    paths: parsePaths(read, read.section(raw, 'paths', '')),
  };
  return { config: withKnownProjectNames(read, config), issues: read.issues, warnings: read.warnings };
}

/**
 * `config` with each project key that names no repository of `delivery.repos` reported and left out, so no reader
 * takes the name for a folder under the one it runs in (T5943).
 */
function withKnownProjectNames(read: ConfigReader, config: KitConfig): KitConfig {
  const known = Object.keys(config.delivery.repos);
  const unknown = (project: string | undefined, path: string): boolean => {
    if (project === undefined || !isProjectName(project) || known.includes(project)) {
      return false;
    }
    read.report(path, `names no repository in delivery.repos (${known.length === 0 ? 'none is set' : known.join(', ')})`);
    return true;
  };
  const withoutProject = <T extends { readonly project?: string }>(entry: T): Omit<T, 'project'> => {
    const { project: _dropped, ...rest } = entry;
    return rest;
  };
  const team = config.team === undefined || !unknown(config.team.project, 'team.project') ? config.team : withoutProject(config.team);
  const launch = Object.fromEntries(Object.entries(config.launch).map(([id, entry]) => [id, unknown(entry.project, `launch.${id}.project`) ? withoutProject(entry) : entry]));
  return { ...config, ...(team === undefined ? {} : { team }), launch };
}

/**
 * `meeting`: the agenda panel's switch, the spotlight's with its dim, bounded so the screen stays readable, and how
 * long a break-through lifts it, the status line's marks, with a colour the ANSI code can take and a held text
 * that keeps the line one row, and how long the owner counts as still in the meeting after a prompt.
 */
function parseMeeting(read: ConfigReader, raw: JsonRecord): MeetingConfig {
  const spotlight = read.section(raw, 'spotlight', 'meeting');
  const statusLine = read.section(raw, 'statusLine', 'meeting');
  const defaults = DEFAULT_MEETING.statusLine;
  return {
    statusLine: {
      enabled: read.boolean(statusLine, 'enabled', 'meeting.statusLine', defaults.enabled),
      colour: read.string(statusLine, 'colour', 'meeting.statusLine', defaults.colour, (value) => (MEETING_COLOUR_PATTERN.test(value) ? undefined : 'expected a #rrggbb colour')),
      heldText: read.string(statusLine, 'heldText', 'meeting.statusLine', defaults.heldText, shortLine(MEETING_HELD_TEXT_MAX_LENGTH)),
    },
    panel: { enabled: read.boolean(read.section(raw, 'panel', 'meeting'), 'enabled', 'meeting.panel', DEFAULT_MEETING.panel.enabled) },
    spotlight: {
      enabled: read.boolean(spotlight, 'enabled', 'meeting.spotlight', DEFAULT_MEETING.spotlight.enabled),
      dim: read.number(spotlight, 'dim', 'meeting.spotlight', DEFAULT_MEETING.spotlight.dim, CONFIG_LIMITS.spotlightDim),
      breakthroughSeconds: read.integer(
        spotlight,
        'breakthroughSeconds',
        'meeting.spotlight',
        DEFAULT_MEETING.spotlight.breakthroughSeconds,
        CONFIG_LIMITS.spotlightBreakthroughSeconds,
      ),
    },
    ownerLeftMinutes: read.integer(raw, 'ownerLeftMinutes', 'meeting', DEFAULT_MEETING.ownerLeftMinutes, CONFIG_LIMITS.meetingOwnerLeftMinutes),
  };
}

/** `turnLog`: kept from an hour to a week. */
function parseTurnLog(read: ConfigReader, raw: JsonRecord): TurnLogConfig {
  return {
    enabled: read.boolean(raw, 'enabled', 'turnLog', DEFAULT_TURN_LOG.enabled),
    keepHours: read.integer(raw, 'keepHours', 'turnLog', DEFAULT_TURN_LOG.keepHours, CONFIG_LIMITS.turnLogKeepHours),
  };
}

/** `needsYou`: each kind one of `NEED_KINDS`; an unknown one is an issue and left out. */
function parseNeedsYou(read: ConfigReader, raw: JsonRecord): NeedsYouConfig {
  const kind = (value: unknown, itemPath: string): NeedKind | undefined => {
    const text = read.stringItem(value, itemPath, oneOf(NEED_KINDS));
    return text !== undefined && isNeedKind(text) ? text : undefined;
  };
  return {
    enabled: read.boolean(raw, 'enabled', 'needsYou', DEFAULT_NEEDS_YOU.enabled),
    kinds: read.list(raw, 'kinds', 'needsYou', DEFAULT_NEEDS_YOU.kinds, kind, NEED_KINDS.length),
    osToast: read.boolean(raw, 'osToast', 'needsYou', DEFAULT_NEEDS_YOU.osToast),
  };
}

/** `meetingNotices`: each lead time up to two hours, 0 turning its notice off. */
function parseMeetingNotices(read: ConfigReader, raw: JsonRecord): MeetingNoticesConfig {
  const d = DEFAULT_MEETING_NOTICES;
  return {
    enabled: read.boolean(raw, 'enabled', 'meetingNotices', d.enabled),
    beforeMinutes: read.integer(raw, 'beforeMinutes', 'meetingNotices', d.beforeMinutes, CONFIG_LIMITS.meetingBeforeMinutes),
    atStart: read.boolean(raw, 'atStart', 'meetingNotices', d.atStart),
    missedAfterMinutes: read.integer(raw, 'missedAfterMinutes', 'meetingNotices', d.missedAfterMinutes, CONFIG_LIMITS.meetingMissedMinutes),
    osToast: read.boolean(raw, 'osToast', 'meetingNotices', d.osToast),
    tabToast: read.boolean(raw, 'tabToast', 'meetingNotices', d.tabToast),
    leadInbox: read.boolean(raw, 'leadInbox', 'meetingNotices', d.leadInbox),
  };
}

/** `leadBoundary`: the lead's own paths are single lines; the search threshold is bounded like the chain nudge. */
function parseLeadBoundary(read: ConfigReader, raw: JsonRecord): LeadBoundaryConfig {
  return {
    enabled: read.boolean(raw, 'enabled', 'leadBoundary', DEFAULT_LEAD_BOUNDARY.enabled),
    ownPaths: read.stringList(raw, 'ownPaths', 'leadBoundary', DEFAULT_LEAD_BOUNDARY.ownPaths, shortLine(CONFIG_LIMITS.leadOwnPaths.maxLength), CONFIG_LIMITS.leadOwnPaths.maxItems),
    searchNudgeAt: read.integer(raw, 'searchNudgeAt', 'leadBoundary', DEFAULT_LEAD_BOUNDARY.searchNudgeAt, CONFIG_LIMITS.searchNudgeAt),
  };
}

/** True when an `HH:MM` falls in the quiet hours, which may cross midnight. */
function isInQuietHours(time: string, quiet: QuietHours): boolean {
  const minute = utcMinuteOf(time);
  const start = utcMinuteOf(quiet.startUtc);
  const end = utcMinuteOf(quiet.endUtc);
  return minute !== undefined && start !== undefined && end !== undefined && isMinuteInSpan(minute, start, end);
}

/**
 * `wake`: a priority as the register numbers them, the waits bounded to a day at most, a most gap no less than the
 * least (else read as it), and a day start outside the budget's quiet hours, where it would wake no one.
 */
function parseWake(read: ConfigReader, raw: JsonRecord, quietHours: QuietHours | undefined): WakeConfig {
  const enabled = read.boolean(raw, 'enabled', 'wake', DEFAULT_WAKE.enabled);
  const priority = read.integer(raw, 'priority', 'wake', DEFAULT_WAKE.priority, CONFIG_LIMITS.wakePriority);
  const batchSeconds = read.integer(raw, 'batchSeconds', 'wake', DEFAULT_WAKE.batchSeconds, CONFIG_LIMITS.wakeBatchSeconds);
  const minGapMinutes = read.integer(raw, 'minGapMinutes', 'wake', DEFAULT_WAKE.minGapMinutes, CONFIG_LIMITS.wakeMinGapMinutes);
  // A team that raised only the least gap past the default most keeps one fixed gap, as before the most existed.
  const maxGapMinutes = read.integer(raw, 'maxGapMinutes', 'wake', Math.max(DEFAULT_WAKE.maxGapMinutes, minGapMinutes), CONFIG_LIMITS.wakeMaxGapMinutes);
  if (maxGapMinutes < minGapMinutes) {
    read.report('wake.maxGapMinutes', `is less than wake.minGapMinutes (${minGapMinutes}); read as ${minGapMinutes}`);
  }
  const pileUpTasks = read.integer(raw, 'pileUpTasks', 'wake', DEFAULT_WAKE.pileUpTasks, CONFIG_LIMITS.wakePileUpTasks);
  const pileUpHours = read.integer(raw, 'pileUpHours', 'wake', DEFAULT_WAKE.pileUpHours, CONFIG_LIMITS.wakePileUpHours);
  const wake: WakeConfig = { enabled, priority, batchSeconds, minGapMinutes, maxGapMinutes: Math.max(maxGapMinutes, minGapMinutes), pileUpTasks, pileUpHours };
  const dayStartUtc = read.optionalString(raw, 'dayStartUtc', 'wake', isUtcTime);
  if (dayStartUtc === undefined) {
    return wake;
  }
  if (quietHours !== undefined && isInQuietHours(dayStartUtc, quietHours)) {
    read.report('wake.dayStartUtc', `is in the budget's quiet hours (${quietHours.startUtc} to ${quietHours.endUtc} UTC), where no session wakes`);
    return wake;
  }
  return { ...wake, dayStartUtc };
}

/**
 * `github`: the repositories `issue sync` reads and who owns their issues. Repositories and logins are
 * kept in lowercase, as GitHub matches them, so an imported task's ref stays the same however the
 * config spells them; a repository listed twice is reported and read once.
 */
function parseGithub(read: ConfigReader, raw: JsonRecord, sessions: readonly string[]): GithubConfig {
  const { maxItems, maxLength } = CONFIG_LIMITS.githubRepos;
  const repos: string[] = [];
  for (const repo of read.stringList(raw, 'repos', 'github', DEFAULT_GITHUB.repos, shortLine(maxLength, isRepoName), maxItems)) {
    const key = repo.toLowerCase();
    if (repos.includes(key)) {
      read.report('github.repos', `${describe(repo)} is listed twice`);
      continue;
    }
    repos.push(key);
  }
  const issueAtAdd = readIssueAtAdd(read, raw, repos);
  const areaOwners = readGithubAreaOwners(read, read.section(raw, 'areaOwners', 'github'), sessions);
  return {
    repos,
    owners: readGithubOwners(read, read.section(raw, 'owners', 'github'), sessions),
    areaOwners,
    areaPaths: readGithubAreaPaths(read, read.section(raw, 'areaPaths', 'github'), areaOwners),
    sessions: readGithubSessions(read, read.section(raw, 'sessions', 'github'), repos, sessions),
    closedDays: read.integer(raw, 'closedDays', 'github', DEFAULT_GITHUB.closedDays, CONFIG_LIMITS.closedDays),
    probeSeconds: readProbeSeconds(read, raw),
    statusPush: read.boolean(raw, 'statusPush', 'github', DEFAULT_GITHUB.statusPush),
    fields: parseIssueFields(read, read.section(raw, 'fields', 'github')),
    acceptLabel: read.string(raw, 'acceptLabel', 'github', DEFAULT_GITHUB.acceptLabel, shortLine(GITHUB_LABEL_MAX_LENGTH)),
    designAssignees: readDesignAssignees(read, raw),
    similarThreshold: read.number(raw, 'similarThreshold', 'github', DEFAULT_GITHUB.similarThreshold, CONFIG_LIMITS.similarThreshold),
    activity: read.boolean(raw, 'activity', 'github', DEFAULT_GITHUB.activity),
    followMax: read.integer(raw, 'followMax', 'github', DEFAULT_GITHUB.followMax, CONFIG_LIMITS.githubFollowMax),
    ...readGithubWatcher(read, raw, sessions),
    ...(issueAtAdd === undefined ? {} : { issueAtAdd }),
    stamp: read.boolean(raw, 'stamp', 'github', DEFAULT_GITHUB.stamp),
  };
}

/**
 * `sync` (T5013): the import scope, `assigned` one of its words and each label one line, kept once whatever its case
 * (the scope matches labels without case), and the caps within their bounds.
 */
function parseSync(read: ConfigReader, raw: JsonRecord): SyncConfig {
  const scope = read.section(raw, 'scope', 'sync');
  const { maxItems, maxLength } = CONFIG_LIMITS.syncScopeLabels;
  const labels: string[] = [];
  for (const label of read.stringList(scope, 'labels', 'sync.scope', DEFAULT_SYNC.scope.labels, shortLine(maxLength), maxItems)) {
    if (!labels.some((kept) => kept.toLowerCase() === label.toLowerCase())) {
      labels.push(label);
    }
  }
  const assigned = read.string(scope, 'assigned', 'sync.scope', DEFAULT_SYNC.scope.assigned, oneOf(ASSIGNED_SCOPES));
  return {
    scope: {
      all: read.boolean(scope, 'all', 'sync.scope', DEFAULT_SYNC.scope.all),
      assigned: isAssignedScope(assigned) ? assigned : DEFAULT_SYNC.scope.assigned,
      labels,
    },
    maxOpen: read.integer(raw, 'maxOpen', 'sync', DEFAULT_SYNC.maxOpen, CONFIG_LIMITS.syncMaxOpen),
    maxNewPerSync: read.integer(raw, 'maxNewPerSync', 'sync', DEFAULT_SYNC.maxNewPerSync, CONFIG_LIMITS.syncMaxNewPerSync),
  };
}

/** `github.issueAtAdd`: unset, or one of `repos` in lowercase; any other repository is reported and reads as unset. */
function readIssueAtAdd(read: ConfigReader, raw: JsonRecord, repos: readonly string[]): string | undefined {
  const repo = read.optionalString(raw, 'issueAtAdd', 'github')?.trim().toLowerCase();
  if (repo !== undefined && !repos.includes(repo)) {
    read.report('github.issueAtAdd', `${describe(repo)} is not one of github.repos`);
    return undefined;
  }
  return repo;
}

/** A field or type name: one line without control characters, which the host shows as written. */
const ISSUE_NAME = shortLine(ISSUE_FIELD_NAME_MAX_LENGTH, (value) => (/\p{Cc}/u.test(value) ? 'expected no control characters' : undefined));

/**
 * `github.fields` (T3406): the push switch, the name of the field each value goes to (an empty name writes none, so
 * a team turns one field off alone), and the issue types each kind is set as, each list tried in order.
 */
function parseIssueFields(read: ConfigReader, raw: JsonRecord): IssueFieldsConfig {
  const path = 'github.fields';
  const name = (key: 'priority' | 'startDate' | 'targetDate' | 'score'): string =>
    raw[key] === '' ? '' : read.string(raw, key, path, DEFAULT_ISSUE_FIELDS[key], ISSUE_NAME);
  const typesRaw = read.section(raw, 'types', path);
  const { maxItems } = CONFIG_LIMITS.issueTypeNames;
  const typeOf = (kind: IssueKind): readonly string[] => read.stringList(typesRaw, kind, `${path}.types`, DEFAULT_ISSUE_FIELDS.types[kind], ISSUE_NAME, maxItems);
  return {
    push: read.boolean(raw, 'push', path, DEFAULT_ISSUE_FIELDS.push),
    priority: name('priority'),
    priorityOptions: readPriorityOptions(read, read.section(raw, 'priorityOptions', path), maxItems),
    startDate: name('startDate'),
    targetDate: name('targetDate'),
    score: name('score'),
    types: { task: typeOf('task'), bug: typeOf('bug'), goal: typeOf('goal'), design: typeOf('design') },
  };
}

/** A priority level as `github.fields.priorityOptions` names it: `p` and its number. */
const PRIORITY_LEVEL = /^p[0-9]{1,2}$/;

/** `github.fields.priorityOptions`: each listed level's option names over the default's; a key that is not a level is reported and left out. */
function readPriorityOptions(read: ConfigReader, raw: JsonRecord, maxItems: number): Readonly<Record<string, readonly string[]>> {
  const path = 'github.fields.priorityOptions';
  const options: Record<string, readonly string[]> = { ...DEFAULT_ISSUE_FIELDS.priorityOptions };
  for (const level of Object.keys(raw)) {
    if (!PRIORITY_LEVEL.test(level)) {
      read.report(`${path}.${level}`, 'expected a priority level: p and its number, such as p1');
      continue;
    }
    options[level] = read.stringList(raw, level, path, DEFAULT_ISSUE_FIELDS.priorityOptions[level] ?? [], ISSUE_NAME, maxItems);
  }
  return options;
}

/** Below this, a probe every few seconds would spend gh starts for nothing GitHub shows that fast. */
export const MIN_PROBE_SECONDS = 30;

/** Why `github.everyMinutes` is no longer read; the configuration page says the same. */
export const EVERY_MINUTES_DROPPED = 'issue watch syncs when GitHub changed, probing every github.probeSeconds';

/**
 * `github.probeSeconds`: 0 turns the watch off, else MIN_PROBE_SECONDS to its limit; a value between is reported and
 * reads as the default. `everyMinutes`, which it replaced, is reported until deleted.
 */
function readProbeSeconds(read: ConfigReader, raw: JsonRecord): number {
  read.dropped(raw, 'everyMinutes', 'github', EVERY_MINUTES_DROPPED);
  const seconds = read.integer(raw, 'probeSeconds', 'github', DEFAULT_GITHUB.probeSeconds, CONFIG_LIMITS.githubProbeSeconds);
  if (seconds > 0 && seconds < MIN_PROBE_SECONDS) {
    read.report('github.probeSeconds', `expected 0 (no watch) or at least ${MIN_PROBE_SECONDS}, got ${seconds}`);
    return DEFAULT_GITHUB.probeSeconds;
  }
  return seconds;
}

/** `github.watcher`: one of the sessions, else left unset (githubWatcher then picks the GitHub answerer, else the lead) with the wrong one reported. */
function readGithubWatcher(read: ConfigReader, raw: JsonRecord, sessions: readonly string[]): { watcher?: string } {
  const watcher = read.optionalString(raw, 'watcher', 'github', isSessionName);
  if (watcher === undefined) {
    return {};
  }
  if (!sessions.includes(watcher)) {
    read.report('github.watcher', `${describe(watcher)} is not one of the sessions`);
    return {};
  }
  return { watcher };
}

/**
 * `github.sessions`: the session each repository's issues go to; a repository not in `github.repos` or a
 * session not on the team is reported and left out. Keys are kept in lowercase, as `repos` are.
 */
function readGithubSessions(read: ConfigReader, raw: JsonRecord, repos: readonly string[], team: readonly string[]): Record<string, string> {
  const owned: Record<string, string> = {};
  for (const repo of Object.keys(raw)) {
    const path = `github.sessions.${repo}`;
    const key = repo.toLowerCase();
    if (!repos.includes(key)) {
      read.report(path, 'is not one of github.repos');
      continue;
    }
    const session = read.optionalString(raw, repo, 'github.sessions', isSessionName);
    if (session === undefined) {
      continue;
    }
    if (!team.includes(session)) {
      read.report(path, `${describe(session)} is not one of the sessions`);
    } else if (owned[key] !== undefined) {
      read.report(path, 'is listed twice');
    } else {
      owned[key] = session;
    }
  }
  return owned;
}

/** The keys a service role takes: a misspelt one would otherwise be read as absent and grant nothing silently. */
const SERVICE_ROLE_KEYS: ReadonlySet<string> = new Set(['holders', 'commands']);

/**
 * `serviceRoles` (T2984): each role's commands and holders. A role names commands only from teamrig's fixed table and
 * sessions of this team only, so a config chooses among reviewed call shapes and never adds one; every problem is an
 * issue that fails the load loudly, and the role with it is left out, so it lets nothing run.
 */
function parseServiceRoles(read: ConfigReader, raw: JsonRecord, sessions: readonly string[]): Record<string, ServiceRoleConfig> {
  const names = Object.keys(raw);
  if (names.length > SERVICE_ROLE_LIMITS.maxRoles) {
    read.report('serviceRoles', `declares ${names.length} roles; at most ${SERVICE_ROLE_LIMITS.maxRoles}`);
    return {};
  }
  const roles: Record<string, ServiceRoleConfig> = {};
  for (const name of names) {
    const path = `serviceRoles.${name}`;
    if (!SERVICE_ROLE_LIMITS.namePattern.test(name)) {
      read.report(path, 'expected a lowercase role name: a letter, then letters, digits or -, at most 32');
      continue;
    }
    const entry = read.objectItem(raw[name], path);
    if (entry === undefined) {
      continue;
    }
    const stray = Object.keys(entry).filter((key) => !SERVICE_ROLE_KEYS.has(key));
    for (const key of stray) {
      read.report(`${path}.${key}`, 'is no key of a service role; it takes holders and commands');
    }
    const commands = readServiceCommands(read, entry, path);
    const holders = readServiceHolders(read, entry, path, sessions, commands ?? []);
    if (stray.length === 0 && commands !== undefined && holders !== undefined) {
      roles[name] = { holders, commands };
    }
  }
  return roles;
}

/**
 * `connectors`: each connector's section under its id, kept as written. Only the shape is checked here (an id an
 * adapter could declare, an object under it), since the keys are the connector's own and its adapter reports a wrong
 * one when a command reaches it; a section under a bad id or of another type is an issue and is left out.
 */
function parseConnectors(read: ConfigReader, raw: JsonRecord): Record<string, JsonRecord> {
  const ids = Object.keys(raw);
  if (ids.length > CONNECTOR_LIMITS.maxConnectors) {
    read.report('connectors', `names ${ids.length} connectors; at most ${CONNECTOR_LIMITS.maxConnectors}`);
    return {};
  }
  const connectors: Record<string, JsonRecord> = {};
  for (const id of ids) {
    const path = `connectors.${id}`;
    if (!CONNECTOR_LIMITS.idPattern.test(id)) {
      read.report(path, 'expected a connector id: lower-case words joined by -');
      continue;
    }
    const section = read.objectItem(raw[id], path);
    if (section !== undefined) {
      connectors[id] = section;
    }
  }
  return connectors;
}

const isSha256: Check<string> = (text) => (TERMINAL_HOST_LIMITS.sha256Pattern.test(text) ? undefined : 'expected a sha256: 64 lowercase hex characters');

/**
 * `terminalHosts`: each outside host's pin under its name. A pin that names no program, or both a file and a manifest,
 * is an issue and is left out, so teamrig never runs a host on half a pin.
 */
function parseTerminalHosts(read: ConfigReader, raw: JsonRecord): Record<string, TerminalHostPin> {
  const names = Object.keys(raw);
  if (names.length > TERMINAL_HOST_LIMITS.maxHosts) {
    read.report('terminalHosts', `pins ${names.length} hosts; at most ${TERMINAL_HOST_LIMITS.maxHosts}`);
    return {};
  }
  const hosts: Record<string, TerminalHostPin> = {};
  for (const name of names) {
    const path = `terminalHosts.${name}`;
    if (!TERMINAL_HOST_LIMITS.namePattern.test(name)) {
      read.report(path, 'expected a host name: lower-case words joined by -');
      continue;
    }
    const entry = read.objectItem(raw[name], path);
    const pin = entry === undefined ? undefined : parseTerminalHostPin(read, entry, path);
    if (pin !== undefined) {
      hosts[name] = pin;
    }
  }
  return hosts;
}

/** One pin: what it names, and as the owner's `owner pin` keeps them, whether the team's copy runs and the pin before. */
function parseTerminalHostPin(read: ConfigReader, entry: JsonRecord, at: string): TerminalHostPin | undefined {
  const issues = read.issues.length;
  const pin = parsePinnedHost(read, entry, at);
  const staged = read.boolean(entry, 'staged', at, false);
  const before = entry['previous'] === undefined ? undefined : read.objectItem(entry['previous'], `${at}.previous`);
  const previous = before === undefined ? undefined : parsePinnedHost(read, before, `${at}.previous`);
  if (pin === undefined || read.issues.length > issues) {
    return undefined;
  }
  return { ...pin, ...(staged ? { staged } : {}), ...(previous === undefined ? {} : { previous }) };
}

function parsePinnedHost(read: ConfigReader, entry: JsonRecord, at: string): PinnedHost | undefined {
  const issues = read.issues.length;
  const path = read.optionalString(entry, 'path', at, isAbsoluteFile);
  const manifest = read.optionalString(entry, 'manifest', at, isAbsoluteFile);
  const sha256 = read.requiredString(entry, 'sha256', at, isSha256);
  const args = read.stringList(entry, 'args', at, [], shortLine(TERMINAL_HOST_LIMITS.argMaxLength), TERMINAL_HOST_LIMITS.maxArgs);
  if ((entry['path'] === undefined) === (entry['manifest'] === undefined)) {
    read.report(at, 'expected one of path (a host of one file) and manifest (its teamrig-host.json)');
  }
  // Only the names' shape: which ones are never left out may grow, and is checked at the pin and at use, so no config
  // stops loading for a name it was pinned with.
  const secretEnv = read.stringList(entry, 'secretEnv', at, [], ENV_VARIABLE, TERMINAL_HOST_LIMITS.maxSecretEnv);
  if (read.issues.length > issues) {
    return undefined;
  }
  const rest = { sha256, args, ...(secretEnv.length === 0 ? {} : { secretEnv }) };
  if (manifest !== undefined) {
    return { manifest, ...rest };
  }
  return path === undefined ? undefined : { path, ...rest };
}

/**
 * `chat` (#2473 slice 1): each notice kind's chat connector ids, the caps and the teams' aliases; and the `senders`
 * of each connector section, the one key there that is core's, not the connector's. A sender of any role but `owner`
 * is an issue, so the load refuses a `contact` (C5) until its own review.
 */
function parseChat(read: ConfigReader, raw: JsonRecord, connectors: JsonRecord): ChatConfig {
  const d = DEFAULT_CHAT;
  const noticesRaw = read.section(raw, 'notices', 'chat');
  const notices: Partial<Record<NoticeKind, readonly string[]>> = {};
  for (const kind of Object.keys(noticesRaw)) {
    if (!isNoticeKind(kind)) {
      read.report(`chat.notices.${kind}`, `is no notice kind; the kinds are ${NOTICE_KINDS.join(', ')}`);
      continue;
    }
    const id = (value: unknown, itemPath: string): string | undefined =>
      read.stringItem(value, itemPath, (text) => (CONNECTOR_LIMITS.idPattern.test(text) ? undefined : 'a connector id: lower-case words joined by -'));
    notices[kind] = read.list(noticesRaw, kind, 'chat.notices', [], id, CHAT_LIMITS.connectorsPerKind);
  }
  const capsRaw = read.section(raw, 'caps', 'chat');
  const caps = {
    digestMinutes: read.integer(capsRaw, 'digestMinutes', 'chat.caps', d.caps.digestMinutes, CHAT_LIMITS.digestMinutes),
    perSenderPerHour: read.integer(capsRaw, 'perSenderPerHour', 'chat.caps', d.caps.perSenderPerHour, CHAT_LIMITS.perSenderPerHour),
    treePerHour: read.integer(capsRaw, 'treePerHour', 'chat.caps', d.caps.treePerHour, CHAT_LIMITS.treePerHour),
  };
  if (caps.treePerHour < caps.perSenderPerHour) {
    read.report('chat.caps.treePerHour', `is below perSenderPerHour (${caps.perSenderPerHour}): the tree's cap holds every sender's`);
  }
  const aliasesRaw = read.section(raw, 'aliases', 'chat');
  const aliases: Record<string, string> = {};
  const teams = Object.keys(aliasesRaw);
  if (teams.length > CHAT_LIMITS.maxAliases) {
    read.report('chat.aliases', `names ${teams.length} teams; at most ${CHAT_LIMITS.maxAliases}`);
  } else {
    for (const team of teams) {
      const alias = read.string(aliasesRaw, team, 'chat.aliases', '', (text) => (CHAT_LIMITS.aliasPattern.test(text) ? undefined : 'a short name of up to 24 letters, digits, spaces, dots, dashes or underscores'));
      if (alias !== '') {
        aliases[team] = alias;
      }
    }
  }
  checkChatSenders(read, connectors);
  return { notices, caps, aliases };
}

/** Reports each connector section's `senders` entry that is not `{ id, role: 'owner' }`, or names an id twice. */
function checkChatSenders(read: ConfigReader, connectors: JsonRecord): void {
  for (const [connector, section] of Object.entries(connectors)) {
    if (!CONNECTOR_LIMITS.idPattern.test(connector) || !isRecord(section) || section['senders'] === undefined) {
      continue;
    }
    const path = `connectors.${connector}`;
    const seen = new Set<string>();
    const sender = (value: unknown, itemPath: string): ChatSender | undefined => {
      const entry = read.objectItem(value, itemPath);
      if (entry === undefined) {
        return undefined;
      }
      const stray = Object.keys(entry).filter((key) => key !== 'id' && key !== 'role');
      if (stray.length > 0) {
        read.report(itemPath, `takes only id and role, not ${stray.join(', ')}`);
        return undefined;
      }
      const id = read.requiredString(entry, 'id', itemPath, (text) => (CHAT_LIMITS.senderIdPattern.test(text) ? undefined : "the app's own user id, up to 64 letters, digits or _@.:-"));
      const role = read.requiredString(entry, 'role', itemPath);
      if (role !== 'owner') {
        read.report(`${itemPath}.role`, role === 'contact' ? 'contact senders wait for their own review; only owner is taken' : 'only owner is taken');
        return undefined;
      }
      if (id === '' || seen.has(id)) {
        if (id !== '') {
          read.report(`${itemPath}.id`, `names ${id} a second time`);
        }
        return undefined;
      }
      seen.add(id);
      return { id, role };
    };
    read.list(section, 'senders', path, [], sender, CHAT_LIMITS.maxSenders);
  }
}

/** The shape of a command name in the table (`issue close`): a name of this shape the table lacks may be a newer one. */
const COMMAND_NAME_SHAPE = /^[a-z][a-z-]*(?: [a-z][a-z-]*){1,3}$/;

/**
 * A role's commands: a non-empty list of names from the table, each once; undefined when any is wrong or none is
 * known. A name of the table's shape that the table lacks is a warning, not an issue (#1478): a newer teamrig may
 * have written it, and leaving it out of a list that only grants fails closed while writes keep running.
 */
function readServiceCommands(read: ConfigReader, entry: JsonRecord, path: string): ServiceCommand[] | undefined {
  const at = `${path}.commands`;
  const value = entry['commands'];
  if (!Array.isArray(value) || value.length === 0) {
    read.report(at, `expected a non-empty list of command names, each one of: ${SERVICE_COMMANDS.join(', ')}`);
    return undefined;
  }
  const commands: ServiceCommand[] = [];
  const issues = read.issues.length;
  value.forEach((item: unknown, index) => {
    const itemAt = `${at}[${index}]`;
    if (typeof item === 'string' && !isServiceCommand(item) && COMMAND_NAME_SHAPE.test(item)) {
      read.warn(itemAt, `${describe(item)} is no command this teamrig knows: a newer teamrig wrote it or it is misspelt, so this tab does not grant it; reload, or fix the name`);
    } else if (typeof item !== 'string' || !isServiceCommand(item)) {
      read.report(itemAt, `${describe(item)} is no command a service role may hold; one of: ${SERVICE_COMMANDS.join(', ')}`);
    } else if (commands.includes(item)) {
      read.report(itemAt, `${describe(item)} is listed twice`);
    } else {
      commands.push(item);
    }
  });
  return read.issues.length === issues && commands.length > 0 ? commands : undefined;
}

/**
 * A role's holders: `team`, only when every command checks its own caller (TEAM_HELD_COMMANDS), else a non-empty list
 * of this team's session ids, each once; undefined when any is wrong.
 */
function readServiceHolders(read: ConfigReader, entry: JsonRecord, path: string, sessions: readonly string[], commands: readonly ServiceCommand[]): readonly string[] | 'team' | undefined {
  const at = `${path}.holders`;
  const value = entry['holders'];
  if (value === 'team') {
    const ungated = commands.filter((command) => !TEAM_HELD_COMMANDS.has(command));
    if (ungated.length > 0) {
      read.report(at, `"team" would give every session ${ungated.join(', ')}, which acts as whoever runs it; name the sessions that hold it`);
      return undefined;
    }
    return 'team';
  }
  if (!Array.isArray(value) || value.length === 0) {
    read.report(at, 'expected "team" or a non-empty list of session ids');
    return undefined;
  }
  const holders: string[] = [];
  value.forEach((item: unknown, index) => {
    const itemAt = `${at}[${index}]`;
    if (typeof item !== 'string' || !sessions.includes(item)) {
      read.report(itemAt, `${describe(item)} is not one of the sessions`);
    } else if (holders.includes(item)) {
      read.report(itemAt, `${describe(item)} is listed twice`);
    } else {
      holders.push(item);
    }
  });
  return holders.length === value.length ? holders : undefined;
}

/** `github.designAssignees` (T5461): GitHub logins kept in lowercase, as GitHub matches them; one listed twice is reported and kept once. */
function readDesignAssignees(read: ConfigReader, raw: JsonRecord): string[] {
  const logins: string[] = [];
  for (const listed of read.stringList(raw, 'designAssignees', 'github', DEFAULT_GITHUB.designAssignees, isGithubLogin,CONFIG_LIMITS.githubDesignAssignees.maxItems)) {
    const key = listed.toLowerCase();
    if (logins.includes(key)) {
      read.report('github.designAssignees', `${describe(listed)} is listed twice`);
      continue;
    }
    logins.push(key);
  }
  return logins;
}

/** `github.owners`: a session for each GitHub login; a wrong login or a session not on the team is reported and left out. */
function readGithubOwners(read: ConfigReader, raw: JsonRecord, sessions: readonly string[]): Record<string, string> {
  const owners: Record<string, string> = {};
  for (const login of Object.keys(raw)) {
    const path = `github.owners.${login}`;
    const wrong = isGithubLogin(login);
    if (wrong !== undefined) {
      read.report(path, wrong);
      continue;
    }
    const session = read.optionalString(raw, login, 'github.owners', isSessionName);
    const key = login.toLowerCase();
    if (session === undefined) {
      continue;
    }
    if (!sessions.includes(session)) {
      read.report(path, `${describe(session)} is not one of the sessions`);
    } else if (owners[key] !== undefined) {
      read.report(path, 'is listed twice');
    } else {
      owners[key] = session;
    }
  }
  return owners;
}

/**
 * `github.areaOwners`: a session for each label, kept in lowercase as GitHub matches labels, in the config's order; a
 * label past GitHub's length, one on more than one line, one listed twice or a session not on the team is reported
 * and left out.
 */
const AREA_LABEL = shortLine(GITHUB_LABEL_MAX_LENGTH);

function readGithubAreaOwners(read: ConfigReader, raw: JsonRecord, sessions: readonly string[]): Record<string, string> {
  const owners: Record<string, string> = {};
  for (const label of Object.keys(raw)) {
    const path = `github.areaOwners.${label}`;
    const wrong = label.trim() === '' ? 'expected a label, not blank' : AREA_LABEL(label);
    if (wrong !== undefined) {
      read.report(path, wrong);
      continue;
    }
    const session = read.optionalString(raw, label, 'github.areaOwners', isSessionName);
    const key = label.toLowerCase();
    if (session === undefined) {
      continue;
    }
    if (!sessions.includes(session)) {
      read.report(path, `${describe(session)} is not one of the sessions`);
    } else if (owners[key] !== undefined) {
      read.report(path, 'is listed twice');
    } else {
      owners[key] = session;
    }
  }
  return owners;
}

/** A glob that names a path once its `<owner>/<name>:` prefix is taken off. */
const isAreaGlob: Check<string> = (text) => (splitAreaGlob(text).glob.trim() === '' ? 'expected a path glob after the repository' : undefined);

/**
 * `github.areaPaths`: the paths each area label of `github.areaOwners` holds (T3187), the label in lowercase. A label
 * areaOwners lacks, one listed twice or one listing no glob is reported and left out, so a path never goes to an area no
 * session owns.
 */
function readGithubAreaPaths(read: ConfigReader, raw: JsonRecord, areaOwners: Readonly<Record<string, string>>): Record<string, readonly string[]> {
  const { maxItems, maxLength } = CONFIG_LIMITS.areaPaths;
  const areas = new Map<string, readonly string[]>();
  for (const label of Object.keys(raw)) {
    const path = `github.areaPaths.${label}`;
    const key = label.toLowerCase();
    if (!Object.hasOwn(areaOwners, key)) {
      read.report(path, 'is no label of github.areaOwners: name the session that owns it there first');
      continue;
    }
    if (areas.has(key)) {
      read.report(path, 'is listed twice');
      continue;
    }
    const globs = read.stringList(raw, label, 'github.areaPaths', [], shortLine(maxLength, isAreaGlob), maxItems);
    const value = raw[label];
    if (globs.length > 0) {
      areas.set(key, globs);
    } else if (Array.isArray(value) && value.length === 0) {
      read.report(path, 'lists no path: name the globs of the paths the area holds, or leave the label out');
    }
  }
  return Object.fromEntries(areas);
}

/** Config version 1's name for `register.priorities`; the v1-to-v2 migration renames it, so a current file never holds it. */
const RENAMED_PRIORITIES_KEY = 'tiers';

/** The budget's old place, `coordinator.budget`, now `delivery.budget`; it moved to the top-level `budget` block, with no alias. */
const MOVED_BUDGET_KEY = 'budget';

/**
 * Reports `raw`'s `from`, below `path` ('' for the top level), as renamed to `to`. The v4-to-v5, v7-to-v8 and v10-to-v11
 * migrations rename each key they name (src/config/migrate.ts), so a current file holds one only when written so by
 * hand, and it is read as nothing, never as an alias.
 */
function reportRenamedKey(read: ConfigReader, raw: JsonRecord, path: string, from: string, to: string): void {
  const at = (key: string): string => (path === '' ? key : `${path}.${key}`);
  if (raw[from] !== undefined) {
    read.report(at(from), `was renamed: use ${at(to)}`);
  }
}

const isPathText: Check<string> = (text) => (text.trim() === '' ? 'expected a path' : undefined);

/** A repository's or a deploy target's name in the delivery block. */
const isDeliveryName: Check<string> = (name) =>
  DELIVERY_NAME.test(name) ? undefined : 'expected a name: lowercase letters, digits, ., _ or -, from a letter or digit';

function parseDelivery(read: ConfigReader, raw: JsonRecord): DeliveryConfig {
  const path = 'delivery';
  if (raw[MOVED_BUDGET_KEY] !== undefined) {
    read.report(`${path}.${MOVED_BUDGET_KEY}`, 'was moved: use the top-level budget block');
  }
  reportRenamedKey(read, raw, path, 'gateTimeoutSeconds', 'checkTimeoutSeconds');
  reportRenamedKey(read, raw, path, 'heavy', 'queue');
  reportRenamedKey(read, raw, path, 'claims', 'freezes');
  reportRenamedKey(read, raw, path, 'windows', 'stablePeriods');
  const dir = read.optionalString(raw, 'dir', path, isPathText);
  const schedule = read.section(raw, 'schedule', path);
  reportRenamedKey(read, schedule, `${path}.schedule`, 'heavyCutoffUtc', 'queueCutoffUtc');
  const queueCutoffUtc = read.optionalString(schedule, 'queueCutoffUtc', `${path}.schedule`, isUtcTime);
  const resetBlackoutHours = read.optionalInteger(schedule, 'resetBlackoutHours', `${path}.schedule`, CONFIG_LIMITS.resetBlackoutHours);
  const wait = read.section(raw, 'wait', path);
  const freezes = read.section(raw, 'freezes', path);
  const repos = parseDeliveryRepos(read, read.section(raw, 'repos', path));
  return {
    ...(dir === undefined ? {} : { dir }),
    schedule: { ...(queueCutoffUtc === undefined ? {} : { queueCutoffUtc }), ...(resetBlackoutHours === undefined ? {} : { resetBlackoutHours }) },
    queue: parseQueue(read, read.section(raw, 'queue', path)),
    wait: {
      pollSeconds: read.integer(wait, 'pollSeconds', `${path}.wait`, DEFAULT_DELIVERY_WAIT.pollSeconds, CONFIG_LIMITS.deliveryPollSeconds),
      maxMinutes: read.integer(wait, 'maxMinutes', `${path}.wait`, DEFAULT_DELIVERY_WAIT.maxMinutes, CONFIG_LIMITS.deliveryWaitMaxMinutes),
    },
    checkTimeoutSeconds: read.integer(raw, 'checkTimeoutSeconds', path, DEFAULT_CHECK_TIMEOUT_SECONDS, CONFIG_LIMITS.checkTimeoutSeconds),
    passEnv: read.stringList(raw, 'passEnv', path, DEFAULT_PASS_ENV, ENV_VARIABLE, CONFIG_LIMITS.passEnv.maxItems),
    freezes: { maxMinutes: read.integer(freezes, 'maxMinutes', `${path}.freezes`, DEFAULT_FREEZES.maxMinutes, CONFIG_LIMITS.freezeMaxMinutes) },
    stablePeriods: parseStablePeriods(read, read.section(raw, 'stablePeriods', path), deployTargetsOf(repos)),
    branches: parseBranches(read, read.section(raw, 'branches', path)),
    repos,
  };
}

const isBranchPattern: Check<string> = (pattern) => branchPatternProblem(pattern);
const isBranchTypeText: Check<string> = (type) => (isBranchType(type) ? undefined : 'expected a branch type: a lowercase letter, then lowercase letters and digits');

/**
 * `delivery.branches` (T2690). A bad pattern, slug cap or branch type is reported and its default kept; an entry keyed
 * by no branch type, item type or work class name is reported and left out. The item types merge over the defaults,
 * so naming `bug` alone keeps a task's `feat`.
 */
function parseBranches(read: ConfigReader, raw: JsonRecord): BranchesConfig {
  const path = 'delivery.branches';
  const typePatterns = parseStringMap(read, read.section(raw, 'typePatterns', path), `${path}.typePatterns`, isBranchTypeText, isBranchPattern);
  const itemTypes: { [T in ItemType]: string } = { ...DEFAULT_BRANCHES.itemTypes };
  for (const [itemType, value] of Object.entries(read.section(raw, 'itemTypes', path))) {
    const itemPath = `${path}.itemTypes.${itemType}`;
    if (!isItemType(itemType)) {
      read.report(itemPath, `is no item type (${ITEM_TYPES.join(', ')})`);
      continue;
    }
    itemTypes[itemType] = read.stringItem(value, itemPath, isBranchTypeText) ?? itemTypes[itemType];
  }
  return {
    pattern: read.string(raw, 'pattern', path, DEFAULT_BRANCHES.pattern, isBranchPattern),
    typePatterns,
    itemTypes,
    classes: parseStringMap(read, read.section(raw, 'classes', path), `${path}.classes`, isWorkClassName, isBranchTypeText),
    slugMax: read.integer(raw, 'slugMax', path, DEFAULT_BRANCHES.slugMax, CONFIG_LIMITS.branchSlugMax),
    enforce: read.boolean(raw, 'enforce', path, DEFAULT_BRANCHES.enforce),
  };
}

/** A map of string values, each key and value checked; a bad entry is reported and left out. */
function parseStringMap(read: ConfigReader, raw: JsonRecord, path: string, keyCheck: Check<string>, valueCheck: Check<string>): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    const itemPath = `${path}.${key}`;
    const badKey = keyCheck(key);
    if (badKey !== undefined) {
      read.report(itemPath, badKey);
      continue;
    }
    const checked = read.stringItem(value, itemPath, valueCheck);
    if (checked !== undefined) {
      entries[key] = checked;
    }
  }
  return entries;
}

/** When a deploy target's measurement is clean; a settle time for a target no repository deploys, or out of bounds, is reported and left out. */
function parseStablePeriods(read: ConfigReader, raw: JsonRecord, knownTargets: readonly string[]): StablePeriodsConfig {
  const path = 'delivery.stablePeriods';
  reportRenamedKey(read, raw, path, 'assumedRollMinutes', 'assumedDeployMinutes');
  const targetSettleMinutes: Record<string, number> = {};
  for (const [target, value] of Object.entries(read.section(raw, 'targetSettleMinutes', path))) {
    const itemPath = `${path}.targetSettleMinutes.${target}`;
    const badName = isDeliveryName(target);
    if (badName !== undefined) {
      read.report(itemPath, badName);
      continue;
    }
    if (!knownTargets.includes(target)) {
      read.report(itemPath, `is not a target any repository deploys (known: ${knownTargets.join(', ') || 'none'})`);
      continue;
    }
    const minutes = read.integerItem(value, itemPath, CONFIG_LIMITS.settleMinutes);
    if (minutes !== undefined) {
      targetSettleMinutes[target] = minutes;
    }
  }
  return {
    settleMinutes: read.integer(raw, 'settleMinutes', path, DEFAULT_STABLE_PERIODS.settleMinutes, CONFIG_LIMITS.settleMinutes),
    targetSettleMinutes,
    assumedDeployMinutes: read.integer(raw, 'assumedDeployMinutes', path, DEFAULT_STABLE_PERIODS.assumedDeployMinutes, CONFIG_LIMITS.assumedDeployMinutes),
    minMinutes: read.integer(raw, 'minMinutes', path, DEFAULT_STABLE_PERIODS.minMinutes, CONFIG_LIMITS.stablePeriodMinMinutes),
  };
}

/** The repositories `teamrig merge` merges into and `teamrig deploy` deploys, by name; one with a bad name or no main checkout is reported and left out. */
function parseDeliveryRepos(read: ConfigReader, raw: JsonRecord): Record<string, DeliveryRepoConfig> {
  const repos: Record<string, DeliveryRepoConfig> = {};
  for (const [name, value] of Object.entries(raw)) {
    const path = `delivery.repos.${name}`;
    const entry = read.objectItem(value, path);
    if (entry === undefined) {
      continue;
    }
    const badName = isDeliveryName(name);
    if (badName !== undefined) {
      read.report(path, badName);
      continue;
    }
    const mainCheckout = read.requiredString(entry, 'mainCheckout', path, isPathText);
    if (mainCheckout === '') {
      continue;
    }
    const merge = entry['merge'] === undefined ? undefined : parseMerge(read, entry['merge'], `${path}.merge`);
    reportRenamedKey(read, entry, path, 'roll', 'deploy');
    const deploy = entry['deploy'] === undefined ? undefined : parseDeploy(read, entry['deploy'], `${path}.deploy`);
    const dependencyGate = read.boolean(entry, 'dependencyGate', path, false);
    const dependencyCheck = entry['dependencyCheck'] === undefined ? undefined : read.stringListItem(entry['dependencyCheck'], `${path}.dependencyCheck`, HOOK_ARGV_MAX_ITEMS);
    if (dependencyCheck !== undefined && !dependencyGate) {
      read.report(`${path}.dependencyCheck`, 'runs only with dependencyGate true, so it never runs');
    }
    const reviewGate = read.boolean(entry, 'reviewGate', path, false);
    const reviewCheck = entry['reviewCheck'] === undefined ? undefined : read.stringListItem(entry['reviewCheck'], `${path}.reviewCheck`, HOOK_ARGV_MAX_ITEMS);
    if (reviewCheck !== undefined && !reviewGate) {
      read.report(`${path}.reviewCheck`, 'runs only with reviewGate true, so it never runs');
    }
    const docsFolder = read.optionalString(entry, 'docsFolder', path, isPathText);
    reportRenamedKey(read, entry, path, 'followMainCheckout', 'updateMainCheckout');
    const worktreeFolder = read.optionalString(entry, 'worktreeFolder', path, isPathText);
    const shipTool = read.optionalString(entry, 'shipTool', path, isPathText);
    const worktreeSetup = entry['worktreeSetup'] === undefined ? undefined : read.stringListItem(entry['worktreeSetup'], `${path}.worktreeSetup`, HOOK_ARGV_MAX_ITEMS);
    repos[name] = {
      mainCheckout,
      deploysOnPush: read.stringList(entry, 'deploysOnPush', path, [], isDeliveryName),
      dependencyGate,
      ...(dependencyCheck === undefined ? {} : { dependencyCheck }),
      reviewGate,
      ...(reviewCheck === undefined ? {} : { reviewCheck }),
      ...(docsFolder === undefined ? {} : { docsFolder }),
      decisionRecordGate: read.boolean(entry, 'decisionRecordGate', path, false),
      updateMainCheckout: read.boolean(entry, 'updateMainCheckout', path, false),
      ...(worktreeFolder === undefined ? {} : { worktreeFolder }),
      ...(shipTool === undefined ? {} : { shipTool }),
      ...(worktreeSetup === undefined ? {} : { worktreeSetup }),
      ...(merge === undefined ? {} : { merge }),
      ...(deploy === undefined ? {} : { deploy }),
    };
  }
  return repos;
}

/** A repository's merge command; one with no usable command is reported and left out, so `teamrig merge` pushes the branch. */
function parseMerge(read: ConfigReader, raw: unknown, path: string): MergeConfig | undefined {
  const entry = read.objectItem(raw, path);
  if (entry === undefined) {
    return undefined;
  }
  const command = read.stringListItem(entry['command'], `${path}.command`, HOOK_ARGV_MAX_ITEMS);
  const remote = read.string(entry, 'remote', path, DEFAULT_MERGE_REMOTE, isRemoteName);
  const checks = read.string(entry, 'checks', path, DEFAULT_MERGE_CHECKS, oneOf(MERGE_CHECKS));
  return command === undefined ? undefined : { command, remote, checks: isMergeChecks(checks) ? checks : DEFAULT_MERGE_CHECKS };
}

/** The values `merge.checks` takes. */
const MERGE_CHECKS: readonly MergeChecks[] = ['full', 'changed'];

function isMergeChecks(value: string): value is MergeChecks {
  return MERGE_CHECKS.some((checks) => checks === value);
}

/** A git remote's name, as `git remote add` takes it; it never starts with `-`, so git cannot read it as an option. */
const isRemoteName: Check<string> = (name) =>
  /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && !name.includes('..') ? undefined : 'expected a git remote name: letters, digits, ., _ or -, from a letter or digit, without ..';

/** A program's arguments in a deploy or merge hook, and the deploy hooks of one kind, at most. */
const HOOK_ARGV_MAX_ITEMS = 64;
const DEPLOY_HOOKS_MAX_ITEMS = 16;

/** A repository's deploy block; one with no usable command is reported and left out, so the repository is not deployed. */
function parseDeploy(read: ConfigReader, raw: unknown, path: string): DeployConfig | undefined {
  const entry = read.objectItem(raw, path);
  if (entry === undefined) {
    return undefined;
  }
  const command = read.stringListItem(entry['command'], `${path}.command`, HOOK_ARGV_MAX_ITEMS);
  if (command === undefined) {
    return undefined;
  }
  const dependencyInstall = entry['dependencyInstall'] === undefined ? undefined : read.stringListItem(entry['dependencyInstall'], `${path}.dependencyInstall`, HOOK_ARGV_MAX_ITEMS);
  reportRenamedKey(read, entry, path, 'gates', 'checks');
  return {
    targets: read.stringList(entry, 'targets', path, [], isDeliveryName),
    checks: read.list(entry, 'checks', path, [], (value, itemPath) => parseDeployCheck(read, value, itemPath), DEPLOY_HOOKS_MAX_ITEMS),
    ...(dependencyInstall === undefined ? {} : { dependencyInstall }),
    afterPull: read.list(entry, 'afterPull', path, [], (value, itemPath) => read.stringListItem(value, itemPath, HOOK_ARGV_MAX_ITEMS), DEPLOY_HOOKS_MAX_ITEMS),
    command,
  };
}

/** One check of a deploy; one with a bad name or no usable command is reported and left out. */
function parseDeployCheck(read: ConfigReader, value: unknown, path: string): DeployCheckConfig | undefined {
  const entry = read.objectItem(value, path);
  if (entry === undefined) {
    return undefined;
  }
  const name = read.stringItem(entry['name'], `${path}.name`, isDeliveryName);
  const command = read.stringListItem(entry['command'], `${path}.command`, HOOK_ARGV_MAX_ITEMS);
  return name === undefined || command === undefined ? undefined : { name, command };
}

/**
 * The host lock and a queued step's limits; a step longer than the lock less its margin is cut to fit, so it never
 * outlives its lock, and a small step's limit longer than a step's is cut to it.
 */
function parseQueue(read: ConfigReader, raw: JsonRecord): QueueConfig {
  const path = 'delivery.queue';
  const lockPath = read.optionalString(raw, 'lockPath', path, isPathText);
  const lockTtlMinutes = read.integer(raw, 'lockTtlMinutes', path, DEFAULT_QUEUE.lockTtlMinutes, CONFIG_LIMITS.queueLockTtlMinutes);
  const longest = lockTtlMinutes - QUEUE_TTL_MARGIN_MINUTES;
  const maxRunMinutes = read.integer(raw, 'maxRunMinutes', path, Math.min(DEFAULT_QUEUE.maxRunMinutes, longest), CONFIG_LIMITS.queueMaxRunMinutes);
  if (maxRunMinutes > longest) {
    read.report(`${path}.maxRunMinutes`, `must be at most lockTtlMinutes less ${QUEUE_TTL_MARGIN_MINUTES} (${longest})`);
  }
  const longestRun = Math.min(maxRunMinutes, longest);
  const smallMaxRunMinutes = read.integer(raw, 'smallMaxRunMinutes', path, Math.min(DEFAULT_QUEUE.smallMaxRunMinutes, longestRun), CONFIG_LIMITS.queueSmallMaxRunMinutes);
  if (smallMaxRunMinutes > longestRun) {
    read.report(`${path}.smallMaxRunMinutes`, `must be at most maxRunMinutes (${longestRun})`);
  }
  const admission = read.string(raw, 'admission', path, DEFAULT_QUEUE.admission, oneOf(ADMISSION_MODES));
  const stepKind = (value: unknown, itemPath: string): StepKind | undefined => {
    const text = read.stringItem(value, itemPath, oneOf(STEP_KINDS));
    return text !== undefined && isStepKind(text) ? text : undefined;
  };
  return {
    ...(lockPath === undefined ? {} : { lockPath }),
    lockTtlMinutes,
    maxRunMinutes: longestRun,
    smallMaxRunMinutes: Math.min(smallMaxRunMinutes, longestRun),
    waitMinutes: read.integer(raw, 'waitMinutes', path, DEFAULT_QUEUE.waitMinutes, CONFIG_LIMITS.queueWaitMinutes),
    memorySampleSeconds: read.integer(raw, 'memorySampleSeconds', path, DEFAULT_QUEUE.memorySampleSeconds, CONFIG_LIMITS.queueMemorySampleSeconds),
    memoryFloorMb: read.integer(raw, 'memoryFloorMb', path, DEFAULT_QUEUE.memoryFloorMb, CONFIG_LIMITS.queueMemoryFloorMb),
    smallReserveMb: read.integer(raw, 'smallReserveMb', path, DEFAULT_QUEUE.smallReserveMb, CONFIG_LIMITS.queueSmallReserveMb),
    heavyReserveMb: read.integer(raw, 'heavyReserveMb', path, DEFAULT_QUEUE.heavyReserveMb, CONFIG_LIMITS.queueHeavyReserveMb),
    admission: isAdmissionMode(admission) ? admission : DEFAULT_QUEUE.admission,
    agingMinutes: read.integer(raw, 'agingMinutes', path, DEFAULT_QUEUE.agingMinutes, CONFIG_LIMITS.queueAgingMinutes),
    memoryPassMinutes: read.integer(raw, 'memoryPassMinutes', path, DEFAULT_QUEUE.memoryPassMinutes, CONFIG_LIMITS.queueMemoryPassMinutes),
    perSessionRunning: read.integer(raw, 'perSessionRunning', path, DEFAULT_QUEUE.perSessionRunning, CONFIG_LIMITS.queuePerSessionRunning),
    maxHeavyParallel: read.integer(raw, 'maxHeavyParallel', path, DEFAULT_QUEUE.maxHeavyParallel, CONFIG_LIMITS.queueMaxHeavyParallel),
    maxSmallParallel: read.integer(raw, 'maxSmallParallel', path, DEFAULT_QUEUE.maxSmallParallel, CONFIG_LIMITS.queueMaxSmallParallel),
    heavyIdleCpuPct: read.integer(raw, 'heavyIdleCpuPct', path, DEFAULT_QUEUE.heavyIdleCpuPct, CONFIG_LIMITS.queueHeavyIdleCpuPct),
    busyIdleCpuPct: read.integer(raw, 'busyIdleCpuPct', path, DEFAULT_QUEUE.busyIdleCpuPct, CONFIG_LIMITS.queueBusyIdleCpuPct),
    cpuWaitMinutes: read.integer(raw, 'cpuWaitMinutes', path, DEFAULT_QUEUE.cpuWaitMinutes, CONFIG_LIMITS.queueCpuWaitMinutes),
    allCoreKinds: read.list(raw, 'allCoreKinds', path, DEFAULT_QUEUE.allCoreKinds, stepKind, STEP_KINDS.length),
    waitOnAfter: read.boolean(raw, 'waitOnAfter', path, DEFAULT_QUEUE.waitOnAfter),
    afterAlertMinutes: read.integer(raw, 'afterAlertMinutes', path, DEFAULT_QUEUE.afterAlertMinutes, CONFIG_LIMITS.queueAfterAlertMinutes),
  };
}

/** The budget block; a key of the account's week it leaves unset is `above`'s, the team above's (`AccountBudget`). */
function parseBudget(read: ConfigReader, raw: JsonRecord, sessions: readonly string[], above: AccountBudget | undefined): BudgetConfig {
  const path = 'budget';
  const defaults = DEFAULT_BUDGET;
  const targetPct = read.number(raw, 'targetPct', path, defaults.targetPct, CONFIG_LIMITS.budgetTargetPct);
  const reservePct = read.number(raw, 'reservePct', path, defaults.reservePct, CONFIG_LIMITS.budgetReservePct);
  if (targetPct + reservePct > 100) {
    read.report(`${path}.reservePct`, `with targetPct it passes 100% of the week (${targetPct} + ${reservePct})`);
  }
  const stated = read.optionalString(raw, 'account', path, shortLine(BUDGET_ACCOUNT_MAX_LENGTH));
  // The team above's keys describe its account's week: a team that names another account takes none of them.
  const inherited = stated === undefined || stated === above?.account ? above : undefined;
  const account = stated ?? inherited?.account;
  const accountLead = read.optionalString(raw, 'accountLead', path, isSessionName) ?? inherited?.accountLead;
  const weeklyLimitW = read.optionalInteger(raw, 'weeklyLimitW', path, CONFIG_LIMITS.weeklyLimitW) ?? inherited?.weeklyLimitW;
  const pinned = read.boolean(raw, 'pinRateToLimit', path, inherited?.pinRateToLimit ?? defaults.pinRateToLimit);
  if (pinned && weeklyLimitW === undefined) {
    read.report(`${path}.pinRateToLimit`, 'needs budget.weeklyLimitW, the rate it pins the week to');
  }
  const pinRateToLimit = pinned && weeklyLimitW !== undefined;
  const part = read.number(raw, 'homePartPct', path, inherited?.homePartPct ?? defaults.homePartPct, CONFIG_LIMITS.budgetHomePartPct);
  if (part < 100 && !pinRateToLimit) {
    read.report(`${path}.homePartPct`, 'needs budget.pinRateToLimit, since the status line counts every home of the account');
  }
  const homePartPct = pinRateToLimit ? part : 100;
  const extraWPerUsd = read.optionalInteger(raw, 'extraWPerUsd', path, CONFIG_LIMITS.extraWPerUsd) ?? inherited?.extraWPerUsd;
  const reset = parseBudgetReset(read, raw) ?? inherited?.reset;
  const resets = raw['resets'] === undefined ? (inherited?.resets ?? defaults.resets) : parseResetStocks(read, raw, defaults.resets);
  const modelWeights =
    raw['modelWeights'] === undefined ? (inherited?.modelWeights ?? defaults.modelWeights) : parseModelWeights(read, raw, defaults.modelWeights);
  const why = "the team's daily budget is the pace, recomputed at every reading from what is left of the week";
  read.dropped(raw, 'dailyPct', path, why);
  read.dropped(raw, 'maxDailyPct', path, why);
  const overAction = read.string(raw, 'overAction', path, defaults.overAction, oneOf(OVER_ACTIONS));
  const escalate = read.string(raw, 'escalate', path, defaults.escalate, oneOf(ESCALATIONS));
  const weekTrim = read.string(raw, 'weekTrim', path, defaults.weekTrim, oneOf(WEEK_TRIMS));
  const weekTrimDefault = read.string(raw, 'weekTrimDefault', path, defaults.weekTrimDefault, oneOf(WEEK_TRIM_DEFAULTS));
  const quietHours = parseQuietHours(read, raw);
  const statusSnapshotDir = read.optionalString(raw, 'statusSnapshotDir', path);
  return {
    enabled: read.boolean(raw, 'enabled', path, inherited?.enabled ?? defaults.enabled),
    ...(account === undefined ? {} : { account }),
    ...(accountLead === undefined ? {} : { accountLead }),
    ...(weeklyLimitW === undefined ? {} : { weeklyLimitW }),
    pinRateToLimit,
    homePartPct,
    subagentWeight: read.number(raw, 'subagentWeight', path, inherited?.subagentWeight ?? defaults.subagentWeight, CONFIG_LIMITS.subagentWeight),
    modelWeights,
    ...(extraWPerUsd === undefined ? {} : { extraWPerUsd }),
    ...(reset === undefined ? {} : { reset }),
    resets,
    targetPct,
    reservePct,
    shareFloorPct: read.integer(raw, 'shareFloorPct', path, defaults.shareFloorPct, CONFIG_LIMITS.shareFloorPct),
    paceEndHoursBeforeReset: read.number(raw, 'paceEndHoursBeforeReset', path, defaults.paceEndHoursBeforeReset, CONFIG_LIMITS.paceEndHoursBeforeReset),
    sessions: parseSessionBudgets(read, read.section(raw, 'sessions', path), sessions),
    pauseByPriority: read.boolean(raw, 'pauseByPriority', path, defaults.pauseByPriority),
    warnAtPct: read.list(
      raw,
      'warnAtPct',
      path,
      defaults.warnAtPct,
      (value, itemPath) => read.numberItem(value, itemPath, { min: CONFIG_LIMITS.warnAtPct.itemMin, max: CONFIG_LIMITS.warnAtPct.itemMax }),
      CONFIG_LIMITS.warnAtPct.maxItems,
    ),
    fiveHourWarnPct: read.number(raw, 'fiveHourWarnPct', path, defaults.fiveHourWarnPct, CONFIG_LIMITS.budgetFiveHourWarnPct),
    paceTolerancePct: read.number(raw, 'paceTolerancePct', path, defaults.paceTolerancePct, CONFIG_LIMITS.paceTolerancePct),
    overAction: isOverAction(overAction) ? overAction : defaults.overAction,
    escalate: isEscalation(escalate) ? escalate : defaults.escalate,
    weekTrim: isWeekTrimMode(weekTrim) ? weekTrim : defaults.weekTrim,
    weekTrimDefault: isWeekTrimDefault(weekTrimDefault) ? weekTrimDefault : defaults.weekTrimDefault,
    ...(quietHours === undefined ? {} : { quietHours }),
    lift: parseBudgetLift(read, read.section(raw, 'lift', path)),
    ...(statusSnapshotDir === undefined ? {} : { statusSnapshotDir }),
    maxBytesPerHook: read.integer(raw, 'maxBytesPerHook', path, defaults.maxBytesPerHook, CONFIG_LIMITS.maxBytesPerHook),
  };
}

/** `budget.reset`: both keys, or nothing (a reset read from the status line). */
function parseBudgetReset(read: ConfigReader, raw: JsonRecord): BudgetReset | undefined {
  const path = 'budget.reset';
  if (raw['reset'] === undefined) {
    return undefined;
  }
  const section = read.objectItem(raw['reset'], path);
  if (section === undefined) {
    return undefined;
  }
  const weekday = read.requiredString(section, 'weekday', path, oneOf(WEEKDAYS));
  const timeUtc = read.requiredString(section, 'timeUtc', path, isUtcTime);
  return isWeekday(weekday) && timeUtc !== '' ? { weekday, timeUtc } : undefined;
}

/** A reset grant's note: one short line, such as where it came from. */
const RESET_NOTE_MAX_LENGTH = 100;

/** A UTC minute as YYYY-MM-DD HH:MM, a real day and time. */
const isUtcMinute: Check<string> = (text) =>
  /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(text) && parseUtcDeadline(text) !== undefined ? undefined : 'expected a UTC time as YYYY-MM-DD HH:MM';

/** `budget.resets`: each grant read whole, or dropped with its issues; more uses than the grant holds is an issue. */
function parseResetStocks(read: ConfigReader, raw: JsonRecord, fallback: readonly ResetStock[]): readonly ResetStock[] {
  return read.list(raw, 'resets', 'budget', fallback, (value, itemPath) => parseResetStock(read, value, itemPath), CONFIG_LIMITS.budgetResets.maxItems);
}

function parseResetStock(read: ConfigReader, value: unknown, path: string): ResetStock | undefined {
  const section = read.objectItem(value, path);
  if (section === undefined) {
    return undefined;
  }
  const issues = read.issues.length;
  const kind = read.requiredString(section, 'kind', path, oneOf(RESET_KINDS));
  const count = read.optionalInteger(section, 'count', path, CONFIG_LIMITS.budgetResetCount);
  if (section['count'] === undefined) {
    read.report(`${path}.count`, 'is required');
  }
  // Another account never expires (types.ts RESET_KINDS), so an expiry on one is a mistake worth naming.
  const expiresUtc = kind === 'account' ? undefined : read.requiredString(section, 'expiresUtc', path, isUtcMinute);
  if (kind === 'account' && section['expiresUtc'] !== undefined) {
    read.report(`${path}.expiresUtc`, 'is not for kind account: another account never expires, each comes back a week after its use');
  }
  const usedUtc = read.stringList(section, 'usedUtc', path, [], isUtcMinute, CONFIG_LIMITS.budgetResetCount.max);
  const note = read.optionalString(section, 'note', path, shortLine(RESET_NOTE_MAX_LENGTH));
  if (count !== undefined && usedUtc.length > count) {
    read.report(`${path}.usedUtc`, `lists ${usedUtc.length} uses of a grant of ${count}`);
  }
  if (read.issues.length > issues || count === undefined) {
    return undefined;
  }
  const base = { count, usedUtc, ...(note === undefined ? {} : { note }) };
  if (kind === 'account') {
    return { kind, ...base };
  }
  return isExpiringResetKind(kind) && expiresUtc !== undefined ? { kind, expiresUtc, ...base } : undefined;
}

/** A model prefix: one short line, as model ids are. */
const MODEL_PREFIX_MAX_LENGTH = 60;

/** `budget.modelWeights`: each entry read whole, or dropped with its issues; a model listed twice is an issue. */
function parseModelWeights(read: ConfigReader, raw: JsonRecord, fallback: readonly ModelWeight[]): readonly ModelWeight[] {
  const weights = read.list(raw, 'modelWeights', 'budget', fallback, (value, itemPath) => parseModelWeight(read, value, itemPath), CONFIG_LIMITS.budgetModelWeights.maxItems);
  const seen = new Set<string>();
  weights.forEach((entry, index) => {
    if (seen.has(entry.model)) {
      read.report(`budget.modelWeights[${index}].model`, `lists ${entry.model} a second time`);
    }
    seen.add(entry.model);
  });
  return weights;
}

function parseModelWeight(read: ConfigReader, value: unknown, path: string): ModelWeight | undefined {
  const section = read.objectItem(value, path);
  if (section === undefined) {
    return undefined;
  }
  const issues = read.issues.length;
  const model = read.requiredString(section, 'model', path, shortLine(MODEL_PREFIX_MAX_LENGTH));
  const weight = read.optionalNumber(section, 'weight', path, CONFIG_LIMITS.modelWeight);
  if (section['weight'] === undefined) {
    read.report(`${path}.weight`, 'is required');
  }
  return read.issues.length > issues || weight === undefined ? undefined : { model, weight };
}

/** `budget.quietHours`: a start, an end and the action, or nothing. */
function parseQuietHours(read: ConfigReader, raw: JsonRecord): QuietHours | undefined {
  const path = 'budget.quietHours';
  if (raw['quietHours'] === undefined) {
    return undefined;
  }
  const section = read.objectItem(raw['quietHours'], path);
  if (section === undefined) {
    return undefined;
  }
  const startUtc = read.requiredString(section, 'startUtc', path, isUtcTime);
  const endUtc = read.requiredString(section, 'endUtc', path, isUtcTime);
  const action = read.requiredString(section, 'action', path, oneOf(OVER_ACTIONS));
  if (startUtc === '' || endUtc === '' || !isOverAction(action)) {
    return undefined;
  }
  if (startUtc === endUtc) {
    read.report(`${path}.endUtc`, 'is the start time; quiet hours need a start and a different end');
    return undefined;
  }
  const paceWeight = read.optionalNumber(section, 'paceWeight', path, CONFIG_LIMITS.quietPaceWeight);
  return { startUtc, endUtc, action, ...(paceWeight === undefined ? {} : { paceWeight }) };
}

/** `budget.lift`: the highest stop % of a lift, and of the reserve release; the reserve bound is never below the other. */
function parseBudgetLift(read: ConfigReader, raw: JsonRecord): BudgetLiftConfig {
  const path = 'budget.lift';
  const defaults = DEFAULT_BUDGET.lift;
  const maxStopPct = read.number(raw, 'maxStopPct', path, defaults.maxStopPct, CONFIG_LIMITS.liftMaxStopPct);
  const reserveStopPct = read.number(raw, 'reserveStopPct', path, defaults.reserveStopPct, CONFIG_LIMITS.liftReserveStopPct);
  if (reserveStopPct < maxStopPct) {
    read.report(`${path}.reserveStopPct`, `is below maxStopPct (${reserveStopPct} < ${maxStopPct})`);
    return { maxStopPct, reserveStopPct: maxStopPct };
  }
  return { maxStopPct, reserveStopPct };
}

/** `budget.sessions`: a share for sessions on the team. */
function parseSessionBudgets(read: ConfigReader, raw: JsonRecord, sessions: readonly string[]): Record<string, SessionBudget> {
  const budgets: Record<string, SessionBudget> = {};
  for (const [id, value] of Object.entries(raw)) {
    const path = `budget.sessions.${id}`;
    const entry = read.objectItem(value, path);
    if (entry === undefined) {
      continue;
    }
    if (!sessions.includes(id)) {
      read.report(path, 'is not one of the sessions');
      continue;
    }
    read.dropped(entry, 'dailyPct', path, "a session's daily budget is its part of the team's, by its share and queued work");
    budgets[id] = { share: read.number(entry, 'share', path, DEFAULT_SESSION_SHARE, CONFIG_LIMITS.sessionShare) };
  }
  return budgets;
}

/** A check that takes only the listed words. */
function oneOf(words: readonly string[]): Check<string> {
  return (value) => (words.includes(value) ? undefined : `expected one of ${words.join(', ')}`);
}

/** One recorded rule conflict: each field one line within its bound, the rule a core rule's key. */
function parseRuleConflict(read: ConfigReader, value: unknown, path: string): RuleConflict | undefined {
  const conflict = read.objectItem(value, path);
  if (conflict === undefined) {
    return undefined;
  }
  const before = read.issues.length;
  const file = read.requiredString(conflict, 'file', path, shortLine(RULE_CONFLICT_LIMITS.fileMaxLength));
  const text = read.requiredString(conflict, 'text', path, shortLine(RULE_CONFLICT_LIMITS.textMaxLength));
  const rule = read.requiredString(conflict, 'rule', path, oneOf(CORE_RULE_KEYS));
  const wins = read.requiredString(conflict, 'wins', path, oneOf(CONFLICT_WINNERS));
  const reason = read.optionalString(conflict, 'reason', path, shortLine(RULE_CONFLICT_LIMITS.reasonMaxLength));
  if (read.issues.length !== before || !isCoreRuleKey(rule) || !isConflictWinner(wins)) {
    return undefined;
  }
  return { file, text, rule, wins, ...(reason === undefined ? {} : { reason }) };
}

function parseRegister(read: ConfigReader, raw: JsonRecord): RegisterConfig {
  const path = 'register';
  const defaults = DEFAULT_REGISTER;
  const check = read.section(raw, 'check', path);
  const review = read.section(raw, 'review', path);
  if (raw[RENAMED_PRIORITIES_KEY] !== undefined) {
    read.report(`${path}.${RENAMED_PRIORITIES_KEY}`, `was renamed: use ${path}.priorities`);
  }
  const priorities = read.list(raw, 'priorities', path, defaults.priorities, (value, itemPath) => parsePriority(read, value, itemPath));
  if (priorities.length === 0) {
    read.report(`${path}.priorities`, 'needs at least one priority');
  }
  if (new Set(priorities.map((priority) => priority.id)).size !== priorities.length) {
    read.report(`${path}.priorities`, 'uses a priority id more than once');
  }
  const goalPattern = read.optionalString(raw, 'goalPattern', path, isValidRegex);
  const verifyGate = read.string(raw, 'verifyGate', path, defaults.verifyGate, oneOf(VERIFY_GATES));
  const goals = read.string(raw, 'goals', path, defaults.goals, oneOf(GOALS_MODES));
  const reviewMode = read.string(review, 'mode', `${path}.review`, defaults.review.mode, oneOf(REVIEW_MODES));
  const register: RegisterConfig = {
    ownerSource: read.string(raw, 'ownerSource', path, defaults.ownerSource, isSessionName),
    priorities: priorities.length === 0 ? defaults.priorities : priorities,
    goals: isGoalsMode(goals) ? goals : defaults.goals,
    maxTitle: read.integer(raw, 'maxTitle', path, defaults.maxTitle, { min: 20, max: 1_000 }),
    maxText: read.integer(raw, 'maxText', path, defaults.maxText, { min: 20, max: 5_000 }),
    secretPatterns: read.stringList(raw, 'secretPatterns', path, defaults.secretPatterns, isValidRegex),
    requireDescription: read.boolean(raw, 'requireDescription', path, defaults.requireDescription),
    raiseWaitedOn: read.boolean(raw, 'raiseWaitedOn', path, defaults.raiseWaitedOn),
    similarThreshold: read.number(raw, 'similarThreshold', path, defaults.similarThreshold, CONFIG_LIMITS.registerSimilarThreshold),
    requireEvidenceOnDone: read.boolean(raw, 'requireEvidenceOnDone', path, defaults.requireEvidenceOnDone),
    requireSkillOnDone: read.boolean(raw, 'requireSkillOnDone', path, defaults.requireSkillOnDone),
    requireNoteOn: read.list(
      raw,
      'requireNoteOn',
      path,
      defaults.requireNoteOn,
      (value, itemPath) => parseStatus(read, value, itemPath),
      CONFIG_LIMITS.requireNoteOn.maxItems,
    ),
    requireFollowupsOn: read.list(
      raw,
      'requireFollowupsOn',
      path,
      defaults.requireFollowupsOn,
      (value, itemPath) => parseStatusAmong(read, value, itemPath, FOLLOWUP_STATUSES),
      CONFIG_LIMITS.requireFollowupsOn.maxItems,
    ),
    autoArchive: read.boolean(raw, 'autoArchive', path, defaults.autoArchive),
    leaderDigest: read.boolean(raw, 'leaderDigest', path, defaults.leaderDigest),
    requireProofOnVerifying: read.boolean(raw, 'requireProofOnVerifying', path, defaults.requireProofOnVerifying),
    requireDecisionCard: read.boolean(raw, 'requireDecisionCard', path, defaults.requireDecisionCard),
    verifyGate: isVerifyGate(verifyGate) ? verifyGate : defaults.verifyGate,
    maxVerifying: read.integer(raw, 'maxVerifying', path, defaults.maxVerifying, CONFIG_LIMITS.maxVerifying),
    maxReparks: read.integer(raw, 'maxReparks', path, defaults.maxReparks, CONFIG_LIMITS.maxReparks),
    check: {
      staleAfterHours: read.integer(check, 'staleAfterHours', `${path}.check`, defaults.check.staleAfterHours, { min: 1 }),
      notPickedUpAfterHours: read.integer(check, 'notPickedUpAfterHours', `${path}.check`, defaults.check.notPickedUpAfterHours, { min: 1 }),
      blockerOpenAfterHours: read.integer(check, 'blockerOpenAfterHours', `${path}.check`, defaults.check.blockerOpenAfterHours, { min: 1 }),
      prioritySkipAfterHours: read.integer(check, 'prioritySkipAfterHours', `${path}.check`, defaults.check.prioritySkipAfterHours, { min: 1 }),
      caseDraftAfterHours: read.integer(check, 'caseDraftAfterHours', `${path}.check`, defaults.check.caseDraftAfterHours, { min: 1 }),
      maxSelfMadePerDay: read.integer(check, 'maxSelfMadePerDay', `${path}.check`, defaults.check.maxSelfMadePerDay, CONFIG_LIMITS.maxSelfMadePerDay),
      goalProgressDays: read.integer(check, 'goalProgressDays', `${path}.check`, defaults.check.goalProgressDays, CONFIG_LIMITS.goalProgressDays),
      overSizeMultiple: read.number(check, 'overSizeMultiple', `${path}.check`, defaults.check.overSizeMultiple, CONFIG_LIMITS.overSizeMultiple),
      leftoverBranches: read.integer(check, 'leftoverBranches', `${path}.check`, defaults.check.leftoverBranches, CONFIG_LIMITS.leftoverBranches),
      weekLengthDays: read.integer(check, 'weekLengthDays', `${path}.check`, defaults.check.weekLengthDays, { min: 1, max: 31 }),
      stopgapFiles: read.stringList(
        check,
        'stopgapFiles',
        `${path}.check`,
        defaults.check.stopgapFiles,
        shortLine(CONFIG_LIMITS.stopgapFiles.maxLength, (value) => (value.trim() === '' ? 'expected a path' : undefined)),
        CONFIG_LIMITS.stopgapFiles.maxItems,
      ),
    },
    review: {
      mode: isReviewMode(reviewMode) ? reviewMode : defaults.review.mode,
      requireOn: read.list(
        review,
        'requireOn',
        `${path}.review`,
        defaults.review.requireOn,
        (value, itemPath) => parseStatusAmong(read, value, itemPath, REVIEW_STATUSES),
        CONFIG_LIMITS.reviewRequireOn.maxItems,
      ),
      criticalOwners: read.stringList(review, 'criticalOwners', `${path}.review`, defaults.review.criticalOwners, isSessionName, CONFIG_LIMITS.criticalOwners.maxItems),
      hintPattern: read.string(review, 'hintPattern', `${path}.review`, defaults.review.hintPattern, isValidRegex),
    },
  };
  return goalPattern === undefined ? register : { ...register, goalPattern };
}

function parsePriority(read: ConfigReader, value: unknown, path: string): PriorityConfig | undefined {
  const priority = read.objectItem(value, path);
  if (priority === undefined) {
    return undefined;
  }
  const before = read.issues.length;
  const id = read.integer(priority, 'id', path, 0, { min: 1, max: 99 });
  const name = read.requiredString(priority, 'name', path);
  if (priority['id'] === undefined) {
    read.report(`${path}.id`, 'is required');
  }
  return read.issues.length === before ? { id, name } : undefined;
}

function parseStatus(read: ConfigReader, value: unknown, path: string): TaskStatus | undefined {
  if (isTaskStatus(value)) {
    return value;
  }
  const hint = value === LEGACY_WAITING_STATUS ? ` (${LEGACY_WAITING_HINT})` : '';
  read.report(path, `expected one of ${TASK_STATUSES.join(', ')}, got ${describe(value)}${hint}`);
  return undefined;
}

/** A status a key accepts only some of, such as the statuses `--followups` may be given with. */
function parseStatusAmong(read: ConfigReader, value: unknown, path: string, allowed: readonly TaskStatus[]): TaskStatus | undefined {
  if (typeof value === 'string' && allowed.some((status) => status === value)) {
    return parseStatus(read, value, path);
  }
  read.report(path, `expected one of ${allowed.join(', ')}, got ${describe(value)}`);
  return undefined;
}

function parseChanges(read: ConfigReader, raw: JsonRecord): ChangesConfig {
  const known = `one of ${CHANGE_SOURCE_IDS.join(', ')}`;
  const sources = read.stringList(raw, 'sources', 'changes', DEFAULT_CHANGES.sources, (id) => (isChangeSourceId(id) ? undefined : known), CHANGE_SOURCE_IDS.length);
  return { sources: [...new Set(sources.filter(isChangeSourceId))] };
}

/** `levels`: a refused `names` is reported and reads as the default, so the output keeps its labels. */
function parseLevels(read: ConfigReader, raw: JsonRecord): LevelsConfig {
  return { names: readLevelNamesSetting(read, raw['names'], 'levels.names') ?? DEFAULT_LEVELS.names };
}

function parseExec(read: ConfigReader, raw: JsonRecord): ExecConfig {
  const path = 'exec';
  const webhookEnv = read.optionalString(raw, 'webhookEnv', path, ENV_VARIABLE);
  return {
    path: read.stringList(raw, 'path', path, DEFAULT_EXEC.path, shortLine(CONFIG_LIMITS.execPath.maxLength, EXEC_DIRECTORY), CONFIG_LIMITS.execPath.maxItems),
    ...(webhookEnv === undefined ? {} : { webhookEnv }),
  };
}

/**
 * Why `ui.path` is no longer read (T5129): `teamrig ui` starts only the released UI, held to its pin, so no config key
 * makes it run a script of its own; the configuration page says the same.
 */
export const UI_PATH_DROPPED = 'teamrig ui starts only the released UI; run a UI build of your own with npm run ui:dev in teamrig-pane';

/** `ui`: a bad mode keeps the default, the UI in the terminal it is run in; `path`, which it replaced, is reported until deleted. */
function parseUi(read: ConfigReader, raw: JsonRecord): UiConfig {
  read.dropped(raw, 'path', 'ui', UI_PATH_DROPPED);
  const named = read.string(raw, 'mode', 'ui', DEFAULT_UI.mode, oneOf(UI_MODES));
  return { mode: isUiMode(named) ? named : DEFAULT_UI.mode };
}

/** `autoUpdate`: a channel that is none of the release channels suggests nothing. */
function parseAutoUpdate(read: ConfigReader, raw: JsonRecord): AutoUpdateConfig {
  const named = read.optionalString(raw, 'suggestedChannel', 'autoUpdate', oneOf(UPDATE_CHANNELS));
  return isUpdateChannel(named) ? { suggestedChannel: named } : {};
}

/** A pin's key id: the name the adapter gives the key, one word, so a challenge names it plainly. */
const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

const keyIdCheck: Check<string> = (value) => (KEY_ID.test(value) ? undefined : 'expected letters, digits and . _ : - (at most 128)');

/**
 * `owner`: a bad adapter keeps none, so no act asks for a proof nobody can give; a bad pin is dropped, so no proof
 * verifies by a key the owner did not enrol, and a key id pinned twice is an issue, since the verifier would pick one.
 */
function parseOwner(read: ConfigReader, raw: JsonRecord): OwnerConfig {
  const path = 'owner.proof';
  const proof = read.section(raw, 'proof', 'owner');
  const defaults = DEFAULT_OWNER.proof;
  const named = read.string(proof, 'adapter', path, defaults.adapter, oneOf(OWNER_PROOF_ADAPTERS));
  const pins = read.list(proof, 'pins', path, defaults.pins, (value, itemPath) => parsePin(read, value, itemPath), CONFIG_LIMITS.ownerProofPins.maxItems);
  const seen = new Set<string>();
  for (const pin of pins) {
    if (seen.has(pin.keyId)) read.report(`${path}.pins`, `pins the key id ${describe(pin.keyId)} twice`);
    seen.add(pin.keyId);
  }
  return {
    proof: {
      adapter: isOwnerProofAdapterId(named) ? named : defaults.adapter,
      ttlSeconds: read.integer(proof, 'ttlSeconds', path, defaults.ttlSeconds, CONFIG_LIMITS.ownerProofTtlSeconds),
      pins,
    },
  };
}

function parsePin(read: ConfigReader, value: unknown, itemPath: string): PinnedKey | undefined {
  const item = read.objectItem(value, itemPath);
  if (item === undefined) return undefined;
  // requiredString reads a missing or bad field as '', each with its issue.
  const keyId = read.requiredString(item, 'keyId', itemPath, keyIdCheck);
  const named = read.requiredString(item, 'algorithm', itemPath, oneOf(SIGNATURE_ALGORITHMS));
  const publicKeyPem = read.requiredString(item, 'publicKeyPem', itemPath);
  if (keyId === '' || publicKeyPem === '' || !isSignatureAlgorithm(named)) return undefined;
  const problem = pinKeyProblem(publicKeyPem, named);
  if (problem !== undefined) {
    read.report(`${itemPath}.publicKeyPem`, problem);
    return undefined;
  }
  return { keyId, algorithm: named, publicKeyPem };
}

function parseAlerts(read: ConfigReader, raw: JsonRecord): AlertsConfig {
  const path = 'alerts';
  const pageWebhookEnv = read.optionalString(raw, 'pageWebhookEnv', path, ENV_VARIABLE);
  const pageWebhookFile = read.optionalString(raw, 'pageWebhookFile', path, isAbsoluteFile);
  const pageWebhookKey = read.optionalString(raw, 'pageWebhookKey', path, SECRET_KEY);
  // A bad file is already reported; a key with no file at all is its own mistake.
  if (pageWebhookKey !== undefined && raw['pageWebhookFile'] === undefined) {
    read.report(`${path}.pageWebhookKey`, 'needs alerts.pageWebhookFile, the file it reads the key from');
  }
  return {
    persistentFailureHours: read.integer(raw, 'persistentFailureHours', path, DEFAULT_ALERTS.persistentFailureHours, CONFIG_LIMITS.persistentFailureHours),
    ...(pageWebhookEnv === undefined ? {} : { pageWebhookEnv }),
    ...(pageWebhookFile === undefined ? {} : { pageWebhookFile }),
    ...(pageWebhookKey === undefined || pageWebhookFile === undefined ? {} : { pageWebhookKey }),
  };
}

function parseContextFiles(read: ConfigReader, raw: JsonRecord): ContextFilesConfig {
  const path = 'contextFiles';
  const defaults = DEFAULT_CONTEXT_FILES;
  return {
    maxClaudeMdChars: read.integer(raw, 'maxClaudeMdChars', path, defaults.maxClaudeMdChars, CONFIG_LIMITS.claudeMdChars),
    maxMemoryIndexChars: read.integer(raw, 'maxMemoryIndexChars', path, defaults.maxMemoryIndexChars, CONFIG_LIMITS.memoryIndexChars),
    maxSkillListingChars: read.integer(raw, 'maxSkillListingChars', path, defaults.maxSkillListingChars, CONFIG_LIMITS.skillListingChars),
    maxSessionListsChars: read.integer(raw, 'maxSessionListsChars', path, defaults.maxSessionListsChars, CONFIG_LIMITS.sessionListsChars),
  };
}

function parseMemory(read: ConfigReader, raw: JsonRecord): MemoryConfig {
  const path = 'memory';
  return {
    auditDays: read.integer(raw, 'auditDays', path, DEFAULT_MEMORY.auditDays, CONFIG_LIMITS.memoryAuditDays),
    procedureReads: read.integer(raw, 'procedureReads', path, DEFAULT_MEMORY.procedureReads, CONFIG_LIMITS.memoryProcedureReads),
  };
}

// The model and effort range rules (T391, slice P2a) live in two stores: the user's own policy file, holding rules for
// every team of that person, and the team config's `policy` block, holding the project's and its areas' rules. Both
// are read here, by one parser, so a rule means the same in either; the stores differ only in that a team rule may
// name an area. The reader sits in this file rather than beside the range code so a hook loading the config loads no
// more files (hook-guard-closure.test.ts holds that count).

/** Past this many rules a store is refused: a range is a handful of rules, so more is a mistake, not a need. */
export const MAX_POLICY_RULES = 100;

const POLICY_RULE_KEYS = ['kind', 'model', 'effort'] as const;
const POLICY_MODEL_KEYS = ['lowest', 'usual', 'highest', 'pin'] as const;
const POLICY_EFFORT_KEYS = ['lowest', 'usual', 'highest'] as const;

/** Refuses any key outside `known`: a misspelt end would otherwise leave that end unbounded without a word. */
function onlyKeys(read: ConfigReader, raw: JsonRecord, path: string, known: readonly string[]): void {
  for (const key of Object.keys(raw)) {
    if (!known.includes(key)) {
      read.report(`${path}.${key}`, `is no key here; it holds only ${known.join(', ')}`);
    }
  }
}

function readModelPart(read: ConfigReader, rule: JsonRecord, path: string): ModelPart | undefined {
  const raw = read.section(rule, 'model', path);
  const modelPath = `${path}.model`;
  onlyKeys(read, raw, modelPath, POLICY_MODEL_KEYS);
  // A model end is a family name and the pin a model id: both are checked against the host's ladder where the band is
  // resolved, since the config is shared by every AI CLI and only the host knows its models.
  const lowest = read.optionalString(raw, 'lowest', modelPath);
  const usual = read.optionalString(raw, 'usual', modelPath);
  const highest = read.optionalString(raw, 'highest', modelPath);
  const pin = read.optionalString(raw, 'pin', modelPath);
  const part: ModelPart = {
    ...(lowest === undefined ? {} : { lowest }),
    ...(usual === undefined ? {} : { usual }),
    ...(highest === undefined ? {} : { highest }),
    ...(pin === undefined ? {} : { pin }),
  };
  return Object.keys(part).length === 0 ? undefined : part;
}

function effortEnd(read: ConfigReader, raw: JsonRecord, key: string, path: string): EffortLevel | undefined {
  const value = read.optionalString(raw, key, path, oneOf(EFFORT_LEVELS));
  return isEffortLevel(value) ? value : undefined;
}

function readEffortPart(read: ConfigReader, rule: JsonRecord, path: string): EffortPart | undefined {
  const raw = read.section(rule, 'effort', path);
  const effortPath = `${path}.effort`;
  onlyKeys(read, raw, effortPath, POLICY_EFFORT_KEYS);
  const lowest = effortEnd(read, raw, 'lowest', effortPath);
  const usual = effortEnd(read, raw, 'usual', effortPath);
  const highest = effortEnd(read, raw, 'highest', effortPath);
  const part: EffortPart = {
    ...(lowest === undefined ? {} : { lowest }),
    ...(usual === undefined ? {} : { usual }),
    ...(highest === undefined ? {} : { highest }),
  };
  return Object.keys(part).length === 0 ? undefined : part;
}

/** Whether a store's rules may name an area, and the check each named area must pass (a team's: one of its sessions). */
export type AreaRule = { readonly allowed: false } | { readonly allowed: true; readonly check: Check<string> };

function readPolicyRule(read: ConfigReader, value: unknown, path: string, areas: AreaRule): PolicyRule | undefined {
  const raw = read.objectItem(value, path);
  if (raw === undefined) {
    return undefined;
  }
  onlyKeys(read, raw, path, areas.allowed ? ['area', ...POLICY_RULE_KEYS] : POLICY_RULE_KEYS);
  const area = areas.allowed ? read.optionalString(raw, 'area', path, areas.check) : undefined;
  if (areas.allowed && raw['area'] !== undefined && area === undefined) {
    // A refused area must not leave the rule holding for the whole project.
    return undefined;
  }
  const kindValue = read.optionalString(raw, 'kind', path, oneOf(WORK_KINDS));
  const kind = isWorkKind(kindValue) ? kindValue : undefined;
  const model = readModelPart(read, raw, path);
  const effort = readEffortPart(read, raw, path);
  if (model === undefined && effort === undefined) {
    read.report(path, 'sets no end: give it a model or effort end');
    return undefined;
  }
  return {
    ...(area === undefined ? {} : { area }),
    ...(kind === undefined ? {} : { kind }),
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
  };
}

function placeKey(rule: PolicyRule): string {
  return `${rule.area ?? ''}\u0000${rule.kind ?? ''}`;
}

/**
 * The `rules` list under `parent`. `areas` says whether a rule may name an area (a team store) or not (the user store).
 * Two rules for one place are refused: which of them holds would hang on their order in the file.
 */
export function readPolicyRules(read: ConfigReader, parent: JsonRecord, path: string, areas: AreaRule): readonly PolicyRule[] {
  const rules = read.list(parent, 'rules', path, [], (value, itemPath) => readPolicyRule(read, value, itemPath, areas), MAX_POLICY_RULES);
  const seen = new Set<string>();
  const kept: PolicyRule[] = [];
  const rulesPath = path === '' ? 'rules' : `${path}.rules`;
  for (const rule of rules) {
    const key = placeKey(rule);
    if (seen.has(key)) {
      const where = [rule.area === undefined ? undefined : `area ${rule.area}`, rule.kind === undefined ? undefined : `${rule.kind} work`].filter((part) => part !== undefined);
      read.report(rulesPath, `holds two rules for ${where.length === 0 ? 'every area and kind' : where.join(', ')}; merge them into one`);
      continue;
    }
    seen.add(key);
    kept.push(rule);
  }
  return kept;
}

/** The project's range rules; a rule's area must be one of the team's sessions, or it would bound no one without a word. */
function parsePolicy(read: ConfigReader, raw: JsonRecord, sessions: readonly string[]): PolicyConfig {
  const check = (area: string): string | undefined => (sessions.includes(area) ? undefined : 'is not one of the team\'s sessions');
  const rules = readPolicyRules(read, raw, 'policy', { allowed: true, check });
  return rules.length === 0 ? DEFAULT_POLICY : { rules };
}

function parseSkills(read: ConfigReader, raw: JsonRecord): SkillsConfig {
  const path = 'skills';
  const defaults = DEFAULT_SKILLS;
  return {
    sharedPrefix: read.string(raw, 'sharedPrefix', path, defaults.sharedPrefix, isSessionName),
    maxDescriptionWords: read.integer(raw, 'maxDescriptionWords', path, defaults.maxDescriptionWords, CONFIG_LIMITS.maxDescriptionWords),
    maxPerArea: read.integer(raw, 'maxPerArea', path, defaults.maxPerArea, CONFIG_LIMITS.maxPerArea),
    maxVerifiedAgeDays: read.integer(raw, 'maxVerifiedAgeDays', path, defaults.maxVerifiedAgeDays, CONFIG_LIMITS.maxVerifiedAgeDays),
    forbidFrontmatter: read.stringList(
      raw,
      'forbidFrontmatter',
      path,
      defaults.forbidFrontmatter,
      shortLine(CONFIG_LIMITS.forbidFrontmatter.maxLength, isFrontmatterKey),
      CONFIG_LIMITS.forbidFrontmatter.maxItems,
    ),
    otherAreas: parseOtherAreas(read, raw, path),
  };
}

function parseOtherAreas(read: ConfigReader, raw: JsonRecord, path: string): OtherAreaListing {
  const listing = read.string(raw, 'otherAreas', path, DEFAULT_SKILLS.otherAreas, (value) =>
    isOtherAreaListing(value) ? undefined : `expected one of ${OTHER_AREA_LISTINGS.join(', ')}`,
  );
  return isOtherAreaListing(listing) ? listing : DEFAULT_SKILLS.otherAreas;
}

/** Why a named overlay key cannot be read, or nothing for one it can (src/overlay/key-name.ts). */
function overlayKeyRefusal(name: string): string | undefined {
  const read = overlayKeyOf(name);
  return read.kind === 'refused' ? read.why : undefined;
}

function parseOpen(read: ConfigReader, raw: JsonRecord, sessions: readonly string[]): OpenConfig {
  const terminal = read.string(raw, 'terminal', 'open', DEFAULT_OPEN.terminal, isTerminalName);
  const model = read.optionalString(raw, 'model', 'open', isModel);
  const effort = read.optionalString(raw, 'effort', 'open', isEffort);
  return {
    terminal: isTerminalChoice(terminal) ? terminal : DEFAULT_OPEN.terminal,
    ...(model === undefined ? {} : { model }),
    ...(isEffortLevel(effort) ? { effort } : {}),
    teamWindow: read.boolean(raw, 'teamWindow', 'open', DEFAULT_OPEN.teamWindow),
    overlay: read.boolean(raw, 'overlay', 'open', DEFAULT_OPEN.overlay),
    overlayKey: read.string(raw, 'overlayKey', 'open', DEFAULT_OPEN.overlayKey, overlayKeyRefusal),
    headroom: parseHeadroom(read, read.section(raw, 'headroom', 'open')),
    idle: parseIdle(read, read.section(raw, 'idle', 'open'), sessions),
    restriction: parseRestriction(read, read.section(raw, 'restriction', 'open'), sessions),
  };
}

/** One restriction's sandbox, approval and network; a wrong one is reported and left out, so the host's own holds for it. */
function readRestrictionParts(read: ConfigReader, raw: JsonRecord, path: string): LaunchRestriction {
  const sandbox = read.optionalString(raw, 'sandbox', path, isSandboxName);
  const approval = read.optionalString(raw, 'approval', path, isApprovalWord);
  const network = read.optionalBoolean(raw, 'network', path);
  return {
    ...(isLaunchSandbox(sandbox) ? { sandbox } : {}),
    ...(approval === undefined ? {} : { approval }),
    ...(network === undefined ? {} : { network }),
  };
}

/**
 * `open.restriction`: the team's sandbox and approval, and each session's over them. An entry for an id that is not a
 * session is reported and left out.
 */
function parseRestriction(read: ConfigReader, raw: JsonRecord, sessions: readonly string[]): RestrictionConfig {
  const path = 'open.restriction';
  const perSession: Record<string, LaunchRestriction> = {};
  for (const [id, value] of Object.entries(read.section(raw, 'sessions', path))) {
    const entryPath = `${path}.sessions.${id}`;
    const entry = read.objectItem(value, entryPath);
    if (entry === undefined) {
      continue;
    }
    if (!sessions.includes(id)) {
      read.report(entryPath, 'is not one of the sessions');
      continue;
    }
    perSession[id] = readRestrictionParts(read, entry, entryPath);
  }
  return { ...readRestrictionParts(read, raw, path), sessions: perSession };
}

/**
 * `open.idle`: whether the idle pass runs, the sessions it keeps open (one not on the team is reported and left out),
 * which leads it never closes, and how many unseen inbox lines reopen a closed session.
 */
function parseIdle(read: ConfigReader, raw: JsonRecord, sessions: readonly string[]): IdleConfig {
  const path = 'open.idle';
  const mode = read.string(raw, 'mode', path, DEFAULT_IDLE.mode, (value) => (isIdleMode(value) ? undefined : `expected one of ${IDLE_MODES.join(', ')}`));
  const keepOpen = read.list(raw, 'keepOpen', path, DEFAULT_IDLE.keepOpen, (value, itemPath) => {
    const id = read.stringItem(value, itemPath, isSessionName);
    if (id !== undefined && sessions.length > 0 && !sessions.includes(id)) {
      read.report(itemPath, `${describe(id)} is not one of the sessions`);
      return undefined;
    }
    return id;
  });
  const leaders = read.string(raw, 'leaders', path, DEFAULT_IDLE.leaders, (value) => (isIdleLeaderKeep(value) ? undefined : `expected one of ${IDLE_LEADER_KEEPS.join(', ')}`));
  const reopenUnreadLines = read.integer(raw, 'reopenUnreadLines', path, DEFAULT_IDLE.reopenUnreadLines, CONFIG_LIMITS.idleReopenUnreadLines);
  const reopenForDueToday = read.boolean(raw, 'reopenForDueToday', path, DEFAULT_IDLE.reopenForDueToday);
  return { mode: isIdleMode(mode) ? mode : DEFAULT_IDLE.mode, keepOpen, leaders: isIdleLeaderKeep(leaders) ? leaders : DEFAULT_IDLE.leaders, reopenUnreadLines, reopenForDueToday };
}

/** `open.headroom`: the room a new session needs on the host. */
function parseHeadroom(read: ConfigReader, raw: JsonRecord): HeadroomConfig {
  const path = 'open.headroom';
  const floorMb = read.optionalInteger(raw, 'floorMb', path, CONFIG_LIMITS.headroomFloorMb);
  const maxTabs = read.optionalInteger(raw, 'maxTabs', path, CONFIG_LIMITS.headroomMaxTabs);
  return {
    sessionMb: read.integer(raw, 'sessionMb', path, DEFAULT_HEADROOM.sessionMb, CONFIG_LIMITS.headroomSessionMb),
    commitMaxPct: read.integer(raw, 'commitMaxPct', path, DEFAULT_HEADROOM.commitMaxPct, CONFIG_LIMITS.headroomCommitMaxPct),
    closeIdleMinutes: read.integer(raw, 'closeIdleMinutes', path, DEFAULT_HEADROOM.closeIdleMinutes, CONFIG_LIMITS.headroomCloseIdleMinutes),
    ...(floorMb === undefined ? {} : { floorMb }),
    loadMinutes: read.integer(raw, 'loadMinutes', path, DEFAULT_HEADROOM.loadMinutes, CONFIG_LIMITS.headroomLoadMinutes),
    ...(maxTabs === undefined ? {} : { maxTabs }),
  };
}

function parseStatusLine(read: ConfigReader, raw: JsonRecord): StatusLineConfig {
  const path = 'statusLine';
  return {
    folder: read.boolean(raw, 'folder', path, DEFAULT_STATUS_LINE.folder),
    branch: read.boolean(raw, 'branch', path, DEFAULT_STATUS_LINE.branch),
    pace: read.boolean(raw, 'pace', path, DEFAULT_STATUS_LINE.pace),
  };
}

/** A few classes keep a task row short; 12 leaves room for a team's own split. */
const PRIORITIES_MAX_CLASSES = 12;
/** A team works a handful of key results at once (T2076); 100 is far past any team today. */
const PRIORITIES_KEY_RESULTS = { min: 1, max: 100 } as const;
/** One part of a cost of delay; 1000 is far past the defaults' 20, so a team can widen the scale. */
const PRIORITIES_SCORE_VALUE = { min: 0, max: 1000 } as const;
/** A goal rank or a priority past the list takes its last value, so 20 entries is plenty. */
const PRIORITIES_MAX_VALUES = 20;
/** Up to two months of warning before a due date. */
const PRIORITIES_DUE_SOON_DAYS = { min: 0, max: 60 } as const;
/** 0 turns the unblocks part off; 10 lets a task that frees others outrank them tenfold. */
const PRIORITIES_UNBLOCKS_SHARE = { min: 0, max: 10 } as const;
/** A size in percent of the week: above 0, so a score never divides by 0, and at most the whole week. */
const PRIORITIES_SIZE_PCT = { min: 0.01, max: 100 } as const;
const PRIORITIES_MAX_IN_PROGRESS = { min: 1, max: 50 } as const;
/** 0 flags a Roadmap task the moment it waits on a leader; a week at most. */
const PRIORITIES_LEADER_WAIT_MINUTES = { min: 0, max: 10_080 } as const;
const PRIORITIES_PARK_AFTER_DAYS = { min: 1, max: 365 } as const;
const PRIORITIES_PERCENT = { min: 0, max: 100 } as const;
/** How far a class allocation's shares may sum from 100, so shares such as 33.3 read. */
const PRIORITIES_ALLOCATION_SLACK = 0.5;

const isWorkClassName: Check<string> = (value) =>
  WORK_CLASS_NAME.test(value) ? undefined : 'expected a letter, then up to 31 letters, digits, spaces, _ or -';

/**
 * `priorities` (T2076). The classes, the class each role names and the allocation must agree; when they do not, each
 * problem is reported and all of them take their defaults together, so no task reads under a class the team lacks.
 */
function parsePriorities(read: ConfigReader, raw: JsonRecord): PrioritiesConfig {
  const path = 'priorities';
  const defaults = DEFAULT_PRIORITIES;
  const named = {
    classes: priorityClasses(read, raw, path),
    roadmapClass: read.string(raw, 'roadmapClass', path, defaults.roadmapClass, isWorkClassName),
    maintenanceClass: read.string(raw, 'maintenanceClass', path, defaults.maintenanceClass, isWorkClassName),
    defaultClass: read.string(raw, 'defaultClass', path, defaults.defaultClass, isWorkClassName),
    allocation: priorityAllocation(read, read.section(raw, 'allocation', path), `${path}.allocation`),
  };
  const problems = [
    ...(['roadmapClass', 'maintenanceClass', 'defaultClass'] as const)
      .filter((key) => !named.classes.includes(named[key]))
      .map((key) => ({ at: `${path}.${key}`, why: `${named[key]} is not one of priorities.classes (${named.classes.join(', ')})` })),
    ...Object.keys(named.allocation)
      .filter((key) => !named.classes.includes(key))
      .map((key) => ({ at: `${path}.allocation.${key}`, why: `${key} is not one of priorities.classes (${named.classes.join(', ')})` })),
  ];
  const sum = Object.values(named.allocation).reduce((total, share) => total + share, 0);
  if (Math.abs(sum - 100) > PRIORITIES_ALLOCATION_SLACK) {
    problems.push({ at: `${path}.allocation`, why: `the shares sum to ${sum}, not 100` });
  }
  for (const problem of problems) {
    read.report(problem.at, `${problem.why}; classes, roadmapClass, maintenanceClass, defaultClass and allocation take their defaults`);
  }
  const classes = problems.length === 0 ? named : pickClasses(defaults);
  reportRenamedKey(read, raw, path, 'wip', 'startHold');
  const startHold = read.section(raw, 'startHold', path);
  const mode = read.string(startHold, 'mode', `${path}.startHold`, defaults.startHold.mode, oneOf(WIP_MODES));
  // A value that is no policy reads as fixed, the narrow side of an owner gate; left out, the default.
  const allocationPolicy = raw['allocationPolicy'] === undefined ? defaults.allocationPolicy : read.string(raw, 'allocationPolicy', path, 'fixed', oneOf(ALLOCATION_POLICIES));
  const expedite = read.section(raw, 'expedite', path);
  const improvementsDay = read.string(raw, 'improvementsDay', path, defaults.improvementsDay, oneOf(WEEKDAYS));
  read.dropped(raw, 'maxOpenSlices', path, 'a cap across the tree let a lead fill it with its own team; each session keeps priorities.slicesPerSession open');
  return {
    ...classes,
    maxActiveKeyResults: read.integer(raw, 'maxActiveKeyResults', path, defaults.maxActiveKeyResults, PRIORITIES_KEY_RESULTS),
    slicesPerSession: read.integer(raw, 'slicesPerSession', path, defaults.slicesPerSession, CONFIG_LIMITS.slicesPerSession),
    maxOwnerDecisions: read.integer(raw, 'maxOwnerDecisions', path, defaults.maxOwnerDecisions, CONFIG_LIMITS.maxOwnerDecisions),
    score: parsePrioritiesScore(read, read.section(raw, 'score', path), `${path}.score`),
    expedite: {
      critical: read.boolean(expedite, 'critical', `${path}.expedite`, defaults.expedite.critical),
      ownerP1: read.boolean(expedite, 'ownerP1', `${path}.expedite`, defaults.expedite.ownerP1),
    },
    startHold: {
      mode: isWipMode(mode) ? mode : defaults.startHold.mode,
      maxInProgress: read.integer(startHold, 'maxInProgress', `${path}.startHold`, defaults.startHold.maxInProgress, PRIORITIES_MAX_IN_PROGRESS),
    },
    allocationPolicy: isAllocationPolicy(allocationPolicy) ? allocationPolicy : 'fixed',
    leaderWaitMinutes: read.integer(raw, 'leaderWaitMinutes', path, defaults.leaderWaitMinutes, PRIORITIES_LEADER_WAIT_MINUTES),
    parkAfterDays: read.integer(raw, 'parkAfterDays', path, defaults.parkAfterDays, PRIORITIES_PARK_AFTER_DAYS),
    plannedTargetPct: read.integer(raw, 'plannedTargetPct', path, defaults.plannedTargetPct, PRIORITIES_PERCENT),
    improvementsDay: isWeekday(improvementsDay) ? improvementsDay : defaults.improvementsDay,
  };
}

function pickClasses(priorities: PrioritiesConfig): Pick<PrioritiesConfig, 'classes' | 'roadmapClass' | 'maintenanceClass' | 'defaultClass' | 'allocation'> {
  const { classes, roadmapClass, maintenanceClass, defaultClass, allocation } = priorities;
  return { classes, roadmapClass, maintenanceClass, defaultClass, allocation };
}

/** `priorities.classes`: 1 to 12 names, each once; any bad name, an empty list or a repeat takes the default list. */
function priorityClasses(read: ConfigReader, raw: JsonRecord, path: string): readonly string[] {
  const fallback = DEFAULT_PRIORITIES.classes;
  const given = raw['classes'];
  const classes = read.stringList(raw, 'classes', path, fallback, isWorkClassName, PRIORITIES_MAX_CLASSES);
  if (!Array.isArray(given) || classes === fallback) {
    return classes;
  }
  if (given.length === 0) {
    read.report(`${path}.classes`, `expected a list of 1 to ${PRIORITIES_MAX_CLASSES} classes`);
    return fallback;
  }
  const repeated = classes.find((name, index) => classes.indexOf(name) !== index);
  if (repeated !== undefined) {
    read.report(`${path}.classes`, `${repeated} is listed twice`);
    return fallback;
  }
  return classes.length === given.length ? classes : fallback;
}

/** `priorities.allocation`: a share from 0 to 100 of the week's spend per class; a bad share reads as the default map. */
function priorityAllocation(read: ConfigReader, raw: JsonRecord, path: string): Readonly<Record<string, number>> {
  const entries = Object.entries(raw);
  if (entries.length === 0) {
    return DEFAULT_PRIORITIES.allocation;
  }
  const shares = entries.map(([key, value]) => [key, read.numberItem(value, `${path}.${key}`, PRIORITIES_PERCENT)] as const);
  const valid = shares.filter((entry): entry is readonly [string, number] => entry[1] !== undefined);
  return valid.length === shares.length ? Object.fromEntries(valid) : DEFAULT_PRIORITIES.allocation;
}

/** `priorities.score`: each part of the WSJF score within its bounds. */
function parsePrioritiesScore(read: ConfigReader, raw: JsonRecord, path: string): PrioritiesScoreConfig {
  const defaults = DEFAULT_PRIORITIES.score;
  const value = (key: keyof PrioritiesScoreConfig & string, fallback: number): number => read.number(raw, key, path, fallback, PRIORITIES_SCORE_VALUE);
  return {
    rankValues: priorityValues(read, raw, 'rankValues', path, defaults.rankValues),
    roadmapUnranked: value('roadmapUnranked', defaults.roadmapUnranked),
    maintenanceValue: value('maintenanceValue', defaults.maintenanceValue),
    maintenanceBug: value('maintenanceBug', defaults.maintenanceBug),
    maintenanceCritical: value('maintenanceCritical', defaults.maintenanceCritical),
    improvementsValue: value('improvementsValue', defaults.improvementsValue),
    overdueValue: value('overdueValue', defaults.overdueValue),
    dueSoonValue: value('dueSoonValue', defaults.dueSoonValue),
    dueSoonDays: read.integer(raw, 'dueSoonDays', path, defaults.dueSoonDays, PRIORITIES_DUE_SOON_DAYS),
    unblocksShare: read.number(raw, 'unblocksShare', path, defaults.unblocksShare, PRIORITIES_UNBLOCKS_SHARE),
    ownerOrderValues: priorityValues(read, raw, 'ownerOrderValues', path, defaults.ownerOrderValues),
    defaultSizePct: read.number(raw, 'defaultSizePct', path, defaults.defaultSizePct, PRIORITIES_SIZE_PCT),
    minSizePct: read.number(raw, 'minSizePct', path, defaults.minSizePct, PRIORITIES_SIZE_PCT),
  };
}

/**
 * A list of 1 to 20 values from 0 to 1000, read by position (rank 1, rank 2 or p1, p2), so a bad item takes the
 * default list instead of moving the items after it up a place.
 */
function priorityValues(read: ConfigReader, raw: JsonRecord, key: string, path: string, fallback: readonly number[]): readonly number[] {
  const given = raw[key];
  const values = read.list(raw, key, path, fallback, (item, itemPath) => read.numberItem(item, itemPath, PRIORITIES_SCORE_VALUE), PRIORITIES_MAX_VALUES);
  if (!Array.isArray(given) || values === fallback) {
    return values;
  }
  if (given.length === 0) {
    read.report(`${path}.${key}`, `expected a list of 1 to ${PRIORITIES_MAX_VALUES} numbers`);
    return fallback;
  }
  return values.length === given.length ? values : fallback;
}

function parsePushToProtected(read: ConfigReader, raw: JsonRecord): PushToProtected {
  const fallback = DEFAULT_PUSH_GUARD.pushToProtected;
  const value = read.string(raw, 'pushToProtected', 'pushGuard', fallback, oneOf(PUSH_TO_PROTECTED));
  return isPushToProtected(value) ? value : fallback;
}

/**
 * One `pushGuard.reviewPaths` entry: one with no usable glob is reported and left out; a bad mode or class is reported
 * and read as the strictest, `always` and `security`, so a typo never weakens the gate.
 */
function parseReviewPath(read: ConfigReader, value: unknown, path: string): ReviewPath | undefined {
  const entry = read.objectItem(value, path);
  if (entry === undefined) {
    return undefined;
  }
  const glob = read.requiredString(entry, 'glob', path, shortLine(REVIEW_PATH_LIMITS.globMaxLength));
  if (glob === '') {
    return undefined;
  }
  const mode = read.string(entry, 'mode', path, 'always', oneOf(REVIEW_PATH_MODES));
  const reviewer = read.string(entry, 'class', path, 'security', oneOf(REVIEW_CLASSES));
  return { glob, mode: isReviewPathMode(mode) ? mode : 'always', class: isReviewClass(reviewer) ? reviewer : 'security' };
}

function parsePackageGuard(read: ConfigReader, raw: JsonRecord): PackageGuardConfig {
  const path = 'packageGuard';
  const defaults = DEFAULT_PACKAGE_GUARD;
  const adHocRunners = read.string(raw, 'adHocRunners', path, defaults.adHocRunners, oneOf(AD_HOC_RUNNERS));
  const installs = read.string(raw, 'installs', path, defaults.installs, oneOf(PACKAGE_INSTALLS));
  return {
    adHocRunners: isAdHocRunners(adHocRunners) ? adHocRunners : defaults.adHocRunners,
    installs: isPackageInstalls(installs) ? installs : defaults.installs,
    cooldownDays: read.integer(raw, 'cooldownDays', path, defaults.cooldownDays, CONFIG_LIMITS.packageCooldownDays),
  };
}

/** A license name `licenses.allow` adds, or takes off with a `!`. UNLICENSED is no license, so listing it is a mistake, often for Unlicense. */
const isLicenseName: Check<string> = (value) => {
  if (/^!?unlicensed$/i.test(value)) {
    return 'UNLICENSED grants no right to use a package, so it cannot be listed (the public domain license is Unlicense)';
  }
  return LICENSE_LIMITS.namePattern.test(value) ? undefined : 'expected one SPDX license name, such as MPL-2.0 or Apache-2.0 WITH LLVM-exception, with a leading ! to take it off the list';
};

const isExactPackage: Check<string> = (value) => (LICENSE_LIMITS.packagePattern.test(value) ? undefined : 'expected an exact name@version, such as left-pad@1.3.0');

function parseLicenses(read: ConfigReader, raw: JsonRecord): LicensesConfig {
  const { maxItems, maxLength } = CONFIG_LIMITS.licenseAllow;
  const packages = read.section(raw, 'packages', 'licenses');
  const count = Object.keys(packages).length;
  const tooMany = count > LICENSE_LIMITS.maxPackages;
  if (tooMany) {
    read.report('licenses.packages', `names ${count} packages; at most ${LICENSE_LIMITS.maxPackages}`);
  }
  return {
    allow: read.stringList(raw, 'allow', 'licenses', DEFAULT_LICENSES.allow, shortLine(maxLength, isLicenseName), maxItems),
    packages: tooMany ? DEFAULT_LICENSES.packages : parseStringMap(read, packages, 'licenses.packages', isExactPackage, shortLine(LICENSE_LIMITS.reasonMaxLength)),
  };
}

function parseSkipHooks(read: ConfigReader, raw: JsonRecord): SkipHooks {
  const fallback = DEFAULT_COMMIT_GUARD.skipHooks;
  const value = read.string(raw, 'skipHooks', 'commitGuard', fallback, oneOf(SKIP_HOOKS));
  return isSkipHooks(value) ? value : fallback;
}

function parsePrompts(read: ConfigReader, raw: JsonRecord): PromptsConfig {
  const asks = read.string(raw, 'hookAsks', 'prompts', DEFAULT_PROMPTS.hookAsks, oneOf(HOOK_ASKS));
  const routeAllow = read.string(raw, 'routeAllow', 'prompts', DEFAULT_PROMPTS.routeAllow, oneOf(ROUTE_ALLOWS));
  const triage = read.string(raw, 'refusalTriage', 'prompts', DEFAULT_PROMPTS.refusalTriage, oneOf(REFUSAL_TRIAGES));
  return {
    hookAsks: isHookAsks(asks) ? asks : DEFAULT_PROMPTS.hookAsks,
    routeAllow: isRouteAllow(routeAllow) ? routeAllow : DEFAULT_PROMPTS.routeAllow,
    serviceRoleDailyCap: read.integer(raw, 'serviceRoleDailyCap', 'prompts', DEFAULT_PROMPTS.serviceRoleDailyCap, CONFIG_LIMITS.serviceRoleDailyCap),
    refusalTriage: isRefusalTriage(triage) ? triage : DEFAULT_PROMPTS.refusalTriage,
  };
}

const isShellPrefix: Check<string> = (value) =>
  PREFIX_PATTERN.test(value) ? undefined : 'expected words of letters, digits and _ @ . / : = + -, one space apart, the first naming a program';

function parseSecretGuard(read: ConfigReader, raw: JsonRecord): SecretGuardConfig {
  const path = 'secretGuard';
  const defaults = DEFAULT_SECRET_GUARD;
  const secretReads = read.string(raw, 'secretReads', path, defaults.secretReads, oneOf(SECRET_READS));
  const writes = read.string(raw, 'writes', path, defaults.writes, oneOf(SECRET_WRITES));
  const { secretPaths, secretEnvNames, secretCommands } = CONFIG_LIMITS;
  return {
    secretReads: isSecretReads(secretReads) ? secretReads : defaults.secretReads,
    writes: isSecretWrites(writes) ? writes : defaults.writes,
    paths: read.stringList(raw, 'paths', path, defaults.paths, shortLine(secretPaths.maxLength, isSecretGlob), secretPaths.maxItems),
    envNames: read.stringList(raw, 'envNames', path, defaults.envNames, shortLine(secretEnvNames.maxLength, keepablePattern('keep a variable printable')), secretEnvNames.maxItems),
    commands: read.stringList(raw, 'commands', path, defaults.commands, shortLine(secretCommands.maxLength, keepablePattern('let a command print')), secretCommands.maxItems),
    redact: read.boolean(raw, 'redact', path, defaults.redact),
    fixtureSkip: read.boolean(raw, 'fixtureSkip', path, defaults.fixtureSkip),
  };
}

function parsePublicText(read: ConfigReader, raw: JsonRecord): PublicTextConfig {
  const path = 'publicText';
  const defaults = DEFAULT_PUBLIC_TEXT;
  const { publicTextWords, publicTextAllow } = CONFIG_LIMITS;
  return {
    enabled: read.boolean(raw, 'enabled', path, defaults.enabled),
    words: read.stringList(raw, 'words', path, defaults.words, shortLine(publicTextWords.maxLength, isPublicWord), publicTextWords.maxItems),
    allow: read.stringList(raw, 'allow', path, defaults.allow, shortLine(publicTextAllow.maxLength, isPublicWord), publicTextAllow.maxItems),
  };
}

/** A word or phrase with a letter or digit in it: one of only spaces or marks would match everywhere or nowhere. */
const isPublicWord: Check<string> = (value) => (/[\p{L}\p{N}]/u.test(value) ? undefined : 'expected a word or phrase with a letter or digit in it');

/** A glob with something to match after its `!`. */
const isSecretGlob: Check<string> = (value) => (value.replace(/^!/, '').trim() === '' ? 'expected a glob, with a leading ! to keep a path readable' : undefined);

/** A regular expression with something to match after its `!`, which does what `keeps` says. */
function keepablePattern(keeps: string): Check<string> {
  return (value) => {
    const body = value.replace(/^!/, '');
    return body === '' ? `expected a regular expression, with a leading ! to ${keeps}` : isValidRegex(body);
  };
}

function parseDbWriteGuard(read: ConfigReader, raw: JsonRecord): DbWriteGuardConfig {
  const path = 'dbWriteGuard';
  const defaults = DEFAULT_DB_WRITE_GUARD;
  const writes = read.string(raw, 'writes', path, defaults.writes, oneOf(DB_WRITES));
  const { dbWriteEntrypoints, dbWritePrograms, dbWriteNodeClients, dbWriteClientReceivers } = CONFIG_LIMITS;
  return {
    writes: isDbWrites(writes) ? writes : defaults.writes,
    entrypoints: read.list(raw, 'entrypoints', path, defaults.entrypoints, (value, itemPath) => parseDbWriteEntrypoint(read, value, itemPath), dbWriteEntrypoints.maxItems),
    programs: read.list(raw, 'programs', path, defaults.programs, (value, itemPath) => parseDbWriteProgram(read, value, itemPath), dbWritePrograms.maxItems),
    nodeClients: read.list(raw, 'nodeClients', path, defaults.nodeClients, (value, itemPath) => parseDbWriteNodeClient(read, value, itemPath), dbWriteNodeClients.maxItems),
    clientReceivers: read.stringList(
      raw,
      'clientReceivers',
      path,
      defaults.clientReceivers,
      shortLine(dbWriteClientReceivers.maxLength, matching(CLIENT_RECEIVER_PATTERN, 'expected a word of letters, digits, _ or $, such as cache')),
      dbWriteClientReceivers.maxItems,
    ),
  };
}

/** A check that `pattern` matches the whole value, else `expected`. */
function matching(pattern: RegExp, expected: string): Check<string> {
  return (value) => (pattern.test(value) ? undefined : expected);
}

function parseDbWriteEntrypoint(read: ConfigReader, value: unknown, path: string): DbWriteEntrypoint | undefined {
  const entrypoint = read.objectItem(value, path);
  if (entrypoint === undefined) {
    return undefined;
  }
  const before = read.issues.length;
  const { pathMaxLength, applyFlagsMaxItems, applyFlagMaxLength } = DB_WRITE_ENTRYPOINT_LIMITS;
  const scriptPath = read.requiredString(entrypoint, 'path', path, shortLine(pathMaxLength));
  if (entrypoint['applyFlags'] === undefined) {
    read.report(`${path}.applyFlags`, 'is required');
  }
  const isApplyFlag = matching(APPLY_FLAG_PATTERN, 'expected a flag such as --apply');
  const applyFlags = read.stringList(entrypoint, 'applyFlags', path, [], shortLine(applyFlagMaxLength, isApplyFlag), applyFlagsMaxItems);
  if (Array.isArray(entrypoint['applyFlags']) && entrypoint['applyFlags'].length === 0) {
    read.report(`${path}.applyFlags`, 'expected at least one flag, such as --apply');
  }
  return read.issues.length === before ? { path: scriptPath, applyFlags } : undefined;
}

function parseDbWriteProgram(read: ConfigReader, value: unknown, path: string): DbWriteProgram | undefined {
  const program = read.objectItem(value, path);
  if (program === undefined) {
    return undefined;
  }
  const before = read.issues.length;
  const isName = matching(DB_PROGRAM_NAME_PATTERN, 'expected a program name such as my-cli, no path');
  const name = read.requiredString(program, 'name', path, shortLine(DB_WRITE_NAME_LIMITS.programNameMaxLength, isName));
  const reads = read.requiredString(program, 'reads', path, oneOf(DB_PROGRAM_SHAPES));
  return read.issues.length === before && isDbProgramShape(reads) ? { name, reads } : undefined;
}

function parseDbWriteNodeClient(read: ConfigReader, value: unknown, path: string): DbWriteNodeClient | undefined {
  const client = read.objectItem(value, path);
  if (client === undefined) {
    return undefined;
  }
  const before = read.issues.length;
  const isModule = matching(NODE_MODULE_PATTERN, 'expected a package name such as store or @scope/store');
  const module = read.requiredString(client, 'module', path, shortLine(DB_WRITE_NAME_LIMITS.nodeModuleMaxLength, isModule));
  const vocabulary = read.requiredString(client, 'vocabulary', path, oneOf(DB_CLIENT_VOCABULARIES));
  return read.issues.length === before && isDbClientVocabulary(vocabulary) ? { module, vocabulary } : undefined;
}

function parseReadonlyShell(read: ConfigReader, raw: JsonRecord): ReadonlyShellConfig {
  const { maxItems, maxLength } = CONFIG_LIMITS.readonlyShellPrefixes;
  return {
    enabled: read.boolean(raw, 'enabled', 'readonlyShell', DEFAULT_READONLY_SHELL.enabled),
    allowPrefixes: read.stringList(raw, 'allowPrefixes', 'readonlyShell', DEFAULT_READONLY_SHELL.allowPrefixes, shortLine(maxLength, isShellPrefix), maxItems),
  };
}

const isKeepRule: Check<string> = (value) =>
  KEEP_RULE_PATTERN.test(value) ? undefined : 'expected a tool, or a tool and a command with at most a trailing " *" or ":*": no other *, path, URL or parenthesis';

function parsePermissions(read: ConfigReader, raw: JsonRecord): PermissionsConfig {
  const { maxItems, maxLength } = CONFIG_LIMITS.keepAllow;
  return { keepAllow: read.stringList(raw, 'keepAllow', 'permissions', DEFAULT_PERMISSIONS.keepAllow, shortLine(maxLength, isKeepRule), maxItems) };
}

function parseCommits(read: ConfigReader, raw: JsonRecord): CommitsConfig {
  const path = 'commits';
  const defaults = DEFAULT_COMMITS;
  const gate = read.string(raw, 'gate', path, defaults.gate, (value) => (isCommitGate(value) ? undefined : 'expected off, warn or refuse'));
  const coAuthor = read.string(raw, 'coAuthor', path, defaults.coAuthor, (value) => (isCoAuthorChoice(value) ? undefined : 'expected keep or drop'));
  return {
    maxLines: read.integer(raw, 'maxLines', path, defaults.maxLines, CONFIG_LIMITS.commitMaxLines),
    maxFiles: read.integer(raw, 'maxFiles', path, defaults.maxFiles, CONFIG_LIMITS.commitMaxFiles),
    largeCommitTrailer: read.string(raw, 'largeCommitTrailer', path, defaults.largeCommitTrailer, isTrailerKey),
    testPatterns: read.stringList(
      raw,
      'testPatterns',
      path,
      defaults.testPatterns,
      shortLine(CONFIG_LIMITS.testPatterns.maxLength, isValidRegex),
      CONFIG_LIMITS.testPatterns.maxItems,
    ),
    sourcePatterns: read.stringList(
      raw,
      'sourcePatterns',
      path,
      defaults.sourcePatterns,
      shortLine(CONFIG_LIMITS.sourcePatterns.maxLength, isValidRegex),
      CONFIG_LIMITS.sourcePatterns.maxItems,
    ),
    gate: isCommitGate(gate) ? gate : defaults.gate,
    stamp: read.boolean(raw, 'stamp', path, defaults.stamp),
    coAuthor: isCoAuthorChoice(coAuthor) ? coAuthor : defaults.coAuthor,
  };
}

/** From a 200k window's compaction point up to far past any window today. */
const REFRESH_TOKENS = { min: 10_000, max: 10_000_000 } as const;
/** 0 turns the task count off. */
const REFRESH_TASKS = { min: 0, max: 100 } as const;
/** Long enough to read the notice and type, short enough that the fresh start is not missed. */
const RESTART_DELAY_SECONDS = { min: 5, max: 600 } as const;
/** 0: only a draft holds the /clear; an hour at most, since the restart gives up after one. */
const HOLD_AFTER_ACTIVITY_MINUTES = { min: 0, max: 60 } as const;
/** 0: no count; long enough to read and press, short of the restart's give-up. */
const COUNTDOWN_SECONDS = { min: 0, max: 120 } as const;
/** 0 turns the stop of Claude Code's compaction off. */
const COMPACT_CEILING_TOKENS = { min: 0, max: 10_000_000 } as const;
/** 0 turns the cap (or the warning) off; a megabyte is far past any context window. */
const HANDOVER_MAX_BYTES = { min: 0, max: 1_000_000 } as const;
/** A program and its arguments. */
const END_COMMAND_MAX_ITEMS = 16;

/** `refresh.autoRestart`: true, false or `lead`; anything else is an issue and takes the default. */
function autoRestartIn(read: ConfigReader, raw: JsonRecord, path: string, fallback: AutoRestart): AutoRestart {
  const value = raw['autoRestart'];
  if (value === undefined || value === AUTO_RESTART_LEAD || typeof value === 'boolean') {
    return value ?? fallback;
  }
  read.report(`${path}.autoRestart`, `expected true, false or "${AUTO_RESTART_LEAD}", got ${describe(value)}`);
  return fallback;
}

/** `refresh.sessionContextTokens`: a limit for each session named; one for no session or out of bounds is left out. */
function sessionContextTokensIn(read: ConfigReader, raw: JsonRecord, path: string, sessions: readonly string[]): Record<string, number> {
  const limits: Record<string, number> = {};
  for (const [id, value] of Object.entries(read.section(raw, 'sessionContextTokens', path))) {
    const itemPath = `${path}.sessionContextTokens.${id}`;
    if (!sessions.includes(id)) {
      read.report(itemPath, 'is not one of the sessions');
      continue;
    }
    const tokens = read.integerItem(value, itemPath, REFRESH_TOKENS);
    if (tokens !== undefined) {
      limits[id] = tokens;
    }
  }
  return limits;
}

function parseRefresh(read: ConfigReader, raw: JsonRecord, sessions: readonly string[]): RefreshConfig {
  const path = 'refresh';
  const defaults = DEFAULT_REFRESH;
  const handoverDir = read.optionalString(raw, 'handoverDir', path);
  const helperHoldAction = read.string(raw, 'helperHoldAction', path, defaults.helperHoldAction, oneOf(HELPER_HOLD_ACTIONS));
  read.dropped(raw, 'largeWindowContextTokens', path, LARGE_WINDOW_DROPPED);
  return {
    enabled: read.boolean(raw, 'enabled', path, defaults.enabled),
    contextTokens: read.integer(raw, 'contextTokens', path, defaults.contextTokens, REFRESH_TOKENS),
    sessionContextTokens: sessionContextTokensIn(read, raw, path, sessions),
    everyTasks: read.integer(raw, 'everyTasks', path, defaults.everyTasks, REFRESH_TASKS),
    everyTasksMinTokens: read.integer(raw, 'everyTasksMinTokens', path, defaults.everyTasksMinTokens, REFRESH_TOKENS),
    tabTitle: read.boolean(raw, 'tabTitle', path, defaults.tabTitle),
    autoRestart: autoRestartIn(read, raw, path, defaults.autoRestart),
    restartDelaySeconds: read.integer(raw, 'restartDelaySeconds', path, defaults.restartDelaySeconds, RESTART_DELAY_SECONDS),
    holdAfterActivityMinutes: read.integer(raw, 'holdAfterActivityMinutes', path, defaults.holdAfterActivityMinutes, HOLD_AFTER_ACTIVITY_MINUTES),
    countdownSeconds: read.integer(raw, 'countdownSeconds', path, defaults.countdownSeconds, COUNTDOWN_SECONDS),
    helperHoldMaxMinutes: read.integer(raw, 'helperHoldMaxMinutes', path, defaults.helperHoldMaxMinutes, CONFIG_LIMITS.refreshHelperHoldMinutes),
    helperHoldAction: isHelperHoldAction(helperHoldAction) ? helperHoldAction : defaults.helperHoldAction,
    compactCeilingTokens: read.integer(raw, 'compactCeilingTokens', path, defaults.compactCeilingTokens, COMPACT_CEILING_TOKENS),
    handoverMaxBytes: read.integer(raw, 'handoverMaxBytes', path, defaults.handoverMaxBytes, HANDOVER_MAX_BYTES),
    handoverWarnBytes: read.integer(raw, 'handoverWarnBytes', path, defaults.handoverWarnBytes, HANDOVER_MAX_BYTES),
    endCommand: read.stringList(raw, 'endCommand', path, defaults.endCommand, undefined, END_COMMAND_MAX_ITEMS),
    ...(handoverDir === undefined ? {} : { handoverDir }),
  };
}

/** `hiring`: who decides, review days, and when a rehire resumes. */
function parseHiring(read: ConfigReader, raw: JsonRecord): HiringConfig {
  const path = 'hiring';
  const defaults = DEFAULT_HIRING;
  const policy = read.string(raw, 'policy', path, defaults.policy, oneOf(HIRING_POLICIES));
  const budgetWhy = "a hire's daily budget is its part of the team's, by its share and queued work";
  read.dropped(raw, 'dailyPct', path, budgetWhy);
  read.dropped(raw, 'maxDailyPct', path, budgetWhy);
  read.dropped(raw, 'maxSessions', path, HIRE_CAP_DROPPED);
  read.dropped(raw, 'capRaisedBy', path, HIRE_CAP_DROPPED);
  read.dropped(raw, 'idleHours', path, IDLE_RETIRE_DROPPED);
  return {
    policy: isHiringPolicy(policy) ? policy : defaults.policy,
    reviewDays: read.integer(raw, 'reviewDays', path, defaults.reviewDays, CONFIG_LIMITS.hiringReviewDays),
    resumeMaxTokens: read.integer(raw, 'resumeMaxTokens', path, defaults.resumeMaxTokens, CONFIG_LIMITS.hiringResumeMaxTokens),
    resumeMaxIdleDays: read.integer(raw, 'resumeMaxIdleDays', path, defaults.resumeMaxIdleDays, CONFIG_LIMITS.hiringResumeMaxIdleDays),
    scaleOut: parseScaleOut(read, read.section(raw, 'scaleOut', path)),
  };
}

/** `hiring.scaleOut`: how `check` measures an area's pace against its dated work. */
function parseScaleOut(read: ConfigReader, raw: JsonRecord): ScaleOutConfig {
  const path = 'hiring.scaleOut';
  const defaults = DEFAULT_SCALE_OUT;
  return {
    windowDays: read.integer(raw, 'windowDays', path, defaults.windowDays, CONFIG_LIMITS.scaleOutWindowDays),
    minDone: read.integer(raw, 'minDone', path, defaults.minDone, CONFIG_LIMITS.scaleOutMinDone),
    topPriorities: read.integer(raw, 'topPriorities', path, defaults.topPriorities, CONFIG_LIMITS.scaleOutTopPriorities),
  };
}

/** `burst`: who starts one, its surplus trigger and its caps. */
function parseBurst(read: ConfigReader, raw: JsonRecord): BurstConfig {
  const path = 'burst';
  const defaults = DEFAULT_BURST;
  const policy = read.string(raw, 'policy', path, defaults.policy, oneOf(BURST_POLICIES));
  return {
    policy: isBurstPolicy(policy) ? policy : defaults.policy,
    surplusHours: read.integer(raw, 'surplusHours', path, defaults.surplusHours, CONFIG_LIMITS.burstSurplusHours),
    minSparePct: read.number(raw, 'minSparePct', path, defaults.minSparePct, CONFIG_LIMITS.burstMinSparePct),
    maxHelpers: read.integer(raw, 'maxHelpers', path, defaults.maxHelpers, CONFIG_LIMITS.burstMaxHelpers),
    maxHires: read.integer(raw, 'maxHires', path, defaults.maxHires, CONFIG_LIMITS.burstMaxHires),
  };
}

/** `rush`: when a rush pokes an idle tab. */
function parseRush(read: ConfigReader, raw: JsonRecord): RushConfig {
  return { pokeAfterMinutes: read.integer(raw, 'pokeAfterMinutes', 'rush', DEFAULT_RUSH.pokeAfterMinutes, CONFIG_LIMITS.rushPokeAfterMinutes) };
}

/** `replies`: how many hours each kind of thread may wait for an answer of ours, and an active contributor's faster clock. */
function parseReplies(read: ConfigReader, raw: JsonRecord): RepliesConfig {
  const path = 'replies.targetHours';
  const hours = read.section(raw, 'targetHours', 'replies');
  const target = (kind: keyof RepliesConfig['targetHours']): number =>
    read.integer(hours, kind, path, DEFAULT_REPLIES.targetHours[kind], CONFIG_LIMITS.repliesTargetHours);
  return {
    targetHours: { security: target('security'), bug: target('bug'), pull: target('pull'), comment: target('comment'), feature: target('feature') },
    activeTargetHours: read.integer(raw, 'activeTargetHours', 'replies', DEFAULT_REPLIES.activeTargetHours, CONFIG_LIMITS.repliesTargetHours),
    activeDays: read.integer(raw, 'activeDays', 'replies', DEFAULT_REPLIES.activeDays, CONFIG_LIMITS.repliesActiveDays),
    contributors: readContributors(read, raw),
  };
}

/**
 * `replies.contributors`: tracker logins, any tracker's (an account id may hold a colon), so only a short line with no
 * space; kept in lowercase, matched without case. One listed twice is reported and kept once.
 */
function readContributors(read: ConfigReader, raw: JsonRecord): string[] {
  const { maxItems, maxLength } = CONFIG_LIMITS.repliesContributors;
  const logins: string[] = [];
  for (const listed of read.stringList(raw, 'contributors', 'replies', DEFAULT_REPLIES.contributors, shortLine(maxLength, noSpace), maxItems)) {
    const key = listed.toLowerCase();
    if (logins.includes(key)) {
      read.report('replies.contributors', `${describe(listed)} is listed twice`);
      continue;
    }
    logins.push(key);
  }
  return logins;
}

/** A login: not empty, no space in it. */
function noSpace(value: string): string | undefined {
  return value === '' || /\s/.test(value) ? 'expected a login: not empty, no space' : undefined;
}

/** A set `linkedWork.mode` no reader knows fails shut, so a typo never turns the gate off. */
const LINKED_WORK_MODE: Check<string> = (mode) =>
  isLinkedWorkMode(mode) ? undefined : `expected one of ${LINKED_WORK_MODES.join(', ')}; a value no reader knows reads as refuse`;

/** `linkedWork.tracker`: the two words of its own, which win over a connector of that id, else a connector the team has. */
function linkedWorkTrackerCheck(connectors: readonly string[]): Check<string> {
  const known = [...new Set(['register', 'pattern', CODE_HOST_TRACKER, ...connectors])];
  return (kind) => (known.includes(kind) ? undefined : `expected one of ${known.join(', ')}, or the id of a connector with a section under connectors; any other value reads as the default`);
}

/**
 * An item id's form: bounded, and one that compiles both alone and as the gate anchors it. Alone too, since a text such
 * as `a)|(b` compiles only inside the anchor's group, which it closes, and then matches any ref.
 */
const LINKED_WORK_PATTERN: Check<string> = (pattern) => {
  if (pattern.length > LINKED_WORK_PATTERN_MAX_LENGTH) {
    return `expected at most ${LINKED_WORK_PATTERN_MAX_LENGTH} characters`;
  }
  try {
    new RegExp(pattern, 'u');
    linkedWorkPattern(pattern);
    return undefined;
  } catch {
    return 'expected a regular expression that compiles';
  }
};

const LINKED_WORK_LINK: Check<string> = (link) => (link.split(LINKED_WORK_LINK_ID).length === 2 ? undefined : `expected a link holding ${LINKED_WORK_LINK_ID} exactly once`);

/**
 * `linkedWork` (T3316): an unset mode stays unset, a set one no reader knows reads as `refuse`; the tracker resolves to
 * one kind here, a `pattern` tracker without a pattern that compiles taking the default. The default is never guessed from
 * `connectors`: a chat connector has a section there too. Exempt authors are any code host's logins, so only their shape
 * is checked, as `replies.contributors` is.
 */
function parseLinkedWork(read: ConfigReader, raw: JsonRecord, listsRepos: boolean, connectors: readonly string[]): LinkedWorkConfig {
  const path = 'linkedWork';
  const mode = read.optionalString(raw, 'mode', path, LINKED_WORK_MODE);
  const kind = read.optionalString(raw, 'tracker', path, linkedWorkTrackerCheck(connectors));
  const pattern = read.optionalString(raw, 'pattern', path, LINKED_WORK_PATTERN);
  const link = read.optionalString(raw, 'link', path, LINKED_WORK_LINK);
  const fallback: LinkedWorkTracker = listsRepos ? { tracker: 'connector', connector: CODE_HOST_TRACKER } : { tracker: 'register' };
  let tracker: LinkedWorkTracker = fallback;
  if (kind === 'pattern') {
    if (pattern !== undefined) {
      tracker = { tracker: 'pattern', pattern, ...(link === undefined ? {} : { link }) };
    } else if (raw['pattern'] === undefined) {
      read.report(`${path}.pattern`, `is required with tracker: pattern; the tracker takes the default, ${fallback.tracker === 'connector' ? fallback.connector : fallback.tracker}`);
    }
  } else {
    for (const key of ['pattern', 'link'].filter((name) => raw[name] !== undefined)) {
      read.report(`${path}.${key}`, 'is read only with tracker: pattern; delete it or set the tracker');
    }
    if (kind !== undefined) {
      tracker = kind === 'register' ? { tracker: 'register' } : { tracker: 'connector', connector: kind };
    }
  }
  const { maxItems, maxLength } = CONFIG_LIMITS.linkedWorkExemptAuthors;
  const readMode = raw['mode'] === undefined ? undefined : isLinkedWorkMode(mode) ? mode : 'refuse';
  return {
    ...(readMode === undefined ? {} : { mode: readMode }),
    ...tracker,
    exemptAuthors: read.stringList(raw, 'exemptAuthors', path, DEFAULT_LINKED_WORK_EXEMPT_AUTHORS, shortLine(maxLength, noSpace), maxItems),
  };
}

function parsePaths(read: ConfigReader, raw: JsonRecord): PathsConfig {
  const state = read.optionalString(raw, 'state', 'paths');
  const inbox = read.optionalString(raw, 'inbox', 'paths');
  const skills = read.optionalString(raw, 'skills', 'paths');
  return {
    ...(state === undefined ? {} : { state }),
    ...(inbox === undefined ? {} : { inbox }),
    ...(skills === undefined ? {} : { skills }),
  };
}
