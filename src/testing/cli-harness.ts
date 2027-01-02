import assert from 'node:assert/strict';
import type { Sleep } from '../core/lock.ts';
import type { UiPin } from '../ui/released.ts';
import { join, relative, resolve } from 'node:path';
import { runCli } from '../cli/run.ts';
import type { CliRuntime, Output, ProcessExit, SelfLocation } from '../cli/runtime.ts';
import { CONFIG_LIMITS, RULE_CONFLICT_LIMITS } from '../config/limits.ts';
import { formatConfig } from '../config/load.ts';
import type { ConfigFormat } from '../config/migrate.ts';
import { CONFIG_VERSION } from '../config/types.ts';
import { FOLLOWUP_STATUSES, TASK_STATUSES } from '../register/model.ts';
import type { SignalSource } from '../core/ending-signals.ts';
import type { FileBytes } from '../core/file-bytes.ts';
import type { Files } from '../core/files.ts';
import { isRecord, stringField, type JsonRecord } from '../core/guards.ts';
import { KIT_NAME, resolveKitHome, type Env } from '../core/home.ts';
import { KIT_VERSION } from '../core/version.ts';
import { stampFooter, withStampFooter } from '../core/stamp.ts';
import { cliLauncherFolder } from '../restore/cli-launcher.ts';
import { SessionRecordStore } from '../sessions/record.ts';
import type { PathProbe } from '../core/path-probe.ts';
import { isAtOrBelow } from '../core/paths.ts';
import type { FolderListing } from '../core/folder-walk.ts';
import type { ProgramRunner } from '../core/program-runner.ts';
import type { StoreFolders } from '../plugin-store/store.ts';
import type { TranscriptSource } from '../budget/discover.ts';
import type { HostSource, ShippedHosts } from '../composition/host-ports.ts';
import type { RequirementsCheck } from '../requirements/requirements.ts';
import type { WorktreePorts } from '../worktree/remove.ts';
import type { RestorePorts } from '../restore/ports.ts';
import type { Processes } from '../open/processes.ts';
import type { SessionProcesses } from '../open/session-processes.ts';
import type { StepHandoff } from '../open/step-handoff.ts';
import type { TerminalModes } from '../open/terminal-reset.ts';
import type { CommitLog } from '../push-guard/commit-size.ts';
import type { ChangeGit } from '../changes/source.ts';
import type { RepoState } from '../push-guard/push.ts';
import type { Checkout } from '../statusline/head-file.ts';
import type { GitHooks } from '../git-hooks/hooks-place.ts';
import type { SecretsGit } from '../secret-guard/secrets-git.ts';
import type { CredentialStore } from '../core/credentials.ts';
import type { KeyPorts } from '../core/terminal.ts';
import type { OverlayPorts } from '../overlay/overlay-ports.ts';
import type { ServePorts } from '../serve/ports.ts';
import { givenAtStart } from './fake-serve.ts';
import type { TerminalHostOps } from '../composition/terminal-host-repin.ts';
import type { HttpClient } from '../core/http.ts';
import type { BundleVerifier, ReleaseAttestations } from '../kit/kit-attestation.ts';
import type { GhRunner } from '../adapters/connectors/github/gh.ts';
import type { ShellRunner } from '../test-run/shell.ts';
import type { KitTree } from '../kit/kit-tree.ts';
import type { InstallMark } from '../kit/install-mark.ts';
import type { PrivateFolder } from '../core/private-folder.ts';
import type { LauncherFiles } from '../kit/launcher.ts';
import type { FolderPrivacy } from '../core/folder-privacy.ts';
import type { HostCpu } from '../delivery/cpu.ts';
import type { HostMemory } from '../delivery/memory.ts';
import type { Every, StarterWatch } from '../delivery/starter-watch.ts';
import type { FolderSignals } from '../core/folder-signals.ts';
import type { StepRunner } from '../delivery/steps.ts';
import type { HookRunner } from '../deploy/hooks.ts';
import type { PullGit } from '../sync/pull-conflicts.ts';
import type { TaskFilesGit } from '../overlap/task-files-git.ts';
import type { MergeGit } from '../merge/git.ts';
import type { TreeState } from '../delivery/push-pass.ts';
import type { PackageRegistry } from '../package-guard/registry.ts';
import { CONTEXT_MAX_CHARS, TEAM_RULES_MAX_CHARS } from '../rules/pack.ts';
import type { ExecPorts } from '../exec/ports.ts';
import type { TerminalPrograms } from '../composition/terminal-programs.ts';
import type { ChatWebhook } from '../core/webhook.ts';
import type { ChatSource } from '../composition/chat-ports.ts';
import type { OwnerProofAdapters } from '../owner-proof/port.ts';
import type { PointerGit } from '../setup/pointer-ignore.ts';
import { FakeClock } from './fake-clock.ts';
import { FakeUserPath, quietRestore } from './fake-restore.ts';
import { FakeSessionProcesses } from './fake-session-processes.ts';
import { MemoryFiles, memoryFileBytes } from './memory-files.ts';
import { MemoryFolderListing } from './memory-folder-listing.ts';
import { programOverGh } from './program-over-gh.ts';
import { quietWorld } from './quiet-world.ts';
import { shippedPermissions } from './shipped-permissions.ts';
import { textFileBytes } from './text-file-bytes.ts';

