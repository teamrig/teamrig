import { posix, win32 } from 'node:path';
import { KIT_NAME } from '../core/home.ts';
import type { GuardedPlace } from '../hooks/install-guard.ts';
import {
  isUnsupported,
  portIfSupported,
  type ChildEnvironment,
  type HookBridge,
  type FileRoutes,
  type HostModels,
  type HostPaths,
  type HostPermissions,
  type HostPlugin,
  type HostPluginSkills,
  type HostPorts,
  type HostSecrets,
  type HostSteps,
  type HostUserHooks,
  type KitLauncherLines,
  type RunningProgram,
  type SessionIdentity,
  type SessionLauncher,
  type SessionTranscripts,
  type SessionVariables,
  type ModesOnResume,
  type StartKind,
  type StatusLine,
  type ToolCallShape,
  type TranscriptReader,
  type Unsupported,
  type UsageMeter,
} from '../ports/host/index.ts';
import { DEFAULT_HOST } from '../composition/adapters.ts';
import type { HostSource, ShippedHost } from '../composition/host-ports.ts';
import { modesOf, startModesOf, type HostModes, type StartModes } from '../open/host-modes.ts';
import { loginFolderIn } from '../budget/usage-pool.ts';
import type { RunningHost } from '../requirements/requirements.ts';
import type { SessionRecord } from '../sessions/record.ts';
import type { TabOpenerDeps } from '../open/open-tab.ts';
import type { LaunchHost } from '../config/launch.ts';
import { isEffortLevel, type KitConfig, type LaunchConfig } from '../config/types.ts';
import type { ContextSource } from '../refresh/usage.ts';
import { RefusedError, type CliRuntime } from './runtime.ts';

/**
 * The host ports of one run, built from the environment and platform that run sees: a command asks here, and words
 * a refusal for a port the host cannot fill.
 */
export function hostOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): HostPorts {
  return runtime.host({ env: runtime.env, platform: runtime.platform });
}

/**
 * The hook bridge of one run, for a hook command. A host with no hooks calls none of them, so one run there is
 * refused with the host's own reason.
 */
export function hooksOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): HookBridge {
  const { hooks } = hostOf(runtime);
  if (isUnsupported(hooks)) {
    throw new RefusedError(hooks.notice);
  }
  return hooks;
}

/**
 * The run's hook bridge, or undefined on a host that calls no hook: for a caller that goes on without hooks, such as
 * a note on what the hooks would show.
 */
export function hooksIfRun(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): HookBridge | undefined {
  const { hooks } = hostOf(runtime);
  return isUnsupported(hooks) ? undefined : hooks;
}

/**
 * The run's transcript reader, or undefined on a host that keeps no transcript teamrig can read: for a caller that
 * goes on without what a transcript would tell, such as a hook that must never answer by a refusal.
 */
export function transcriptsIfKept(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): TranscriptReader | undefined {
  const { transcripts } = hostOf(runtime);
  return isUnsupported(transcripts) ? undefined : transcripts;
}

/**
 * The run's transcript reader. A host that keeps no transcript teamrig can read refuses with its own reason: a
 * command ends on it, and a hook, which lets no error out, does nothing.
 */
export function transcriptsOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): TranscriptReader {
  const { transcripts } = hostOf(runtime);
  if (isUnsupported(transcripts)) {
    throw new RefusedError(transcripts.notice);
  }
  return transcripts;
}

/**
 * The run's usage meter, or undefined on a host whose calls teamrig cannot price: for a caller that goes on with the
 * cost unknown, such as a hook that must never answer by a refusal.
 */
export function usageIfMetered(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): UsageMeter | undefined {
  const { usage } = hostOf(runtime);
  return isUnsupported(usage) ? undefined : usage;
}

/**
 * What tells a session's context size on this run, or undefined on a host that keeps no readable transcript or prices
 * no call: a caller then goes on with the size unknown.
 */
export function contextSourceIfTold(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): ContextSource | undefined {
  const { transcripts, usage } = hostOf(runtime);
  return isUnsupported(transcripts) || isUnsupported(usage) ? undefined : { reader: transcripts, usage };
}

/** The run's status line. A host that draws none refuses with its own reason, as `transcriptsOf` does. */
export function statusLineOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): StatusLine {
  const { statusLine } = hostOf(runtime);
  if (isUnsupported(statusLine)) {
    throw new RefusedError(statusLine.notice);
  }
  return statusLine;
}

/** The run's usage meter. A host whose calls teamrig cannot price refuses with its own reason, as `transcriptsOf` does. */
export function usageOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): UsageMeter {
  const { usage } = hostOf(runtime);
  if (isUnsupported(usage)) {
    throw new RefusedError(usage.notice);
  }
  return usage;
}

/**
 * Where the run's host keeps its files, or undefined on a host whose folders teamrig does not know: for a caller that
 * goes on without the host's own files, such as a hook that must never answer by a refusal.
 */
export function pathsIfKnown(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): HostPaths | undefined {
  const { paths } = hostOf(runtime);
  return isUnsupported(paths) ? undefined : paths;
}

/** How the run's host shapes a tool call; refused on a host whose calls teamrig cannot read. */
export function toolCallOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): ToolCallShape {
  const { toolCall } = hostOf(runtime);
  if (isUnsupported(toolCall)) {
    throw new RefusedError(toolCall.notice);
  }
  return toolCall;
}

