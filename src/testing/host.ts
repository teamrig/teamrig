import { isAbsolute, posix } from 'node:path';
import { DEFAULT_HOST } from '../composition/adapters.ts';
import { loadHostPorts, type HostSource, type ShippedHost } from '../composition/host-ports.ts';
import { loadHost } from '../composition/loader.ts';
import { isRecord, isStringArray, type JsonRecord } from '../core/guards.ts';
import {
  formatJsonObject,
  isUnsupported,
  parseJsonObject,
  type HostPermissions,
  type HostProgramPins,
  type LeftOutAllowRule,
  type PermissionsAnswer,
  type PermissionsReading,
  unsupported,
  type ChildEnvironment,
  type ConfigEffort,
  type DatedRateLimits,
  type EditedFile,
  type HookBridge,
  type HookEvent,
  type HookEventName,
  type HookParent,
  type HookReply,
  type HostPaths,
  type HostSecrets,
  type ProjectLoosening,
  type RunningProgram,
  type SandboxSetup,
  type SessionIdentity,
  type SessionLauncher,
  type SessionRestriction,
  type SessionVariables,
  type ShellCall,
  type StartRestrictions,
  type TitleSwitch,
} from '../ports/host/index.ts';
import { hostDeps } from './adapter-deps.ts';
import { bareHost } from './bare-host.ts';

/**
 * The shipped host adapter, loaded once for every spec and given no program to run: a spec reads what the host
 * wrote through the code teamrig runs with, so a pin fails when that code changes.
 */
export const SHIPPED_HOST: HostSource = await loadHostPorts(hostDeps().run);

/** The repository globs the shipped host adapter's declaration names (T3448), for a spec's world beside `SHIPPED_HOST`. */
export const SHIPPED_REPO_GLOBS: readonly string[] = await declaredRepoGlobs();

async function declaredRepoGlobs(): Promise<readonly string[]> {
  const load = await loadHost(DEFAULT_HOST);
  if (load.kind === 'refused') {
    throw new Error(`the shipped host adapter ${DEFAULT_HOST} did not load: ${load.notices.join('; ')}`);
  }
  return load.value.declaration.repoGlobs;
}

/**
 * A shipped-host entry for `ports`, as `loadShippedHosts` gives one: the session variables it declares are its session
 * launcher's when that launcher is built, else none, and its repository globs `repoGlobs`. Its name is `name`, else
 * its launcher's program name, else `Some CLI`. For a spec that ships a fake host beside the real ones.
 */
export function shippedHost(ports: HostSource, repoGlobs: readonly string[] = [], name?: string): ShippedHost {
  const { launcher } = ports({ env: {}, platform: 'linux' });
  const told = !isUnsupported(launcher);
  return {
    name: name ?? (told ? launcher.programName : 'Some CLI'),
    ports,
    sessionVariables: told ? launcher.variables : { marks: [], identity: [] },
    repoGlobs,
  };
}

/** The name the quiet world's one shipped host goes by (src/testing/quiet-host.ts), for a spec of a text naming it. */
export const SHIPPED_HOST_NAME: string = shippedHost(SHIPPED_HOST).name;

/**
 * A bare host (`bareHost`) whose hooks still run: the shipped host's hook bridge and tool calls, and no other port.
 * For a spec of what a hook does on a host lacking the rest, such as a transcript or a usage meter: on a wholly
 * bare host the hook would read no input at all.
 */
export const HOOKS_ONLY_HOST: HostSource = (given) => {
  const { hooks, toolCall } = SHIPPED_HOST(given);
  return { ...bareHost(), hooks, toolCall };
};

/**
 * A bare host (`bareHost`) whose sessions are still told: the shipped host's session launcher, and no other port.
 * For a spec of an act kept for the person on a host lacking the rest: on a wholly bare host no agent's run is told
 * from theirs, so the act is refused before it reaches what the spec is about.
 */
export const SESSIONS_ONLY_HOST: HostSource = (given) => ({ ...bareHost(), launcher: SHIPPED_HOST(given).launcher });

/**
 * The shipped host, telling none of its folders: every other port is the shipped one, but the permissions port, whose
 * rules file is one of those folders, and the transcript files port, whose files are in one. For a spec of what a run
 * does with no place of the host known, while its hooks, transcript lines and usage are still read.
 */