/** The user's home folder the CLI sees; the default skills folder lives under it. */
export const USER_HOME = join('/', 'u');
/** The kit home, set through `$TEAMRIG_HOME`. */
export const KIT = join('/', 'kit');
/** The default kit home of `USER_HOME`, the one whose session starts write the user's PATH (`atDefaultHome`). */
export const DEFAULT_KIT = join(USER_HOME, '.teamrig');
/** The id of the team the harness runs, which its stamped posts name in their hidden marker (stamp.ts). */
export const TEAM_ID = 'app';
export const TEAM_HOME = join(KIT, 'teams', TEAM_ID);

/** `body` ending with the footer the harness team's posts carry at this kit's version, its marker naming {@link TEAM_ID}. */
export function teamStamped(body: string): string {
  return withStampFooter(body, KIT_VERSION, TEAM_ID);
}

/** The footer alone the harness team's posts carry at `version`, its marker naming {@link TEAM_ID}. */
export function teamStampFooter(version: string = KIT_VERSION): string {
  return stampFooter(version, TEAM_ID);
}
export const CONFIG_PATH = join(TEAM_HOME, 'config.json');
export const EVENTS_PATH = join(TEAM_HOME, 'state', 'events.jsonl');
export const EVENTS_LOCK_PATH = join(TEAM_HOME, 'state', 'events.lock');
export const RENAMES_PATH = join(TEAM_HOME, 'state', 'renames.jsonl');
export const SKILLS_DIR = join(USER_HOME, '.claude', 'skills');
/** The user's Claude Code settings, where doctor tells the user to paste the secret deny lines no settings file holds. */
export const USER_SETTINGS = join(USER_HOME, '.claude', 'settings.json');
/** Claude Code settings that hold every secret deny line of every platform, for a spec that writes the user's settings itself. */
export const HELD_DENY: JsonRecord = { permissions: { deny: heldDenyLines() } };

function heldDenyLines(): string[] {
  const permissions = shippedPermissions();
  return [...new Set([...permissions.denyLines('linux', USER_HOME), ...permissions.denyLines('win32', USER_HOME)])];
}
/** The project folder the CLI runs in, tied to team `app` by its pointer. */
export const APP = resolve('/', 'work', 'app');
export const POINTER = join(APP, '.teamrig.json');
export const CLAUDE_SESSION = '0123abcd-0000-4000-8000-00000000000a';
/** The pid of every run of the CLI. */
export const CLI_PID = 4242;
/** A team in the current config format, as `team create` writes it: an older one has a pending step. */
export const TEAM: JsonRecord = { configVersion: CONFIG_VERSION, sessions: ['lead', 'alpha', 'bravo'], roles: { lead: 'lead' } };
/** A pinned terminal host that keeps its secret in `TERM_CHANNEL`. */
export const HIDING_HOSTS: JsonRecord = { terminalHosts: { term: { path: '/opt/term/host', sha256: 'a'.repeat(64), secretEnv: ['TERM_CHANNEL'] } } };
/** {@link TEAM}'s roles with alpha its security reviewer and bravo its delivery owner. */
export const OVERSEEN_ROLES: JsonRecord = { lead: 'lead', securityReviewer: 'alpha', deliveryOwner: 'bravo' };
/** {@link TEAM} holding both oversight roles ({@link OVERSEEN_ROLES}), so `check` raises no ROLE-MISSING (T5477). */
export const OVERSEEN_TEAM: JsonRecord = { ...TEAM, roles: OVERSEEN_ROLES };
/** {@link TEAM} with the context refresh's automatic restart on (`refresh.autoRestart`, on for the lead only by default). */
export const AUTO_RESTART_TEAM: JsonRecord = { ...TEAM, refresh: { autoRestart: true } };
/** {@link TEAM} with the setup flow's budget step done (`budget.enabled`), so a spec's setup checks can all pass (T6213). */
export const SET_UP_TEAM: JsonRecord = { ...TEAM, budget: { enabled: true } };
const longestList = (limit: { readonly maxItems: number; readonly maxLength: number }, letter: string) =>
  Array.from({ length: limit.maxItems }, () => letter.repeat(limit.maxLength));
