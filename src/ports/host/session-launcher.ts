/**
 * The host's sessions as the core starts, finds and names them. So far the port tells the program's name, who the
 * host says a run is, what a child inherits of a session, which process runs one and what its command line says (a
 * fork, a background job), where a session ran, the program and arguments that start or resume one, and how the host
 * hands a running session a prompt from outside its tab (a wake).
 */

import type { ProgramResult } from '../../core/program-runner.ts';
import type { Unsupported } from './unsupported.ts';

/**
 * What the host tells a run about the session that started it. A host tells it its own way (Claude Code in the
 * environment of its hooks and of what its tools run), so the core asks here and reads no variable of a host.
 */
export interface SessionIdentity {
  /**
   * The folder the host started the session in, which stays put through a `cd` or a worktree: where a command run
   * from a subfolder finds its team, and where a session is resumed from. Undefined when the host tells none, as
   * in a run no session started.
   */
  readonly projectDir: string | undefined;
  /**
   * How the host was started, in the host's own word, kept as told for a session's restore record; undefined when
   * it tells none.
   */
  readonly startedAs: string | undefined;
  /** The session's kind in the host's own word, kept as told for the same record; undefined when it tells none. */
  readonly sessionKind: string | undefined;
  /**
   * The host's own id of the session this run belongs to, which a tab's binding to a session of the team is kept
   * by; undefined when the host tells none, as in the person's own shell.
   */
  readonly sessionId: string | undefined;
  /**
   * The effort level the host's environment forces on every session it starts, over the one a session picked, in the
   * host's own word; undefined when nothing forces one, and the session's own effort holds.
   */
  readonly forcedEffort: string | undefined;
}

/**
 * The environment variables a host tells a run about its session by, each by its name. They are names and no
 * reading, as teamrig holds the variables of every host it ships with on a machine, whatever host runs the session.
 */
export interface SessionVariables {
  /**
   * The marks of an agent's run: each is set, to any value, in what the host's agent runs (its tools, what they run,
   * its hooks) and in nothing the person starts themselves. teamrig tells an agent's run from the person's own by
   * them, so a host names one at least. Each is the host's own: teamrig counts every shipped host's marks on every
   * host, so a variable several vendors set, such as `AI_AGENT`, would be set on another host's person routes too.
   */
  readonly marks: readonly string[];
  /**
   * The other variables that say who the session is, such as its id and the folder it started in. A command line
   * that changes one of them, or a mark, would run a command as someone else, so the exec guard holds them all.
   */
  readonly identity: readonly string[];
}

/**
 * The environment variables a host sets for a session, by what a program teamrig starts may inherit of them. They
 * are names and no reading: teamrig filters the environment it hands a new session or a queued step by them.
 */
export interface ChildEnvironment {
  /**
   * Every variable the host sets for a session's own tools. A session or a step started from inside one must not
   * inherit them: it would look nested in its starter's session and could reach what the host keeps for that
   * session alone.
   */
  readonly session: readonly string[];
  /**
   * Those of `session` a step parked on disk keeps, so a `teamrig` it runs still resolves its parker's tab. What is
   * named here lands in a file, so none is a secret.
   */
  readonly parked: readonly string[];
  /** The host's own login. A session of the host keeps these; no other program teamrig starts gets them. */
  readonly login: readonly string[];
  /**
   * The variables the host sets for its tools only so what they run prints plain text, such as `NO_COLOR`. A tab or
   * session started from a tool run never inherits them, as its AI CLI would draw its whole screen without color
   * (T7479); a step keeps them, as its log is plain text. None is one of `session`. Left out, the host sets none.
   */
  readonly toolOutput?: readonly string[];
  /**
   * The variables that move the host's own folders, such as its config or temporary folder, which a teamrig run reads
   * to find the host's files. A hook run in a resident teamrig (T7567) takes them from its caller, as the hook's own
   * process would have. None is a secret. Left out, the host's folders never move.
   */
  readonly folders?: readonly string[];
  /**
   * The other variables the adapter reads of a run's environment, in none of the groups above. A terminal host may
   * have teamrig leave out neither these nor those of the other groups but `login`. Left out, the adapter reads no
   * other.
   */
  readonly reads?: readonly string[];
  /**
   * The variables that start a session in a mode of the host's, such as an experimental one, which a session started
   * in it resumes only in. teamrig records those a session runs with and sets them again when it resumes that
   * session (src/open/host-modes.ts), so a resume from another environment keeps the mode. What is named here lands
   * in a file, so none is a secret. Left out, the host has no such mode.
   */
  readonly modes?: readonly string[];
  /**
   * Which of `modes` a resumed or compacted session runs in: `kept`, the ones it began with, whatever the environment
   * of the command that resumes it; `environment`, the ones that command's environment sets. Left out, `environment`.
   */
  readonly modesOnResume?: ModesOnResume;
}