/**
 * How the run's host shapes a tool call, or undefined on a host whose calls teamrig cannot read: for a caller that
 * goes on without what a call would tell, such as the files it edits.
 */
export function toolCallIfShaped(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): ToolCallShape | undefined {
  const { toolCall } = hostOf(runtime);
  return isUnsupported(toolCall) ? undefined : toolCall;
}

/**
 * The run's host's own file read and search tools, which a guard's refusal names beside `teamrig view` (T7703), or
 * undefined on a host that reads files through its shell or whose calls teamrig cannot read.
 */
export function fileRoutesOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): FileRoutes | undefined {
  return toolCallIfShaped(runtime)?.fileRoutes;
}

/**
 * The skill whose folder holds a file, as the run's host tells it (its paths' `skillOf`), or undefined on a host that
 * tells none: a caller then counts no skill edit.
 */
export function skillOfIfTold(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): ((path: string) => string | undefined) | undefined {
  return pathsIfKnown(runtime)?.skillOf;
}

/**
 * Where the run's host keeps its files. A host whose folders teamrig does not know refuses with its own reason: for
 * a command whose whole work is in the host's own files, such as one that edits its settings.
 */
export function pathsOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): HostPaths {
  const { paths } = hostOf(runtime);
  if (isUnsupported(paths)) {
    throw new RefusedError(paths.notice);
  }
  return paths;
}

/**
 * The repository paths through which a host changes what its sessions do (`HostDeclaration.repoGlobs`), from every
 * host adapter teamrig ships with, each glob once (T3448): a change from outside may add another host's instruction
 * or settings files than the one the merging session runs on, and those still steer whoever later works in the
 * repository with that host. They are read from each declaration, its ports built or not; the run's own host is one
 * of the shipped ones (`hostIdOf`), so it adds nothing more. It never refuses.
 */
export function repoGlobsOf(runtime: Pick<CliRuntime, 'shippedHosts'>): readonly string[] {
  return [...new Set(Object.values(runtime.shippedHosts).flatMap((shipped) => shipped.repoGlobs))];
}

/**
 * Who tells the secret guard the hosts' own secret files in this run: every host adapter teamrig ships with, then
 * the host the run works in, each glob once, its `namedFiles` too. A file is a secret for what it holds, whatever host runs the session,
 * and a machine may hold the files of a host other than the running one: so the running host adds to the shipped
 * hosts' files and takes none away. It never refuses, as the guard answers on every host: one that tells none of
 * its secret files adds none.
 */
export function hostSecretFilesOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>): HostSecrets {
  const seen = { env: runtime.env, platform: runtime.platform };
  const told = sourcesOf(runtime).flatMap((source) => {
    const { secrets } = source(seen);
    return isUnsupported(secrets) ? [] : [secrets];
  });
  const listed: readonly string[] = [...new Set(told.flatMap((secrets) => secrets.secretFiles()))];
  const named: readonly string[] = [...new Set(told.flatMap((secrets) => secrets.namedFiles?.() ?? []))];
  return { secretFiles: () => listed, namedFiles: () => named };
}

/** What a host telling nothing of its sessions tells a run: no part of who it is. */
const UNTOLD: SessionIdentity = { projectDir: undefined, startedAs: undefined, sessionKind: undefined, sessionId: undefined, forcedEffort: undefined };

/**
 * Who the run's host says this run is: the folder its session started in, how the host was started, the kind of
 * session and the host's id of it. It never refuses: on a host that tells nothing of its sessions each part is
 * untold, and a caller goes on as in a run no session started, by the working folder and what its own input says.
 */
export function identityOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): SessionIdentity {
  const { launcher } = hostOf(runtime);
  return isUnsupported(launcher) ? UNTOLD : launcher.identity();
}

/**
 * The session variables teamrig holds in this run: those every host adapter it ships with declares, its session
 * launcher built or not, then those of the launchers that tell of their sessions, each name once. A machine may run a
 * host other than the one this run works in, and a variable says who a run is whatever host set it: so the running
 * host adds to the shipped hosts' names and takes none away. A shipped host's agent sets its marks before teamrig
 * starts its sessions, so its declared names count even while its launcher is not built. It never refuses: a host
 * that tells nothing of its sessions adds none.
 */
export function sessionVariablesOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>): SessionVariables {
  const named = [...declaredOf(runtime), ...launchersOf(runtime).map((launcher) => launcher.variables)];
  return {
    marks: [...new Set(named.flatMap((variables) => variables.marks))],
    identity: [...new Set(named.flatMap((variables) => variables.identity))],
  };
}

/**
 * The running host's session launcher, for a command that starts or resumes a session: the session it starts is one
 * of the host the run works in, whatever other host's sessions the machine holds. A host that tells nothing of its
 * sessions refuses with its own reason, as `transcriptsOf` does.
 */
export function launcherOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): SessionLauncher {
  const { launcher } = hostOf(runtime);
  if (isUnsupported(launcher)) {
    throw new RefusedError(launcher.notice);
  }
  return launcher;
}

/**
 * The running host's session launcher, or undefined on a host that tells nothing of its sessions: for a caller that
 * goes on without the host's program, such as a hook that must never answer by a refusal.
 */
export function launcherIfTold(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): SessionLauncher | undefined {
  const { launcher } = hostOf(runtime);
  return isUnsupported(launcher) ? undefined : launcher;
}