/**
 * {@link TEAM} with the values its lead's start prints at their longest, its session names kept: owner gates,
 * protected branches, kept local rules, the zone, a team above's reviewer and the message, register, skill, push,
 * prompt, delivery, tab, commit, budget, alert and priorities keys. The lead's start then nears the context cap, so a team rules file ({@link rulesToOverflow}) pushes its long
 * notes out; the shorter core rules (T2539) left too much room for the first three alone to do it.
 */
export const LONG_RULES_TEAM: JsonRecord = {
  ...TEAM,
  timeZone: 'Australia/Eucla',
  ownerGates: longestList(CONFIG_LIMITS.ownerGates, 'g'),
  messages: { maxLines: CONFIG_LIMITS.maxLines.max },
  roles: { ...OVERSEEN_ROLES, securityReviewer: `${'t'.repeat(32)}/${'r'.repeat(32)}` },
  register: {
    requireNoteOn: [...TASK_STATUSES].sort((a, b) => b.length - a.length).slice(0, CONFIG_LIMITS.requireNoteOn.maxItems),
    requireEvidenceOnDone: true,
    requireSkillOnDone: true,
    requireFollowupsOn: FOLLOWUP_STATUSES.slice(0, CONFIG_LIMITS.requireFollowupsOn.maxItems),
    ownerSource: 'o'.repeat(32),
  },
  skills: { sharedPrefix: 's'.repeat(32) },
  pushGuard: { protectedBranches: longestList(CONFIG_LIMITS.protectedBranches, 'b'), pushToProtected: 'ask' },
  prompts: { hookAsks: 'refuse' },
  delivery: { schedule: { queueCutoffUtc: '22:30' } },
  tabStatus: { enabled: true },
  commits: { maxLines: CONFIG_LIMITS.commitMaxLines.max, maxFiles: CONFIG_LIMITS.commitMaxFiles.max, largeCommitTrailer: 'T'.repeat(40), gate: 'refuse' },
  budget: {
    enabled: true,
    targetPct: 50.98765432109876,
    reservePct: 48.98765432109876,
    subagentWeight: 9.87654321,
    accountLead: 'a'.repeat(32),
    shareFloorPct: CONFIG_LIMITS.shareFloorPct.max,
  },
  alerts: { persistentFailureHours: CONFIG_LIMITS.persistentFailureHours.max },
  priorities: {
    classes: ['Roadmap', 'm'.repeat(32), 'Improvements'],
    maintenanceClass: 'm'.repeat(32),
    allocation: { Roadmap: 60, ['m'.repeat(32)]: 25, Improvements: 15 },
    slicesPerSession: CONFIG_LIMITS.slicesPerSession.max,
    maxOwnerDecisions: CONFIG_LIMITS.maxOwnerDecisions.max,
  },
  ruleConflicts: Array.from({ length: CONFIG_LIMITS.ruleConflicts.maxItems }, (_, index) => ({
    file: 'f'.repeat(RULE_CONFLICT_LIMITS.fileMaxLength),
    text: String(index).padStart(RULE_CONFLICT_LIMITS.textMaxLength, 't'),
    rule: 'worktrees',
    wins: 'local',
    reason: 'r'.repeat(RULE_CONFLICT_LIMITS.reasonMaxLength),
  })),
};
/** The heading a session's own team rules file comes under in its start context (`teamRulesPart`). */
const OWN_RULES_HEADING = "\n\n# Your team's rules\n";

/**
 * A team rules file one character too long to fit beside `roomy`, a start context with its long notes in full and no
 * rules file, so the rules file fits only once a long note comes as its pointer (T1376). Sized from the start itself,
 * its margin hangs on no rule's length; it asserts the start leaves such a file within TEAM_RULES_MAX_CHARS.
 */
export function rulesToOverflow(roomy: string): string {
  const length = CONTEXT_MAX_CHARS - roomy.length - OWN_RULES_HEADING.length + 1;
  assert.ok(length > 0 && length <= TEAM_RULES_MAX_CHARS, `a start ${roomy.length} characters long needs a rules file ${length} long`);
  return 'x'.repeat(length);
}

export interface CliResult {
  readonly code: ProcessExit;
  readonly stdout: readonly string[];
  readonly stderr: readonly string[];
}

/**
 * What `doctor` printed from its findings header (`DOCTOR `) to its install check (`INSTALL `), for specs of its
 * findings alone: the status lines before it have their own specs.
 */
export function findingLines(stdout: readonly string[]): readonly string[] {
  const header = stdout.findIndex((line) => line.startsWith('DOCTOR '));
  const from = header === -1 ? stdout : stdout.slice(header);
  const install = from.findIndex((line) => line.startsWith('INSTALL '));
  return install === -1 ? from : from.slice(0, install);
}