/** Which modes a resumed or compacted host session runs in (`ChildEnvironment.modesOnResume`). */
export type ModesOnResume = 'kept' | 'environment';

/** A running process as the system describes it, by what tells whose program it is. */
export interface RunningProgram {
  /** Its program's file name, such as `node` or a host's own binary. */
  readonly name: string;
  /** Its whole command line; empty when the system does not show it (a process of another user). */
  readonly commandLine: string;
}

/**
 * How a session of the host is to start, each part in teamrig's own terms: the host spells it its own way. A part
 * left undefined is the host's to pick.
 */
export interface SessionStart {
  /** The name the host shows the session under. */
  readonly name: string | undefined;
  /** The model the session runs on; undefined keeps the host's own default. */
  readonly model: string | undefined;
  /** The effort it works at; undefined keeps the host's own. */
  readonly effort: string | undefined;
  /** The host's id of an earlier session to go on in; undefined starts a new one. */
  readonly resume: string | undefined;
  /** A file of the host's settings to load over the person's own for this session; undefined loads none. */
  readonly settingsFile: string | undefined;
  /** Plugin folders to load for this session beside the host's installed plugins; empty loads those alone. */
  readonly pluginDirs: readonly string[];
  /** The first prompt, sent as the session starts; undefined waits for the person. */
  readonly prompt: string | undefined;
  /**
   * The sandbox the session's commands run in; undefined keeps the host's own config. The core asks only for one the
   * launcher's `restrictions` names, and refuses the start otherwise.
   */
  readonly sandbox: StartSandbox | undefined;
  /** When the host asks the person before a step, in the host's own word; undefined keeps the host's own config. */
  readonly approval: string | undefined;
  /**
   * Whether the session's commands reach the network under a workspace-write sandbox; undefined keeps the host's own
   * config. The core asks for it only from a launcher whose `restrictions` pins the network.
   */
  readonly network: boolean | undefined;
  /**
   * Whether the person's own config of the host already holds every setting `launchArgs` would pin for this start's
   * sandbox, as the launcher's `configPins` reads it: the launcher then passes none of those pins, and a project
   * file's keys for them loosen the start. The core sets it only when no project file sets one of them; false passes
   * every pin.
   */
  readonly pinsInConfig: boolean;
  /**
   * Folders outside the project that the session's own edits need, such as its team's task files, as
   * absolute paths; empty when it needs none. A host whose sandbox would refuse a write there grants each for this
   * session alone; a host whose sandbox does not hold the session's file edits passes nothing.
   */
  readonly writeFolders: readonly string[];
}

/** A sandbox a start can ask for: every kind but `external`, which a sandbox outside the host sets, not a flag. */
export type StartSandbox = Exclude<SandboxKind, 'external'>;

/**
 * The sandboxes and approval words a host's start passes. A part a team sets that the host does not name here is
 * refused at start, so a session never runs looser than its team asked.
 */
export interface StartRestrictions {
  readonly sandboxes: readonly StartSandbox[];
  readonly approvals: readonly string[];
  /**
   * The approval words from strictest to loosest, in tiers: the words of one tier share a rank, as neither asks before
   * every step the other does, so a pair of them is never ranked. Each is one of `approvals`, in one tier only. A
   * sandboxed session's writer holds the sessions it starts to this order, never looser than itself (T6012); a word
   * in no tier cannot be ranked, so left out, every start of a sandboxed caller with an approval is refused.
   */
  readonly approvalOrder?: readonly (readonly string[])[];
  /**
   * Whether `launchArgs` pins the network a start asks for over every config the host reads, a project's too. Left
   * out, it does not, so a start that sets the network is refused.
   */
  readonly network?: boolean;
}