export const NO_PATHS_HOST: HostSource = (given) => {
  const unknown = unsupported('no folder of the host is known');
  return { ...SHIPPED_HOST(given), paths: unknown, permissions: unknown, transcriptFiles: unknown };
};

/**
 * The shipped host with no file tools of its own named, so no rule on reading a file before an edit: every other port,
 * and every other part of its tool calls, the shipped one. For a spec of a refresh on such a host.
 */
export const NO_FILE_ROUTES_HOST: HostSource = (given) => {
  const ports = SHIPPED_HOST(given);
  const { toolCall } = ports;
  return isUnsupported(toolCall) ? ports : { ...ports, toolCall: { ...toolCall, fileRoutes: undefined } };
};

/**
 * The shipped host whose permission rules have no trusted routes setting, as the Antigravity CLI's do: every other
 * port, and every other part of its permission rules, the shipped one. For a spec of `automode` on such a host.
 */
export const NO_ROUTES_HOST: HostSource = (given) => {
  const ports = SHIPPED_HOST(given);
  const { permissions } = ports;
  return isUnsupported(permissions) ? ports : { ...ports, permissions: { ...permissions, routes: undefined } };
};

/**
 * The shipped host whose own allow rules sit where teamrig never rewrites them, as the Codex CLI's do, so a trim has no
 * grammar to read them by, and whose folders teamrig does not know: every other port the shipped one. For a spec of
 * `permissions trim` on such a host.
 */
export const NO_ALLOW_GRAMMAR_HOST: HostSource = (given) => {
  const ports = SHIPPED_HOST(given);
  const { permissions } = ports;
  const paths = unsupported('no folder of the host is known');
  return isUnsupported(permissions) ? { ...ports, paths } : { ...ports, paths, permissions: { ...permissions, allowGrammar: undefined } };
};

/** The setting a {@link PINS_HOST} keeps its program pins in: each program's name to its files. */
export const FAKE_PINS_SETTING = 'pins';

function fakePinsIn(settings: JsonRecord): JsonRecord {
  const pins = settings[FAKE_PINS_SETTING];
  return isRecord(pins) ? pins : {};
}

/** Program pins kept as a list per program in one JSON setting, refusing a file that is not absolute, as a host would. */
export const FAKE_PROGRAM_PINS: HostProgramPins = {
  pinsSetting: FAKE_PINS_SETTING,
  read: (settings, program) => {
    const files = fakePinsIn(settings)[program];
    return isStringArray(files) ? files : [];
  },
  write: (settings, program, files) =>
    files.length > 0 && files.every((file) => isAbsolute(file))
      ? { ok: true, value: { ...settings, [FAKE_PINS_SETTING]: { ...fakePinsIn(settings), [program]: [...files] } } }
      : { ok: false, problem: `a pin of ${program} names no file or a relative one` },
};

/**
 * The shipped host with no trusted routes whose allow rules match a program run by its path by its name alone, as the
 * Codex CLI's do, so it pins the program ({@link FAKE_PROGRAM_PINS}). For a spec of `automode install` on such a host.
 */
export const PINS_HOST: HostSource = (given) => {
  const ports = SHIPPED_HOST(given);
  const { permissions } = ports;
  return isUnsupported(permissions) ? ports : { ...ports, permissions: { ...permissions, routes: undefined, programPins: FAKE_PROGRAM_PINS } };
};

/** The legacy `permission` settings file the fake host below reads and writes. */
export const LEGACY_PERMISSION_SETTINGS = (userHome: string): string => posix.join(userHome, '.config', 'opencode', 'opencode.json');

/** The allow and deny rules in a legacy `permission` object, each as `tool(resource)` (`tool(*)` for a tool-level effect). */
function legacyRulesIn(settings: JsonRecord): { readonly allow: string[]; readonly deny: string[] } {
  const allow: string[] = [];
  const deny: string[] = [];
  const permission = settings['permission'];
  if (!isRecord(permission)) return { allow, deny };
  for (const [tool, value] of Object.entries(permission)) {
    if (typeof value === 'string') {
      if (value === 'allow') allow.push(`${tool}(*)`);
      else if (value === 'deny') deny.push(`${tool}(*)`);
      continue;
    }
    if (!isRecord(value)) continue;
    for (const [resource, effect] of Object.entries(value)) {
      if (effect === 'allow') allow.push(`${tool}(${resource})`);
      else if (effect === 'deny') deny.push(`${tool}(${resource})`);
    }
  }
  return { allow, deny };
}