/**
 * The mode variables of the running host (`childEnv.modes`, src/open/host-modes.ts): none on a host that declares
 * none or tells nothing of its sessions, as a hook that records them must never refuse.
 */
export function modeVariablesOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): readonly string[] {
  return launcherIfTold(runtime)?.childEnv.modes ?? [];
}

/**
 * The modes this run's host session runs with, as a hook records them for a resume (T6048); undefined on a host that
 * declares none, so its records stay as they were. Empty is a record too: the session ran in none of them.
 */
export function recordedModesOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): HostModes | undefined {
  const names = modeVariablesOf(runtime);
  return names.length === 0 ? undefined : modesOf(runtime.env, names, runtime.platform);
}

/**
 * The modes host session start `kind` of this run's host runs with (`startModesOf`), by the modes this environment
 * sets, the host's word on which ones a resume runs in (`childEnv.modesOnResume`, `environment` when it gives none)
 * and those the session's record kept for the same host session.
 */
export function hostStartModesOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>, kind: StartKind | undefined, kept: HostModes | undefined): StartModes {
  return startModesOf(recordedModesOf(runtime), hostModesOnResume(runtime), kind, kept);
}

/** Which modes a resumed or compacted session of this run's host runs in (`childEnv.modesOnResume`), `environment` when it gives none. */
export function hostModesOnResume(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): ModesOnResume {
  return launcherIfTold(runtime)?.childEnv.modesOnResume ?? 'environment';
}

/**
 * The id of the shipped host adapter this run works in, as `--host` takes it. The run's host is the very source
 * `chooseHost` picked from the shipped hosts (src/cli/host-choice.ts); one that is none of them is the process's own
 * host, which loads the default adapter (src/composition/host-ports.ts loadHostPorts).
 */
export function hostIdOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts'>): string {
  const chosen = Object.entries(runtime.shippedHosts).find(([, shipped]) => shipped.ports === runtime.host);
  return chosen === undefined ? DEFAULT_HOST : chosen[0];
}

/**
 * The ports of host `id` for this run's environment and platform, for a command that reads what another host's
 * sessions left, such as a restore reading each session through the host it ran in: the run's own host is the run's
 * source, so a run on a host teamrig does not ship reads its own sessions too. Undefined for an id teamrig ships no
 * adapter for.
 */
export function hostPortsById(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>, id: string): HostPorts | undefined {
  const source = id === hostIdOf(runtime) ? runtime.host : runtime.shippedHosts[id]?.ports;
  return source?.({ env: runtime.env, platform: runtime.platform });
}

/** The way to build the ports of every host adapter teamrig ships with, then the running host's. */
function sourcesOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts'>): readonly HostSource[] {
  return [...Object.values(runtime.shippedHosts).map((shipped) => shipped.ports), runtime.host];
}

/** The session variables every host adapter teamrig ships with declares, its session launcher built or not. */
function declaredOf(runtime: Pick<CliRuntime, 'shippedHosts'>): readonly SessionVariables[] {
  return Object.values(runtime.shippedHosts).map((shipped) => shipped.sessionVariables);
}

/** The session launchers of every host adapter teamrig ships with, then the running host's: those that tell of their sessions. */
function launchersOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>): readonly SessionLauncher[] {
  const seen = { env: runtime.env, platform: runtime.platform };
  return sourcesOf(runtime).flatMap((source) => {
    const { launcher } = source(seen);
    return isUnsupported(launcher) ? [] : [launcher];
  });
}

/**
 * What a program this run starts may inherit of a host's session variables, each name once, the shipped hosts' first.
 * `session`, what a new session or a dispatched step never inherits, joins every shipped host adapter's names with
 * the running host's: its session variables, the marks and identity variables it tells a run by, and what it parks.
 * A machine may run a host other than the one this run works in, and a child inheriting any host's variables would be
 * taken for that host's session. `parked` joins them the same way, with every mark: a step parked by an agent's run
 * keeps the mark of that run whichever host set it, so it never runs as the person's own. A shipped host's declared
 * variables count in both, its session launcher built or not, as `sessionVariablesOf` counts them. `login` is the
 * running host's alone, as the session started is a session of that host and keeps no other host's login.
 * `toolOutput` joins every host's, as `session` does: a tab opened from any host's tool run must draw in color (T7479).
 * It never refuses: a host that tells nothing of its sessions adds no name.
 */
export function childEnvOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>): ChildEnvironment {
  const launchers = launchersOf(runtime);
  const declared = declaredOf(runtime);
  const parked = [...declared.flatMap(({ marks }) => marks), ...launchers.flatMap(({ childEnv, variables }) => [...childEnv.parked, ...variables.marks])];
  const session = [
    ...declared.flatMap(({ marks, identity }) => [...marks, ...identity]),
    ...launchers.flatMap(({ childEnv, variables }) => [...childEnv.session, ...variables.marks, ...variables.identity, ...childEnv.parked]),
  ];
  const { launcher: running } = hostOf(runtime);
  return {
    session: [...new Set(session)],
    parked: [...new Set(parked)],
    login: isUnsupported(running) ? [] : [...new Set(running.childEnv.login)],
    toolOutput: [...new Set(launchers.flatMap(({ childEnv }) => childEnv.toolOutput ?? []))],
  };
}

