import { SECRET_ENV_LIMITS } from '../core/secret-env-limits.ts';

/**
 * Bounds on config values: the parser enforces them and the JSON schema states them. For the values
 * the core rule pack prints, the pack's budget test renders their extremes, so the always-loaded
 * rules stay inside their character budget whatever a team configures. `itemMin`/`itemMax` bound
 * each item of a number list.
 */
export const CONFIG_LIMITS = {
  maxLines: { min: 3, max: 50 },
  coldAfterMinutes: { min: 0, max: 1440 },
  maxDescriptionWords: { min: 5, max: 200 },
  maxPerArea: { min: 1, max: 100 },
  maxVerifiedAgeDays: { min: 1, max: 365 },
  claudeMdChars: { min: 500, max: 500_000 },
  memoryIndexChars: { min: 500, max: 500_000 },
  skillListingChars: { min: 500, max: 500_000 },
  sessionListsChars: { min: 500, max: 500_000 },
  /** About three months: past it the transcript scan's byte cap stops it first anyway. */
  memoryAuditDays: { min: 1, max: 92 },
  memoryProcedureReads: { min: 1, max: 1000 },
  ownerGates: { maxItems: 8, maxLength: 60 },
  securityGates: { maxItems: 8, maxLength: 60 },
  ruleConflicts: { maxItems: 40 },
  protectedBranches: { maxItems: 8, maxLength: 64 },
  reviewPaths: { maxItems: 128 },
  /** As long as a review gate glob (REVIEW_PATH_LIMITS), and as many as that gate's list holds. */
  sensitivePaths: { maxItems: 128, maxLength: 200 },
  /** As the sensitive paths: the two lists read the same globs. */
  lowRiskPaths: { maxItems: 128, maxLength: 200 },
  commitMaxLines: { min: 50, max: 5000 },
  commitMaxFiles: { min: 2, max: 500 },
  testPatterns: { maxItems: 8, maxLength: 100 },
  sourcePatterns: { maxItems: 8, maxLength: 100 },
  forbidFrontmatter: { maxItems: 8, maxLength: 32 },
  requireNoteOn: { maxItems: 5 },
  requireFollowupsOn: { maxItems: 3 },
  reviewRequireOn: { maxItems: 2 },
  criticalOwners: { maxItems: 32 },
  dedicatedOwners: { maxItems: 32 },
  ownMeetingTeams: { maxItems: 32 },
  pluginDirs: { maxItems: 8, maxLength: 260 },
  maxVerifying: { min: 0, max: 100 },
  maxReparks: { min: 0, max: 20 },
  maxSelfMadePerDay: { min: 0, max: 200 },
  /** Its span (these days and today) stays inside compaction's RETAIN_DAYS, so every task moved in it is still read. */
  goalProgressDays: { min: 0, max: 7 },
  overSizeMultiple: { min: 0, max: 10 },
  leftoverBranches: { min: 0, max: 10000 },
  runawayCpuMinutes: { min: 0, max: 10000 },
  stopgapFiles: { maxItems: 20, maxLength: 260 },
  persistentFailureHours: { min: 1, max: 720 },
  /** At least one slice open, so work can ship; past 5 a session spreads its work as thin as no cap would (T2215). */
  slicesPerSession: { min: 1, max: 5 },
  /** At least one, or no slice needing the owner could open; past 20 the owner's queue outgrows a meeting (T2215). */
  maxOwnerDecisions: { min: 1, max: 20 },
  decisionBatchTimes: { maxItems: 8 },
  decisionBatchAt: { min: 0, max: 50 },
  chainNudgeAt: { min: 0, max: 50 },
  leadOwnPaths: { maxItems: 16, maxLength: 256 },
  readonlyShellPrefixes: { maxItems: 16, maxLength: 120 },
  keepAllow: { maxItems: 64, maxLength: 120 },
  secretPaths: { maxItems: 32, maxLength: 200 },
  secretEnvNames: { maxItems: 16, maxLength: 120 },
  secretCommands: { maxItems: 16, maxLength: 200 },
  publicTextWords: { maxItems: 64, maxLength: 120 },
  publicTextAllow: { maxItems: 64, maxLength: 120 },
  dbWriteEntrypoints: { maxItems: 32 },
  dbWritePrograms: { maxItems: 16 },
  dbWriteNodeClients: { maxItems: 16 },
  dbWriteClientReceivers: { maxItems: 8, maxLength: 40 },
  packageCooldownDays: { min: 0, max: 365 },
  licenseAllow: { maxItems: 64, maxLength: 120 },
  serviceRoleDailyCap: { min: 0, max: 200 },
  searchNudgeAt: { min: 0, max: 50 },
  turnLogKeepHours: { min: 1, max: 168 },
  meetingBeforeMinutes: { min: 0, max: 120 },
  meetingMissedMinutes: { min: 0, max: 120 },
  wakePriority: { min: 1, max: 99 },
  wakeBatchSeconds: { min: 0, max: 3600 },
  wakeMinGapMinutes: { min: 0, max: 1440 },
  wakeMaxGapMinutes: { min: 0, max: 1440 },
  wakePileUpTasks: { min: 0, max: 50 },
  wakePileUpHours: { min: 0, max: 168 },
  maxFailureChars: { min: 500, max: 50_000 },
  stepBackupDays: { min: 1, max: 365 },
  stackCheckEveryDays: { min: 0, max: 366 },
  idleStopSeconds: { min: 0, max: 86_400 },
  /** Past the 3.5 s the guard entry gives the service's ask, and at most the limit each guard's hook line carries (T7817). */
  guardAnswerSeconds: { min: 5, max: 90 },
  githubRepos: { maxItems: 20, maxLength: 140 },
  /** Only the ids a detached team's waits named: a team rarely waits on more than a few of another team's tasks. */
  detachedAway: { maxItems: 1000 },
  issueTypeNames: { maxItems: 5, maxLength: 100 },
  areaPaths: { maxItems: 64, maxLength: 240 },
  closedDays: { min: 1, max: 365 },
  githubProbeSeconds: { min: 0, max: 3600 },
  similarThreshold: { min: 0, max: 1 },
  registerSimilarThreshold: { min: 0, max: 1 },
  githubFollowMax: { min: 0, max: 100 },
  /** A few people own design talk; a GitHub login is at most 39 characters. */
  githubDesignAssignees: { maxItems: 10, maxLength: 39 },
  /** Each sync reads one run per workflow, so the list stays short; a ref is at most WORKFLOW_REF_MAX_LENGTH. */
  failedRunWorkflows: { maxItems: 20, maxLength: 241 },
  /** An hourly schedule needs a margin over one hour; past 30 days a silent watch is no switch at all. */
  failedRunStaleHours: { min: 2, max: 720 },
  /** A session id is at most 32 characters (ID_PATTERN). */
  failedRunNotify: { maxItems: 10, maxLength: 32 },
  /** A label name up to the longest tracker cap (255), past the shortest (50): one list serves every tracker. */
  syncScopeLabels: { maxItems: 20, maxLength: 255 },
  syncMaxOpen: { min: 0, max: 5000 },
  syncMaxNewPerSync: { min: 0, max: 1000 },
  budgetTargetPct: { min: 1, max: 100 },
  budgetHomePartPct: { min: 1, max: 100 },
  budgetReservePct: { min: 0, max: 50 },
  /** 0 turns the floor off; past 50 one team's floor would leave a second less than its own (T2215). */
  shareFloorPct: { min: 0, max: 50 },
  weeklyLimitW: { min: 1_000_000, max: 1_000_000_000_000 },
  subagentWeight: { min: 0.1, max: 10 },
  budgetModelWeights: { maxItems: 10 },
  modelWeight: { min: 0.1, max: 20 },
  extraWPerUsd: { min: 1_000, max: 1_000_000_000 },
  paceEndHoursBeforeReset: { min: 0, max: 48 },
  sessionShare: { min: 0, max: 100 },
  warnAtPct: { maxItems: 8, itemMin: 1, itemMax: 1_000 },
  budgetFiveHourWarnPct: { min: 1, max: 100 },
  paceTolerancePct: { min: 0, max: 10 },
  quietPaceWeight: { min: 0, max: 1 },
  liftMaxStopPct: { min: 1, max: 100 },
  liftReserveStopPct: { min: 1, max: 100 },
  maxBytesPerHook: { min: 100_000, max: 100_000_000 },
  budgetResets: { maxItems: 20 },
  budgetResetCount: { min: 1, max: 20 },
  /** 0 turns the cap off; a day at most, as long as a restart its helpers hold waits. */
  refreshHelperHoldMinutes: { min: 0, max: 1440 },
  hiringReviewDays: { min: 1, max: 90 },
  hiringResumeMaxTokens: { min: 10_000, max: 1_000_000 },
  hiringResumeMaxIdleDays: { min: 1, max: 90 },
  // At most RETAIN_DAYS (src/register/compaction.ts): a compaction retires older finished tasks from the working set.
  scaleOutWindowDays: { min: 1, max: 8 },
  scaleOutMinDone: { min: 1, max: 100 },
  scaleOutTopPriorities: { min: 1, max: 10 },
  burstSurplusHours: { min: 1, max: 167 },
  burstMinSparePct: { min: 0.1, max: 100 },
  burstMaxHelpers: { min: 0, max: 20 },
  burstMaxHires: { min: 0, max: 20 },
  rushPokeAfterMinutes: { min: 1, max: 120 },
  repliesTargetHours: { min: 1, max: 720 },
  repliesActiveDays: { min: 1, max: 365 },
  repliesContributors: { maxItems: 100, maxLength: 128 },
  queueLockTtlMinutes: { min: 11, max: 1440 },
  queueMaxRunMinutes: { min: 1, max: 1430 },
  queueSmallMaxRunMinutes: { min: 1, max: 1430 },
  queueWaitMinutes: { min: 0, max: 1440 },
  queueMemorySampleSeconds: { min: 0, max: 600 },
  queueMemoryFloorMb: { min: 0, max: 1_048_576 },
  queueSmallReserveMb: { min: 0, max: 1_048_576 },
  queueHeavyReserveMb: { min: 0, max: 1_048_576 },
  queueAgingMinutes: { min: 0, max: 1440 },
  queueMemoryPassMinutes: { min: 0, max: 1440 },
  queuePerSessionRunning: { min: 0, max: 64 },
  queueMaxHeavyParallel: { min: 1, max: 64 },
  queueMaxSmallParallel: { min: 1, max: 64 },
  queueHeavyIdleCpuPct: { min: 0, max: 100 },
  queueBusyIdleCpuPct: { min: 0, max: 100 },
  queueCpuWaitMinutes: { min: 0, max: 1440 },
  queueAfterAlertMinutes: { min: 1, max: 10_080 },
  headroomSessionMb: { min: 100, max: 65_536 },
  headroomCommitMaxPct: { min: 50, max: 100 },
  // The owner's own trade-off: a short close frees memory sooner but reopens tabs that only wait on a build (#3768).
  headroomCloseIdleMinutes: { min: 1, max: 10_080 },
  headroomFloorMb: { min: 0, max: 1_048_576 },
  headroomLoadMinutes: { min: 1, max: 60 },
  headroomMaxTabs: { min: 1, max: 1_000 },
  idleReopenUnreadLines: { min: 0, max: 1_000 },
  deliveryPollSeconds: { min: 1, max: 600 },
  deliveryWaitMaxMinutes: { min: 0, max: 1440 },
  checkTimeoutSeconds: { min: 1, max: 600 },
  passEnv: { maxItems: 32 },
  freezeMaxMinutes: { min: 1, max: 1440 },
  branchSlugMax: { min: 8, max: 100 },
  settleMinutes: { min: 0, max: 1440 },
  assumedDeployMinutes: { min: 0, max: 1440 },
  stablePeriodMinMinutes: { min: 1, max: 1440 },
  resetBlackoutHours: { min: 1, max: 48 },
  execPath: { maxItems: 16, maxLength: 260 },
  /** Under 0.1 the dimming goes unseen; past 0.9 the rest of the screen can no longer be read behind it (T2517). */
  spotlightDim: { min: 0.1, max: 0.9 },
  /**
   * Under 10 s the dimming is back before the owner has read the break-through (the overlay checks every 2 s); past an
   * hour the meeting has lost its spotlight for good (T2524).
   */
  spotlightBreakthroughSeconds: { min: 10, max: 3600 },
  /**
   * Under 30 s the owner cannot finish a Windows Hello or Touch ID prompt; past 10 minutes the verifier's own ceiling
   * on a challenge's life refuses it anyway (T4758).
   */
  ownerProofTtlSeconds: { min: 30, max: 600 },
  /** A key per device the owner signs from, with room to rotate; more is a pin list no one audits (T4758). */
  ownerProofPins: { maxItems: 8 },
  /** 0 turns the check off; past 4 hours the meeting has lapsed by itself (MEETING_LAPSE_MS). */
  meetingOwnerLeftMinutes: { min: 0, max: 240 },
} as const;

