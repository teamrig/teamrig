import { launchModelProblem, launchOf, ownLaunchOf, type LaunchHost } from '../../config/launch.ts';
import { Roster } from '../../config/roster.ts';
import type { ContextFilesConfig, KitConfig } from '../../config/types.ts';
import { KIT_NAME, resolveKitHome } from '../../core/home.ts';
import type { PathProbe } from '../../core/path-probe.ts';
import { readContextFiles } from '../../doctor/context-files.ts';
import { readDenyRules } from '../../doctor/deny-lines.ts';
import {
  doctorFindings,
  formatFinding,
  type CliPathState,
  type ConfiguredProject,
  type ContextInput,
  type HandoverSize,
  type PageProblem,
  type RestoreLogonState,
  type SecretDeny,
  type SessionLaunch,
} from '../../doctor/doctor.ts';
import { readSessionLists } from '../../doctor/session-lists.ts';
import { readSettingsEnv, sessionSettingsFiles } from '../../doctor/settings-env.ts';
import { readShellHistory } from '../../doctor/shell-history.ts';
import { HiringLog } from '../../hiring/log.ts';
import { retiredSessions } from '../../hiring/record.ts';
import { inboxStatus } from '../../inbox/inbox.ts';
import { JsonlRenameLog } from '../../names/log.ts';
import { RefreshStore } from '../../refresh/store.ts';
import { cliLauncherFolder } from '../../restore/cli-launcher.ts';
import { readLauncherRecord } from '../../restore/launcher-refresh.ts';
import { readWideAllow } from '../allow-scope.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { hostNameIfKnown, launchHostOf, modelsIfKnown, pathsIfKnown, permissionsIfKept, sessionTranscriptsIfKnown } from '../host.ts';
import type { TeamLook } from '../../install/core-steps.ts';
import { stepLines } from '../../install/steps.ts';
import { statusLines, type StatusReport, type StatusSeat } from '../../status/report.ts';
import { readStatus, seatOf } from '../status.ts';
import { envSession } from './hook-input.ts';
import { findTeam, openKit, projectFolder, requireConfig, teamZone, type Kit } from '../kit.ts';
import { readLeadStart } from '../lead-start.ts';
import { pageCheckOf, type PageCheck } from '../login-page.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { readTeamRules } from '../team-rules.ts';
import { loadTree, type KitTree } from '../tree.ts';
import { TreeTasks } from '../tree-tasks.ts';
import { sharedTaskIds, type SharedTaskId } from '../../register/shared-ids.ts';
import { inboxDepsOf } from '../inbox-deps.ts';
import { autoModeInstallFindings } from '../automode-install-check.ts';

/**
 * What the context findings weigh (`ContextInput`): the instruction files, memory index and skill listing of `project`
 * against `budgets`, read from the places the run's host names, and the lists of the project's newest session, its
 * transcript read in chunks. `doctor` and `check` read it, and both go on where teamrig does not know the host's
 * folders: only the team's `skills` folder is weighed there.
 */
export async function readContextInput(runtime: CliRuntime, project: string, skills: string, budgets: ContextFilesConfig): Promise<ContextInput> {
  const at = { paths: pathsIfKnown(runtime), userHome: runtime.userHome, project, skills };
  const sessions = sessionTranscriptsIfKnown(runtime);
  return {
    contextFiles: { read: await readContextFiles(runtime.files, at), budgets },
    sessionLists: await readSessionLists(runtime.transcripts, sessions, project),
  };
}

/** The project folders the config names, `team.project` first, then each session's `launch.<id>.project`, and what is at each. */
async function configuredProjects(probe: PathProbe, config: KitConfig, ids: readonly string[]): Promise<ConfiguredProject[]> {
  const team = config.team?.project;
  const named: readonly Omit<ConfiguredProject, 'kind'>[] = [
    ...(team === undefined ? [] : [{ session: undefined, path: team }]),
    ...ids.flatMap((id) => {
      const path = ownLaunchOf(config, id).project;
      return path === undefined ? [] : [{ session: id, path }];
    }),
  ];
  return Promise.all(named.map(async (entry) => ({ ...entry, kind: await probe.kind(entry.path) })));
}