/**
 * The host variables a hook call to a resident teamrig carries from its client (T7567, tr-security's M2), each name
 * once: every shipped and the running host's marks and identity, what a parked step keeps, the modes, tool-output and
 * folder variables. What the hook's own process would read of its host. A host's login and the session's other
 * variables (its messaging socket and token, a CSRF token) stay out: no teamrig code reads them, they only strip them
 * from what a run starts, and a variable the run never had needs no stripping.
 */
export function hookCallVariablesOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>): readonly string[] {
  const named = [
    ...declaredOf(runtime).flatMap(({ marks, identity }) => [...marks, ...identity]),
    ...launchersOf(runtime).flatMap(({ childEnv, variables }) => [
      ...variables.marks,
      ...variables.identity,
      ...childEnv.parked,
      ...(childEnv.modes ?? []),
      ...(childEnv.toolOutput ?? []),
      ...(childEnv.folders ?? []),
    ]),
  ];
  return [...new Set(named)];
}

/**
 * The variables a host sets or teamrig reads of it, each name once: every shipped and the running host's marks and
 * identity, every group of its child environment but its login, the variables that override its models and its title
 * switch. A terminal host never has one left out of the team's commands teamrig starts (src/core/secret-env.ts),
 * whichever host the run works in. A login is a credential, which such a command gets none of anyway.
 */
export function reliedVariablesOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>): readonly string[] {
  const seen = { env: runtime.env, platform: runtime.platform };
  const named = sourcesOf(runtime).flatMap((source) => {
    const { launcher, models, hooks } = source(seen);
    return [
      ...(isUnsupported(launcher) ? [] : reliedChildEnv(launcher.childEnv)),
      ...(isUnsupported(models) ? [] : models.routingOverrides.map(({ variable }) => variable)),
      ...(isUnsupported(hooks) || hooks.titleSwitch === undefined ? [] : [hooks.titleSwitch.variable]),
    ];
  });
  const { marks, identity } = sessionVariablesOf(runtime);
  return [...new Set([...marks, ...identity, ...named])];
}

/** Every group of a host's child environment but its login. */
function reliedChildEnv({ session, parked, toolOutput = [], folders = [], modes = [], reads = [] }: ChildEnvironment): readonly string[] {
  return [...session, ...parked, ...toolOutput, ...folders, ...modes, ...reads];
}

/** What a tab or split opens with: this run's own, and the host variables the new tab must not inherit of it (T7479). */
export function tabOpenerOf(runtime: CliRuntime): TabOpenerDeps {
  return { ...runtime, hostVariables: childEnvOf(runtime) };
}

/**
 * Whether a running process is a session's own host program, as any host adapter teamrig ships with or the running
 * host tells it. A machine may run a host other than the one this run works in, and a session recorded on it still
 * runs whichever host's program it is: so the running host adds to what the shipped hosts know and takes none away.
 * It never refuses: a host that tells nothing of its sessions knows none, and with no host that does, no process is
 * a session's.
 */
export function sessionProcessCheckOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>): (process: RunningProgram) => boolean {
  const launchers = launchersOf(runtime);
  return (process) => launchers.some((launcher) => launcher.isSessionProcess(process));
}

/**
 * The programs that start a session, each once, as any shipped host or the running host names it: a tab's shell runs
 * whichever host's program its session is, so the running host adds to the shipped ones and takes none away.
 */
export function hostProgramsOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>): readonly string[] {
  return [...new Set(launchersOf(runtime).map((launcher) => launcher.program))];
}

/** What a session's process tells of it by its command line, as any shipped host or the running host reads it. */
export interface SessionCommandLines {
  /** Whether a process with `commandLine` is a fork of session `session`; false for a command line the system kept back. */
  isForkOf(commandLine: string | undefined, session: string): boolean;
  /** The session a background job runs as, from its lineage; undefined when no host's background run started it. */
  backgroundJobSession(lineage: readonly RunningProgram[]): string | undefined;
}

/**
 * The readers of a session's command line, as any host adapter teamrig ships with or the running host reads it: the
 * same union as `sessionProcessCheckOf`, since a session on the machine runs whichever host's program it is. A host
 * that tells nothing of its sessions reads none, so with no host that does, no command line is a fork or a job's.
 */
export function sessionCommandLinesOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>): SessionCommandLines {
  const launchers = launchersOf(runtime);
  return {
    isForkOf: (commandLine, session) => commandLine !== undefined && launchers.some((launcher) => launcher.isForkOf(commandLine, session)),
    backgroundJobSession: (lineage) => launchers.map((launcher) => launcher.backgroundJobSession(lineage)).find((session) => session !== undefined),
  };
}

/** A port that writes the person's own files of one host, with the host's short name, which may differ from its adapter id. */
interface OwnFilesPort {
  readonly host: string;
}

/** An own-files port, with the id of the host adapter that offers it, as `--host` takes it. */
interface OfferedPort<P extends OwnFilesPort> {
  readonly id: string;
  readonly port: P;
}

/**
 * The port `pick` reads of every host adapter teamrig ships with, by its id, then of the run's own host when it is
 * none of them: teamrig knows no adapter id for that one, so it goes by its port's own name.
 */