/**
 * Bounds on the fields of one recorded rule conflict (`ruleConflicts`). A line longer than `textMaxLength` is
 * recorded by its start, which is enough to find it again; the pack quotes less still.
 */
export const RULE_CONFLICT_LIMITS = {
  fileMaxLength: 512,
  textMaxLength: 300,
  reasonMaxLength: 200,
} as const;

/** The longest `meeting.statusLine.heldText`: it and the meeting's title end every other tab's status line, which must stay one row. */
export const MEETING_HELD_TEXT_MAX_LENGTH = 40;

/** `meeting.statusLine.colour`: a 24-bit `#rrggbb` colour, the form the status line's ANSI foreground code takes. */
export const MEETING_COLOUR_PATTERN = /^#[0-9a-fA-F]{6}$/;

/** Bounds on one data script the db-write guard knows (`dbWriteGuard.entrypoints`). */
export const DB_WRITE_ENTRYPOINT_LIMITS = {
  pathMaxLength: 260,
  applyFlagsMaxItems: 4,
  applyFlagMaxLength: 40,
} as const;

/**
 * Bounds on the names in the db-write guard's object lists (`dbWriteGuard.programs[].name`,
 * `dbWriteGuard.nodeClients[].module`); a `maxLength` in CONFIG_LIMITS bounds a list's string items instead.
 */
