import type { TranscriptSource } from '../budget/discover.ts';
import type { HostSource, ShippedHosts } from '../composition/host-ports.ts';
import type { TerminalPrograms } from '../composition/terminal-programs.ts';
import type { ConfigFormat } from '../config/migrate.ts';
import type { HostCpu } from '../delivery/cpu.ts';
import type { OwnerProofAdapters } from '../owner-proof/port.ts';
import type { HostMemory } from '../delivery/memory.ts';
import type { TreeState } from '../delivery/push-pass.ts';
import type { Every, StarterWatch } from '../delivery/starter-watch.ts';
import type { StepRunner } from '../delivery/steps.ts';
import type { TicketReads } from '../delivery/ticket-reads.ts';
import type { SignalSource } from '../core/ending-signals.ts';
import type { FileBytes } from '../core/file-bytes.ts';
import type { Files } from '../core/files.ts';
import type { FolderSignals } from '../core/folder-signals.ts';
import type { FolderListing } from '../core/folder-walk.ts';
import type { Env } from '../core/home.ts';
import type { HttpClient } from '../core/http.ts';
import type { ChatWebhook } from '../core/webhook.ts';
import type { ChatSource } from '../composition/chat-ports.ts';
import type { ExecPorts } from '../exec/ports.ts';
import type { HookEventName, HookReply } from '../ports/host/index.ts';
import type { PromptCarry } from '../hooks/hook-carry.ts';
import type { Clock, Sleep } from '../core/lock.ts';
import type { UiPin } from '../ui/released.ts';
import type { PathProbe } from '../core/path-probe.ts';
import type { StoreFolders } from '../plugin-store/store.ts';
import type { CredentialStore } from '../core/credentials.ts';
import type { KeyPorts } from '../core/terminal.ts';
import type { TerminalHostOps } from '../composition/terminal-host-repin.ts';
import type { ProgramRunner } from '../core/program-runner.ts';
import type { PullGit } from '../sync/pull-conflicts.ts';
import type { TaskFilesGit } from '../overlap/task-files-git.ts';
import type { MergeGit } from '../merge/git.ts';
import type { RequirementsCheck } from '../requirements/requirements.ts';
import type { HookRunner } from '../deploy/hooks.ts';
import type { PackageRegistry } from '../package-guard/registry.ts';
import type { WorktreePorts } from '../worktree/remove.ts';
import type { RestorePorts } from '../restore/ports.ts';
import type { BundleVerifier, ReleaseAttestations } from '../kit/kit-attestation.ts';
import type { KitTree } from '../kit/kit-tree.ts';
import type { InstallMark } from '../kit/install-mark.ts';
import type { PrivateFolder } from '../core/private-folder.ts';
import type { LauncherFiles } from '../kit/launcher.ts';
import type { FolderPrivacy } from '../core/folder-privacy.ts';
import type { Processes } from '../open/processes.ts';
import type { SessionProcesses } from '../open/session-processes.ts';
import type { StepHandoff } from '../open/step-handoff.ts';
import type { TerminalModes } from '../open/terminal-reset.ts';
import type { OverlayPorts } from '../overlay/overlay-ports.ts';
import type { CommitLog } from '../push-guard/commit-size.ts';
import type { ChangeGit } from '../changes/source.ts';
import type { RepoState } from '../push-guard/push.ts';
import type { GitHooks } from '../git-hooks/hooks-place.ts';
import type { SecretsGit } from '../secret-guard/secrets-git.ts';
import type { Checkout } from '../statusline/head-file.ts';
import type { PointerGit } from '../setup/pointer-ignore.ts';
import type { ShellRunner } from '../test-run/shell.ts';
import type { ServePorts } from '../serve/ports.ts';

export interface Output {
  stdout(line: string): void;
  stderr(line: string): void;
  /**
   * Aborts once stdout's reader is gone (`teamrig events --json | head -1`). A write after that is dropped without an
   * error, so a command that prints until it is stopped has only this to end on. Absent on an output that keeps its
   * lines and so cannot close: a guard's answer, a queued step's log.
   */
  readonly closed?: AbortSignal;
}

/** Where this CLI runs from, so `teamrig open` can start it again in a new tab, where the plugin's bin folder is not on PATH. */
export interface SelfLocation {
  /** The Node.js program running this CLI. */
  readonly node: string;
  /** This CLI's entry script. */
  readonly script: string;
  /** The options node took on its command line before the script (`process.execArgv`), which `teamrig exec` checks (exec/node-launch.ts). */
  readonly execArgv: readonly string[];
}

