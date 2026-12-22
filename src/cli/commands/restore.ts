import { DEFAULT_HOST } from '../../composition/adapters.ts';
import { DEFAULT_HEADROOM } from '../../config/defaults.ts';
import { ownLaunchOf } from '../../config/launch.ts';
import type { TerminalChoice } from '../../config/types.ts';
import { errorMessage } from '../../core/guards.ts';
import { KIT_NAME, resolveKitHome } from '../../core/home.ts';
import { PlainLogFile } from '../../core/log-file.ts';
import { indexMarks } from '../../inbox/marks.ts';
import { JsonlMarkLog } from '../../inbox/store.ts';
import { closedOf, SessionLog } from '../../sessions/log.ts';
import { openedWords, openTab, type OpenOutcome } from '../../open/open-tab.ts';
import { teamWindowOf } from '../../open/terminals.ts';
import { encodePrompt } from '../../open/prompt.ts';
import { shellCommand } from '../../open/quote.ts';
import { withModes } from '../../open/host-modes.ts';
import { plainSessionEnv } from '../../open/session-env.ts';
import { withConfigEffort } from '../../open/session-start.ts';
import type { EndOutcome } from '../../open/session-processes.ts';
import { RestoreArchive, restoreArchiveDir } from '../../restore/archive.ts';
import type { RestoreEntry } from '../../restore/entry.ts';
import { RestoreRegistry, restoreLogPath, restoreSessionsDir } from '../../restore/registry.ts';
import { isUnsupported } from '../../ports/host/index.ts';
import { checkRestore, previewRestore, runRestore, type ReopenOutcome, type ReopenTab, type RestoreDeps, type RestoreHost, type RestoreRun, type UnreadHost } from '../../restore/run.ts';
import type { RestoreTeam, TeamSession } from '../../restore/teams.ts';
import type { SessionTranscripts } from '../../ports/host/transcript-files.ts';
import { noRoomText } from '../../sessions/headroom.ts';
import { onePositional, requiredFlag, UsageError, type ParsedArgs } from '../args.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { admitBusyText, admitTab, dropTabHold } from '../headroom.ts';
import { cacheBinOf, childEnvOf, hostPortsById, launcherOf, modeVariablesOf, NO_TRANSCRIPTS_FOLDER, tabOpenerOf, tailOfTranscript, transcriptSourceFor, transcriptSourceOf } from '../host.ts';
import { liveRunOf } from '../live-run.ts';
import { hostSessionRunOf } from '../session-process.ts';
import { loadTree, type TreeTeam } from '../tree.ts';
import { handStep, hostExit, hostSessionArg, effortFlag, encodedPromptFlag, homeArgs, homeRuntimeOf, hostProgramOf, openSessionTab, stepFlagsOf, tabScriptOf, terminalFlag } from './open.ts';

/** The title of the tab `restore check` opens for the restore. */
export const RESTORE_TAB_TITLE = 'Restore Claude sessions';
/** How long the restore's own tab stays once it reopened every session: the last one starts meanwhile. */
export const TAB_SETTLE_MS = 2_000;
/** How long the restore's own tab stays when it reopened nothing or something failed, so its lines can be read. */
export const TAB_CLOSE_DELAY_MS = 8_000;

/** Appends a line to the restore log; a log that cannot be written is a warning on stderr, never a failed restore. */
function restoreLogOf(runtime: CliRuntime): (line: string) => Promise<void> {
  const logPath = restoreLogPath(resolveKitHome(runtime.env, runtime.userHome));
  return async (line) => {
    try {
      await runtime.files.append(logPath, `${new Date(runtime.clock.now()).toISOString()} ${line}\n`);
    } catch (error) {
      runtime.out.stderr(`WARN could not write the restore log ${logPath}: ${errorMessage(error)}`);
    }
  };
}