export const DB_WRITE_NAME_LIMITS = {
  programNameMaxLength: 60,
  nodeModuleMaxLength: 120,
} as const;

/** An entrypoint's apply flag as a line spells it: `--apply`, `-y`. */
export const APPLY_FLAG_PATTERN = /^--?[A-Za-z][\w-]*$/;

/** A database program's name as a line runs it (`dbWriteGuard.programs[].name`): `psql`, `my-cli`, `tool.exe`. */
export const DB_PROGRAM_NAME_PATTERN = /^[A-Za-z0-9][\w.+-]*$/;

/** A Node client module as code loads it (`dbWriteGuard.nodeClients[].module`): `store`, `@scope/store`. */
export const NODE_MODULE_PATTERN = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/;

/** A word inside a receiver's name that marks a key-value client (`dbWriteGuard.clientReceivers`): `cache`. */
export const CLIENT_RECEIVER_PATTERN = /^[A-Za-z_$][\w$]*$/;

/** The longest `budget.account` name, on one line. */
export const BUDGET_ACCOUNT_MAX_LENGTH = 100;

/** The longest `github.acceptLabel`: GitHub caps a label name at 50 characters. */
export const GITHUB_LABEL_MAX_LENGTH = 50;

/** The longest name in `github.fields`: past any field name GitHub shows. */
export const ISSUE_FIELD_NAME_MAX_LENGTH = 100;