function offeredPorts<P extends OwnFilesPort>(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>, pick: (ports: HostPorts) => P | Unsupported): readonly OfferedPort<P>[] {
  const seen = { env: runtime.env, platform: runtime.platform };
  const shipped = Object.entries(runtime.shippedHosts).flatMap(([id, { ports }]) => {
    const port = portIfSupported(pick(ports(seen)));
    return port === undefined ? [] : [{ id, port }];
  });
  const own = portIfSupported(pick(hostOf(runtime)));
  return own === undefined || shipped.some(({ port }) => port.host === own.host) ? shipped : [...shipped, { id: own.host, port: own }];
}

/** The offered port `name` picks: by the adapter id every command takes, else by the host's short name (T7714). */
function portNamed<P extends OwnFilesPort>(offered: readonly OfferedPort<P>[], name: string): P | undefined {
  return (offered.find(({ id }) => id === name) ?? offered.find(({ port }) => port.host === name))?.port;
}

/** The end of a refused `--host`: the ids of the hosts that keep such files, or that none does. */
function knownHosts(offered: readonly OfferedPort<OwnFilesPort>[]): string {
  return offered.length === 0 ? 'no host teamrig runs on keeps one' : `the hosts that keep one: ${offered.map(({ id }) => id).join(', ')}`;
}

/**
 * The person's own hooks file of the host named `name` (as `setup hooks --host` takes it: the adapter id, or the
 * host's short name), from every host adapter teamrig ships with and the run's own host: a person sets up the hooks of
 * a host other than the one this run works in, as from one host for another. A name no host answers to refuses, naming
 * the ids of those that do.
 */
export function userHooksOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>, name: string): HostUserHooks {
  const offered = offeredPorts(runtime, (ports) => ports.userHooks);
  const found = portNamed(offered, name);
  if (found !== undefined) {
    return found;
  }
  throw new RefusedError(`no host named ${name} keeps a hooks file of yours teamrig writes into (${knownHosts(offered)})`);
}

/**
 * The host adapter teamrig ships with that `install --host <name>` picks: by its id, else by the short name its hooks
 * file or skills folder goes by, as `setup hooks` and `setup skills` take it (T7714). Undefined for any other name.
 */
export function shippedHostNamed(runtime: Pick<CliRuntime, 'shippedHosts' | 'env' | 'platform'>, name: string): ShippedHost | undefined {
  const seen = { env: runtime.env, platform: runtime.platform };
  const shipped = Object.entries(runtime.shippedHosts);
  const goesBy = (host: ShippedHost): boolean => {
    const { userHooks, pluginSkills } = host.ports(seen);
    return portIfSupported(userHooks)?.host === name || portIfSupported(pluginSkills)?.host === name;
  };
  return (shipped.find(([id]) => id === name) ?? shipped.find(([, host]) => goesBy(host)))?.[1];
}

/**
 * The id of the shipped host adapter whose hooks file port goes by the short name `name` (`HostUserHooks.host`), as
 * its lines name it in `--host <id>` and a team's `hosts` lists it; undefined for one only the running, unshipped host keeps.
 */
export function userHooksHostId(runtime: Pick<CliRuntime, 'shippedHosts' | 'env' | 'platform'>, name: string): string | undefined {
  const seen = { env: runtime.env, platform: runtime.platform };
  const found = Object.entries(runtime.shippedHosts).find(([, shipped]) => {
    const { userHooks } = shipped.ports(seen);
    return !isUnsupported(userHooks) && userHooks.host === name;
  });
  return found?.[0];
}

/** A hooks file of the person's, with the id of the shipped host adapter that keeps it, as a team's `hosts` lists it. */
export interface ListedUserHooks {
  readonly id: string;
  readonly port: HostUserHooks;
}

/** The hooks file of each host `ids` lists (a team's `hosts`) whose shipped adapter keeps one of the person's, in that order. */
export function listedUserHooksOf(runtime: Pick<CliRuntime, 'shippedHosts' | 'env' | 'platform'>, ids: readonly string[]): readonly ListedUserHooks[] {
  const seen = { env: runtime.env, platform: runtime.platform };
  const shipped = new Map(Object.entries(runtime.shippedHosts));
  return ids.flatMap((id) => {
    const userHooks = shipped.get(id)?.ports(seen).userHooks;
    return userHooks === undefined || isUnsupported(userHooks) ? [] : [{ id, port: userHooks }];
  });
}

/**
 * The instruction files the hosts `ids` lists (a team's `hosts`, every shipped host when undefined) read in a folder,
 * as plain file names, each once, in the hosts' order and then each host's own, leaving out the host `except` (the
 * one whose setup asks): what that host is told to read too, so one rules file reaches every host of the team (T5577).
 * A file a host reads below a folder of its own (`<folder>/<its folder>/<name>`) is no plain name and stays out,
 * as is every file of a host whose paths port is not built. It never refuses.
 */
export function teamInstructionNamesOf(runtime: Pick<CliRuntime, 'shippedHosts' | 'env' | 'platform' | 'cwd'>, ids: readonly string[] | undefined, except: string | undefined): readonly string[] {
  const seen = { env: runtime.env, platform: runtime.platform };
  const shipped = new Map(Object.entries(runtime.shippedHosts));
  const names = (ids ?? [...shipped.keys()]).filter((id) => id !== except).flatMap((id) => {
    const paths = shipped.get(id)?.ports(seen).paths;
    if (paths === undefined || isUnsupported(paths)) return [];
    return paths.folderInstructions(runtime.cwd).flatMap((file) => plainNameIn(runtime.cwd, file));
  });
  return [...new Set(names)];
}