function legacyRead(settings: JsonRecord): PermissionsReading {
  const { allow, deny } = legacyRulesIn(settings);
  return { allow: { ok: true, value: allow }, deny, bypass: undefined };
}

function wildcardDenyBefore(settings: JsonRecord, tool: string): boolean {
  const permission = settings['permission'];
  if (!isRecord(permission)) return false;
  const keys = Object.keys(permission);
  const wildcard = keys.indexOf('*');
  const index = keys.indexOf(tool);
  if (wildcard === -1 || index === -1 || wildcard > index) return false;
  const value = permission['*'];
  return value === 'deny' || (isRecord(value) && value['*'] === 'deny');
}

/** The rules among `allow` the fake writer leaves out when a person's `*` deny key sits before the `bash` key. */
function legacyLeftOut(settings: JsonRecord, allow: readonly string[]): readonly LeftOutAllowRule[] {
  if (!wildcardDenyBefore(settings, 'bash')) return [];
  const present = new Set(legacyRulesIn(settings).allow);
  const reason = 'the earlier permission key "*" denies "*" (the last matching rule wins, so writing this allow would override your deny)';
  return allow.filter((rule) => !present.has(rule) && rule.startsWith('bash(')).map((rule) => ({ rule, reason }));
}

/** The settings with the `allow` rules the person still asks for, keeping the person's `*` deny key before `bash`. */
function legacyWriteAllow(settings: JsonRecord, allow: readonly string[]): PermissionsAnswer<JsonRecord> {
  const leftOut = new Set(legacyLeftOut(settings, allow).map((one) => one.rule));
  const allowed = new Set(allow.filter((rule) => !leftOut.has(rule)));
  const permission = settings['permission'];
  if (!isRecord(permission)) return { ok: true, value: settings };
  const next: [string, unknown][] = [];
  for (const [tool, value] of Object.entries(permission)) {
    if (!isRecord(value)) {
      next.push([tool, value]);
      continue;
    }
    const entries: [string, unknown][] = [];
    for (const [resource, effect] of Object.entries(value)) {
      if (effect === 'allow' && !allowed.has(`${tool}(${resource})`)) continue;
      entries.push([resource, effect]);
    }
    next.push([tool, Object.fromEntries(entries)]);
  }
  return { ok: true, value: { ...settings, permission: Object.fromEntries(next) } };
}

/**
 * The shipped host's permissions replaced by a fake legacy `permission` object writer whose `leftOutAllowRules` names a
 * new bash allow left out when the person's `*` deny key sits before the existing `bash` key: for automode and doctor
 * output specs at the port commit, before the host adapter itself lands.
 */
export const LEGACY_PERMISSION_HOST: HostSource = (given) => {
  const ports = SHIPPED_HOST(given);
  const { permissions } = ports;
  if (isUnsupported(permissions)) return ports;
  const fake: HostPermissions = {
    document: {
      path: (userHome) => LEGACY_PERMISSION_SETTINGS(userHome),
      backupName: 'legacy-permission-settings',
      backupExtension: '.json',
      parse: parseJsonObject,
      format: formatJsonObject,
    },
    allowSetting: 'permission allow rules',
    denySetting: 'permission deny rule',
    read: legacyRead,
    denyLines: permissions.denyLines,
    denyRules: permissions.denyRules,
    writeAllow: legacyWriteAllow,
    leftOutAllowRules: legacyLeftOut,
    prefixAllowRules: (prefix) => [`bash(${prefix} *)`],
    allowGrammar: undefined,
    routes: undefined,
    programPins: undefined,
    bypassFiles: undefined,
  };
  return { ...ports, permissions: fake };
};

/**
 * The shipped host, its paths answering undefined for every place a host may not have (`unknownPlacesPaths`) and its
 * transcript files found for no one, as the Antigravity CLI's do: for a spec of what a run does without one, every
 * other port the shipped one.
 */
export const UNKNOWN_PLACES_HOST: HostSource = (given) => ({ ...SHIPPED_HOST(given), paths: unknownPlacesPaths(), transcriptFiles: { of: () => undefined } });

