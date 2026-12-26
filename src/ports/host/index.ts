/**
 * The host ports: what the core asks of the AI CLI it runs in, one small port per concern. A host adapter builds
 * every one of them, and gives an {@link Unsupported} with its reason for a port its tool cannot fill, so a missing
 * port is a refusal the core words, never a crash.
 */
import type { HostDriver } from './driver.ts';
import type { HookBridge } from './hook-bridge.ts';
import type { HostModels } from './models.ts';
import type { HostMoveFiles } from './move-files.ts';
import type { HostPaths } from './paths.ts';
import type { HostPermissions } from './permissions.ts';
import type { HostPlugin } from './plugin.ts';
import type { HostPluginSkills } from './plugin-skills.ts';
import type { HostSecrets } from './secrets.ts';
import type { SessionLauncher } from './session-launcher.ts';
import type { StatusLine } from './status-line.ts';
import type { HostSteps } from './steps.ts';
import type { ToolCallShape } from './tool-call.ts';
import type { TranscriptFiles } from './transcript-files.ts';
import type { TranscriptReader } from './transcript-reader.ts';
import type { Unsupported } from './unsupported.ts';
import type { UsageMeter } from './usage-meter.ts';
import type { HostUserHooks } from './user-hooks.ts';

export { ASK_KINDS, askTakes, type AskAnswer, type AskKind, type DrivenProgram, type DrivenProgramStarter, type DrivenSession, type DriverDelivery, type DriverEvent, type DriverStart, type DriverWiring, type HostAsk, type HostDriver } from './driver.ts';
export { HOOK_EVENTS, START_KINDS, isHookEventName, refusalOf, type HookBridge, type HookEvent, type HookEventName, type HookHelper, type HookParent, type HookRefusal, type HookReply, type HookVerdict, type StartKind, type TitleSwitch } from './hook-bridge.ts';
export {
  SHELL_DIALECTS,
  TOOL_KINDS,
  isToolKind,
  type AskCall,
  type EditCall,
  type EditedFile,
  type FileRoutes,
  type HelperCall,
  type MessageCall,
  type PlainCall,
  type ReadCall,
  type SearchCall,
  type ShellCall,
  type ShellDialect,
  type SkillCall,
  type TextChange,
  type TextReplacement,
  type ToolAnswer,
  type ToolCall,
  type ToolCallShape,
  type ToolKind,
  type WebCall,
} from './tool-call.ts';
export { isUnsupported, portIfSupported, unsupported, type Unsupported } from './unsupported.ts';
export { OBSERVED_FROM, UNKNOWN_WHY, hostCannotTell, knownFrom, type Known, type ObservedFrom, type UnknownWhy } from './known.ts';
export { PERMISSION_MODES, effectiveOf, observedPermission, type EffectiveConfig, type MappedPermissionMode, type ObservedPermission, type PermissionMode } from './permission-mode.ts';
export type { HostAllowGrammar, HostBlockRule, HostBypassFiles, HostBypassPlace, HostDenyEdit, HostDenyRules, HostPermissions, HostRulesPlace, HostProgramPins, HostTrustedRoutes, LeftOutAllowRule, PermissionsAnswer, PermissionsDocument, PermissionsReading, TrustedRoutesPlan } from './permissions.ts';
export { NOT_A_JSON_OBJECT, formatJsonObject, jsonDenyListEdit, jsonSettingsDenyRules, jsonSettingsDocument, parseJsonObject, type JsonSettingsDenyOptions } from './json-document.ts';
export type { ChannelAnswer, ChannelPlan, HostPlugin, InstallReach, MarketplaceRef, MarketplaceSource, PluginInstall } from './plugin.ts';
export type { HostModels, ModelFamily, ModelLadder, ModelPlace, RoutingOverride } from './models.ts';
export { HOST_MOVE_KINDS, isHostMoveKind, type HostMoveFiles, type HostMoveFolder, type HostMoveKind, type MoveScope } from './move-files.ts';
export type { HostPluginSkills, HostSkillsMarker } from './plugin-skills.ts';
export type { HostSteps, HostVersion } from './steps.ts';
export type { StatusLine, StatusLineAnswer, StatusLinePlan, StatusReading } from './status-line.ts';
export type { DatedRateLimits, RateLimits, RateWindow, TokenWeights, UsageMeter } from './usage-meter.ts';
export type { FolderSettings, HostPaths } from './paths.ts';
export type { FolderEntry, HostSessionFiles, SessionTranscripts, TranscriptFiles, TranscriptFolders, TranscriptPlaces, TranscriptSet } from './transcript-files.ts';
export type { HostSecrets } from './secrets.ts';
export type {
  ChildEnvironment,
  ModesOnResume,
  ConfigEffort,
  ConfigPins,
  ConfigPinChange,
  ConfigPinRestored,
  ConfigPinsRestore,
  ConfigPinsWrite,
  PinnedStart,
  ProjectLoosening,
  RunningProgram,
  SandboxSetup,
  SessionIdentity,
  SessionLauncher,
  SandboxKind,
  SessionPlace,
  SessionRestriction,
  SessionStart,
  StartRestrictions,
  StartSandbox,
  SessionVariables,
  SessionWake,
  WakeDelivery,
} from './session-launcher.ts';
export {
  skippedUserHookLine,
  takenByMerge,
  takenByRemoval,
  teamrigLine,
  userHooksCounts,
  type ConfigLinesAnswer,
  type HostConfigFileSet,
  type HostConfigLines,
  type HookLauncher,
  type HostUserHooks,
  type KitLauncherLines,
  type SkippedUserHook,
  type Taken,
  type TeamrigLine,
  type UserHooksAnswer,
  type UserHooksCounts,
  type UserHooksPlan,
} from './user-hooks.ts';