export interface RunOptions {
  readonly env?: Env;
  readonly stdin?: string;
  readonly branch?: string;
  /** The repository git reads, such as one on a detached HEAD; default one on `branch` with no push target or config. */
  readonly git?: RepoState;
  /** The checkout a reader that only shows the branch reads (the status line); default `git`, else the repository on `branch`. */
  readonly checkout?: Checkout;
  /** Where git puts the team pointer `team create` writes; default outside any repository. */
  readonly pointerGit?: PointerGit;
  readonly cwd?: string;
  /**
   * The person's home folder; default `USER_HOME`. A spec of a file a guard finds by the home folder gives
   * `resolve(USER_HOME)`: on a Windows machine `USER_HOME` names no drive, and the guards place a path with none on
   * the current folder's drive, as Windows does, so they would look for the file elsewhere than the home they are told.
   */
  readonly userHome?: string;
  /** The files the CLI sees for this run, such as a `FaultyFiles` over `files`; default `files`. */
  readonly files?: Files;
  /** The byte-exact files the CLI sees, such as one that fails on a path; default the run's files as UTF-8 text. */
  readonly fileBytes?: FileBytes;
  /** The config format the CLI reads, such as a newer release's; default the shipped one. */
  readonly configFormat?: ConfigFormat;
  /** cmd.exe's command line the `teamrig.cmd` shim passes; default none, as from Bash. */
  readonly cmdShimLine?: string;
  /** Whether the run may do an act that happens only once; default yes, as in a hook's own process. */
  readonly mayActOnce?: () => boolean;
  /** Whether the run may still write state a later event writes too; default yes, as in a hook's own process. */
  readonly mayWriteState?: () => boolean;
  /** The project history `teamrig changes` reads, such as a `FakeChangeGit`; default none. */
  readonly changeGit?: ChangeGit;
  /** The commits git lists for any range; default none. */
  readonly commitLog?: CommitLog;
  /** The repository `teamrig secrets` scans, such as a `FakeSecretsGit`; default none it can read. */
  readonly secretsGit?: SecretsGit;
  /** Where each repository's hook scripts live and their modes, such as a `FakeGitHooks`; default git reads no repository. */
  readonly gitHooks?: GitHooks;
  /** The operating system the CLI sees; default Linux. */
  readonly platform?: NodeJS.Platform;
  /** The machine's time zone; default UTC. */
  readonly timeZone?: string;
  /** The programs the CLI starts; default none is installed. */
  readonly processes?: Processes;
  /** The session launcher a `launch --step` hands its plan to; default none started the run. */
  readonly stepHandoff?: StepHandoff;
  /** The run's terminal modes, such as a `FakeTerminalModes` that counts resets; default one that counts them unseen. */
  readonly terminalModes?: TerminalModes;
  /** Whether stdin and stdout are a terminal a person types in; default true, false as under an AI CLI's shell tool. */
  readonly interactive?: boolean;
  /** The running session's processes; default the kit's own (`CliHarness.sessionProcesses`). */
  readonly sessionProcesses?: SessionProcesses;
  /** How the CLI waits, such as one that changes the world mid-wait; default the clock's, which only moves time. */
  readonly sleep?: Sleep;
  /** The wait a time limit races against (`CliRuntime.idleSleep`); default the quiet host's, which never ends. */
  readonly idleSleep?: Sleep;
  /** The CLI's repeating timer (`CliRuntime.every`), such as a `FakeEvery`'s; default the quiet host's, which never ticks. */
  readonly every?: Every;
  /** The released task UI the setup check holds the kit home to (`CliRuntime.releasedUi`); default none. */
  readonly releasedUi?: UiPin;
  /** The shell `teamrig test` runs in; default one that prints nothing and exits 0. */
  readonly shell?: ShellRunner;
  /** The GitHub CLI `issue sync` reads through; default one that sees no repository. */
  readonly gh?: GhRunner;
  /** The programs the CLI runs and waits for (`CliRuntime.run`), such as a host's wake program; default `gh`'s, else none answers. */
  readonly program?: ProgramRunner;
  /** The pinned hosts' files, copies and runs; default none is there and none answers. */
  readonly terminalHosts?: TerminalHostOps;
  /** The saved secrets `issue sync` reads tokens from; default a store with none. */
  readonly credentials?: CredentialStore;
  /** What `teamrig key` writes with; default no person at the terminal and writes to a store apart from `credentials`. */
  readonly keys?: KeyPorts;
  /** What `teamrig run` starts an AI CLI through; default no packages, a fake terminal, and a plain run that exits 0. */
  readonly overlay?: OverlayPorts;
  /** What `teamrig serve` runs on; default a fresh `FakeServe`'s ports, a socket held in memory. */
  readonly serve?: ServePorts;
  /** The outside API a connector adapter reaches; default one where no request is answered. */
  readonly http?: HttpClient;
  /** The check of a release's Sigstore bundle; default one that verifies none. */
  readonly releaseVerifier?: BundleVerifier;
  /** A release's attestations as its host serves them; default one that has none filed. */
  readonly releaseAttestations?: ReleaseAttestations;
  /** The folders and programs the CLI sees; default none. */
  readonly probe?: PathProbe;
  /** The plugin store the idle pass dates; default one with nothing in it. */
  readonly pluginStore?: StoreFolders;
  /** What the requirements check finds; default nothing is missing. */
  readonly requirements?: RequirementsCheck;
  /** The Claude Code transcripts `budget` measures; default none. */
  readonly transcripts?: TranscriptSource;
  /** The host ports the run is given; default the shipped host's (the quiet world's). */
  readonly host?: HostSource;
  /** Every host adapter the run sees shipped, by id (`--host`); default the quiet world's one shipped host. */
  readonly shippedHosts?: ShippedHosts;
  /** The worktrees `worktree remove` sees; default none. */
  readonly worktrees?: WorktreePorts;
  /** The folder listing `team export` walks; default one over the harness's own files. */
  readonly folders?: FolderListing;
  /**
   * The shutdown log and countdown `restore` sees; default no shutdown on record, a countdown that goes at once, and a
   * user PATH that already holds the kit home's bin folder, as on a machine a session start set up (T5095), so a
   * doctor run is clean unless a spec empties it.
   */
  readonly restore?: RestorePorts;
  /** The folder copies of a session start's self-install; default the quiet host's, which copies nothing. */
  readonly kitTree?: KitTree;
  /** The read-only mark on the kit home's install; default the quiet host's, which marks nothing. */
  readonly installMark?: InstallMark;
  /** What makes the kit home private; default the quiet host's, which sets nothing. */
  readonly privateFolder?: PrivateFolder;
  /** The kit home's files as the kit launcher reads them; default the quiet host's empty kit home. */
  readonly launcherFiles?: LauncherFiles;
  /** Who can read a folder; default the quiet host's, where every folder is the user's alone. */
  readonly folderPrivacy?: FolderPrivacy;
  /** The runner `teamrig queue` runs its step in; default one whose steps exit 0 at once. */
  readonly steps?: StepRunner;
  /** The host memory (queue's watch, `teamrig sessions`); default one that lists no process and measures nothing. */
  readonly memory?: HostMemory;
  /** The host CPU a heavy queued step's admission reads; default an idle one. */
  readonly cpu?: HostCpu;
  /** The processes that started a `teamrig queue` run; default a shell and its Claude Code, which never end. */
  readonly starters?: StarterWatch;
  /** The folder watches `teamrig events` looks again on, such as a `FakeFolderSignals`; default none can be watched. */
  readonly folderSignals?: FolderSignals;
  /** Where a `teamrig queue` run hears it is being ended; default none comes. */
  readonly signals?: SignalSource;
  /** The git `teamrig merge` drives; default the fake repository at /w/feat (testing/fake-merge-git.ts). */
  readonly mergeGit?: MergeGit;
  /** The git `teamrig pr conflicts` drives; default the fake clone of acme/web at /repo/web (testing/fake-pull-git.ts). */
  readonly pulls?: PullGit;
  readonly taskFiles?: TaskFilesGit;
  /** The working tree `teamrig queue --pre-push` reads; default no repository. */
  readonly trees?: TreeState;
  /** The runner `teamrig deploy` runs its checks, afterPull hooks and deploy command in; default one whose programs print nothing and exit 0. */
  readonly hooks?: HookRunner;
  /** The registry the package guard asks about an install; default one that holds no package. */
  readonly packageRegistry?: PackageRegistry;
  /** The process `teamrig exec` runs a command in and the checkout it binds to; default a spawner whose command exits 0 and a clean checkout of the fixture request's repository. */
  readonly exec?: ExecPorts;
  /** How `teamrig conformance terminal` stages and runs the pinned program; default the reference terminal over the protocol. */
  readonly terminalPrograms?: TerminalPrograms;
  /** The chat webhook posts go to; default one that keeps them and answers each as posted. */
  readonly webhook?: ChatWebhook;
  /** The team's chat connectors; default none. */
  readonly chats?: ChatSource;
  /** The owner proof adapter for each id, such as `fakeOwnerProof`'s; default none proved, so a proof enrolled is turned down. */
  readonly ownerProof?: OwnerProofAdapters;
  /** Where the CLI runs from and the node options it was started with; default the quiet world's, with none. */
  readonly self?: SelfLocation;
  /** The signal that the run's stdout reader is gone (`Output.closed`), which a spec aborts; default an output that never closes. */
  readonly outputClosed?: AbortSignal;
}