/**
 * The shipped host, telling nothing of its sessions: every other port is the shipped one. For a spec of what a run
 * does when its host names no folder a session started in, whatever the environment holds.
 */
export const NO_SESSION_HOST: HostSource = (given) => ({ ...SHIPPED_HOST(given), launcher: unsupported('no session of the host is told') });

/**
 * The shipped host whose usage meter also reads the plan's windows from a transcript's tail by `read`, as Codex CLI's
 * does from a rollout: every other port is the shipped one.
 */
export function hostReadingTranscriptWeek(read: (tail: string) => DatedRateLimits | undefined): HostSource {
  return (given) => {
    const ports = SHIPPED_HOST(given);
    const { usage } = ports;
    return isUnsupported(usage) ? ports : { ...ports, usage: { ...usage, transcriptWeekReading: read } };
  };
}

/**
 * The shipped host whose session launcher also reads the restriction a session runs under from a transcript's tail by
 * `read`, as Codex CLI's does from a rollout's `turn_context`, passing the sandboxes
 * and approvals `restrictions` names when given: every other port is the shipped one.
 */
export function hostReadingRestriction(read: (tail: string) => SessionRestriction | undefined, restrictions?: StartRestrictions): HostSource {
  return (given) => ({ ...SHIPPED_HOST(given), launcher: { ...shippedLauncher(), restrictionReading: read, ...(restrictions === undefined ? {} : { restrictions }) } });
}

/** Who a run is when the host tells none of it: each part untold. */
export const UNTOLD_IDENTITY: SessionIdentity = { projectDir: undefined, startedAs: undefined, sessionKind: undefined, sessionId: undefined, forcedEffort: undefined };

/** The program name a test host's launcher gives, apart from the shipped host's own so a spec can tell them apart. */
export const TEST_PROGRAM = 'Test Host';

/**
 * The shipped host, saying every run is `identity` whatever the environment holds: for a spec of a reader that must
 * ask the host who the run is and read no variable of a host itself.
 */
export function hostTelling(identity: Partial<SessionIdentity>): HostSource {
  const told: SessionIdentity = { ...UNTOLD_IDENTITY, ...identity };
  return (given) => ({ ...SHIPPED_HOST(given), launcher: { ...shippedLauncher(), programName: TEST_PROGRAM, identity: () => told } });
}

/**
 * The shipped host, its sessions told by `variables` in place of its own and every run said to be `identity`, each
 * part untold unless given: for a spec of a run on a host that names marks of its own, or none. Its child
 * environment is the shipped host's unless `childEnv` names another.
 */
export function hostNaming(variables: SessionVariables, identity: Partial<SessionIdentity> = {}, childEnv: ChildEnvironment = testChildEnv()): HostSource {
  const told: SessionIdentity = { ...UNTOLD_IDENTITY, ...identity };
  return (given) => ({ ...SHIPPED_HOST(given), launcher: { ...shippedLauncher(), programName: TEST_PROGRAM, variables, childEnv, identity: () => told } });
}

/**
 * The shipped host, its sessions run by the program named `program` and no other: for a spec of a reader that must
 * ask the host which process is a session's and know no host's program itself.
 */
export function hostRunning(program: string): HostSource {
  return (given) => ({ ...SHIPPED_HOST(given), launcher: { ...shippedLauncher(), isSessionProcess: (process) => process.name === program } });
}

/**
 * {@link hostRunning}, its hooks started as `hookParent` says (left out when undefined): for a spec of the process
 * teamrig records as a session's when the host runs a hook's line in a shell of its own.
 */
export function hostHooking(hookParent: HookParent | undefined, program: string): HostSource {
  return (given) => ({ ...hostRunning(program)(given), hooks: { ...testHooks(given.platform), hookParent } });
}

/**
 * The shipped host, its sessions started by the program named `program` with the arguments `launchArgs` spells, the
 * shipped host's own unless given, and the config files `configEffort` names where given: for a spec of a command that
 * must ask the host what starts a session and know no host's program, flag or config file itself.
 */
export function hostStarting(program: string, launchArgs: SessionLauncher['launchArgs'] = shippedLauncher().launchArgs, configEffort?: ConfigEffort): HostSource {
  return (given) => ({ ...SHIPPED_HOST(given), launcher: { ...shippedLauncher(), program, launchArgs, ...(configEffort === undefined ? {} : { configEffort }) } });
}