/**
 * The host's config files a project folder may hold that can loosen a restricted start past what `launchArgs` pins,
 * and the reader telling why one does. A project's files sit in the session's own workspace, so a session could plant
 * one for the next start there.
 */
export interface ProjectLoosening {
  /**
   * The files the host may load for a session started in `project`, the person's home folder being `userHome`: each
   * one teamrig reads before a restricted start. The person's own config file is not one: it is theirs, not the
   * workspace's.
   */
  files(project: string, userHome: string): readonly string[];
  /**
   * Why `file`, one of `files` that is there, loosens a start under `pinned` that `launchArgs` cannot pin, its text
   * being `text`; undefined when it does not. A key is pinned only where the start sets the part it belongs to, so a
   * key of a part the start leaves to the host's config loosens it. A kind of file the host loads whatever it holds
   * answers a problem on sight.
   */
  problem(file: string, text: string, pinned: PinnedStart): string | undefined;
}

/**
 * The parts of a start that `launchArgs` pins over the host's config: each one undefined is left to that config, and
 * under `pinsInConfig` the sandbox's settings are left to the person's own config, which holds them.
 */
export type PinnedStart = Pick<SessionStart, 'sandbox' | 'approval' | 'network' | 'pinsInConfig'>;

/**
 * The person's own config file of the host, and whether it already holds the settings `launchArgs` pins for a start's
 * sandbox, for a host where passing them costs the session a feature: a Codex CLI tab started with its workspace-write
 * pins runs outside the shared server its wake reaches. The settings change every session of the person's, so holding
 * them is the person's choice: a start only reads the file, and only `teamrig install` writes it, after a preview that
 * names each change and the person's yes (security condition T6953 C6).
 */
export interface ConfigPins {
  /** The person's own config file of the host, their home folder being `userHome`. */
  ownFile(userHome: string): string;
  /**
   * Whether `text`, that file's, gives a start under `pinned` each setting `launchArgs` would pin, exactly as the pin
   * sets it, with nothing teamrig cannot read that could set another; false when in doubt, so the start passes its pins.
   */
  holds(text: string, pinned: PinnedStart): boolean;
  /**
   * The file's `text` (undefined when there is none) set to hold the pins of a start under `pinned`, so that `holds`
   * answers true on the new text, every other line kept; each setting it changes named with the value it had. Text
   * undefined when it holds them already; a problem when it cannot be made to, nothing then written. Left out, a host
   * whose file teamrig cannot edit leaves the person to set it.
   */
  write?(text: string | undefined, pinned: PinnedStart): ConfigPinsWrite;
  /**
   * The file's `text` with each of `changes`, which `write` made, put back to its old value (a setting it added taken
   * out) where it still reads as `write` set it; a setting the person changed since stays and is named in `kept`.
   */
  restore?(text: string, changes: readonly ConfigPinChange[]): ConfigPinsRestore;
}

/** One setting `ConfigPins.write` changes: its key as the host names it, the value the file held, and the pin's. */
export interface ConfigPinChange {
  readonly key: string;
  /** The value as written after `=`, undefined when the file did not set it. */
  readonly old: string | undefined;
  readonly new: string;
}

/** What `ConfigPins.write` makes of the file. */
export type ConfigPinsWrite =
  | { readonly ok: true; readonly text: string | undefined; readonly changes: readonly ConfigPinChange[] }
  | { readonly ok: false; readonly problem: string };

/** One setting `ConfigPins.restore` puts back: its key, the value it reads now, and the old one (undefined: taken out). */
export interface ConfigPinRestored {
  readonly key: string;
  readonly from: string;
  readonly to: string | undefined;
}

/** What `ConfigPins.restore` makes of the file: undefined text when nothing changes; `put` names each setting it puts back. */
export type ConfigPinsRestore =
  | { readonly ok: true; readonly text: string | undefined; readonly kept: readonly string[]; readonly put: readonly ConfigPinRestored[] }
  | { readonly ok: false; readonly problem: string };