/**
 * The name of `file` when it sits right in `folder`, compared part by part: an adapter may join with either separator
 * (some join with the machine's own, whatever the run's platform), so a path module picked by that platform cannot tell.
 */
function plainNameIn(folder: string, file: string): readonly string[] {
  const parts = (text: string): readonly string[] => text.split(/[\\/]+/u).filter((part) => part !== '');
  const inFolder = parts(folder);
  const ofFile = parts(file);
  const name = ofFile.at(-1);
  const sameFolder = ofFile.length === inFolder.length + 1 && inFolder.every((part, index) => part === ofFile[index]);
  return sameFolder && name !== undefined && name !== '..' && name !== '.' ? [name] : [];
}

/** A hooks file of the person's whose host's lines run the kit launcher, with how teamrig's lines come out of it. */
export interface KitLauncherHooks {
  readonly port: HostUserHooks;
  readonly lines: KitLauncherLines;
}

/**
 * Every host whose lines in the person's hooks file run the kit launcher, from every host adapter teamrig ships with
 * and the run's own host, once each by name: `kit uninstall` takes their lines out before the launcher goes.
 */
export function kitLauncherHooksOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>): readonly KitLauncherHooks[] {
  const seen = { env: runtime.env, platform: runtime.platform };
  const byHost = new Map<string, KitLauncherHooks>();
  for (const source of sourcesOf(runtime)) {
    const { userHooks } = source(seen);
    if (isUnsupported(userHooks) || userHooks.kitLauncher === undefined || byHost.has(userHooks.host)) {
      continue;
    }
    byHost.set(userHooks.host, { port: userHooks, lines: userHooks.kitLauncher });
  }
  return [...byHost.values()];
}

/**
 * The person's own skills folder of the host named `name` (as `setup skills --host` takes it), from every host adapter
 * teamrig ships with and the run's own host, as `userHooksOf` finds a hooks file. A name no host answers to refuses,
 * naming the ids of those that keep one; a host whose plugin loads teamrig's skills keeps none.
 */
export function pluginSkillsOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>, name: string): HostPluginSkills {
  const offered = offeredPorts(runtime, (ports) => ports.pluginSkills);
  const found = portNamed(offered, name);
  if (found !== undefined) {
    return found;
  }
  throw new RefusedError(`no host named ${name} keeps a skills folder of yours teamrig copies its skills into (${knownHosts(offered)})`);
}

/**
 * The hooks files and config files teamrig writes into for the person of this run (`setup hooks`), from every host
 * adapter teamrig ships with and the run's own host, one place per folder: the install guard keeps a session from
 * rewriting them, since a host starts every guard from them. A host that keeps no hooks file of the person's adds none.
 */
export function hookFilePlacesOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform' | 'userHome'>): readonly GuardedPlace[] {
  const seen = { env: runtime.env, platform: runtime.platform };
  const paths = runtime.platform === 'win32' ? win32 : posix;
  const byFolder = new Map<string, { readonly hosts: Set<string>; readonly entries: Set<string>; readonly suffixes: Set<string> }>();
  const placeOf = (folder: string, host: string): { readonly entries: Set<string>; readonly suffixes: Set<string> } => {
    const place = byFolder.get(folder) ?? { hosts: new Set<string>(), entries: new Set<string>(), suffixes: new Set<string>() };
    place.hosts.add(host);
    byFolder.set(folder, place);
    return place;
  };
  for (const source of sourcesOf(runtime)) {
    const { userHooks } = source(seen);
    if (isUnsupported(userHooks)) {
      continue;
    }
    for (const file of [userHooks.file(runtime.userHome), ...userHooks.configLines.map((lines) => lines.file(runtime.userHome))]) {
      placeOf(paths.dirname(file), userHooks.host).entries.add(paths.basename(file));
    }
    // A set's files are named by the person (Codex's `<name>.config.toml`), so the guard keeps every name with its end.
    for (const set of userHooks.configFileSets ?? []) {
      placeOf(set.folder(runtime.userHome), userHooks.host).suffixes.add(set.suffix);
    }
  }
  return [...byFolder].map(([folder, { hosts, entries, suffixes }]) => ({
    folder,
    entries: [...entries],
    ...(suffixes.size > 0 ? { suffixes: [...suffixes] } : {}),
    what: `the hook files of ${[...hosts].join(', ')}`,
    writer: '`teamrig setup hooks` writes them',
  }));
}

/**
 * The skills folders and their marker files teamrig copies its skills into for the person of this run (`setup
 * skills`), from every host adapter teamrig ships with and the run's own host, one place per folder: the install
 * guard keeps a session from rewriting them, since every session of that host loads them as teamrig's own skills. A
 * host whose plugin loads teamrig's skills keeps no such folder and adds none.
 */
