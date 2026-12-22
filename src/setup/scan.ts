import type { TranscriptSource } from '../budget/discover.ts';
import type { RuleConflict } from '../config/types.ts';
import type { Files } from '../core/files.ts';
import type { PathProbe } from '../core/path-probe.ts';
import type { SecretScanner } from '../core/secrets.ts';
import type { HostPaths, HostPermissions, HostPlugin, SessionTranscripts, ToolCallShape, TranscriptReader } from '../ports/host/index.ts';
import { readSessionLists, type SessionListKind, type SessionLists, type SessionListSource } from '../doctor/session-lists.ts';
import type { KeepList } from '../permissions/allow-rules.ts';
import type { SettingsFile } from '../permissions/settings-scope.ts';
import type { RulePlacePaths } from '../rules/places.ts';
import { scanRules, type Candidate } from '../rules/scan.ts';
import { readSessionContext, type Listed, type SessionContext, type SessionContextLocations, type SessionContextPaths } from './scan-context.ts';
import { findDuplicates, type Duplicate } from './scan-duplicates.ts';
import { scanPluginHooks } from './scan-plugin-hooks.ts';
import { scanSettings, type SettingsFinding } from './scan-settings.ts';
import { readTranscriptUse, type TranscriptUse, type WorktreePaths } from './scan-usage.ts';
import type { SkillDoctor, SkillDoctorRead } from './skill-doctor.ts';

/**
 * A listing every call carries, the skills' or the agent types': as the project's newest transcript recorded it
 * (plugins' and built-in ones too), else summed from the user's and project's folders.
 */
export interface Listing {
  readonly count: number;
  readonly chars: number;
  /** Each source's share, when a transcript recorded the listing; undefined when summed from the folders. */
  readonly sources: readonly SessionListSource[] | undefined;
}

/** What the scan reads through: the setup's files, which paths exist, the machine's transcripts, the host's permission rules and its `/skill-doctor`. */
export interface SetupScanPorts {
  readonly files: Files;
  /** The host's reading of the permission rules in a settings file. */
  readonly permissions: HostPermissions;
  /** The host's plugin store, whose installs' hooks the scan reads; undefined on a host that keeps none. */
  readonly plugin: HostPlugin | undefined;
  readonly probe: PathProbe;
  readonly transcripts: TranscriptSource;
  /** The host's reader of a transcript's lines. */
  readonly reader: TranscriptReader;
  /** How the host shapes a tool call. */
  readonly toolCall: ToolCallShape;
  /** The host's paths: a session started in one of the host's worktrees counts under the project that worktree copies. */
  readonly paths: WorktreePaths;
  readonly doctor: SkillDoctor;
}

export interface SetupScanInput extends SessionContextLocations {
  /** The host's paths: what a session loads at its start, the places a local rule lives in and the person's settings file. */
  readonly paths: SessionContextPaths & RulePlacePaths & Pick<HostPaths, 'userSettings'>;
  /** The host's own folder, which holds its installed plugins (`scanPluginHooks`). */
  readonly claudeDir: string;
  /** The person's session transcripts (`TranscriptFiles.of`); undefined for a host whose transcript files teamrig
   * does not find, which leaves the use and session-list findings empty. */
  readonly sessions: SessionTranscripts | undefined;
  /** Skills used in a transcript written since then count as used. */
  readonly since: number;
  /** The transcripts are read newest first until this many bytes; older ones are left unread. */
  readonly maxBytes: number;
  /** The settings files sessions in the project run under. */
  readonly settings: readonly SettingsFile[];
  /** The settings files a session started in the project reads, in the order the host reads them (`sessionSettingsFiles`). */
  readonly sessionSettings: readonly string[];
  /** The team's keep-list in the host's allow grammar; undefined on a host with none, where no allow rule is counted. */
  readonly keep: KeepList | undefined;
  readonly secrets: SecretScanner;
  /** The conflicts the team recorded with `rules keep`; none before a team exists. */
  readonly conflicts: readonly RuleConflict[];
  /** True for a rule line a stored `rules clear` verdict still clears. */
  readonly cleared: (candidate: Candidate) => boolean;
}