/** Everything the CLI takes from the process, as one port so every command runs in tests. */
export interface CliRuntime {
  readonly env: Env;
  readonly userHome: string;
  readonly cwd: string;
  readonly pid: number;
  readonly files: Files;
  /** Byte-exact files, for copies that must match their original (`setup backup` and `setup restore`). */
  readonly fileBytes: FileBytes;
  readonly clock: Clock;
  /** The machine's IANA time zone, which the team config's `timeZone` overrides. */
  readonly timeZone: string;
  readonly sleep: Sleep;
  /** A wait that never holds the process open (`idleSleep`, core/lock.ts): the limit `doctor` races each install probe against. */
  readonly idleSleep: Sleep;
  /** A repeating timer that never holds the process open, for work that must go on beside a long one: `issue watch` renews its lease during a sync. */
  readonly every: Every;
  /** The task UI this teamrig's release pins (`RELEASED_UI`, ui/pin.ts), which a spec swaps for one it can install. */
  readonly releasedUi: UiPin | undefined;
  readonly git: RepoState;
  /**
   * The checked-out branch and commit for a reader that only shows them, read from the HEAD file with no git process
   * (statusline/head-file.ts): the status line reads it on every refresh (T6808). A guard that judges by the branch
   * reads `git`.
   */
  readonly checkout: Checkout;
  /** Every setting git applies in a folder under an environment, for `git-credential` (`effectiveGitSettings`, core/git-run.ts). */
  readonly gitSettings: (dir: string, env: Env) => string | undefined;
  /** Whether git tracks or ignores a team pointer, for `team create`. */
  readonly pointerGit: PointerGit;
  /** The commits of a range, for the small-commits rule. */
  readonly commitLog: CommitLog;
  /** The staged change and the pushed commits `teamrig secrets` scans, read as the git hook that runs it sees them. */
  readonly secretsGit: SecretsGit;
  /** Where each repository's git hook scripts live and their modes, for install's git hooks step (T7021). */
  readonly gitHooks: GitHooks;
  readonly out: Output;
  /**
   * Whether this run's stdin and stdout are a terminal a person types in: false under an AI CLI's shell tool or a
   * pipe, where `teamrig ui` cannot draw and opens a split of the session's tmux pane or a tab of its Windows Terminal window instead (T5105, T5831).
   */
  readonly interactive: boolean;
  readonly platform: NodeJS.Platform;
  /**
   * The ports of the AI CLI this run works in, built for an environment and platform: read them with `hostOf` (host.ts).
   * The process starts with the default host's; `runCli` swaps in the one the run names (src/cli/host-choice.ts).
   */
  readonly host: HostSource;
  /**
   * The id the run named with `--host`; undefined when it named none. A tab the run opens passes it on to `launch`,
   * so a session started for one host runs in it, never in the default one (T5006).
   */
  readonly hostId?: string;
  /**
   * Every host adapter teamrig ships with by id, the one the run works in among them: for the host a run names
   * (`--host`), and for what holds on a machine whatever host runs the session, the hosts' own secret files
   * (`hostSecretFilesOf`, host.ts).
   */
  readonly shippedHosts: ShippedHosts;
  /** Terminal launchers and Claude Code, for `teamrig open` and `teamrig launch`. */
  readonly processes: Processes;
  /** The session launcher that started a `launch --step`, which runs the program the step hands it (T5757). */
  readonly stepHandoff: StepHandoff;
  /** This run's terminal, whose modes a host program run on it may leave on, turned off after it ends (T7708). */
  readonly terminalModes: TerminalModes;
  /** What `teamrig run` starts an AI CLI through: the task view's packages and the person's terminal (T6118). */
  readonly overlay: OverlayPorts;
  /**
   * What `teamrig serve` runs on: its 127.0.0.1 socket, its record, the asks of a recorded service and the browser (T7171).
   * Given at serve's start, so their modules stay out of a guard thread's start (on-use-ports.ts).
   */
  readonly serve: () => Promise<ServePorts>;
  /** The running session's Claude Code process and its tab, which the automatic context refresh ends. */
  readonly sessionProcesses: SessionProcesses;
  /** The shell `teamrig test` runs its command line in. */
  readonly shell: ShellRunner;
  /** The shell `teamrig queue` runs its step in, with this process's stdio and a time limit. */
  readonly steps: StepRunner;
  /** The host's free memory, processes and commit charge, and a watch of a queued step's process tree (its ledger record). */
  readonly memory: HostMemory;
  /** The host's CPU time, which a heavy queued step's admission reads for idle CPU (T2700). */
  readonly cpu: HostCpu;
  /** The processes that started this one, so a queued step whose launching shell was ended stops too. */
  readonly starters: StarterWatch;
  /** Tells when anything in a folder changes, so `teamrig events` looks at its files only then (T5758). */
  readonly folderSignals: FolderSignals;
  /** Where a queued step hears this process being ended (Ctrl-C, a kill, its terminal closing), so it ends its step first. */
  readonly signals: SignalSource;
  /** Runs the command-line tool of a connector, such as `gh`, each run held to the two connector limits of time and output (plugin-api/connector.ts). */
  readonly run: ProgramRunner;
  /** How `teamrig conformance terminal` stages and runs the pinned terminal program it checks: the protocol's limits. */
  readonly terminalPrograms: TerminalPrograms;
  /** The files, copies and runs of pinned outside terminal hosts, for `teamrig owner pin`. */
  readonly terminalHosts: TerminalHostOps;
  /** The system's saved secrets, where `teamrig issue sync` finds each owner's read-only GitHub token; only ever read. */
  readonly credentials: CredentialStore;
  /** The writes to those secrets and the person's terminal, for `teamrig key` alone. */
  readonly keys: KeyPorts;
  /** The API of an outside tool a connector reaches with no command line (plugin-api/connector.ts): https only. */
  readonly http: HttpClient;
  /** The check `kit update` makes of a release's Sigstore bundle, against the pinned trusted root (kit/kit-attestation.ts). */
  readonly releaseVerifier: BundleVerifier;
  /** Where `kit update` reads a release's attestation bundles: the release host's adapter (composition/release-attestations.ts). */
  readonly releaseAttestations: ReleaseAttestations;
  /** Whether a folder or a program is there. */
  readonly probe: PathProbe;
  /** A folder's entries as lstat sees them, a link never followed: the walk `team export` takes of a team's folder. */
  readonly folders: FolderListing;
  /** The plugin store's file and folder times, which the idle pass reads before it reopens a session. */
  readonly pluginStore: StoreFolders;
  readonly self: SelfLocation;
  /** The Claude Code transcripts `teamrig budget` measures: their folders and bytes. */
  readonly transcripts: TranscriptSource;
  /** What teamrig needs beside itself (git, Claude Code, Node.js) and lacks: told at session start, by `team create` and by `doctor`. */
  readonly requirements: RequirementsCheck;
  /** The git and file steps `teamrig worktree remove` takes. */
  readonly worktrees: WorktreePorts;
  /** The shutdown log and the countdown of the restore after a reboot. */
  readonly restore: RestorePorts;
  /** The folder copies a session start's self-install into the kit home's `versions/` takes (kit/kit-versions.ts). */
  readonly kitTree: KitTree;
  /** The read-only mark on the kit home's install, lifted under the install lock while teamrig changes it (kit/install-mark.ts). */
  readonly installMark: InstallMark;
  /**
   * Makes the kit home the user's alone (T7239): a session start and `kit install` create it 0700 on macOS and Linux,
   * or tighten one the user owns, so the umask never leaves it open to other accounts; nothing on Windows.
   */
  readonly privateFolder: PrivateFolder;
  /** The kit home's files as the kit launcher reads them, so a locked install change seeds its speed cache (kit/speed-cache-seed.ts). */
  readonly launcherFiles: LauncherFiles;
  /** Whether a folder is the user's alone, judged at its target (T7185, F2): serve records nothing in a kit home others can read. */
  readonly folderPrivacy: FolderPrivacy;
  /** The working tree `teamrig queue --pre-push` checks: clean or changed, and HEAD's tree. */
  readonly trees: TreeState;
  /** The git steps `teamrig merge` takes. */
  readonly mergeGit: MergeGit;
  /** The project history `teamrig changes` reads: commits in a range and the release index, read-only. */
  readonly changeGit: ChangeGit;
  /** The git steps `teamrig pr conflicts` takes: a pull request's head fetched and merged in the object store alone. */
  readonly pulls: PullGit;
  /** What each task's branches change, which a first start reads to name other work in its files or areas (T3190). */
  readonly taskFiles: TaskFilesGit;
  /** The programs `teamrig deploy` runs, its checks, afterPull hooks and deploy command: no shell, each with a time limit. */
  readonly hooks: HookRunner;
  /** The registry the package guard asks about the versions an install names: their publish times and advisories. */
  readonly packageRegistry: PackageRegistry;
  /** The process `teamrig exec` runs a reviewed command in, and the git checkout its binding check reads. */
  readonly exec: ExecPorts;
  /** The chat webhook `teamrig exec` posts its reviews and runs to, and an expired login's page goes to. */
  readonly webhook: ChatWebhook;
  /** The team's chat connectors (#2473): which configured sections are ones, and their ports built. */
  readonly chats: ChatSource;
  /** The OS-held key that signs an owner-only act after the owner's gesture, by the adapter `owner.proof.adapter` names. */
  readonly ownerProof: OwnerProofAdapters;
  /** The config format the run reads and migrates to; default the shipped one (tests give a newer release's). */
  readonly configFormat?: ConfigFormat;
  /** When a hook's every file lock wait gives up (hook-timeouts.ts); runCli sets it for a `hook` command. */
  readonly lockDeadline?: number | undefined;
  /** The event a hook's `--host-event` named, for a host whose hook input names none; runCli sets it for a `hook` command. */
  readonly hostEvent?: string | undefined;
  /**
   * Told of each reply a hook writes, after the host got its text; runHook (hook-run.ts) sets it for a `hook` command
   * to learn of a refusal without reading the host's output format.
   */
  readonly replied?: ((on: HookEventName, reply: HookReply) => void) | undefined;
  /**
   * Tool-end text kept for this prompt's reply, on a host whose tool-end reply has no room for it (`toolEndText:
   * 'next-prompt'`); runHook (hook-run.ts) sets it for a prompt hook, and writeReply gives it with the first prompt reply.
   */
  readonly carried?: PromptCarry | undefined;
  /** cmd.exe's whole command line, which the `teamrig.cmd` shim passes, for the arguments cmd cut at a line break (cmd-shim.ts). */
  readonly cmdShimLine?: string | undefined;
  /** The host lock ticket reads the steps of one dispatcher share (T7997); `dispatch` (queue-dispatch.ts) sets it for each step it runs. */
  readonly ticketReads?: TicketReads | undefined;
  /** Told how long a guard may take to answer (limitGuardAnswer, hook-guard-load.ts); undefined outside the guard entry. */
  readonly guardLimit?: ((ms: number) => void) | undefined;
  /**
   * Asked right before an act that may happen only once for a hook call (a post, a held record, a run of a command).
   * True in a hook's own process. In a resident teamrig's run (serve/hook-worker.ts) it is false and hands the whole run
   * back to its caller, which runs the hook itself: the place leaves with no act, and nothing that acts comes before it.
   */
  readonly mayActOnce: () => boolean;
  /**
   * Asked right before each attempt to write or remove state that a later event also writes. True in a hook's own
   * process. In a resident teamrig's run it is true only while the run's client still waits, so nothing newer of that
   * event exists; a no hands the whole run back to the client and stays a no to the run's end.
   */
  readonly mayWriteState: () => boolean;
  /** All of stdin, for hooks, which Claude Code feeds one JSON object. */
  readStdin(): Promise<string>;
  /**
   * The next line the person types on stdin, undefined at its end: the answer to a question asked in their own
   * terminal (`interactive`), such as `teamrig install`'s yes (src/cli/terminal-yes.ts).
   */
  readLine(): Promise<string | undefined>;
  /** A new unique id, such as a host lock's token. */
  newId(): string;
}

/**
 * Exit codes: 0 done, 1 failed, 2 refused by a team rule, 3 `teamrig open` found no terminal to open and
 * printed the command to run instead, 4 `/teamrig` printed the line the person must agree to before it runs
 * (`hook slash-command`, src/mod/slash-hand.ts asks), 10 `teamrig install --ask` read the person's typed yes (no
 * other run exits 10, so an older release, a usage error or a no never reads as a yes), 64 a command line it cannot
 * read, 75 `teamrig merge`'s merge command waits (run it again once the branch is merged).
 */
/** `wake` is a background hook's exit 2: with `asyncRewake`, Claude Code gives the model what it printed to stderr as a new turn. */
export const EXIT = { ok: 0, failed: 1, refused: 2, wake: 2, printed: 3, ask: 4, yes: 10, usage: 64, waiting: 75 } as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];
export type ProcessExit = number;

/** A request the team's rules or state refuse: printed as `REFUSED <reason>`, exit 2. */
export class RefusedError extends Error {
  override readonly name = 'RefusedError';
}

/** The refusal of a waiting step that `teamrig withdraw` took out of its wait: printed and exited as any refusal. */
export class WithdrawnError extends RefusedError {}