/**
 * The setting the person's own config of the host must hold before the host runs a start's sandbox as asked, for a
 * host that otherwise runs it as another one, such as a writable sandbox run read-only on some OS until the config
 * picks how it runs there (each adapter says which, T7676). teamrig refuses such a start,
 * naming the setting; it never writes it, as which sandbox runs every session of the person's is their choice.
 */
export interface SandboxSetup {
  /** The person's own config file of the host, their home folder being `userHome`. */
  ownFile(userHome: string): string;
  /**
   * What a start under `sandbox` needs set in that file, its text being `text` (undefined when there is none), worded
   * as the step that sets it; undefined when the file already does, or the sandbox needs nothing.
   */
  missing(text: string | undefined, sandbox: StartSandbox): string | undefined;
}

/**
 * Where the effort a session starts at with none passed comes from: the person's own config file of the host, and the
 * files a project folder may hold that the host loads over it. teamrig only reads them, and writes none: they are the
 * person's, read by their own sessions outside teamrig too.
 */
export interface ConfigEffort {
  /** The person's own config file of the host, their home folder being `userHome`. */
  ownFile(userHome: string): string;
  /**
   * The files the host may load over `ownFile` for a session started in `project`. One that sets an effort may hold
   * for that session in place of the person's, so a start leans on the person's effort only while none sets another.
   */
  overFiles(project: string, userHome: string): readonly string[];
  /** The effort `text`, one of those files, gives a start that passes none, in the host's own word; undefined when none. */
  effortOf(text: string): string | undefined;
}

export interface SessionLauncher {
  /**
   * The host program's name as people know it, such as `Claude Code`: what a commit stamp names. The core sees no
   * adapter's declaration, so the port carries the name itself. `program` is its file name.
   */
  readonly programName: string;
  /**
   * The file name of the host's own program as a shell finds it on PATH, with no folder and no extension. teamrig
   * looks for it there itself, the way it finds any program, and starts it with `launchArgs`.
   */
  readonly program: string;
  /**
   * The file a plugin folder holds for this host, relative to the folder: a start checks each folder of
   * `SessionStart.pluginDirs` has it before the program runs. Undefined when the host loads no plugin folder.
   */
  readonly pluginManifest: string | undefined;
  /**
   * The arguments that start the host's program in a session as `start` says, to follow the program itself. Each
   * is handed to the program as it is, through no shell.
   */
  launchArgs(start: SessionStart): readonly string[];
  /**
   * The sandbox and approval `launchArgs` passes. Left out, the host passes neither, so a start asking for either is
   * refused: a launcher built before restrictions existed never drops one silently.
   */
  readonly restrictions?: StartRestrictions;
  /**
   * The project config files that can loosen a restricted start past `launchArgs`: teamrig refuses a start under any
   * restriction while one of them reads so. Left out, the host reads no such file.
   */
  readonly projectLoosening?: ProjectLoosening;
  /**
   * The config files that already give a session its effort, for a host where passing one costs the session a
   * feature: a Codex CLI tab started with an effort override runs outside the shared server its wake reaches. teamrig
   * passes no effort a start's config already gives. Left out, a start passes every effort it sets.
   */
  readonly configEffort?: ConfigEffort;
  /**
   * The person's own config that may already hold a start's sandbox pins, for a host where passing them costs the
   * session a feature. teamrig passes no pin that config holds while no project file sets one. Left out, a start
   * passes every pin.
   */
  readonly configPins?: ConfigPins;
  /**
   * The setting the person's own config must hold before the host runs a start's sandbox as asked: teamrig refuses a
   * start under a sandbox it lacks, naming it. Left out, every sandbox the launcher passes runs as asked.
   */
  readonly sandboxSetup?: SandboxSetup;
  /** The variables the host tells a run about its session by, the ones its declaration names. */
  readonly variables: SessionVariables;
  /** The variables the host sets for a session, by what a new session or a queued step may inherit of them. */
  readonly childEnv: ChildEnvironment;
  /** Who the host says this run is, in the environment the port was built for. */
  identity(): SessionIdentity;
  /**
   * Whether a running process is the host's own program running a session: its binary, or a runtime running its
   * script. teamrig tells by it that a recorded session still runs, and finds the session a hook or a step runs
   * under; a process id the system gave another program since must not pass.
   */
  isSessionProcess(process: RunningProgram): boolean;
  /**
   * Whether a process with `commandLine` is a fork of the host's session `session`: a new session the host starts
   * from that one's conversation (as Claude Code runs a /clear), outside its tab's process tree. teamrig takes such
   * a fork for the session itself, not a second run of it. An empty command line is none.
   */
  isForkOf(commandLine: string, session: string): boolean;
  /**
   * The host's id of the session a background job runs as, from the job's `lineage` (its process first, then the
   * processes that started it); undefined when no background run of the host started it, or it names no session.
   * teamrig tells by it the job a tab handed its conversation to, which may no longer be in the tab's tree.
   */
  backgroundJobSession(lineage: readonly RunningProgram[]): string | undefined;
  /**
   * Where a session ran, read from the host's own words for how it started, as `identity` told them and its restore
   * record kept them; undefined when they say nothing of it. The restore reopens only a `tab`.
   */
  sessionPlaceOf(told: Pick<SessionIdentity, 'startedAs' | 'sessionKind'>): SessionPlace | undefined;
  /**
   * How the host's own program hands a running session a prompt as its next turn, from outside the session's tab:
   * unsupported where the host has no such command, as Claude Code, whose tab's mod submits a wake itself.
   */
  readonly wake: SessionWake | Unsupported;
  /**
   * The restriction the session runs under, as the newest turn the tail of its transcript records tells it, for a
   * host whose hook input does not say it in full (Codex CLI's rollout `turn_context`, whose hook input names only
   * whether approval prompts run). Undefined is an answer: the tail records no turn, or one of a shape the reader
   * does not know. A host whose hook input already tells it leaves the method out. teamrig only reports it, and
   * never changes the host's setting.
   */
  readonly restrictionReading?: (tail: string) => SessionRestriction | undefined;
}