/** The task ids two registers of the team's tree hold; none when it hangs in no tree, or its parents go round a loop. */
async function treeSharedIds(runtime: CliRuntime, kitTree: KitTree, team: string): Promise<SharedTaskId[]> {
  const registers = (await new TreeTasks(runtime, kitTree).registersFor(team)) ?? [];
  return sharedTaskIds(registers.map((register) => ({ team: register.team, ids: register.snapshot.state.tasks.keys() })));
}

/** The handover each of `ids` has written and its size in bytes; a session with none is left out. */
async function handoverSizes(store: RefreshStore, ids: readonly string[]): Promise<HandoverSize[]> {
  const read = await Promise.all(ids.map(async (session) => ({ session, text: await store.handover(session) })));
  return read.flatMap(({ session, text }) => (text === undefined ? [] : [{ session, path: store.handoverPath(session), bytes: Buffer.byteLength(text, 'utf8') }]));
}

/** The settings files a session started in `project` reads; none on a host whose folders teamrig does not know. */
function sessionSettingsOf(runtime: CliRuntime, project: string): string[] {
  const host = pathsIfKnown(runtime);
  return host === undefined ? [] : sessionSettingsFiles({ paths: host, userHome: runtime.userHome }, project);
}

/**
 * The deny rules of every file a session in `project` reads them from, where the host's permissions port says they are,
 * and the person's own file a missing secret deny line goes into. `doctor` and `check` read it, and both go on where
 * the host keeps no permission rule: it is undefined there, with no file to read or to name.
 */
export async function readSecretDeny(runtime: CliRuntime, project: string): Promise<SecretDeny | undefined> {
  const permissions = permissionsIfKept(runtime);
  if (permissions === undefined) {
    return undefined;
  }
  const rules = permissions.denyRules;
  return {
    files: await readDenyRules(rules, runtime.files, runtime.userHome, project),
    lines: permissions.denyLines(runtime.platform, runtime.userHome),
    unreadableDropsAll: rules.unreadableDropsAll,
    addTo: rules.addTo(runtime.userHome),
    howToAdd: (file, lines) => rules.howToAdd(file, lines),
  };
}

/** The doctor's view of a page check: only a page webhook that gives no URL is a finding. */
function pageProblemOf(check: PageCheck): PageProblem | undefined {
  return check.status === 'problem' ? { team: check.source.team, key: check.source.key, problem: check.problem } : undefined;
}

/** Each session's launch as it starts on this host, with why the host would not run its model. */
function sessionLaunches(config: KitConfig, ids: readonly string[], host: LaunchHost): SessionLaunch[] {
  return ids.map((id) => {
    const launch = launchOf(config, id, host.leadDefault);
    const modelProblem = launchModelProblem(launch, host);
    return { id, launch, ...(modelProblem === undefined ? {} : { modelProblem }) };
  });
}

/** Whether the kit home's bin folder is on the user's PATH, read where the PATH is kept, never the doctor's own PATH. */
async function cliPathOf(runtime: CliRuntime, config: KitConfig): Promise<CliPathState> {
  const { userPath } = runtime.restore;
  const folder = cliLauncherFolder(resolveKitHome(runtime.env, runtime.userHome));
  return { folder, where: userPath.where, onPath: await userPath.holds(folder), enabled: config.cliOnPath.enabled };
}

/**
 * The restore's logon entry, read live where the system keeps it, and the launcher record's `restore uninstall` mark;
 * undefined on a system where teamrig sets no logon entry.
 */
async function restoreLogonOf(runtime: CliRuntime): Promise<RestoreLogonState | undefined> {
  const { logon } = runtime.restore;
  if (logon === undefined) {
    return undefined;
  }
  const record = await readLauncherRecord(runtime.files, resolveKitHome(runtime.env, runtime.userHome));
  return { where: logon.where, present: (await logon.read()) !== undefined, uninstalled: record?.uninstalled ?? false };
}