/** Every team of the kit home as the restore sees it; a team whose config does not load is left out. */
async function restoreTeamsOf(runtime: CliRuntime, teams: ReadonlyMap<string, TreeTeam>): Promise<RestoreTeam[]> {
  const found: RestoreTeam[] = [];
  for (const [team, { kit, config, roster }] of teams) {
    const { marks } = await new JsonlMarkLog(new PlainLogFile(runtime.files, kit.paths.inboxMarks)).read();
    const { records } = await new SessionLog(runtime.files, kit.paths.sessionLog).read();
    found.push({
      team,
      lead: config.roles.lead,
      names: new Map(roster.ids.map((id) => [id, roster.nameOf(id) ?? id])),
      terminal: config.open.terminal,
      teamWindow: config.open.teamWindow,
      areaBySession: indexMarks(marks).areaBySession,
      closed: new Set(roster.ids.flatMap((id) => closedOf(records, id)?.hostSession ?? [])),
      moved: config.team?.moved,
      efforts: new Map(
        roster.ids.flatMap((id) => {
          const { effort } = ownLaunchOf(config, id);
          return effort === undefined ? [] : [[id, effort] as const];
        }),
      ),
      terminals: new Map(
        roster.ids.flatMap((id) => {
          const { terminal } = ownLaunchOf(config, id);
          return terminal === undefined ? [] : [[id, terminal] as const];
        }),
      ),
    });
  }
  return found;
}

function reopenOutcomeOf(runtime: CliRuntime, outcome: OpenOutcome, folder: string, argv: readonly string[]): ReopenOutcome {
  if (outcome.kind === 'opened') {
    return { kind: 'opened', launch: openedWords(outcome) };
  }
  return { kind: 'failed', why: `no terminal opened (${outcome.reasons.join('; ')}); run: ${shellCommand(runtime.platform, folder, argv)}` };
}

/**
 * The team whose tab gate a restored tab passes: its own team's, else the first team loaded, since the room and the
 * holds of tabs still loading are the host's, kept beside the host lock every team shares; undefined with no team.
 */
function gateTeamOf(teams: ReadonlyMap<string, TreeTeam>, tab: ReopenTab): TreeTeam | undefined {
  const own = tab.team === undefined ? undefined : teams.get(tab.team.team);
  return own ?? [...teams.values()][0];
}

/**
 * Opens the tab of one restored session through the host's tab gate, as `open` does (T2283): `no-room` while the host
 * lacks the room for it, except a team's lead, which opens whatever the room; its tab is held while it loads, and the
 * hold dropped when the tab does not open.
 */
async function reopen(runtime: CliRuntime, teams: ReadonlyMap<string, TreeTeam>, tab: ReopenTab, terminal: TerminalChoice | undefined): Promise<ReopenOutcome> {
  const gate = gateTeamOf(teams, tab);
  if (gate === undefined) {
    return openRestoredTab(runtime, tab, terminal);
  }
  const { kit, config, roster } = gate;
  const what = `reopen ${tab.title}`;
  const admission = await admitTab(runtime, kit.paths, config, roster.ids, { session: tab.team?.session ?? tab.title, anyRoom: tab.team?.isLead === true });
  if (admission.kind === 'no-room') {
    return { kind: 'no-room', why: noRoomText(what, admission.headroom) };
  }
  if (admission.kind === 'busy') {
    return { kind: 'no-room', why: admitBusyText(what) };
  }
  const outcome = await openRestoredTab(runtime, tab, terminal).catch(async (error: unknown) => {
    await dropTabHold(runtime, kit.paths, config, admission.holdId);
    throw error;
  });
  if (outcome.kind !== 'opened') {
    await dropTabHold(runtime, kit.paths, config, admission.holdId);
  }
  return outcome;
}

/**
 * Opens the tab of one restored session. A session `launch` ran comes back through `launch` again, as its team
 * session, on its effort; any other resumes through `restore resume`, outside any team, as it ran before.
 * Every restored tab keeps the focus (T2510): the tabs come back one by one while the owner works in another.
 * Either line names the host the session ran in (`--host`), so a Codex CLI session resumes in Codex (T5059).
 */