/**
 * A wake through the host's own program: teamrig finds `program` on PATH as for a start, runs it with `args`, through
 * no shell, and reads the run's end with `outcome`.
 */
export interface SessionWake {
  /**
   * The arguments, to follow the program, that hand the host's session `session` (the id `identity` told) the prompt
   * `text`. Each is handed to the program as it is.
   */
  args(session: string, text: string): readonly string[];
  /** What the run's end and output say came of the wake. */
  outcome(result: ProgramResult): WakeDelivery;
}

/**
 * What came of a wake: the host took the prompt (`delivered`), runs no session of that id to take it (`no-session`:
 * the session ended, so a wake waits for its next start), or failed, the reason in words a human reads.
 */
export type WakeDelivery =
  | { readonly kind: 'delivered' }
  | { readonly kind: 'no-session' }
  | { readonly kind: 'failed'; readonly reason: string };

/**
 * Where a session of the host ran: a terminal `tab` the person works in, a `background` job of the host, or
 * `elsewhere`, such as a run the host's SDK or its print mode started.
 */
export type SessionPlace = 'tab' | 'background' | 'elsewhere';

/**
 * Where a session's commands may write: only where the host lets them read (`read-only`), its workspace too
 * (`workspace-write`), anywhere, with no sandbox of the host (`none`), or as a sandbox outside the host decides
 * (`external`).
 */
export type SandboxKind = 'read-only' | 'workspace-write' | 'none' | 'external';

/** The restriction a host's session runs under, in the host's own words where teamrig has none. */
export interface SessionRestriction {
  /**
   * When the host asks the person before a step, in its own word, such as Codex CLI's `never`, `on-request`,
   * `untrusted` or `granular`. `never` means no prompts, never that the sandbox is off: that is `sandbox`.
   */
  readonly approval: string;
  readonly sandbox: SandboxKind;
  /** Whether its commands reach the network; undefined when the host does not say. */
  readonly network: boolean | undefined;
  /** The host's name of the permission profile the restriction comes from; undefined when it names none. */
  readonly profile: string | undefined;
}