/** What doctor found for a team: its kit, or the refusal a team command gives where there is none. */
type KitLook = { readonly kind: 'found'; readonly team: string; readonly kit: Kit } | { readonly kind: 'none'; readonly refusal: RefusedError };

async function lookForKit(runtime: CliRuntime): Promise<KitLook> {
  try {
    const { team } = await findTeam(runtime);
    return { kind: 'found', team, kit: await openKit(runtime, team) };
  } catch (error) {
    if (error instanceof RefusedError) {
      return { kind: 'none', refusal: error };
    }
    throw error;
  }
}

function teamLookOf(look: KitLook): TeamLook {
  return look.kind === 'none' ? { kind: 'none', why: look.refusal.message } : { kind: 'found', team: look.team, load: look.kit.load };
}

/**
 * The status report doctor opens with (status/report.ts): the line a session opens with, from the same report. A tab's
 * seat is told by `$TEAMRIG_SESSION`; a plain terminal names none, so its seat is unknown, not a problem.
 */
async function doctorStatus(runtime: CliRuntime, look: KitLook): Promise<StatusReport> {
  if (look.kind === 'none') {
    return readStatus(runtime, { kind: 'none' }, teamLookOf(look));
  }
  const { kit } = look;
  const session = envSession(runtime);
  const seat: StatusSeat = kit.load.status !== 'loaded' || session === undefined ? { kind: 'unknown' } : seatOfNamed(kit.load.config, kit, session);
  return readStatus(runtime, { kind: 'team', team: look.team, seat }, teamLookOf(look), kit);
}

/** The seat `$TEAMRIG_SESSION` names: its session when the roster knows the name, else unbound. */
function seatOfNamed(config: KitConfig, kit: Kit, name: string): StatusSeat {
  const roster = new Roster(config, kit.paths.team, []);
  const found = roster.lookup(name);
  return seatOf(roster, config, found.ok ? found.id : undefined);
}

/**
 * `doctor`: what teamrig lacks on this machine (git, Claude Code, Node.js), then the team's health checks
 * (names, the rename log, inboxes, its rules.md beside those of the teams above it, the lead's real start (lead-start.ts), its tree of teams and session names shared with other teams,
 * read from every team config of the kit home), and the text every call of a session in the project re-reads
 * (CLAUDE.md files, the memory index, the skill listing, and the lists of skills, deferred tools, agent types and
 * MCP server instructions the project's newest session transcript announced) against the team's `contextFiles` budgets. Last, what
 * silently overrides the model or effort a session or helper is given: the host's override variables
 * (`HostModels.routingOverrides`) in doctor's own environment or in the `env` block of the user's or the
 * project's Claude Code settings, a session whose `launch` names a model but no effort, and a `team.project` or
 * `launch.<id>.project` that is no folder on this machine; and the local allow rules off `permissions.keepAllow` that
 * approve a whole tool or program or hold a credential (src/cli/allow-scope.ts); the secret deny lines no settings file
 * holds (src/doctor/deny-lines.ts); and the user's PowerShell history file when no PowerShell profile keeps
 * credentials out of it (src/doctor/shell-history.ts; the history is probed, never read); and a page webhook the team's
 * alerts name that resolves to no https URL (src/cli/login-page.ts; resolved, never posted or printed); and the kit home's
 * bin folder missing from the user's PATH (src/restore/user-path.ts; read, never written); and no logon entry starting
 * the restore while nobody ran `restore uninstall` (src/restore/logon.ts, T6908; read, never written). After the findings, an
 * INSTALL section: each install step every host shares, probed live, with the fix for one missing
 * (src/install/core-steps.ts), then, for a team whose config loads, a SETUP section: the team setup flow's checks
 * (src/install/setup-steps.ts). First of all, a STATUS line, the one a session opens with (status/report.ts, T6213), and
 * a line per problem with its fix; with no team found it prints STATUS and INSTALL only, and exits 0. It reads only and exits 0
 * like `check`: a finding is advice, and each line says the fix. `check` prints the context, allow and deny findings too.
 */