/**
 * The CLI over in-memory files, a fixed clock and a fake git, with the kit home at /kit and the
 * working folder in project /work/app, which a pointer ties to team `app`.
 */
export class CliHarness {
  readonly files: MemoryFiles;
  readonly clock = new FakeClock('2030-01-08T10:00:00Z');
  /** The processes a run sees unless it brings its own: none runs until a spec adds one, such as a lock's holder. */
  readonly sessionProcesses = new FakeSessionProcesses();
  /** The kit home `$TEAMRIG_HOME` names in a run: `KIT`, until `atDefaultHome`. */
  private home = KIT;

  /** Moves what the kit home holds to the default kit home, `DEFAULT_KIT`, which every later run uses. */
  async atDefaultHome(): Promise<this> {
    for (const path of this.files.paths().filter((held) => isAtOrBelow(held, KIT))) {
      await this.files.write(join(DEFAULT_KIT, relative(KIT, path)), this.files.get(path) ?? '');
      await this.files.remove(path);
    }
    this.home = DEFAULT_KIT;
    return this;
  }

  get kitHome(): string {
    return this.home;
  }

  /** `null` leaves out the team config or the project's team pointer; `undefined` takes the default. */
  constructor(config: JsonRecord | string | null = TEAM, pointer: string | null = '{"team": "app"}') {
    const text = config === null || typeof config === 'string' ? config : formatConfig(config);
    this.files = new MemoryFiles(
      {
        ...(text === null ? {} : { [CONFIG_PATH]: text }),
        ...(pointer === null ? {} : { [POINTER]: pointer }),
      },
      this.clock,
    );
  }