export interface SetupScan {
  readonly context: SessionContext;
  readonly listing: Listing;
  readonly agentListing: Listing;
  readonly duplicates: readonly Duplicate[];
  /** The rule lines whose words touch a core rule's topic and no verdict clears. */
  readonly overrides: readonly Candidate[];
  /** How many conflicts the team recorded. */
  readonly recorded: number;
  readonly settings: readonly SettingsFinding[];
  readonly usage: TranscriptUse;
  /** The paths of the listed skills and agent types whose file changed since `usage.since`: too new for the transcripts to show unused. */
  readonly recent: ReadonlySet<string>;
  /** Claude Code's own count of each skill's uses on this machine, or why it was not read. */
  readonly doctor: SkillDoctorRead;
}

async function changedSince(files: Files, listed: readonly Listed[], since: number): Promise<ReadonlySet<string>> {
  const changed = await Promise.all(listed.map(async (entry) => ({ path: entry.path, at: await files.modifiedAt(entry.path) })));
  return new Set(changed.filter(({ at }) => at !== undefined && at >= since).map(({ path }) => path));
}

/** The listings the scan sizes. */
type ListingKind = Extract<SessionListKind, 'skills' | 'agents'>;

function folderListing(entries: readonly Listed[]): Listing {
  return { count: entries.length, chars: entries.reduce((sum, entry) => sum + entry.line.length, 0), sources: undefined };
}

/** The `kind` listing as `recorded` holds it, else summed from the `entries` the folders list. */
function listingOf(recorded: SessionLists | undefined, kind: ListingKind, entries: readonly Listed[]): Listing {
  const list = recorded?.lists.find((one) => one.kind === kind);
  return list === undefined || list.count === 0 ? folderListing(entries) : { count: list.count, chars: list.chars, sources: list.sources };
}

/**
 * What the user's Claude Code setup costs every turn in `at.project`, and what to slim: the files and the skill and
 * agent type listings each session loads, the lines they repeat, the rule lines that may override a core rule, the
 * settings findings, where each skill and agent type was used since `at.since` (or, past `at.maxBytes` of transcripts,
 * in the newest ones read), and which of them changed since the read window starts, with Claude Code's
 * `/skill-doctor` run beside the transcript read.
 * It only reads.
 */
export async function scanSetup(ports: SetupScanPorts, at: SetupScanInput): Promise<SetupScan> {
  const context = await readSessionContext(ports.files, ports.probe, at);
  const rules = await scanRules(ports.files, ports.probe, at, at.conflicts);
  const [usage, doctor] = await Promise.all([
    readTranscriptUse({ source: ports.transcripts, reader: ports.reader, toolCall: ports.toolCall, paths: ports.paths }, at.sessions, { since: at.since, maxBytes: at.maxBytes }),
    ports.doctor.read(at.project),
  ]);
  const recorded = await readSessionLists(ports.transcripts, at.sessions, at.project);
  return {
    context,
    listing: listingOf(recorded, 'skills', context.skills),
    agentListing: listingOf(recorded, 'agents', context.agents),
    duplicates: findDuplicates(context.files),
    overrides: rules.candidates.filter((candidate) => !at.cleared(candidate)),
    recorded: rules.recorded.length,
    settings: [
      ...(await scanSettings(ports.permissions, ports.files, { userSettings: at.paths.userSettings(at.userHome), userHome: at.userHome, project: at.project }, at.settings, at.keep, at.secrets, usage.hooks)),
      ...(ports.plugin === undefined ? [] : await scanPluginHooks(ports.files, ports.plugin, at, usage.hooks, at.secrets)),
    ],
    usage,
    recent: await changedSince(ports.files, [...context.skills, ...context.agents], usage.since),
    doctor,
  };
}