/**
 * Bounds on `serviceRoles` (T2984): how many roles a team declares, and the shape of a role's name, which a log line
 * and the classifier's briefing line name it by.
 */
export const SERVICE_ROLE_LIMITS = {
  maxRoles: 16,
  namePattern: /^[a-z][a-z0-9-]{0,31}$/,
} as const;

/**
 * Bounds on `connectors`: how many connectors a team gives a section, and the shape of a connector's id. The id is
 * the one a connector declares, so the pattern is the plugin API's (plugin-api/declaration.ts), written again
 * here because the config reads nothing of that API; a spec holds the two equal.
 */
export const CONNECTOR_LIMITS = {
  maxConnectors: 16,
  idPattern: /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/,
} as const;

/** Bounds on `terminalHosts`: how many outside hosts a team pins, a host's name, its sha256, its arguments and its list of secret variables. */
export const TERMINAL_HOST_LIMITS = {
  maxHosts: 8,
  namePattern: /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/,
  sha256Pattern: /^[0-9a-f]{64}$/,
  maxArgs: 32,
  argMaxLength: 1024,
  maxSecretEnv: SECRET_ENV_LIMITS.names,
} as const;

/** Bounds on `licenses`: a license name with its `!` and exception, how many packages it takes, a `name@version` and its reason. */
export const LICENSE_LIMITS = {
  namePattern: /^!?[A-Za-z0-9][A-Za-z0-9.:-]*\+?(?: WITH [A-Za-z0-9][A-Za-z0-9.:-]*)?$/,
  maxPackages: 64,
  packagePattern: /^(?:@[A-Za-z0-9~-][A-Za-z0-9._~-]*\/)?[A-Za-z0-9~-][A-Za-z0-9._~-]*@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/,
  reasonMaxLength: 200,
} as const;

/** Bounds on `chat` (#2473): the caps, each kind's connectors, a team's alias, and each connector's senders. */
export const CHAT_LIMITS = {
  digestMinutes: { min: 1, max: 1440 },
  perSenderPerHour: { min: 1, max: 600 },
  treePerHour: { min: 1, max: 3600 },
  connectorsPerKind: 8,
  maxAliases: 64,
  aliasPattern: /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,23}$/,
  maxSenders: 8,
  senderIdPattern: /^[A-Za-z0-9_@.:-]{1,64}$/,
} as const;

/** Bounds on the fields of one review gate entry (`pushGuard.reviewPaths`). */
export const REVIEW_PATH_LIMITS = {
  globMaxLength: 200,
} as const;

/**
 * Bounds on a tree of teams, which `team create` and `doctor` enforce. A lead's `--tree` roll-up reads
 * every register below it, so these keep one at most 1 + 8 + 64 registers, and an owner decision
 * passes at most two leads before it reaches the root lead, the one session the user talks to.
 */
export const TREE_LIMITS = {
  /** Levels in one tree, the root team counted as level 1. */
  levels: 3,
  /** Child teams under one team. */
  childTeams: 8,
} as const;