  /**
   * Sets the machine up as its owner would: the user's Claude Code settings with every secret deny line doctor prints,
   * then the team's auto mode lines and teamrig's allow rules (`automode install --yes`, T6902). A spec of another
   * doctor or check finding then starts with no `deny-missing` and no `AUTOMODE-MISSING`.
   */
  async holdSetUpMachine(): Promise<void> {
    await this.files.write(USER_SETTINGS, formatConfig(HELD_DENY));
    await this.installAutoMode();
  }

  /**
   * Runs `automode install --yes` for the team `env` picks, the harness team by default: a spec that writes the user's
   * settings itself, or runs doctor for another team, then starts with no `AUTOMODE-MISSING` (T6902).
   */
  async installAutoMode(env: Record<string, string> = {}): Promise<void> {
    const install = await this.run(['automode', 'install', '--yes'], { env });
    assert.equal(install.code, 0, install.stderr.join('\n'));
  }

  /** Writes a session record for each of `ids`, as each one's first tab start does: the setup check counts them opened (T6213). */
  async openedOnce(ids: readonly string[]): Promise<void> {
    const store = new SessionRecordStore(this.files, { sessions: join(TEAM_HOME, 'state', 'sessions') });
    for (const id of ids) {
      await store.write(id, { hostSession: `${id}-tab`, claudePid: 4100, at: new Date(this.clock.now()).toISOString() });
    }
  }

  async run(argv: readonly string[], options: RunOptions = {}): Promise<CliResult> {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const out: Output = {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
      ...(options.outputClosed === undefined ? {} : { closed: options.outputClosed }),
    };
    const code = await runCli(argv, this.runtime(options, out));
    return { code, stdout, stderr };
  }

