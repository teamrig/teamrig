/**
 * The plugin API: everything an adapter may import from teamrig. An adapter imports this file and its own folder,
 * nothing else, so moving one out of the repo changes no line of it but this import.
 */
export { API_VERSION, apiVersionNotice, isApiVersion } from './version.ts';
export { OSES, isManifest, isOs, isProofRef, isSupport, manifestProblems, provedOn, supportProblem, type Manifest, type Os, type ProofRef, type Support } from './support.ts';
export { MAX_LEVEL_LABEL, NAMED_LEVELS, isLevelNames, type LevelName, type LevelNames, type NamedLevel } from '../register/level-names.ts';
export { ADAPTER_ID, adapterEntry, declarationProblems, type AdapterDeclaration, type AdapterEntry, type EntryFunction } from './declaration.ts';
export { defineHost, hostAdapterProblems, hostDeclarationProblems, isHostAdapter, isHostDeclaration, type HostAdapter, type HostDeclaration, type HostDeps } from './host.ts';
export { readApplyPatch, type PatchOperation, type PatchReading, type PatchSyntax } from '../hooks/apply-patch.ts';
export { HOST_PORT_FEATURES, isHostPortName, portFeatureProblems } from './port-features.ts';
export { installRouteProblems } from './install-route.ts';
export {
  CONNECTOR_RUN_MAX_BYTES,
  CONNECTOR_RUN_TIMEOUT_MS,
  connectorAdapterProblems,
  chatDepsOf,
  connectorDeclarationProblems,
  defineChatConnector,
  defineConnector,
  isConnectorAdapter,
  isConnectorDeclaration,
  type ChatConnectorSpec,
  type ConfigReport,
  type ConnectorAdapter,
  type ConnectorDeclaration,
  type ConnectorDeps,
  type ConnectorPorts,
  type ConnectorSpec,
  type RefCodec,
} from './connector.ts';
export {
  chatCredentialPrefix,
  hostLimitedHttp,
  isChatCredentialName,
  ownKeyCredentials,
  type ChatBody,
  type ChatCredentials,
  type ChatDeps,
  type ChatMark,
  type ChatPage,
  type ChatPort,
  type ChatReply,
  type ChatSend,
  type ChatStart,
} from './chat.ts';
export {
  PANE_STATES,
  TERMINAL_REQUESTS,
  isPaneState,
  isTerminalRequest,
  KIT_MODE_ENV,
  KIT_REQUESTS,
  isKitRequest,
  type KitRequest,
  type ShownPane,
  type TerminalWorld,
  type DeliverAnswer,
  type HeldWhy,
  type IdleAnswer,
  type ListAnswer,
  type ListedPane,
  type OpenAnswer,
  type PaneAnswer,
  type PaneIdentity,
  type PaneOpen,
  type PaneSplit,
  type PaneState,
  type SplitAnswer,
  type TerminalCapabilities,
  type TerminalFailure,
  type TerminalPort,
  type TerminalRequest,
  type Unserved,
  type Wake,
} from './terminal.ts';
export {
  defineTerminal,
  isTerminalAdapter,
  isTerminalDeclaration,
  PLATFORMS,
  terminalAdapterProblems,
  terminalDeclarationProblems,
  UNIX_DESKTOPS,
  type Beside,
  type TerminalAdapter,
  type TerminalDeclaration,
  type TerminalDeps,
  type TerminalPlace,
  type TerminalPorts,
} from './terminal-adapter.ts';
export {
  CONNECTOR_FEATURES,
  CONNECTOR_KINDS,
  HOST_FEATURES,
  TERMINAL_FEATURES,
  featuresOf,
  isConnectorFeatureId,
  isConnectorKind,
  isHostFeatureId,
  isTerminalFeatureId,
  type ConnectorFeatureId,
  type ConnectorKind,
  type FeatureId,
  type FeatureIdOf,
  type FeatureRow,
  type FeatureSide,
  type HostFeatureId,
  type TerminalFeatureId,
  type Toggle,
} from '../features/registry.ts';
// The steps an adapter may serve as text, and the record of its texts a declaration's `steps` need.
export type { StepId, StepIdOf, StepTexts } from '../features/steps.ts';
export {
  HOOK_EVENTS,
  INPUT_ORIGINS,
  SHELL_DIALECTS,
  START_KINDS,
  TOOL_KINDS,
  isHookEventName,
  refusalOf,
  isToolKind,
  isUnsupported,
  unsupported,
  type AskCall,
  type BackgroundMark,
  type CallUsage,
  type ChannelAnswer,
  type ChannelPlan,
  type ChildEnvironment,
  type ModesOnResume,
  type CompactEntry,
  type ConfigEffort,
  type ConfigPins,
  type ConfigPinChange,
  type ConfigPinRestored,
  type ConfigPinsRestore,
  type ConfigPinsWrite,
  type ContinuedEntry,
  type EditCall,
  type EditedFile,
  type FileRoutes,
  type EntryKind,
  type EntryThread,
  type EnvironmentEntry,
  type FolderSettings,
  type HelperCall,
  type HookBridge,
  type HookEvent,
  type HookEventName,
  type HookParent,
  type HookHelper,
  type HookNoteEntry,
  type HookRefusal,
  type HookReply,
  type HookVerdict,
  type StartKind,
  type HostModels,
  type HostMoveFiles,
  type HostMoveFolder,
  type HostMoveKind,
  type MoveScope,
  type ModelFamily,
  type ModelLadder,
  type ModelPlace,
  type HostPaths,
  type HostBlockRule,
  type HostBypassFiles,
  type HostBypassPlace,
  type HostDenyEdit,
  type HostDenyRules,
  type HostRulesPlace,
  type HostAllowGrammar,
  type HostPermissions,
  type HostProgramPins,
  type HostTrustedRoutes,
  type HostPlugin,
  type HostPluginSkills,
  type HostSkillsMarker,
  type HostSteps,
  type HostVersion,
  type HostPorts,
  type HostSecrets,
  type HookLauncher,
  type HostUserHooks,
  type InputEntry,
  type InputOrigin,
  type InstallReach,
  type KitLauncherLines,
  type LeftOutAllowRule,
  type MarketplaceAutoUpdate,
  type MarketplaceRef,
  type MarketplaceSource,
  type MessageCall,
  type ModelSwitchEntry,
  type OtherEntry,
  type PermissionsAnswer,
  type PermissionsDocument,
  type PermissionsReading,
  jsonDenyListEdit,
  jsonSettingsDenyRules,
  jsonSettingsDocument,
  type JsonSettingsDenyOptions,
  type PlainCall,
  type PluginInstall,
  type QueuedPromptEntry,
  type ReadCall,
  type ReplyCall,
  type ReplyEntry,
  type RoutingOverride,
  type PinnedStart,
  type ProjectLoosening,
  type RunningProgram,
  type SandboxSetup,
  type ScheduledCarryEntry,
  type ScheduledJob,
  type SearchCall,
  type SessionIdentity,
  type SessionLauncher,
  type SandboxKind,
  type SessionPlace,
  type SessionRestriction,
  type SessionStart,
  type StartRestrictions,
  type StartSandbox,
  type SessionVariables,
  type SessionWake,
  type ShellCall,
  type ShellDialect,
  type SkillCall,
  type StatusLine,
  type StatusLineAnswer,
  type StatusLinePlan,
  type StatusReading,
  type TextChange,
  type TextReplacement,
  type TitleEntry,
  type TitleSwitch,
  type DatedRateLimits,
  type RateLimits,
  type RateWindow,
  type TokenWeights,
  type ToolAnswer,
  type ToolCall,
  type ToolCallShape,
  type ToolKind,
  type ToolOutcome,
  type TranscriptEntry,
  type TranscriptReader,
  type TrustedRoutesPlan,
  type TurnEndEntry,
  type UnreadLine,
  type Unsupported,
  type UsageMeter,
  skippedUserHookLine,
  takenByMerge,
  takenByRemoval,
  teamrigLine,
  userHooksCounts,
  type SkippedUserHook,
  type Taken,
  type TeamrigLine,
  type UserHooksAnswer,
  type UserHooksCounts,
  type UserHooksPlan,
  type WakeDelivery,
  type WebCall,
  type ConfigLinesAnswer,
  type HostConfigFileSet,
  type HostConfigLines,
  OBSERVED_FROM,
  PERMISSION_MODES,
  UNKNOWN_WHY,
  effectiveOf,
  hostCannotTell,
  knownFrom,
  observedPermission,
  type EffectiveConfig,
  type Known,
  type MappedPermissionMode,
  type ObservedFrom,
  type ObservedPermission,
  type PermissionMode,
  type UnknownWhy,
} from '../ports/host/index.ts';
export type { FolderEntry, HostSessionFiles, SessionTranscripts, TranscriptFiles, TranscriptFolders, TranscriptPlaces, TranscriptSet } from '../ports/host/index.ts';
export type { CredentialRead, CredentialStore } from '../core/credentials.ts';
// A browser sign-in's machine side: one run at a time per lock name, the loopback redirect, the system's URL opener.
// Types alone: every guard's start loads this file, and a value from here would load the sign-in's modules with it.
export type { SignInPorts } from '../core/sign-in.ts';
export type { SignInLock } from '../core/sign-in-lock.ts';
export type { CallbackListener, CallbackOutcome, CallbackResult, PendingCallback } from '../core/loopback-callback.ts';
export type { OpenOutcome, UrlOpener } from '../core/url-opener.ts';
// What an adapter reads outside JSON with, an API's answer or a host's own line: it is narrowed, never cast. And a
// thrown value's code and text.
export {
  errorCode,
  errorMessage,
  instantField,
  isNonNegativeInteger,
  isRecord,
  isStringArray,
  numberField,
  recordField,
  stringField,
  type JsonRecord,
} from '../core/guards.ts';
export type { Env } from '../core/home.ts';
// One lowercase host label: what a connector's site name is held to before it becomes a request's host.
export { isHostLabel } from '../core/host-label.ts';
// git's credential helper protocol: what a connector answers git's `get` with, and where its helper is wired.
export { CREDENTIAL_QUIT, credentialAnswer, type CredentialAsk, type HelperScope, type HelperSkip } from '../core/git-credential.ts';
export type { HttpClient, HttpMethod, HttpRequest, HttpResult } from '../core/http.ts';
// Which saved key reaches a target: the narrowest scope's credential first, a failed read never falling to a wider one.
export { pickKey, type KeyCandidate, type KeyPick } from '../core/key-pick.ts';
// Outside text as one printable line: what a connector puts of a tool's answer into a line a person reads.
export { plainLine } from '../core/printable.ts';
// Whether two paths name one place on a platform's rules: what an adapter matches a host's folder names with.
export { pathKey, samePath } from '../core/paths.ts';
// The interface version this teamrig serves: a protocol adapter sends it and holds an outside program's answers to its major.
export { INTERFACE_MAJOR, INTERFACE_VERSION, parseInterfaceVersion } from '../interface/version.ts';
// The footer of a text a connector posts: put on, taken off a text already stamped, and its parts for a tool with no Markdown.
export { withoutStampFooter } from '../core/stamp-read.ts';
export { stampCredit, withStampFooter, type StampCredit } from '../core/stamp.ts';
// A host's own folder an environment variable moved, as the secret guard's globs of its secret files there.
export { folderGlob, movedFolderSecrets } from '../secret-guard/folder-glob.ts';
// Whether a comment's text is a claim line: a tracker matches it as it reads the comment, and drops the text.
export { isClaim } from '../issues/claim.ts';
// What a connector makes of each text someone outside wrote, as it reads it, and the one question its specs and the
// conformance cases ask of a held text. Opening one stays teamrig's own.
export { isOutsideText, outsideText, sameText, type OutsideText } from '../outside-text/outside-text.ts';
// A text the gate of posts has passed, the only one a port method that posts takes, and what opens it for the tool that
// sends it. Making one stays teamrig's own, but for the fixed texts of a conformance case or a connector's own spec.
export { openPostText, type PostText } from '../outside-text/post-text.ts';
export { casePost } from '../outside-text/case-post.ts';
// A tracker as the public interface's documents name it, and the issue a task's ref names: a tracker's adapter builds
// the first from the second.
export type { Connector, ConnectorItem, ConnectorName } from '../interface/connector.ts';
export { parseRef } from '../issues/ref.ts';
export type { FieldKind, FieldValue, FieldedIssue, HostField, HostFieldRead, IssueFields } from '../issues/fields.ts';
export {
  issuePage,
  targetText,
  SEARCH_PAGE,
  type CloseReason,
  type CodeHost,
  type Discussable,
  type DiscussionDraft,
  type Discussions,
  type FoundIssue,
  type HostDiscussion,
  type HostAssignee,
  type HostComments,
  type HostCommit,
  type HostCommitFile,
  type HostEnd,
  type HostIssueId,
  type HostIssueLabels,
  type HostJobLog,
  type HostLabel,
  type HostLabelFile,
  type HostLinks,
  type HostList,
  type LinkEnd,
  type HostRerun,
  type HostSearch,
  type HostLanding,
  type HostOpen,
  type HostPulls,
  type HostPullFiles,
  type PullFileRead,
  type BranchPullRead,
  type HostBranchPulls,
  type HostPullStand,
  type HostPullWork,
  type HostReach,
  type HostRepoName,
  type HostThread,
  type HostThreadRead,
  type HostTransfer,
  type HostUse,
  type HostViewer,
  type HostWatch,
  type IssueDraft,
  type IssueHost,
  type IssueQuery,
  type IssueReopen,
  type IssueSearch,
  type IssueTarget,
  type IssueTransfers,
  type LabelPost,
  type LabelSpec,
  type Clocked,
  type CommentEditable,
  type CommentEdits,
  type CommentReadable,
  type CommentReads,
  type HostThreadComments,
  type HostPostedComment,
  type PostMark,
  type PostMarks,
  type PullLanding,
  type PullStand,
  type Renamable,
  type Reopenable,
  type RepoRenames,
  type ThreadReadable,
  type Searchable,
  type ThreadReads,
  type Tracker,
  type Transferable,
  type WatchMarks,
} from '../issues/host.ts';
// The scope a tracker's list may be asked with: which of a place's issues the import takes (sync/scope.ts).
export type { AssignedScope, ImportScope, ScopeRequest } from '../sync/scope.ts';
// A tracker's trust rule: whose issues become tasks as written, judged the same for every connector (sync/trust-rule.ts).
export { judgeTrust, resolveTrust } from '../sync/trust-rule.ts';
export type { ResolvedTrust, SiteTrust, TrustAuthor, TrustDefaults, TrustEditors, TrustEdits, TrustFacts, TrustLevel, TrustMatcher, TrustVerdict } from '../sync/trust-rule.ts';
export { NO_TRUST_RULE, parseTrustRule, type TrustSyntax } from '../sync/trust-config.ts';
// GitHub's author ties: who is inside a repository, and who of them the team named, for a tracker's post marks.
export { isInsideAuthor, isOurAuthor, type OurLogins } from '../sync/trust.ts';
export type { HostIssue, IssueComment, IssueState, IssueThread, LabelEvent, LinkedIssue, ReadComment, ThreadComment } from '../issues/issue.ts';
// An issue or pull request read whole, which the stale-write check marks before a write (T3211).
export type { PullMark, ThreadRead } from '../issues/thread-read.ts';
// A repository's label file, and the labels teamrig keeps: the only labels a tracker may make.
export { LABEL_FILE, parseLabelFile } from '../issues/label-file.ts';
export { areaLabelSpec, MANAGED_LABEL_SPECS } from '../issues/managed-labels.ts';
// The shape of an account name, checked before one is put into a request.
export { isLogin } from '../issues/login.ts';
export type { HostPost, HostPosts } from '../issues/post.ts';
// A repository's private security advisories and who collaborates on each, a port apart from the tracker (issues/advisories.ts).
export type { AdvisoryCollaborators, Advisories, HostAdvisories, OpenAdvisory } from '../issues/advisories.ts';
export type { FailedJob, HostPull, PullChecks, PullMergeable, PullReview, PullState } from '../issues/pull.ts';
// How far a scan of mentions and reviews reads: a connector pages by them, and the scan's caller counts by them.
export { MENTION_PAGE_SIZE, MENTION_PAGES_MAX, REVIEW_READS_MAX } from '../issues/scan-caps.ts';
// The names an owner's key, and one repository's own key, are saved under.
export { repoTokenName, tokenName } from '../issues/token-names.ts';
// The length a posted comment is held to, and why a label may not be written.
export { labelRefusal, MAX_COMMENT } from '../issues/post-refusal.ts';
// How a program ended, as a failure line words it; what a terminal's adapter starts its launcher and runs its programs
// with, and how long a launcher may take to return.
export {
  EXIT_WAIT_MS,
  exitText,
  type LaunchEnd,
  type RunOutcome,
  type RunRequest,
  type StartMode,
  type StartOutcome,
  type StartRequest,
  type TerminalProcesses,
} from '../open/processes.ts';
// A script for Windows PowerShell as one program run, and a command made into a shell's or a Windows command line's text.
export { powerShellRequest, type PowerShellRequest } from '../core/powershell.ts';
export { shellCommand, windowsCommandLine } from '../open/quote.ts';
export { ProgramOutputCapError, type ProgramRequest, type ProgramResult, type ProgramRunner } from '../core/program-runner.ts';
export type { SecretScanner } from '../core/secrets.ts';
export type { ShellEnd } from '../core/shell-end.ts';