export async function doctor(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const look = await lookForKit(runtime);
  const status = await doctorStatus(runtime, look);
  statusLines(status, KIT_NAME).forEach((line) => runtime.out.stdout(line));
  const steps = [...stepLines('INSTALL', status.install), ...(status.setup.length === 0 ? [] : stepLines('SETUP', status.setup))];
  if (look.kind === 'none') {
    // No team yet is a state to report, not a fault: the STATUS line says how to start one (T6213).
    steps.forEach((line) => runtime.out.stdout(line));
    return EXIT.ok;
  }
  const { kit } = look;
  const config = requireConfig(kit, runtime, 'read');
  const { paths } = kit;
  const renameLog = await new JsonlRenameLog(runtime.files, paths.renames).read();
  const kitTree = await loadTree(runtime);
  const { tree } = kitTree;
  const project = await projectFolder(runtime, config);
  const roster = new Roster(config, paths.team, renameLog.renames);
  const { records } = await new HiringLog(runtime.files, paths.hires).read();
  const findings = doctorFindings({
    requirements: await runtime.requirements.problems(),
    roster,
    configNames: config.names,
    renameLog: { ...renameLog, path: paths.renames },
    inboxes: (await inboxStatus(inboxDepsOf(runtime, paths))).map((status) => status.unread),
    retired: new Set(retiredSessions(records).map((record) => record.session)),
    teamRules: (await readTeamRules(runtime, kit, kitTree)).map((rules) => ({ path: rules.path, chars: rules.text.trim().length })),
    leadStart: await readLeadStart(runtime, kit, kitTree, config, renameLog.renames),
    ...(await readContextInput(runtime, project, paths.skills, config.contextFiles)),
    tree: { problems: tree.problemsOf(paths.team), clashes: tree.nameClashesOf(paths.team), sharedIds: await treeSharedIds(runtime, kitTree, paths.team) },
    env: runtime.env,
    routingOverrides: modelsIfKnown(runtime)?.routingOverrides ?? [],
    settingsEnv: await readSettingsEnv(runtime.files, sessionSettingsOf(runtime, project)),
    settingsDeny: await readSecretDeny(runtime, project),
    autoModeInstall: await autoModeInstallFindings(runtime, paths, config, project),
    wideAllow: await readWideAllow(runtime, { paths, config, project }),
    launches: sessionLaunches(config, roster.ids, launchHostOf(runtime)),
    projects: await configuredProjects(runtime.probe, config, roster.ids),
    shellHistory: await readShellHistory(runtime.files, runtime.probe, { env: runtime.env, userHome: runtime.userHome, platform: runtime.platform }),
    page: pageProblemOf(await pageCheckOf(runtime, paths.team)),
    cliPath: await cliPathOf(runtime, config),
    kitHome: await runtime.folderPrivacy.judge(resolveKitHome(runtime.env, runtime.userHome)),
    restoreLogon: await restoreLogonOf(runtime),
    handovers: { files: await handoverSizes(new RefreshStore(runtime.files, paths), roster.ids), warnBytes: config.refresh.handoverWarnBytes },
    budget: config.budget,
    now: new Date(runtime.clock.now()),
    zone: teamZone(config, runtime),
    command: KIT_NAME,
    host: hostNameIfKnown(runtime),
  });
  runtime.out.stdout(findings.length === 0 ? `DOCTOR clean, team ${paths.team}` : `DOCTOR ${findings.length} finding(s), team ${paths.team}`);
  findings.forEach((finding) => runtime.out.stdout(formatFinding(finding)));
  steps.forEach((line) => runtime.out.stdout(line));
  return EXIT.ok;
}