  /** The runtime a run gets, for a spec of a class that takes one; by default what it prints goes nowhere. */
  runtime(options: RunOptions = {}, out: Output = { stdout: () => undefined, stderr: () => undefined }): CliRuntime {
    const env: Env = { TEAMRIG_HOME: this.home, ...options.env };
    const userHome = options.userHome ?? USER_HOME;
    return {
      env,
      userHome,
      cwd: options.cwd ?? APP,
      pid: CLI_PID,
      files: options.files ?? this.files,
      fileBytes: options.fileBytes ?? bytesOver(options.files ?? this.files),
      clock: this.clock,
      timeZone: options.timeZone ?? 'UTC',
      sleep: options.sleep ?? this.clock.sleep,
      ...quietWorld(options.branch, options.stdin),
      ...(options.idleSleep === undefined ? {} : { idleSleep: options.idleSleep }),
      ...(options.every === undefined ? {} : { every: options.every }),
      ...(options.releasedUi === undefined ? {} : { releasedUi: options.releasedUi }),
      ...(options.git === undefined ? {} : { git: options.git, checkout: options.git }),
      ...(options.checkout === undefined ? {} : { checkout: options.checkout }),
      ...(options.pointerGit === undefined ? {} : { pointerGit: options.pointerGit }),
      ...(options.commitLog === undefined ? {} : { commitLog: options.commitLog }),
      ...(options.changeGit === undefined ? {} : { changeGit: options.changeGit }),
      ...(options.secretsGit === undefined ? {} : { secretsGit: options.secretsGit }),
      ...(options.gitHooks === undefined ? {} : { gitHooks: options.gitHooks }),
      ...(options.platform === undefined ? {} : { platform: options.platform }),
      ...(options.processes === undefined ? {} : { processes: options.processes }),
      ...(options.stepHandoff === undefined ? {} : { stepHandoff: options.stepHandoff }),
      ...(options.terminalModes === undefined ? {} : { terminalModes: options.terminalModes }),
      ...(options.interactive === undefined ? {} : { interactive: options.interactive }),
      sessionProcesses: options.sessionProcesses ?? this.sessionProcesses,
      ...(options.shell === undefined ? {} : { shell: options.shell }),
      ...programOf(options),
      ...(options.terminalHosts === undefined ? {} : { terminalHosts: options.terminalHosts }),
      ...(options.credentials === undefined ? {} : { credentials: options.credentials }),
      ...(options.keys === undefined ? {} : { keys: options.keys }),
      ...(options.overlay === undefined ? {} : { overlay: options.overlay }),
      ...(options.serve === undefined ? {} : { serve: givenAtStart(options.serve) }),
      ...(options.http === undefined ? {} : { http: options.http }),
      ...(options.releaseVerifier === undefined ? {} : { releaseVerifier: options.releaseVerifier }),
      ...(options.releaseAttestations === undefined ? {} : { releaseAttestations: options.releaseAttestations }),
      ...(options.probe === undefined ? {} : { probe: options.probe }),
      ...(options.pluginStore === undefined ? {} : { pluginStore: options.pluginStore }),
      ...(options.requirements === undefined ? {} : { requirements: options.requirements }),
      ...(options.transcripts === undefined ? {} : { transcripts: options.transcripts }),
      ...(options.host === undefined ? {} : { host: options.host }),
      ...(options.shippedHosts === undefined ? {} : { shippedHosts: options.shippedHosts }),
      ...(options.worktrees === undefined ? {} : { worktrees: options.worktrees }),
      folders: options.folders ?? new MemoryFolderListing(this.files),
      restore: options.restore ?? cliOnPathRestore(env, userHome),
      ...(options.kitTree === undefined ? {} : { kitTree: options.kitTree }),
      ...(options.installMark === undefined ? {} : { installMark: options.installMark }),
      ...(options.privateFolder === undefined ? {} : { privateFolder: options.privateFolder }),
      ...(options.launcherFiles === undefined ? {} : { launcherFiles: options.launcherFiles }),
      ...(options.folderPrivacy === undefined ? {} : { folderPrivacy: options.folderPrivacy }),
      ...(options.steps === undefined ? {} : { steps: options.steps }),
      ...(options.memory === undefined ? {} : { memory: options.memory }),
      ...(options.cpu === undefined ? {} : { cpu: options.cpu }),
      ...(options.starters === undefined ? {} : { starters: options.starters }),
      ...(options.folderSignals === undefined ? {} : { folderSignals: options.folderSignals }),
      ...(options.signals === undefined ? {} : { signals: options.signals }),
      ...(options.mergeGit === undefined ? {} : { mergeGit: options.mergeGit }),
      ...(options.pulls === undefined ? {} : { pulls: options.pulls }),
      ...(options.taskFiles === undefined ? {} : { taskFiles: options.taskFiles }),
      ...(options.trees === undefined ? {} : { trees: options.trees }),
      ...(options.hooks === undefined ? {} : { hooks: options.hooks }),
      ...(options.packageRegistry === undefined ? {} : { packageRegistry: options.packageRegistry }),
      ...(options.exec === undefined ? {} : { exec: options.exec }),
      ...(options.terminalPrograms === undefined ? {} : { terminalPrograms: options.terminalPrograms }),
      ...(options.webhook === undefined ? {} : { webhook: options.webhook }),
      ...(options.chats === undefined ? {} : { chats: options.chats }),
      ...(options.ownerProof === undefined ? {} : { ownerProof: options.ownerProof }),
      ...(options.self === undefined ? {} : { self: options.self }),
      out,
      mayActOnce: options.mayActOnce ?? (() => true),
      mayWriteState: options.mayWriteState ?? (() => true),
      ...(options.configFormat === undefined ? {} : { configFormat: options.configFormat }),
      ...(options.cmdShimLine === undefined ? {} : { cmdShimLine: options.cmdShimLine }),
    };
  }
}