async function openRestoredTab(runtime: CliRuntime, tab: ReopenTab, terminal: TerminalChoice | undefined): Promise<ReopenOutcome> {
  const { team, host } = tab;
  if (team?.launched === true) {
    // openSessionTab passes the run's host id on to `launch`: the session's own, not the restore's.
    const { outcome, argv } = await openSessionTab(host === undefined ? runtime : { ...runtime, hostId: host }, {
      team: team.team,
      id: team.session,
      name: team.name,
      project: tab.folder,
      prompt: tab.prompt,
      terminal: terminal ?? team.terminal,
      teamWindow: team.teamWindow,
      focus: 'keep',
      resume: tab.hostSession,
      ...(tab.effort === undefined ? {} : { effort: tab.effort }),
    });
    return reopenOutcomeOf(runtime, outcome, tab.folder, argv);
  }
  // Through the session launcher too, so only it stays in the tab while the program runs (T5759).
  const argv = [
    runtime.self.node,
    await tabScriptOf(runtime),
    'restore',
    'resume',
    tab.hostSession,
    '--project',
    tab.folder,
    ...homeArgs(runtime),
    ...(host === undefined ? [] : ['--host', host]),
    ...(tab.effort === undefined ? [] : ['--effort', tab.effort]),
    ...(tab.prompt === undefined ? [] : ['--encoded-prompt', encodePrompt(tab.prompt)]),
  ];
  const window = team === undefined ? undefined : teamWindowOf(team.teamWindow, team.team);
  const outcome = await openTab(tabOpenerOf(runtime), terminal ?? team?.terminal ?? 'auto', { title: tab.title, folder: tab.folder, argv, window, focus: 'keep' });
  return reopenOutcomeOf(runtime, outcome, tab.folder, argv);
}

/**
 * How long a restored tab waits for room: the longest open.headroom.loadMinutes of the teams, since a tab of any
 * team still loading holds the room it was counted at that long.
 */
function roomWaitMsOf(teams: ReadonlyMap<string, TreeTeam>): number {
  const minutes = [...teams.values()].map(({ config }) => config.open.headroom.loadMinutes);
  return Math.max(DEFAULT_HEADROOM.loadMinutes, ...minutes) * 60_000;
}

/**
 * Ends a hung session's Claude Code at once. Its pid is checked to still run Claude Code first, so a pid the system
 * gave another program since is never ended (`gone`), nor one the system would not describe (`failed`).
 */
async function endSession(runtime: CliRuntime, entry: RestoreEntry): Promise<EndOutcome> {
  const { pid } = entry;
  const run = await hostSessionRunOf(runtime, pid);
  if (pid === undefined || run === 'other') {
    return { kind: 'gone' };
  }
  if (run === 'unknown') {
    return { kind: 'failed', error: `the system would not describe process ${pid}, so it is not ended` };
  }
  return runtime.sessionProcesses.end(pid, 'force');
}

/**
 * How the restore reads the sessions of host `id`: its transcript reader, its transcript files and its launcher's
 * reading of a session's place. A host teamrig ships no adapter for, or one missing any of the three, is unread, with
 * the host's own reason.
 */
function restoreHostOf(runtime: CliRuntime, id: string): RestoreHost | UnreadHost {
  const ports = hostPortsById(runtime, id);
  if (ports === undefined) {
    return { kind: 'unread', why: `${KIT_NAME} ships no host adapter ${id}` };
  }
  const { transcripts, launcher, transcriptFiles } = ports;
  if (isUnsupported(transcripts)) {
    return { kind: 'unread', why: transcripts.notice };
  }
  if (isUnsupported(launcher)) {
    return { kind: 'unread', why: launcher.notice };
  }
  if (isUnsupported(transcriptFiles)) {
    return { kind: 'unread', why: transcriptFiles.notice };
  }
  const sessions = transcriptFiles.of(runtime.transcripts, runtime.userHome);
  if (sessions === undefined) {
    return { kind: 'unread', why: NO_TRANSCRIPTS_FOLDER };
  }
  const content = transcriptFiles.content?.(runtime.transcripts, runtime.userHome);
  const source = transcriptSourceFor(transcriptFiles, runtime, content);
  const keptPath =
    content === undefined
      ? async (path: string): Promise<boolean> => (await runtime.probe.kind(path)) === 'file'
      : async (path: string): Promise<boolean> => (await content.changedAt(path)) !== undefined;
  return {
    kind: 'read',
    reader: transcripts,
    placeOf: launcher.sessionPlaceOf,
    resumeFolderOf: (transcript, tail, project) => sessions.resumeFolderOf(transcript, tail, project),
    readTail: (transcript, maxBytes) => tailOfTranscript(source, transcript, maxBytes),
    changedAt: (transcript) => source.changedAt(transcript),
    transcriptOf: (entry) => transcriptOf(sessions, keptPath, entry),
  };
}