/**
 * The shipped host, its sessions started with the arguments `launchArgs` spells, passing the sandboxes and approvals
 * `restrictions` names: for a spec of a start under `open.restriction` that must know no host's flag itself.
 * `projectLoosening`, where given, is the project files it refuses a restricted start over.
 */
export function hostRestricting(restrictions: StartRestrictions, launchArgs: SessionLauncher['launchArgs'], projectLoosening?: ProjectLoosening, sandboxSetup?: SandboxSetup): HostSource {
  return (given) => ({
    ...SHIPPED_HOST(given),
    launcher: { ...shippedLauncher(), launchArgs, restrictions, ...(projectLoosening === undefined ? {} : { projectLoosening }), ...(sandboxSetup === undefined ? {} : { sandboxSetup }) },
  });
}

/**
 * The shipped host under the name `programName`, its sessions started by the program named `program`: for a spec of
 * a line that must name the running host as people know it, never Claude Code itself.
 */
export function hostCalled(programName: string, program: string): HostSource {
  return (given) => ({ ...SHIPPED_HOST(given), launcher: { ...shippedLauncher(), programName, program } });
}

/**
 * The shipped host, reading a session's command line with `lines` where given and its own readers elsewhere: for a
 * spec of a reader that must ask the host which process is a session's fork or background job and know no host's
 * flag itself.
 */
export function hostReadingLines(lines: Partial<Pick<SessionLauncher, 'isForkOf' | 'backgroundJobSession'>>): HostSource {
  return (given) => ({ ...SHIPPED_HOST(given), launcher: { ...shippedLauncher(), ...lines } });
}

/**
 * The shipped host, its hook port naming `titleSwitch` as what leaves the tab's title to hooks, undefined for a host
 * that writes no title of its own, and its launcher named `TEST_PROGRAM`: for a spec of a reader that must ask the
 * host which switch holds the title and know no host's variable itself.
 */
export function hostTitledBy(titleSwitch: TitleSwitch | undefined): HostSource {
  return (given) => ({ ...SHIPPED_HOST(given), hooks: { ...testHooks(given.platform), titleSwitch }, launcher: { ...shippedLauncher(), programName: TEST_PROGRAM } });
}

/** A switch named `variable` that is on at `value` alone: a test host's own, apart from any shipped host's. */
export function testTitleSwitch(variable: string, value = 'yes'): TitleSwitch {
  return { variable, value, on: (env) => env[variable] === value };
}

/** A host whose launcher names no mark of an agent's run, which no adapter that loaded does: every run there is untold. */
export const NO_MARK_HOST: HostSource = hostNaming({ marks: [], identity: [] });

/** The shipped host's session launcher in an empty environment: the names it hands a run are the same in every one. */
function shippedLauncher(): SessionLauncher {
  const { launcher } = SHIPPED_HOST({ env: {}, platform: 'linux' });
  if (isUnsupported(launcher)) throw new Error(`the shipped host tells nothing of its sessions: ${launcher.notice}`);
  return launcher;
}

/** The session variables the shipped host hands a run: the ones its declaration names. */
export function testSessionVariables(): SessionVariables {
  return shippedLauncher().variables;
}

/** The shipped host's reading of where a session ran, for a spec of a restore that must ask the host. */
export function testSessionPlace(): SessionLauncher['sessionPlaceOf'] {
  return shippedLauncher().sessionPlaceOf;
}

/** Whether a process is the shipped host's own program running a session, as its launcher port answers. */
export function testSessionProcess(process: RunningProgram): boolean {
  return shippedLauncher().isSessionProcess(process);
}

/** What the shipped host lets a program started from one of its sessions inherit of the session's variables. */
export function testChildEnv(): ChildEnvironment {
  return shippedLauncher().childEnv;
}

/** The shipped host's paths in the environment `env` on `platform`: where a spec's files are, as a run would be told them. */
export function testPaths(env: Readonly<Record<string, string | undefined>> = {}, platform: NodeJS.Platform = 'linux'): HostPaths {
  const { paths } = SHIPPED_HOST({ env, platform });
  if (isUnsupported(paths)) throw new Error(`the shipped host tells none of its folders: ${paths.notice}`);
  return paths;
}