/** The program runner a run is given: the spec's own, else one over its `gh`, else the quiet world's. */
function programOf(options: RunOptions): { readonly run?: ProgramRunner } {
  if (options.program !== undefined) {
    return { run: options.program };
  }
  return options.gh === undefined ? {} : { run: programOverGh(options.gh) };
}

/** Quiet restore ports on a machine whose user PATH already holds the kit home's bin folder (T5095). */
function cliOnPathRestore(env: Env, userHome: string): RestorePorts {
  return { ...quietRestore(), userPath: new FakeUserPath([cliLauncherFolder(resolveKitHome(env, userHome))]) };
}

/** A PreToolUse payload for a Bash call in the project folder. */
export function bash(command: string): string {
  return JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: APP });
}

/** A PreToolUse hook's permission field `key`, or undefined when it printed nothing or only added context. */
function permissionField(result: CliResult, key: 'permissionDecision' | 'permissionDecisionReason'): string | undefined {
  const [line] = result.stdout;
  if (line === undefined) {
    return undefined;
  }
  const parsed: unknown = JSON.parse(line);
  const output = isRecord(parsed) ? parsed['hookSpecificOutput'] : undefined;
  assert.ok(isRecord(output));
  return stringField(output, key);
}

/** A PreToolUse hook's permission decision, or undefined when it printed nothing or only added context. */
export function decisionOf(result: CliResult): string | undefined {
  return permissionField(result, 'permissionDecision');
}

/** The reason a PreToolUse hook gave for its permission decision, or undefined when it gave none. */
export function reasonOf(result: CliResult): string | undefined {
  return permissionField(result, 'permissionDecisionReason');
}

/** The SessionStart hook's context, from its one output line. */
export function contextOf(result: CliResult): string {
  assert.equal(result.stdout.length, 1);
  const parsed: unknown = JSON.parse(result.stdout[0] ?? '');
  assert.ok(typeof parsed === 'object' && parsed !== null && 'hookSpecificOutput' in parsed);
  const output = parsed.hookSpecificOutput;
  assert.ok(typeof output === 'object' && output !== null && 'additionalContext' in output);
  return String(output.additionalContext);
}

/** The line a hook shows the human (`systemMessage`) in its one output line; undefined when it shows none. */
export function noticeOf(result: CliResult): string | undefined {
  assert.equal(result.stdout.length, 1);
  const parsed: unknown = JSON.parse(result.stdout[0] ?? '');
  assert.ok(isRecord(parsed));
  return stringField(parsed, 'systemMessage');
}

/** How the status line every opened start shows begins (status/report.ts, T6213). */
const STATUS_LEAD = `${KIT_NAME} ${KIT_VERSION} active · `;

/**
 * The session-start notice past its status line, for specs of the other notes it carries: undefined when the start
 * shows only the status line, or nothing.
 */
export function notesOf(result: CliResult): string | undefined {
  const notice = noticeOf(result);
  if (notice === undefined) {
    return undefined;
  }
  const lines = notice.split('\n');
  const notes = lines[0]?.startsWith(STATUS_LEAD) === true ? lines.slice(1) : lines;
  return notes.length === 0 ? undefined : notes.join('\n');
}

/** The prompt hook's one JSON line, printed when it titles the tab: the title, and its context when it has one. */
export function titledPromptOf(result: CliResult): { readonly title: string | undefined; readonly context: string | undefined } {
  assert.equal(result.stdout.length, 1);
  const parsed: unknown = JSON.parse(result.stdout[0] ?? '');
  assert.ok(isRecord(parsed));
  const output = parsed['hookSpecificOutput'];
  assert.ok(isRecord(output) && output['hookEventName'] === 'UserPromptSubmit');
  return { title: stringField(output, 'sessionTitle'), context: stringField(output, 'additionalContext') };
}

/** The team's rename log as `[id, from, to, by]` per record; empty when it does not exist. */
export async function renameRecordsOf(kit: CliHarness): Promise<string[][]> {
  const text = (await kit.files.read(RENAMES_PATH)) ?? '';
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const record: unknown = JSON.parse(line);
      assert.ok(typeof record === 'object' && record !== null && 'id' in record && 'from' in record && 'to' in record && 'by' in record);
      return [String(record.id), String(record.from), String(record.to), String(record.by)];
    });
}

/** The byte port over a run's files: byte for byte over `MemoryFiles`, else each file's bytes as its UTF-8 text. */
function bytesOver(files: Files): FileBytes {
  return files instanceof MemoryFiles ? memoryFileBytes(files) : textFileBytes(files);
}