/**
 * Where a recorded session's transcript is now: the path its hooks reported while it is still there (a file for a
 * file host, a live handle for a host with a content reader), else the one the host's transcript files find for it,
 * since a moved or renamed project leaves the stored path stale.
 */
async function transcriptOf(sessions: SessionTranscripts, keptPath: (path: string) => Promise<boolean>, entry: RestoreEntry): Promise<string | undefined> {
  if (entry.transcriptPath !== undefined && (await keptPath(entry.transcriptPath))) {
    return entry.transcriptPath;
  }
  return sessions.fileOf(entry.hostSession, entry.projectDir);
}

/**
 * Each entry's host as the restore reads it, built once per host: the host the session ran in (`RestoreEntry.host`,
 * none for the default host), whatever host the restore runs in, so one restore brings back the sessions of every
 * AI CLI the machine ran.
 */
function restoreHostsOf(runtime: CliRuntime): (entry: RestoreEntry) => RestoreHost | UnreadHost {
  const built = new Map<string, RestoreHost | UnreadHost>();
  return (entry) => {
    const id = entry.host ?? DEFAULT_HOST;
    const known = built.get(id);
    if (known !== undefined) {
      return known;
    }
    const host = restoreHostOf(runtime, id);
    built.set(id, host);
    return host;
  };
}

/**
 * Why a team session already runs, or may, in a process other than `own`, as `launch` reads it before it refuses a
 * second run (src/cli/live-run.ts); undefined when it runs in none, or its team is not loaded here, where no launch
 * of it can refuse either.
 */
async function teamSessionRunOf(runtime: CliRuntime, teams: ReadonlyMap<string, TreeTeam>, team: TeamSession, own: number | undefined): Promise<string | undefined> {
  const loaded = teams.get(team.team);
  if (loaded === undefined) {
    return undefined;
  }
  const look = await liveRunOf(runtime, loaded.kit.paths, loaded.roster.ids, team.session, own);
  if (look.kind === 'running') {
    return `${team.name} already runs in process ${look.run.pid}`;
  }
  return look.kind === 'unknown' ? `${team.name} may still run in process ${look.pid}: ${look.why}` : undefined;
}

/** The restore over this machine: the kit home's sessions folder, every team on it, its processes and terminals. */
async function restoreDepsOf(runtime: CliRuntime, terminal: TerminalChoice | undefined): Promise<RestoreDeps> {
  const kitHome = resolveKitHome(runtime.env, runtime.userHome);
  const { teams } = await loadTree(runtime);
  const fallbackSource = transcriptSourceOf(runtime);
  return {
    registry: new RestoreRegistry(runtime.files, restoreSessionsDir(kitHome)),
    archive: new RestoreArchive(runtime.files, restoreArchiveDir(kitHome)),
    clock: runtime.clock,
    sleep: runtime.sleep,
    probe: runtime.probe,
    shutdowns: runtime.restore.shutdowns,
    countdown: runtime.restore.countdown,
    stops: runtime.restore.stops,
    teams: await restoreTeamsOf(runtime, teams),
    home: runtime.userHome,
    platform: runtime.platform,
    roomWaitMs: roomWaitMsOf(teams),
    stillRunning: async (entry) => (await hostSessionRunOf(runtime, entry.pid)) !== 'other',
    teamSessionRun: (team, own) => teamSessionRunOf(runtime, teams, team, own),
    hostOf: restoreHostsOf(runtime),
    modifiedAt: (path) => runtime.files.modifiedAt(path),
    end: (entry) => endSession(runtime, entry),
    readTail: (path, maxBytes) => tailOfTranscript(fallbackSource, path, maxBytes),
    reopen: (tab) => reopen(runtime, teams, tab, terminal),
    print: (line) => runtime.out.stdout(line),
    log: restoreLogOf(runtime),
  };
}