/** Every host port by its name. Each line is required: an adapter names every port, filled or not. */
export interface HostPorts {
  readonly hooks: HookBridge | Unsupported;
  readonly toolCall: ToolCallShape | Unsupported;
  readonly transcripts: TranscriptReader | Unsupported;
  readonly transcriptFiles: TranscriptFiles | Unsupported;
  readonly usage: UsageMeter | Unsupported;
  readonly statusLine: StatusLine | Unsupported;
  readonly paths: HostPaths | Unsupported;
  readonly secrets: HostSecrets | Unsupported;
  readonly permissions: HostPermissions | Unsupported;
  readonly plugin: HostPlugin | Unsupported;
  readonly launcher: SessionLauncher | Unsupported;
  readonly models: HostModels | Unsupported;
  readonly steps: HostSteps | Unsupported;
  readonly userHooks: HostUserHooks | Unsupported;
  readonly pluginSkills: HostPluginSkills | Unsupported;
  readonly moveFiles: HostMoveFiles | Unsupported;
  readonly driver: HostDriver | Unsupported;
}

/** The name of every host port, held to {@link HostPorts} by its type: a port added there is a line missing here. */
const NAMED = { hooks: true, toolCall: true, transcripts: true, transcriptFiles: true, usage: true, statusLine: true, paths: true, secrets: true, permissions: true, plugin: true, launcher: true, models: true, steps: true, userHooks: true, pluginSkills: true, moveFiles: true, driver: true } as const satisfies Readonly<Record<keyof HostPorts, true>>;

export const HOST_PORT_NAMES: readonly string[] = Object.keys(NAMED);

export {
  INPUT_ORIGINS,
  type BackgroundMark,
  type CallUsage,
  type CompactEntry,
  type ContinuedEntry,
  type EntryKind,
  type EntryThread,
  type EnvironmentEntry,
  type HookNoteEntry,
  type InputEntry,
  type InputOrigin,
  type ModelSwitchEntry,
  type OtherEntry,
  type QueuedPromptEntry,
  type ReplyCall,
  type ReplyEntry,
  type ScheduledCarryEntry,
  type ScheduledJob,
  type TitleEntry,
  type ToolOutcome,
  type TranscriptEntry,
  type TranscriptReader,
  type TurnEndEntry,
  type UnreadLine,
} from './transcript-reader.ts';