export function skillFolderPlacesOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform' | 'userHome'>): readonly GuardedPlace[] {
  const seen = { env: runtime.env, platform: runtime.platform };
  const paths = runtime.platform === 'win32' ? win32 : posix;
  const byFolder = new Map<string, { readonly hosts: Set<string>; readonly entries: Set<string> }>();
  const keep = (path: string, host: string): void => {
    const folder = paths.dirname(path);
    const place = byFolder.get(folder) ?? { hosts: new Set<string>(), entries: new Set<string>() };
    place.hosts.add(host);
    place.entries.add(paths.basename(path));
    byFolder.set(folder, place);
  };
  for (const source of sourcesOf(runtime)) {
    const { pluginSkills } = source(seen);
    if (isUnsupported(pluginSkills)) {
      continue;
    }
    keep(pluginSkills.folder(runtime.userHome), pluginSkills.host);
    for (const marker of pluginSkills.markers?.(runtime.userHome) ?? []) {
      keep(marker.path, pluginSkills.host);
    }
  }
  return [...byFolder].map(([folder, { hosts, entries }]) => ({
    folder,
    entries: [...entries],
    what: `teamrig's skills for ${[...hosts].join(', ')}`,
    writer: '`teamrig setup skills` writes them',
  }));
}

/** The host's own folder for the person of this run. A host whose folders teamrig does not know refuses, as `pathsOf` does. */
export function hostHomeOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform' | 'userHome'>): string {
  return pathsOf(runtime).home(runtime.userHome);
}

/** The host's own folder for the person of this run, or undefined on a host whose folders teamrig does not know. */
export function hostHomeIfKnown(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform' | 'userHome'>): string | undefined {
  return pathsIfKnown(runtime)?.home(runtime.userHome);
}

/**
 * The folder that stands for the login this run is on (`loginFolderIn`, budget/usage-pool.ts). On a host that tells none
 * of its folders it is the person's home folder: its teams, which record none, read as one login, and a team recorded
 * in another host's folder as another.
 */
export function loginFolderOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform' | 'userHome'>): string {
  return loginFolderIn(pathsIfKnown(runtime), runtime.userHome);
}

/**
 * The person's session transcripts, found through the run's folders. A host whose transcript files teamrig does not
 * find refuses with its own reason, and so does one that does not know where they are for this person.
 */
export function sessionTranscriptsOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform' | 'userHome' | 'transcripts'>): SessionTranscripts {
  const { transcriptFiles } = hostOf(runtime);
  if (isUnsupported(transcriptFiles)) {
    throw new RefusedError(transcriptFiles.notice);
  }
  const found = transcriptFiles.of(runtime.transcripts, runtime.userHome);
  if (found === undefined) {
    throw new RefusedError(NO_TRANSCRIPTS_FOLDER);
  }
  return found;
}

/** Why a command that reads the session transcripts cannot run on a host whose transcripts folder teamrig does not know. */
export const NO_TRANSCRIPTS_FOLDER = `${KIT_NAME} does not know where this host keeps its session transcripts, so it cannot read them`;

/**
 * The person's session transcripts, or undefined on a host whose transcript files teamrig does not find: for a hook
 * or check that must go on, reading such a run as one with no transcript.
 */
export function sessionTranscriptsIfKnown(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform' | 'userHome' | 'transcripts'>): SessionTranscripts | undefined {
  const { transcriptFiles } = hostOf(runtime);
  return isUnsupported(transcriptFiles) ? undefined : transcriptFiles.of(runtime.transcripts, runtime.userHome);
}

/** The run's permission rules. A host that keeps none refuses with its own reason, as `transcriptsOf` does. */
export function permissionsOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): HostPermissions {
  const { permissions } = hostOf(runtime);
  if (isUnsupported(permissions)) {
    throw new RefusedError(permissions.notice);
  }
  return permissions;
}

/**
 * The run's permission rules, or undefined on a host that keeps none: for a check that goes on without them, such as
 * doctor's, which then has no rule to find missing.
 */
export function permissionsIfKept(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): HostPermissions | undefined {
  const { permissions } = hostOf(runtime);
  return isUnsupported(permissions) ? undefined : permissions;
}

/** The run's plugin store. A host that keeps none refuses with its own reason, as `transcriptsOf` does. */
export function pluginOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): HostPlugin {
  const { plugin } = hostOf(runtime);
  if (isUnsupported(plugin)) {
    throw new RefusedError(plugin.notice);
  }
  return plugin;
}

/**
 * The run's plugin store, or undefined on a host that keeps none: for a step that goes on without it, such as a
 * session's PATH, which then has no cache folder to leave out.
 */
export function pluginIfKept(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): HostPlugin | undefined {
  const { plugin } = hostOf(runtime);
  return isUnsupported(plugin) ? undefined : plugin;
}

/**
 * The run's host's models, or undefined on a host that knows none: for a check that goes on without them, such as the
 * model notices, which then have no step to name.
 */
export function modelsIfKnown(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): HostModels | undefined {
  const { models } = hostOf(runtime);
  return isUnsupported(models) ? undefined : models;
}

/**
 * The launch the lead takes for each key its `launch` entry leaves unset: the host's lead default, its effort only when
 * it is a level on teamrig's scale. None from a host that knows no models, so the lead then starts on the host's own.
 */
export function leadLaunchFrom(models: HostModels | undefined): LaunchConfig {
  if (models === undefined) {
    return {};
  }
  const { model, effort } = models.leadDefault;
  return isEffortLevel(effort) ? { model, effort } : { model };
}

/** The run's host's lead default (`leadLaunchFrom`). */
export function leadLaunchOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): LaunchConfig {
  return leadLaunchFrom(modelsIfKnown(runtime));
}