/** `restore`: what a restore now would do with each recorded Claude Code session, changing nothing. */
export async function restorePreview(_args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  await previewRestore(await restoreDepsOf(runtime, undefined));
  return EXIT.ok;
}

/**
 * `restore check [--terminal <name>] [--home <dir>]`, at logon: drops the recorded sessions no restore needs and,
 * when the last shutdown killed some, opens a tab that runs `restore run` for them, so the person sees the list
 * and the countdown. When no terminal opens it prints the command to run instead and exits 3. Its first log line is
 * written before it reads the teams or probes a process, so a check that stops early still shows it ran (T1705).
 */
export async function restoreCheck(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const homeRuntime = homeRuntimeOf(args, runtime);
  await restoreLogOf(homeRuntime)('check: started');
  const terminal = terminalFlag(args.flags.get('terminal'));
  const { since, count } = await checkRestore(await restoreDepsOf(homeRuntime, terminal));
  if (count === 0) {
    runtime.out.stdout('No AI CLI sessions to restore.');
    return EXIT.ok;
  }
  const argv = [
    runtime.self.node,
    runtime.self.script,
    'restore',
    'run',
    '--since',
    new Date(since).toISOString(),
    '--tab',
    ...(terminal === undefined ? [] : ['--terminal', terminal]),
    ...homeArgs(homeRuntime),
  ];
  // Opened at login, unasked: the owner's first window keeps the focus (T2510).
  const outcome = await openTab(tabOpenerOf(runtime), terminal ?? 'auto', { title: RESTORE_TAB_TITLE, folder: runtime.userHome, argv, window: undefined, focus: 'keep' });
  if (outcome.kind === 'opened') {
    await restoreLogOf(homeRuntime)(`check: opened the restore tab; ${openedWords(outcome)}`);
    runtime.out.stdout(`OPENED the restore of ${count} Claude Code session${count === 1 ? '' : 's'} in a new ${outcome.label}`);
    return EXIT.ok;
  }
  const shell = runtime.platform === 'win32' ? ' in PowerShell' : '';
  runtime.out.stdout(`MANUAL no terminal opened (${outcome.reasons.join('; ')}); open a new terminal and run this${shell}:`);
  runtime.out.stdout(shellCommand(runtime.platform, runtime.userHome, argv));
  return EXIT.printed;
}

/** The logon time `--since` names; sessions active after it were reopened by hand and are left alone. */
function sinceFlag(value: string | undefined, now: number): number {
  if (value === undefined) {
    return now;
  }
  const since = Date.parse(value);
  if (Number.isNaN(since)) {
    throw new UsageError(`--since "${value}" is not a time`);
  }
  return since;
}

/**
 * `restore run [--since <time>] [--terminal <name>] [--home <dir>] [--tab]`: reopens the Claude Code sessions the
 * last shutdown killed, after a countdown. `--tab` is for the tab `restore check` opened: it stays a moment once
 * every session is open, and longer when nothing opened or something failed, so its lines can be read. In its tab
 * it logs `run: tab opened` first, so a tab whose terminal ended before the countdown still shows it ran (T1705).
 */
export async function restoreRun(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const homeRuntime = homeRuntimeOf(args, runtime);
  if (args.switches.has('tab')) {
    await restoreLogOf(homeRuntime)('run: tab opened');
  }
  const terminal = terminalFlag(args.flags.get('terminal'));
  const since = sinceFlag(args.flags.get('since'), runtime.clock.now());
  const deps = await restoreDepsOf(homeRuntime, terminal);
  const run = args.switches.has('tab') ? await runInTab(runtime, deps, since) : await runRestore(deps, since);
  return run.failed === 0 ? EXIT.ok : EXIT.failed;
}