/** A place the shipped host's paths always know, for a spec's fixture: a spec fails at once when one answers undefined. */
export function knownPlace(place: string | undefined): string {
  if (place === undefined) throw new Error('the shipped host answered undefined for a place it keeps');
  return place;
}

/**
 * The shipped host's paths, but answering undefined for every place a host may not have (as the Antigravity CLI's
 * do): for a spec of what a caller does without one, its other places left as the shipped host's.
 */
export function unknownPlacesPaths(): HostPaths {
  const known = testPaths();
  return {
    home: (userHome) => known.home(userHome),
    userSettings: (userHome) => known.userSettings(userHome),
    folderSettings: (folder) => known.folderSettings(folder),
    worktrees: () => undefined,
    worktreeRepo: (path) => known.worktreeRepo(path),
    userInstructions: (userHome) => known.userInstructions(userHome),
    folderInstructions: (folder) => known.folderInstructions(folder),
    userRules: (userHome) => known.userRules(userHome),
    projectRules: (project) => known.projectRules(project),
    skills: (userHome) => known.skills(userHome),
    projectSkills: (project) => known.projectSkills(project),
    userAgents: () => undefined,
    projectAgents: (project) => known.projectAgents(project),
    userSetupExtras: () => [],
    projectSetupExtras: () => [],
    memoryFolder: () => undefined,
    memoryIndex: () => undefined,
    memoryFolders: () => undefined,
    scratchpads: () => undefined,
    scratchpadOf: () => undefined,
    planFile: () => undefined,
    shellSnapshots: () => undefined,
    transcriptsFolder: () => undefined,
    pluginsFolder: () => undefined,
    loginFile: (userHome) => known.loginFile(userHome),
  };
}

/** The shipped host's secret files in the environment `env` on `platform`, as a run would be told them. */
export function testSecrets(env: Readonly<Record<string, string | undefined>> = {}, platform: NodeJS.Platform = 'linux'): HostSecrets {
  const { secrets } = SHIPPED_HOST({ env, platform });
  if (isUnsupported(secrets)) throw new Error(`the shipped host tells none of its secret files: ${secrets.notice}`);
  return secrets;
}

/** The shipped host's hook bridge on `platform`. */
export function testHooks(platform: NodeJS.Platform = 'linux'): HookBridge {
  const { hooks } = SHIPPED_HOST({ env: {}, platform });
  if (isUnsupported(hooks)) throw new Error(`the shipped host has no hook bridge: ${hooks.notice}`);
  return hooks;
}

/** What the shipped host reads for a hook's `reply` to the event `on`: '' when the hook has nothing to say. */
export function replyText(on: HookEventName, reply: HookReply | undefined, platform: NodeJS.Platform = 'linux'): string {
  return reply === undefined ? '' : testHooks(platform).reply(on, reply);
}

/**
 * The event the shipped host's bridge reads out of `payload`, a hook input as the host sends it: a spec keeps its
 * payload and hands the code under test what a run would.
 */
export function hookEventOf(payload: JsonRecord, platform: NodeJS.Platform = 'linux'): HookEvent {
  const event = testHooks(platform).parse(JSON.stringify(payload));
  if (event === undefined) throw new Error('the hook bridge read no event out of the payload');
  return event;
}

/**
 * The event the shipped host reads out of `payload`, its call made one edit of `files`: the shipped host's file tools
 * touch one file each, so a spec of a guard on a patch that touches several builds the call itself.
 */
export function editEventOf(payload: JsonRecord, files: readonly EditedFile[], platform: NodeJS.Platform = 'linux'): HookEvent {
  return { ...hookEventOf(payload, platform), call: { kind: 'edit', name: 'apply_patch', input: {}, files } };
}

/**
 * The shell call the shipped host reads when its tool `tool` runs `line` on `platform`: a spec's way to the texts the
 * shell may run, as a hook is handed them.
 */
export function shellCallOf(tool: string, line: string, platform: NodeJS.Platform = 'linux'): ShellCall {
  const { call } = hookEventOf({ tool_name: tool, tool_input: { command: line } }, platform);
  if (call?.kind !== 'shell') throw new Error(`the shipped host reads no shell call for the tool ${tool}`);
  return call;
}