/** What a launch takes from these models: the lead default and their check of a model name; any name without them. */
export function launchHostFrom(models: HostModels | undefined): LaunchHost {
  return { leadDefault: leadLaunchFrom(models), modelProblem: models === undefined ? () => undefined : (model) => models.problemOf(model) };
}

/** What a launch takes from the run's host (`launchHostFrom`). */
export function launchHostOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): LaunchHost {
  return launchHostFrom(modelsIfKnown(runtime));
}

/**
 * Whether a PATH folder is a plugin install's `bin` folder in the run's host's cache, for a session's PATH to leave
 * out. A host that keeps no plugin store has none, so every folder stays.
 */
export function cacheBinOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): (folder: string) => boolean {
  const plugin = pluginIfKept(runtime);
  return plugin === undefined ? () => false : (folder) => plugin.isCacheBin(folder);
}

/** The steps the run's host's person types. A host that names none refuses with its own reason, as `transcriptsOf` does. */
export function stepsOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): HostSteps {
  const { steps } = hostOf(runtime);
  if (isUnsupported(steps)) {
    throw new RefusedError(steps.notice);
  }
  return steps;
}

/**
 * The steps the run's host's person types, or undefined on a host that names none: for a caller that goes on without
 * a notice naming them, such as the idle pass, whose acts must not fail for a line it cannot word.
 */
export function stepsIfKnown(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): HostSteps | undefined {
  const { steps } = hostOf(runtime);
  return isUnsupported(steps) ? undefined : steps;
}

/** What a text says for the host when no shipped adapter names it: never a host's own name. */
export const UNNAMED_HOST = 'the AI CLI';

/**
 * The run's host's name as people know it, from its adapter's declaration (`ShippedHost.name`), its launcher built or
 * not: a host whose sessions teamrig cannot start yet, such as Antigravity, is still the one a person works in, and a
 * text naming another host there is wrong (T6154). A host no shipped adapter is (a team's own host) is named by its
 * session launcher, never by the default host's declaration, which `hostIdOf` falls back to. Undefined when neither
 * names it, for a caller that goes on without it, such as the status line, which never fails.
 */
export function hostNameIfKnown(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>): string | undefined {
  const shipped = Object.values(runtime.shippedHosts).find((one) => one.ports === runtime.host);
  if (shipped !== undefined) {
    return shipped.name;
  }
  const { launcher } = hostOf(runtime);
  return isUnsupported(launcher) ? undefined : launcher.programName;
}

/**
 * The AI CLI the run works in, for the requirements check: its name and its steps, whose `version` is its floor.
 * Undefined when nothing names it (`hostNameIfKnown`).
 */
export function runningHostOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>): RunningHost | undefined {
  const name = hostNameIfKnown(runtime);
  if (name === undefined) {
    return undefined;
  }
  const { steps } = hostOf(runtime);
  return { name, steps: isUnsupported(steps) ? undefined : steps };
}

/**
 * Whether the run's host wakes its sessions through its own program, as Codex CLI does: such a host has no tab mod
 * running the wake check, and with it the team's idle pass, while its session sits idle (src/cli/host-wake.ts).
 */
export function wakesThroughProgram(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform'>): boolean {
  const { launcher } = hostOf(runtime);
  return !isUnsupported(launcher) && !isUnsupported(launcher.wake);
}

/**
 * Whether a wake check looks at this run's session while it sits idle: the default host's tab mod runs it, a host woken
 * through its program is checked by the team's idle pass, and any other host has neither. `wake.enabled` false stops
 * both, and `open.idle.mode` off stops the pass.
 */
export function isCheckedWhileIdle(
  runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>,
  config: Pick<KitConfig, 'wake' | 'open'>,
): boolean {
  if (!config.wake.enabled) {
    return false;
  }
  return hostIdOf(runtime) === DEFAULT_HOST || (wakesThroughProgram(runtime) && config.open.idle.mode !== 'off');
}

/**
 * The run's host's name as people know it (`hostNameIfKnown`), for a text that names it: `UNNAMED_HOST` when no
 * shipped adapter or session launcher names the run's host. It never refuses: a word in a text is no reason to stop a
 * command.
 */
export function hostNameOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>): string {
  return hostNameIfKnown(runtime) ?? UNNAMED_HOST;
}

/**
 * The name of the host a recorded session runs in, by its record's adapter id (absent: the default host), for a text
 * about that session: in a team mixing AI CLIs it need not be the run's own host. `UNNAMED_HOST` when no shipped
 * adapter has that id.
 */
export function recordHostNameOf(runtime: Pick<CliRuntime, 'shippedHosts'>, record: Pick<SessionRecord, 'host'>): string {
  return runtime.shippedHosts[record.host ?? DEFAULT_HOST]?.name ?? UNNAMED_HOST;
}

/**
 * The name of the shipped host whose session program `process` is, for a run found with no record to name it (T7569):
 * the first shipped adapter whose launcher tells it as one of its sessions, else the running host's name. It never
 * refuses: a word in a text is no reason to stop a command.
 */
export function processHostNameOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>, process: RunningProgram): string {
  const seen = { env: runtime.env, platform: runtime.platform };
  const shipped = Object.values(runtime.shippedHosts).find((host) => {
    const { launcher } = host.ports(seen);
    return !isUnsupported(launcher) && launcher.isSessionProcess(process);
  });
  return shipped?.name ?? hostNameOf(runtime);
}