/** The run in the restore's own tab: a stop is printed there rather than lost with the tab, which stays to be read. */
async function runInTab(runtime: CliRuntime, deps: RestoreDeps, since: number): Promise<RestoreRun> {
  let run: RestoreRun;
  try {
    run = await runRestore(deps, since);
  } catch (error) {
    runtime.out.stdout(`FAILED the restore stopped: ${errorMessage(error)}`);
    await deps.log(`run: stopped (${errorMessage(error)})`);
    run = { opened: 0, failed: 1 };
  }
  if (run.opened > 0 && run.failed === 0) {
    await runtime.sleep(TAB_SETTLE_MS);
  } else {
    runtime.out.stdout(`This tab closes in ${TAB_CLOSE_DELAY_MS / 1_000} s.`);
    await runtime.sleep(TAB_CLOSE_DELAY_MS);
  }
  return run;
}

/**
 * `restore resume <claude-session> --project <dir> [--home <dir>] [--effort <level>] [--encoded-prompt <text>] [--step [--ended <how> --started-at <ms>]]`:
 * what the tab of a restored session outside any team runs. It resumes that Claude Code session in its folder, at its
 * last effort, with the restore's prompt or none, its input and output on this terminal, and none of the opener's
 * session variables, so it comes back as it ran before.
 * With `--step`, the session launcher runs it and runs the program itself, so the whole CLI is not held in memory
 * for the session's life (T5759); with `--ended` the program has ended, and the tab ends with its exit, as there is
 * no restart outside a team.
 */
export async function restoreResume(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const hostSession = hostSessionArg('claude-session', onePositional(args, 'claude-session'));
  const project = requiredFlag(args.flags, 'project');
  const { step, ended } = stepFlagsOf(args);
  if ((await runtime.probe.kind(project)) !== 'folder') {
    throw new RefusedError(`the project folder ${project} does not exist`);
  }
  const effort = effortFlag(args.flags.get('effort'));
  const encoded = args.flags.get('encoded-prompt');
  const prompt = encoded === undefined ? undefined : encodedPromptFlag(encoded);
  const plain = plainSessionEnv(runtime.env, args.flags.get('home'), runtime.platform, cacheBinOf(runtime), childEnvOf(runtime));
  // In the modes the session ran in, as one started in Code Mode resumes only in it (T6048), whatever the opener's.
  const entry = await new RestoreRegistry(runtime.files, restoreSessionsDir(resolveKitHome(plain, runtime.userHome))).read(hostSession);
  const env = withModes(plain, modeVariablesOf(runtime), entry?.modes);
  const { command, prefix } = await hostProgramOf(runtime, env);
  if (ended !== undefined) {
    return hostExit(runtime, command, ended.result);
  }
  const launcher = launcherOf(runtime);
  runtime.out.stdout(`Resuming ${launcher.programName} session ${hostSession} in ${project}${effort === undefined ? '' : ` at ${effort} effort`}`);
  // A session outside any team has no name, model, settings file or team folders of teamrig's: the host keeps its own.
  // Nor is an effort the host's config already gives passed, as a passed one can cost the session a feature (T6195).
  const start = await withConfigEffort(
    { name: undefined, model: undefined, effort, resume: hostSession, settingsFile: undefined, prompt, sandbox: undefined, approval: undefined, network: undefined, pinsInConfig: false, writeFolders: [] },
    launcher.configEffort,
    { project, userHome: runtime.userHome },
    (file) => runtime.files.read(file),
  );
  const run = { command, args: [...prefix, ...launcher.launchArgs(start)], cwd: project, env };
  if (step) {
    return handStep(runtime, run, 'restore resume', `${KIT_NAME} restore resume ${hostSession} --project ${project}`);
  }
  return hostExit(runtime, command, await runtime.processes.run(run));
}
