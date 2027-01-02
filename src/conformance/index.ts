/**
 * The conformance kit: the cases every adapter of a port must pass, held as values so the same case runs an adapter
 * inside teamrig and an outside program reached through the protocol. It imports the plugin API, `node:assert` and
 * its own folder, nothing else, so it ships as it is to whoever builds a host or a connector.
 */
import { LAUNCHER_CONTRACT } from './host/launcher.ts';
import { PERMISSION_MODE_CONTRACT } from './host/permission-mode.ts';
import { PERMISSIONS_CONTRACT } from './host/permissions.ts';
import { SANDBOX_WRITER_CONTRACT } from './host/sandbox-writer.ts';
import { MODELS_CONTRACT } from './host/models.ts';
import { STEPS_CONTRACT } from './host/steps.ts';
import { PLUGIN_CONTRACT } from './host/plugin.ts';
import { STATUS_LINE_CONTRACT } from './host/status-line.ts';
import { TRANSCRIPT_CONTRACT } from './host/transcript.ts';
import { USAGE_CONTRACT } from './host/usage.ts';
import { entryOf, type KitEntry } from './kit.ts';
import { TERMINAL_CONTRACT } from './terminal/terminal.ts';
import { TRACKER_CONTRACT } from './connector/tracker.ts';
import { TRACKER_READS_CONTRACT } from './connector/reads.ts';
import { IMPORT_LIST_CONTRACT } from './connector/import-list.ts';
import { CODEHOST_PULLS_CONTRACT } from './connector/pulls.ts';
import { CODEHOST_LANDING_CONTRACT } from './connector/landing.ts';

export { bind, defineContract, osOf, runCases, type Binding, type BoundCase, type BoundContract, type CaseOutcome, type CaseResult, type Contract, type ContractCase, type Subject } from './contract.ts';
export { choiceOf, type Choice, type ChoiceRequest, type Chosen, type ContractOutline } from './choice.ts';
export { entryOf, kitProblems, type KitEntry } from './kit.ts';
export { TERMINAL_CONTRACT, type TerminalCase, type TerminalSubject } from './terminal/terminal.ts';
export type { ShownPane, TerminalWorld } from '../plugin-api/index.ts';
export { nothingTerminal, referenceTerminal, yesTerminal, type ReferenceOptions } from './terminal/reference.ts';
export { nothingTranscripts, TRANSCRIPT_CONTRACT, yesTranscripts, type TranscriptCase, type TranscriptSubject, type TranscriptWorld, type WorldReply } from './host/transcript.ts';
export { nothingUsage, USAGE_CONTRACT, yesUsage, type UsageCase, type UsageSubject, type UsageWorld, type WorldLimits } from './host/usage.ts';
export { nothingStatusLine, STATUS_LINE_CONTRACT, yesStatusLine, type StatusLineCase, type StatusLineSubject, type StatusLineWorld, type WorldStatus } from './host/status-line.ts';
export { nothingPermissions, PERMISSIONS_CONTRACT, yesPermissions, type PermissionsCase, type PermissionsSubject, type PermissionsWorld, type WorldRules } from './host/permissions.ts';
export { nothingPlugin, PLUGIN_CONTRACT, yesPlugin, type PluginCase, type PluginSubject, type PluginWorld, type WorldInstall, type WorldMarketplace } from './host/plugin.ts';
export { PERMISSION_MODE_CONTRACT, nothingPermissionMode, yesPermissionMode, type PermissionModeCase, type PermissionModePort, type PermissionModeSubject, type PermissionModeWorld, type WorldModeInput } from './host/permission-mode.ts';
export { SANDBOX_WRITER_CONTRACT, nothingSandboxWriter, yesSandboxWriter, type SandboxWriterCase, type SandboxWriterPort, type SandboxWriterSubject, type SandboxWriterWorld } from './host/sandbox-writer.ts';
export { MODELS_CONTRACT, nothingModels, yesModels, type ModelsCase, type ModelsSubject, type ModelsWorld } from './host/models.ts';
export { STEPS_CONTRACT, nothingSteps, yesSteps, type StepsCase, type StepsSubject, type StepsWorld } from './host/steps.ts';
export { TRACKER_CONTRACT, type TrackerCase, type TrackerPort, type TrackerSubject, type TrackerWorld, type WorldIssue } from './connector/tracker.ts';
export { nothingTracker, referenceTracker, TRACKER_WRITES, yesTracker, type TrackerOptions, type TrackerWrite } from './connector/reference.ts';
export { TRACKER_READS_CONTRACT, type Filing, type Remark, type TrackerReadsCase, type TrackerReadsPort, type TrackerReadsSubject, type TrackerReadsWorld } from './connector/reads.ts';
export { nothingReads, READS_LIES, referenceReads, yesReads, type ReadsLie, type ReadsOptions } from './connector/reads-reference.ts';
export { IMPORT_LIST_CONTRACT, type ImportListCase, type ImportListPort, type ImportListSubject, type ImportListWorld, type Listing } from './connector/import-list.ts';
export { LIST_LIES, nothingList, referenceList, yesList, type ListLie, type ListOptions } from './connector/import-list-reference.ts';
export { CODEHOST_PULLS_CONTRACT, type ChangedFile, type CodeHostPullsCase, type CodeHostPullsPort, type CodeHostPullsSubject, type CodeHostPullsWorld, type FailedCheck, type FiledPull, type PullFiling } from './connector/pulls.ts';
export { nothingPulls, PULLS_LIES, referencePulls, yesPulls, type PullsLie, type PullsOptions } from './connector/pulls-reference.ts';
export { CODEHOST_LANDING_CONTRACT, type CodeHostLandingCase, type CodeHostLandingSubject, type CodeHostLandingWorld, type LandingCommit, type LandingFile, type LandingFiling, type LandingOutcome, type LandingPull } from './connector/landing.ts';
export { LANDING_LIES, nothingLanding, referenceLanding, yesLanding, type LandingLie, type LandingOptions } from './connector/landing-reference.ts';
export { LAUNCHER_CONTRACT, nothingLauncher, yesLauncher, type LauncherCase, type LauncherOf, type LauncherSubject, type LauncherWorld, type WorldIdentity } from './host/launcher.ts';

/**
 * Every contract of the kit. A port's contract lives in its own file, under `host/`, `connector/` or `terminal/`,
 * and is listed here with one `entryOf(...)` line at the end, so two changes adding contracts never touch the same
 * lines.
 */
export const CONTRACTS: readonly KitEntry[] = [
  entryOf(TERMINAL_CONTRACT),
  entryOf(TRANSCRIPT_CONTRACT),
  entryOf(USAGE_CONTRACT),
  entryOf(STATUS_LINE_CONTRACT),
  entryOf(PERMISSIONS_CONTRACT),
  entryOf(PLUGIN_CONTRACT),
  entryOf(MODELS_CONTRACT),
  entryOf(STEPS_CONTRACT),
  entryOf(LAUNCHER_CONTRACT),
  entryOf(TRACKER_CONTRACT),
  entryOf(PERMISSION_MODE_CONTRACT),
  entryOf(TRACKER_READS_CONTRACT),
  entryOf(SANDBOX_WRITER_CONTRACT),
  entryOf(IMPORT_LIST_CONTRACT),
  entryOf(CODEHOST_PULLS_CONTRACT),
  entryOf(CODEHOST_LANDING_CONTRACT),
];
