import { resolve } from 'node:path';
import { DEFAULT_HOST } from "../../composition/adapters.js";
import { describeLaunch, describeRestriction, launchModelKey, launchModelProblem, launchOf, ownLaunchOf, restrictionOf, terminalOf } from "../../config/launch.js";
import { isEffortLevel, isTerminalChoice, TERMINALS } from "../../config/types.js";
import { splitAddress } from "../../core/address.js";
import { errorMessage } from "../../core/guards.js";
import { ENV, KIT_NAME, resolveKitHome } from "../../core/home.js";
import { isHostSessionId } from "../../core/host-session.js";
import { ID_PATTERN, ID_RULE, sessionDisplay } from "../../core/ids.js";
import { isAtOrBelow, samePath } from "../../core/paths.js";
import { HiringLog } from "../../hiring/log.js";
import { meetingInTabOf, MeetingSchedule } from "../../meeting/schedule.js";
import { MEETING_LAPSE_MS, MeetingStore, phaseOf } from "../../meeting/state.js";
import { rehiredFrom } from "../../hiring/record.js";
import { withModes } from "../../open/host-modes.js";
import { findProgram } from "../../open/host-program.js";
import { looseningFileOf, missingSetupOf, restrictionIssueOf, sessionStartOf, teamWriteFoldersOf, unpassedRestriction, withConfigEffort, withConfigPins } from "../../open/session-start.js";
import { focusLostNote, openTab } from "../../open/open-tab.js";
import { decodePrompt, defaultPrompt, encodePrompt, meetingOnNote, PROMPT_MAX, promptProblem, recoverPrompt, refreshPrompt, rehirePrompt, reopenPrompt, resumePrompt } from "../../open/prompt.js";
import { shellCommand } from "../../open/quote.js";
import { sessionCredentialFree, sessionEnv } from "../../open/session-env.js";
import { SESSION_LAUNCHER_SCRIPT, sessionLauncherPath } from "../../open/session-launcher.js";
import { RefreshStore } from "../../refresh/store.js";
import { PromptMarks, promptMarksDir } from "../../restore/prompt-marks.js";
import { CloseMarks } from "../../sessions/close-mark.js";
import { closedOf, lastCloseOf, SessionLog } from "../../sessions/log.js";
import { SessionRecordStore } from "../../sessions/record.js";
import { teamWindowOf } from "../../open/terminals.js";
import { urgentFirstPrompt } from "../../wake/asks.js";
import { WakePrompts } from "../../wake/prompts.js";
import { onePositional, requiredFlag, UsageError } from "../args.js";
import { runBy } from "../agent-run.js";
import { admitTab, dropTabHold, notAdmittedText } from "../headroom.js";
import { hookHealOf, missingHostHooks } from "../hook-drift-check.js";
import { cacheBinOf, childEnvOf, hostNameOf, launcherOf, launchHostOf, modeVariablesOf, recordHostNameOf, tabOpenerOf } from "../host.js";
import { findTeam, issueText, loadedConfig, openKit, reloadTeamConfig, requireConfig, rosterOf, sessionIdOf, teamZone } from "../kit.js";
import { liveRunHostNameOf, liveRunOf, liveRunText, unknownRunText } from "../live-run.js";
import { movedRefusal } from "../moved-guard.js";
import { EXIT, RefusedError } from "../runtime.js";
import { launchListing } from "../skill-listing.js";
import { tabFocusOf } from "../tab-focus.js";
import { loadTree } from "../tree.js";
import { noteResumedTab } from "../wake-opened.js";
import { hostSessionVerdict, freshOpenOf, resumeVerdictOf } from "./rehire.js";
import { sessionProjectOf } from "./setup.js";
/** What bringing the running tab of session `name`, titled `title`, to the front prints. */
export function focusLine(outcome, name, title) {
    switch (outcome.kind) {
        case 'focused':
            return `FOCUSED ${name}'s ${outcome.label}, ${title}`;
        case 'behind':
            return `SELECTED ${name}'s ${outcome.label}, ${title}, in its window; Windows kept another app's window in front`;
        case 'none':
            return `NOT FOCUSED ${name}'s tab, ${title}: ${outcome.reasons.join('; ')}`;
    }
}
/** The terminal `--terminal` names; undefined when it names none. */
export function terminalFlag(flag) {
    if (flag !== undefined && !isTerminalChoice(flag)) {
        throw new UsageError(`--terminal "${flag}" is not one of ${TERMINALS.join(', ')}`);
    }
    return flag;
}
function checkedPrompt(prompt) {
    const problem = promptProblem(prompt);
    if (problem !== undefined) {
        throw new UsageError(`--prompt: ${problem}`);
    }
    return prompt;
}
/**
 * The team a session to open is on: the project's own team, or, for `<team>/<id>`, another team of
 * the same tree, whose sessions share the project folder and get their team from `$TEAMRIG_TEAM`.
 */
async function openTeamOf(runtime, own, named) {
    if (named === undefined || named === own) {
        return own;
    }
    const { tree } = await loadTree(runtime);
    if (tree.node(named) === undefined || !tree.sameTree(own, named)) {
        throw new RefusedError(`team ${named} is not in the tree of team ${own}; open its sessions from its own project folder`);
    }
    return named;
}
/**
 * `--home <dir>` for a command a new tab runs, when this one runs on a kit home other than the default:
 * the tab's own environment may not carry `$TEAMRIG_HOME` (a Windows Terminal tab gets the terminal's).
 */
export function homeArgs(runtime) {
    const customHome = runtime.env[ENV.home]?.trim();
    return customHome === undefined || customHome === '' ? [] : ['--home', resolve(runtime.cwd, customHome)];
}
/** The runtime on the kit home `--home` names, which a new tab's own environment may not carry: `homeArgs`'s reader. */
export function homeRuntimeOf(args, runtime) {
    const home = args.flags.get('home');
    return home === undefined ? runtime : { ...runtime, env: { ...runtime.env, [ENV.home]: resolve(runtime.cwd, home) } };
}
/**
 * The script a new tab runs `launch` through: the session launcher in the kit home's bin folder (T5757), written
 * when its text differs, so the tab keeps only that small process while the host program runs. When it cannot be
 * written, the CLI itself, which then stays in the tab for the session's life as it did before. The kit home is
 * resolved from this command's folder, as `homeArgs` does, since the tab starts in the session's project folder.
 */
export async function tabScriptOf(runtime) {
    const launcher = sessionLauncherPath(resolve(runtime.cwd, resolveKitHome(runtime.env, runtime.userHome)));
    try {
        if ((await runtime.files.read(launcher)) !== SESSION_LAUNCHER_SCRIPT) {
            await runtime.files.write(launcher, SESSION_LAUNCHER_SCRIPT);
        }
        return launcher;
    }
    catch (error) {
        runtime.out.stderr(`WARN the session launcher ${launcher} could not be written (${errorMessage(error)}): the tab runs ${KIT_NAME} itself`);
        return runtime.self.script;
    }
}
/**
 * Opens a terminal tab titled with the session's name that runs `launch` for it, through the session launcher, by
 * absolute paths, since the plugin's bin folder is on PATH only inside Claude Code: `open` and the automatic restart.
 */
export async function openSessionTab(runtime, tab) {
    const argv = [
        runtime.self.node,
        await tabScriptOf(runtime),
        'launch',
        tab.id,
        '--team',
        tab.team,
        '--project',
        tab.project,
        ...homeArgs(runtime),
        ...(runtime.hostId === undefined ? [] : ['--host', runtime.hostId]),
        ...(tab.resume === undefined ? [] : ['--resume', tab.resume]),
        ...(tab.effort === undefined ? [] : ['--effort', tab.effort]),
        ...(tab.prompt === undefined ? ['--no-prompt'] : ['--encoded-prompt', encodePrompt(tab.prompt)]),
    ];
    const window = teamWindowOf(tab.teamWindow, tab.team);
    return { outcome: await openTab(tabOpenerOf(runtime), tab.terminal, { title: sessionDisplay(tab.team, tab.name), folder: tab.project, argv, window, focus: tab.focus }), argv };
}
/**
 * `open <id|name> [--prompt <text>] [--terminal <name>] [--project <dir>] [--resume|--fresh]`: a new terminal tab in
 * the session's project folder (by default its `launch.<id>.project`, else the team's `team.project`, else the
 * folder holding the team's pointer) that runs `launch`, so Claude Code starts there as the session. The command
 * runs by absolute paths, since the plugin's bin folder is on PATH only inside Claude Code. When no terminal opens it prints the command to run instead and exits 3. A rehired session opens
 * on the handover its retire left, or, with --resume, in its last Claude Code session when that is small and
 * recent enough (`hiring.resumeMaxTokens`, `hiring.resumeMaxIdleDays`). It refuses any session but the lead when
 * the host has no room for one more (`open.headroom`, src/sessions/headroom.ts). A session `teamrig close` ended
 * goes on in its last Claude Code session by the same limits, else opens fresh, and the reopen is logged. With
 * --fresh it opens fresh whatever its state, in the opener's environment, so a session leaves the host modes its last
 * session ran in (Code Mode) or a context too big to go on in.
 */
export async function open(args, runtime) {
    const target = onePositional(args, 'id|name');
    const address = splitAddress(target);
    const found = await findTeam(runtime);
    const team = await openTeamOf(runtime, found.team, address?.team);
    const kit = await openKit(runtime, team);
    const config = requireConfig(kit, runtime, 'read');
    const roster = await rosterOf(runtime, kit, config);
    const id = sessionIdOf(roster, address?.session ?? target);
    const terminal = terminalFlag(args.flags.get('terminal')) ?? terminalOf(config, id);
    const project = await sessionProjectOf(runtime, config, id, args.flags.get('project'), found.from);
    const prompt = args.flags.get('prompt');
    const given = args.flags.get('project') !== undefined;
    const fresh = args.switches.has('fresh');
    if (fresh && args.switches.has('resume')) {
        throw new UsageError('--fresh starts a new session and --resume goes on in the last one: give one of them');
    }
    const opened = await openSession(runtime, kit, config, roster, { team, id, project, terminal, asked: args.switches.has('resume'), attended: true, focus: await tabFocusOf(runtime), ...(prompt === undefined ? {} : { prompt }), ...(given ? { projectGiven: true } : {}), ...(fresh ? { fresh } : {}) });
    return printOpenResult(runtime, opened);
}
/** Prints what an open did: its OPENED line, or, when no terminal opened, why and the command to run in its folder (exit 3). */
export function printOpenResult(runtime, opened) {
    if (opened.kind === 'opened') {
        runtime.out.stdout(opened.line);
        return EXIT.ok;
    }
    const shell = runtime.platform === 'win32' ? ' in PowerShell' : '';
    runtime.out.stdout(`MANUAL no terminal opened (${opened.reasons.join('; ')}); open a new terminal and run this${shell}:`);
    runtime.out.stdout(shellCommand(runtime.platform, opened.folder, opened.argv));
    return EXIT.printed;
}
/**
 * The run that opens session `id`: on the host its record of its last start names (T5061), so a Codex CLI session
 * opened from the UI, a meet or an owner wake starts, resumes and is checked in Codex CLI, not in the caller's host
 * (a bare command takes the first of the team's `hosts`). A record naming no host is the default host's. A run that
 * names `--host` keeps it, as a person chose it; a session never started, or of a host teamrig does not ship, keeps
 * the caller's.
 */
async function ownHostRun(caller, kit, id) {
    if (caller.hostId !== undefined) {
        return caller;
    }
    const record = await new SessionRecordStore(caller.files, kit.paths).read(id);
    if (record === undefined) {
        return caller;
    }
    const hostId = record.host ?? DEFAULT_HOST;
    const shipped = caller.shippedHosts[hostId];
    return shipped === undefined ? caller : { ...caller, host: shipped.ports, hostId };
}
/**
 * Opens the session's tab as `open` describes: a rehired one on its handover, a closed one in its last Claude Code
 * session or fresh (always fresh with `fresh`), refused (`RefusedError`) while it runs in a Claude Code and, for any
 * session but the lead, when the host has no room, its tab held while it loads (admitTab, so the next opens of every
 * team count it before free memory shows it), and a closed one's reopen logged once its tab opened (fresh on its
 * handover while its refresh is ready, T2354). A home close
 * (a hire that never ran, T1364) opens as a new hire does, its reopen logged too.
 * It runs on the session's own host (ownHostRun), whichever host the caller works in. A session of a team moved to
 * another machine is refused (T6529): the write guard reads only the team the run acts for, and an open, meeting or
 * reopen from another team of the tree names the session's own.
 */
export async function openSession(caller, kit, config, roster, request) {
    const { team, id, project, terminal, asked, focus } = request;
    const moved = config.team?.moved;
    if (moved !== undefined)
        throw new RefusedError(movedRefusal(team, moved, teamZone(config, caller)));
    const runtime = await ownHostRun(caller, kit, id);
    const name = roster.nameOf(id) ?? id;
    await refuseLiveRun(runtime, kit, roster, id, name);
    await refuseHooklessHost(runtime, config, team, id, name);
    const store = new RefreshStore(runtime.files, kit.paths);
    const from = await rehiredOn(store, rehiredFrom((await new HiringLog(runtime.files, kit.paths.hires).read()).records, id), id);
    const sessionLog = new SessionLog(runtime.files, kit.paths.sessionLog);
    const closed = closedOf((await sessionLog.read()).records, id);
    const fresh = request.fresh === true;
    // A closed session whose refresh is ready starts from its handover: a resume keeps the old context, and a start
    // takes a ready handover only when fresh, so a resume would lose it (T2354). An asked fresh start takes it too, as
    // the first prompt unless the opener gives its own (meet's).
    const handover = closed === undefined ? undefined : await store.readyHandover(id);
    const closedIn = closed?.hostSession === undefined || fresh ? undefined : handover === undefined ? await reopenOf(runtime, config, closed, project, request.projectGiven === true) : { verdict: READY_FRESH, folder: project };
    const reopen = closedIn?.verdict;
    // A closed session opened fresh still logs its reopen below, so the idle pass knows it runs again.
    const resume = fresh ? undefined : await resumeOf(runtime, kit.paths, config, { id, project, from, reopen, asked, projectGiven: request.projectGiven === true });
    // Claude Code finds a session to resume only in the folder it ran in (T1408); a new one starts in the project.
    const folder = resume === undefined ? project : (closedIn?.folder ?? project);
    const zone = teamZone(config, runtime);
    const built = handover === undefined ? firstPromptOf(team, id, hostNameOf(runtime), { from, resume, reopen }) : refreshPrompt(team, id, handover);
    const meetingOn = request.prompt === undefined ? await meetingOnNoteOf(runtime, kit, roster, id, zone) : undefined;
    const own = request.prompt ?? (meetingOn === undefined ? built : `${built} ${meetingOn}`);
    const prompt = checkedPrompt(urgentFirstPrompt(request.urgent ?? [], own, zone, PROMPT_MAX));
    const what = `open ${name} (session ${id})`;
    // The lead opens whatever the room: it is the session that decides which others run. Its tab is held all the same.
    const admission = await admitTab(runtime, kit.paths, config, roster.ids, { session: id, anyRoom: id === roster.holderOf('lead'), byPerson: request.attended === true && runBy(caller).kind === 'person' });
    if (admission.kind !== 'admitted') {
        throw new RefusedError(notAdmittedText(what, admission));
    }
    if (admission.full !== undefined) {
        runtime.out.stderr(`WARN ${what} goes on a full host: ${admission.full}`);
    }
    const opening = openSessionTab(runtime, { team, id, name, project: folder, prompt, terminal, teamWindow: config.open.teamWindow, focus, ...(resume === undefined ? {} : { resume }) });
    const { outcome, argv } = await opening.catch(async (error) => {
        await dropTabHold(runtime, kit.paths, config, admission.holdId);
        throw error;
    });
    if (outcome.kind !== 'opened') {
        await dropTabHold(runtime, kit.paths, config, admission.holdId);
        return { kind: 'manual', reasons: outcome.reasons, argv, folder };
    }
    if (closed !== undefined) {
        await sessionLog.append({ kind: 'reopen', session: id, at: new Date(runtime.clock.now()).toISOString(), ...(resume === undefined ? {} : { resumed: resume }) });
    }
    // teamrig's own first prompt has a resumed session read its list; a --prompt one may not, so its wake check decides.
    const unnoted = resume !== undefined && request.prompt === undefined ? await noteResumedTab(runtime, kit, config, id, resume) : undefined;
    const wakeNote = unnoted === undefined ? '' : `; its wake state was not written, so its tab may wake once more for work it reads now: ${unnoted}`;
    return { kind: 'opened', line: `OPENED ${name} (session ${id}) in a new ${outcome.label} in ${folder}, on ${describeLaunch(launchOf(config, id, launchHostOf(runtime).leadDefault))}${startNoteOf(hostNameOf(runtime), resume, fresh ? ASKED_FRESH : reopen)}${wakeNote}${focusLostNote(outcome.focusLost)}` };
}
/**
 * A start asked fresh (`open --fresh`, meet): no earlier session resumes, so none of the modes it ran in is applied
 * again either (startEnvOf), the one way to leave a host mode such as Code Mode (T6420).
 */
const ASKED_FRESH = { kind: 'fresh', detail: 'asked fresh: it resumes no earlier session, nor the modes that one ran in' };
/** A closed session's reopen while its refresh is ready: fresh, so its start takes the handover (T2354). */
const READY_FRESH = { kind: 'fresh', detail: 'its refresh is ready: it starts from its handover' };
/**
 * A closed session's reopen. It resumes in the folder its close recorded, which holds its transcript (T1408), or the
 * project for a close that recorded none; a recorded folder since removed (a worktree) opens it fresh in the project.
 * A `--project` (`given`) other than that folder opens it fresh there: a session once opened in the wrong folder
 * must be movable, and its transcript resumes only in the folder it ran in (teamrig/teamrig#819).
 */
async function reopenOf(runtime, config, closed, project, given) {
    const folder = closed.folder ?? project;
    // Its host never ran the last resume of this session (T6974): resuming it again would stall the same way.
    if (closed.resumeStalled === true) {
        return { verdict: { kind: 'fresh', detail: `its last resume${closed.hostSession === undefined ? '' : ` of session ${closed.hostSession}`} ran no turn` }, folder: project };
    }
    if (given && !samePath(folder, project, runtime.platform)) {
        return { verdict: { kind: 'fresh', detail: `--project ${project} is not ${folder}, the folder it ran in` }, folder: project };
    }
    if (!samePath(folder, project, runtime.platform) && (await runtime.probe.kind(folder)) !== 'folder') {
        return { verdict: { kind: 'fresh', detail: `${folder}, the folder it ran in, is gone` }, folder: project };
    }
    return { verdict: await hostSessionVerdict(runtime, config.hiring, closed.hostSession, folder), folder };
}
/**
 * Refuses to start session `id`, named `name`, on a host where teamrig's hooks would not run (T7713): one the team's
 * `hosts` does not list, whose every hook line is refused (host-choice.ts), so its guards block each tool call; or one
 * whose hooks file of the person's holds none of teamrig's hooks (a host installed after teamrig, a hand edit), so the
 * session runs with no guard and writes no record. The run's host is the one ownHostRun chose, else the first the team lists.
 */
async function refuseHooklessHost(runtime, config, team, id, name) {
    const hostId = runtime.hostId ?? config.hosts[0] ?? DEFAULT_HOST;
    const host = hostNameOf(runtime);
    if (!config.hosts.includes(hostId)) {
        throw new RefusedError(`${name} (session ${id}) would start in ${host}, which the team's hosts (${config.hosts.join(', ')}) does not list, so ${KIT_NAME}'s hooks would be off in it and its guards would block every tool call: ` +
            `add "${hostId}" to hosts in the team config, or open it in a listed host with --host`);
    }
    const missing = await missingHostHooks(runtime, hostId, team);
    if (missing !== undefined) {
        throw new RefusedError(`${name} (session ${id}) would start in ${host} without ${KIT_NAME}'s hooks, so no guard would run: ${missing.file} ${missing.why}. ` +
            `Heal it with ${hookHealOf(missing.listed)} (the owner's step: it writes the person's hooks file), then open it again`);
    }
}
/**
 * Refuses a second Claude Code of session `id`, named `name`, while it runs in one, or while the system cannot tell
 * whether its recorded one still runs (src/cli/live-run.ts).
 */
async function refuseLiveRun(runtime, kit, roster, id, name) {
    const look = await liveRunOf(runtime, kit.paths, roster.ids, id);
    if (look.kind === 'running') {
        throw new RefusedError(liveRunText(name, id, look.run, liveRunHostNameOf(runtime, look.run)));
    }
    if (look.kind === 'unknown') {
        throw new RefusedError(unknownRunText(name, id, look, recordHostNameOf(runtime, look.record)));
    }
}
/**
 * The Claude Code session the tab resumes, undefined for a new one. A closed session resumes its last one when that
 * is small and recent enough, else opens fresh (and `--resume` refuses); any other resumes only with `--resume`, by
 * the same limits: a rehired one's, or one whose tab ended outside teamrig (T1743: a crash or reboot left sessions
 * neither closed nor rehired, and only the internal `launch` could bring them back in their own Claude Code session).
 */
async function resumeOf(runtime, paths, config, facts) {
    const { id, project, from, reopen, asked, projectGiven } = facts;
    if (reopen !== undefined) {
        if (reopen.kind === 'resume') {
            return reopen.hostSession;
        }
        if (asked) {
            // A bare `open` would resume in the folder it ran in, so the fresh open named keeps a given --project (teamrig/teamrig#819).
            const again = projectGiven ? `${KIT_NAME} open ${id} --project ${project}` : `${KIT_NAME} open ${id}`;
            throw new RefusedError(`not resumed: ${reopen.detail}; ${again} opens it fresh`);
        }
        return undefined;
    }
    if (!asked) {
        return undefined;
    }
    const verdict = await resumeVerdictOf(runtime, paths, config.hiring, id, project);
    if (verdict.kind === 'fresh') {
        throw new RefusedError(`not resumed: ${verdict.detail}; ${freshOpenOf(from)}: ${KIT_NAME} open ${id}`);
    }
    return verdict.hostSession;
}
/** What the OPENED line adds: the session of `host` (the AI CLI's name) the tab resumes, or why a closed session opens fresh. */
function startNoteOf(host, resume, reopen) {
    if (resume !== undefined) {
        return `, resuming ${host} session ${resume}`;
    }
    return reopen?.kind === 'fresh' ? `, fresh (${reopen.detail})` : '';
}
/** A rehired session's retire record, its handover named where it is now (RefreshStore.handoverNow). */
async function rehiredOn(store, from, id) {
    return from?.handover === undefined ? from : { ...from, handover: await store.handoverNow(id, from.handover) };
}
/**
 * The sentence teamrig's own first prompt ends with while a meeting with the owner is on in the session's tab (#921):
 * a booked one it is met in, or the lead's daily one, until it lapses by itself. Undefined when none is on.
 */
async function meetingOnNoteOf(runtime, kit, roster, id, zone) {
    const now = runtime.clock.now();
    const booked = meetingInTabOf((await new MeetingSchedule(runtime.files, kit.paths.meetings).read()).meetings, id, now);
    if (booked !== undefined) {
        return meetingOnNote(booked.id, zone.weekdayMinute(new Date(booked.changedAt + MEETING_LAPSE_MS)));
    }
    if (id !== roster.holderOf('lead')) {
        return undefined;
    }
    const daily = phaseOf(await new MeetingStore(runtime.files, kit.paths.meeting).read(), now);
    return daily.kind === 'open' ? meetingOnNote('the daily meeting', zone.weekdayMinute(new Date(Date.parse(daily.meeting.startedAt) + MEETING_LAPSE_MS))) : undefined;
}
/**
 * The first prompt unless --prompt gives one: a reopened or resumed session's moved tasks, a closed one opened fresh
 * the default, a rehired one's handover first. A resumed one hears `host`, the AI CLI it resumes in, by name.
 */
function firstPromptOf(team, id, host, start) {
    const { from, resume, reopen } = start;
    if (reopen !== undefined) {
        return resume === undefined ? defaultPrompt(team, id) : reopenPrompt(team, id, host);
    }
    if (resume !== undefined) {
        return from === undefined ? recoverPrompt(team, id, host) : resumePrompt(team, id, host);
    }
    return from?.handover === undefined ? defaultPrompt(team, id) : rehirePrompt(team, id, from.handover);
}
export function idFlag(flag, value) {
    if (!ID_PATTERN.test(value)) {
        throw new UsageError(`${flag} "${value}" is not an id (${ID_RULE})`);
    }
    return value;
}
/** Launch's first prompt: the encoded one, none with --no-prompt, else the default. */
function launchPrompt(args, team, id) {
    const encoded = args.flags.get('encoded-prompt');
    if (args.switches.has('no-prompt')) {
        if (encoded !== undefined) {
            throw new UsageError('--no-prompt and --encoded-prompt cannot go together');
        }
        return undefined;
    }
    return encoded === undefined ? defaultPrompt(team, id) : encodedPromptFlag(encoded);
}
/** The prompt `--encoded-prompt` carries, as `open` or the restore encoded it for a new tab. */
export function encodedPromptFlag(encoded) {
    const prompt = decodePrompt(encoded);
    if (prompt === undefined) {
        throw new UsageError('--encoded-prompt is not a prompt that teamrig open wrote');
    }
    return checkedPrompt(prompt);
}
/** The host session id `launch --resume` names, checked so nothing but an id reaches the host. */
function resumeFlag(value) {
    return value === undefined ? undefined : hostSessionArg('--resume', value);
}
/** A host session id an argument names, checked so nothing but an id reaches the host. */
export function hostSessionArg(name, value) {
    if (!isHostSessionId(value)) {
        throw new UsageError(`${name} "${value}" is not a host session id`);
    }
    return value;
}
/** The effort `--effort` names, checked against Claude Code's levels. */
export function effortFlag(value) {
    if (value !== undefined && !isEffortLevel(value)) {
        throw new UsageError(`--effort "${value}" is not an effort level`);
    }
    return value;
}
/**
 * Marks the first prompt launch passes as teamrig's (#921), so the prompt hook records the turn it starts as one
 * teamrig started, whichever prompt builder wrote it. A mark that cannot be written is said and the start goes on:
 * the prompt then reads as the owner's, which only lets `meeting end` through as before.
 */
async function markFirstPrompt(runtime, kit, key, prompt) {
    try {
        await new PromptMarks(runtime.files, promptMarksDir(kit.paths.kitHome)).mark(key, prompt, runtime.clock.now());
    }
    catch (error) {
        runtime.out.stderr(`WARN the first prompt was not marked as ${KIT_NAME}'s, so it reads as the owner's: ${errorMessage(error)}`);
    }
}
/** Whether the automatic restart ended this session's Claude Code for launch to start again; takes its request if so. */
async function restartTaken(store, id) {
    const request = await store.restart(id);
    if (request?.phase !== 'ending' || !request.supervised) {
        return false;
    }
    await store.clearRestart(id);
    return true;
}
/** How long launch looks for the close of a Claude Code that ended with an error: its closer logs it once it sees it gone. */
export const CLOSE_LOG_WAIT_MS = 5_000;
const CLOSE_LOG_POLL_MS = 500;
/**
 * The close teamrig logged for `id` since `since`, when Claude Code ended with an error: `teamrig close` and the idle
 * pass end it (src/cli/close-session.ts), so it exits nonzero. They mark the close before the end and log it once they
 * see it gone, so launch reads both, and looks until `CLOSE_LOG_WAIT_MS` for the log of a closer that marked none. A
 * reopen logged since hides no close here: this tab's run ended all the same (T8281). Undefined after a clean exit, or
 * when no close came.
 */
async function closeSince(runtime, paths, id, result, since) {
    if (result.kind !== 'exited' || result.code === 0) {
        return undefined;
    }
    const log = new SessionLog(runtime.files, paths.sessionLog);
    const marks = new CloseMarks(runtime.files, paths);
    const deadline = runtime.clock.now() + CLOSE_LOG_WAIT_MS;
    for (;;) {
        // The mark first: its closer drops it only after the log holds the close, so one of the two reads finds it.
        const marked = await marks.read(id, since, runtime.clock.now());
        if (marked !== undefined) {
            return marked;
        }
        const close = lastCloseOf((await log.read()).records, id);
        if (close !== undefined && Date.parse(close.at) >= since) {
            return close;
        }
        if (runtime.clock.now() >= deadline) {
            return undefined;
        }
        await runtime.sleep(CLOSE_LOG_POLL_MS);
    }
}
/**
 * The plugin folders the team config's `pluginDirs` names, each checked to hold the host's plugin file: the host
 * would start without the hooks the team expects, and say nothing. Refused for a host that loads no plugin folder,
 * and for a folder at or below a project folder a session works in (`projects`): a session there could rewrite the
 * hooks, and with them the guards, every session loads at its next start, around the owner gate on the key itself.
 * The check compares real paths, every link resolved, and refuses a plugin folder that cannot be resolved; the folder
 * it checked is the folder the host loads. A project folder that is not there is skipped, with a note: it cannot hold
 * a plugin folder whose real path resolved, and one retired session's moved folder would otherwise stop every launch.
 * Any other error reading a project folder stops the launch. The check alone does not make a folder safe, as a
 * session runs as the same user: the install guard refuses a session's write in one.
 */
async function pluginDirsOf(runtime, config, launcher, projects) {
    if (config.pluginDirs.length === 0) {
        return [];
    }
    const manifest = launcher.pluginManifest;
    if (manifest === undefined) {
        throw new RefusedError(`pluginDirs names ${config.pluginDirs.join(', ')}, but ${launcher.programName} loads no plugin folder`);
    }
    const realProjects = [];
    for (const folder of new Set(projects)) {
        const real = await runtime.files.realPath(folder);
        if (real === undefined) {
            runtime.out.stdout(`NOTE the project folder ${folder} is not there, so it holds no plugin folder: the pluginDirs check skips it`);
            continue;
        }
        realProjects.push({ folder, real });
    }
    const dirs = [];
    for (const dir of config.pluginDirs) {
        const real = await realFolderOf(runtime, dir, 'the plugin folder');
        const project = realProjects.find((each) => isAtOrBelow(real, each.real, runtime.platform));
        if (project !== undefined) {
            throw new RefusedError(`pluginDirs names ${dir}, inside the project folder ${project.folder} a session works in; name a folder no session can write`);
        }
        if ((await runtime.probe.kind(`${real}/${manifest}`)) !== 'file') {
            throw new RefusedError(`pluginDirs names ${dir}, which holds no ${manifest}`);
        }
        dirs.push(real);
    }
    return dirs;
}
/** `folder` with every link in it resolved. Refused when it cannot be, so no check is made on a path that is not there. */
async function realFolderOf(runtime, folder, what) {
    const real = await runtime.files.realPath(folder);
    if (real === undefined) {
        throw new RefusedError(`${what} ${folder} cannot be resolved (pluginDirs is set, so launch compares real paths)`);
    }
    return real;
}
/**
 * How to start the running host's program in `env`: the program its session launcher names, found on that PATH.
 * Refused when it is not there, and with the host's own reason on a host that tells nothing of its sessions.
 */
export async function hostProgramOf(runtime, env) {
    const { program, programName } = launcherOf(runtime);
    const found = await findProgram({ env, platform: runtime.platform, probe: runtime.probe, files: runtime.files, node: runtime.self.node }, program);
    if (found.kind === 'missing') {
        const skipped = found.skipped.length === 0 ? '' : ` (skipped: ${found.skipped.join('; ')})`;
        throw new RefusedError(`${programName} (${program}) is not on PATH${skipped}; install it, then run this again`);
    }
    return found.program;
}
/**
 * Runs the host program on this terminal, as a tab does when this CLI holds it itself, and turns off the terminal modes
 * it may have left on once it ends, however it ended (`terminalModes`, T7708). The session launcher does the same.
 */
export async function runHostInTab(runtime, run) {
    const result = await runtime.processes.run(run);
    runtime.terminalModes.reset();
    return result;
}
/** The exit for how the running host's program ended, named as people know it, for a command that ran it on this terminal. */
export function hostExit(runtime, command, result) {
    switch (result.kind) {
        case 'exited':
            if (result.code === 0) {
                return EXIT.ok;
            }
            runtime.out.stderr(`FAILED ${launcherOf(runtime).programName} exited with code ${result.code}`);
            return EXIT.failed;
        case 'missing':
            runtime.out.stderr(`FAILED ${command} is gone`);
            return EXIT.failed;
        case 'failed':
            runtime.out.stderr(`FAILED ${command}: ${result.error}`);
            return EXIT.failed;
    }
}
/** Reads what every start of session `id` shares, refusing a folder, team or session that is not there. */
async function launchContextOf(args, runtime, id, team) {
    const project = requiredFlag(args.flags, 'project');
    if ((await runtime.probe.kind(project)) !== 'folder') {
        throw new RefusedError(`the project folder ${project} does not exist`);
    }
    const inherited = childEnvOf(runtime);
    const env = { ...sessionEnv(runtime.env, { id, team, home: args.flags.get('home') }, runtime.platform, cacheBinOf(runtime), inherited), [ENV.launched]: id };
    const sessionRuntime = { ...runtime, env };
    const kit = await openKit(sessionRuntime, team);
    const config = requireConfig(kit, sessionRuntime, 'read');
    const hostEnv = sessionCredentialFree(env, config.delivery.passEnv, inherited.login);
    const roster = await rosterOf(sessionRuntime, kit, config);
    if (!roster.ids.includes(id)) {
        throw new RefusedError(`${id} is not a session of team ${team}`);
    }
    const { command, prefix } = await hostProgramOf(runtime, hostEnv);
    const launcher = launcherOf(runtime);
    const projects = [project, ...(config.team?.project === undefined ? [] : [config.team.project]), ...roster.ids.flatMap((one) => ownLaunchOf(config, one).project ?? [])];
    const pluginDirs = await pluginDirsOf(runtime, config, launcher, projects);
    return {
        runtime,
        sessionRuntime,
        id,
        team,
        name: roster.nameOf(id) ?? id,
        project,
        kit,
        config,
        roster,
        hostEnv,
        command,
        prefix,
        launcher,
        pluginDirs,
        leadDefault: launchHostOf(runtime).leadDefault,
        store: new RefreshStore(runtime.files, kit.paths),
        sent: new WakePrompts(runtime.files, kit.paths.wake),
    };
}
/** Reads the first start's flags, before anything is opened, so a bad line is a usage error. */
function firstStartFlagsOf(args, team, id) {
    return { prompt: launchPrompt(args, team, id), resume: resumeFlag(args.flags.get('resume')), effort: effortFlag(args.flags.get('effort')) };
}
/** The first start: the flags' prompt, resume and effort, its Starting line printed. */
async function firstStartOf(ctx, flags) {
    const { runtime, id, team } = ctx;
    const { prompt, resume, effort } = flags;
    const configured = launchOf(ctx.config, id, ctx.leadDefault);
    const settings = effort === undefined ? configured : { ...configured, effort };
    // The config takes any model name, so a model this host does not run (another provider's) is refused here, before
    // the host starts and fails on it.
    const modelProblem = launchModelProblem(settings, launchHostOf(runtime));
    if (modelProblem !== undefined) {
        throw new RefusedError(`${launchModelKey(ctx.config, id)} ${settings.model ?? ''}: ${modelProblem}; fix it in the team config, or \`${KIT_NAME} doctor\` lists each`);
    }
    const { programName } = ctx.launcher;
    const resumed = resume === undefined ? '' : `, resuming ${programName} session ${resume}`;
    const listing = await launchListing(ctx.sessionRuntime, ctx.kit, ctx.config, ctx.roster, id);
    const restriction = restrictionOf(ctx.config, id);
    runtime.out.stdout(`Starting ${programName} as ${ctx.name} (session ${id} of team ${team}) in ${ctx.project}, on ${describeLaunch(settings)}${describeRestriction(restriction)}${resumed}${listing.note}`);
    return { settings, restriction, restrictionIssue: restrictionIssueOf(loadedConfig(ctx.kit).issues), first: prompt, resuming: resume, listing };
}
/**
 * The start after the automatic restart ended the host program: fresh, sent to its handover, at the config's level as
 * it is now, which a typed /effort may have changed (T2444), and with the skills listed as they are now.
 */
async function restartOf(ctx) {
    const { runtime, id, team } = ctx;
    runtime.out.stdout(`Starting ${ctx.launcher.programName} again as ${ctx.name} with a fresh context: it reads its handover first`);
    const reload = await reloadTeamConfig(ctx.sessionRuntime, ctx.kit);
    const { config, issues } = reload.status === 'loaded' ? reload : { config: ctx.config, issues: loadedConfig(ctx.kit).issues };
    const settings = launchOf(config, id, ctx.leadDefault);
    const listing = await launchListing(ctx.sessionRuntime, ctx.kit, ctx.config, ctx.roster, id);
    // The restriction as the config sets it now, so a restart never runs looser than the team's newest word.
    const restriction = restrictionOf(config, id);
    return { settings, restriction, restrictionIssue: restrictionIssueOf(issues), first: refreshPrompt(team, id, ctx.store.handoverPath(id)), resuming: undefined, listing };
}
/**
 * The program a start runs, refused while the session runs in another host program, and refused when the host cannot
 * pass a part of its restriction: run on the host's own config instead, it could run looser than its team asked.
 */
async function runOf(ctx, start) {
    const { id } = ctx;
    if (start.restrictionIssue !== undefined) {
        throw new RefusedError(`the team config's ${issueText(start.restrictionIssue)}, so ${id} would start with less restriction than open.restriction asks; fix it in the team config (${KIT_NAME} config validate lists each), then open it again`);
    }
    const unpassed = unpassedRestriction(start.restriction, ctx.launcher.restrictions);
    if (unpassed.length > 0) {
        throw new RefusedError(`${ctx.launcher.programName} cannot start a session under ${unpassed.join(' and ')}, which open.restriction sets for ${id}; change open.restriction in the team config, or open it on a host that passes it`);
    }
    const where = { project: ctx.project, userHome: ctx.runtime.userHome };
    const read = (file) => ctx.runtime.files.read(file);
    const loosening = await looseningFileOf(start.restriction, ctx.launcher.projectLoosening, where, read);
    if (loosening !== undefined) {
        throw new RefusedError(`${ctx.launcher.programName} would load ${loosening.file} over the restriction open.restriction sets for ${id}: ${loosening.problem}`);
    }
    const setup = await missingSetupOf(start.restriction, ctx.launcher.sandboxSetup, where.userHome, read);
    if (setup !== undefined) {
        throw new RefusedError(`${ctx.launcher.programName} would not start ${id} under sandbox ${start.restriction.sandbox ?? 'unset'}, which open.restriction sets for it: ${setup.step} in ${setup.file}, then open it again`);
    }
    await refuseLiveRun(ctx.runtime, ctx.kit, ctx.roster, id, ctx.name);
    // The host spells its own flags: this start only says what the session is to be, less an effort or sandbox pins the
    // person's config already gives it, as a passed one can cost the session a feature (Codex CLI's wake, T6195).
    const session = await withConfigPins(await withConfigEffort(sessionStartOf(start.settings, start.restriction, {
        name: ctx.name,
        resume: start.resuming,
        settingsFile: start.listing.settingsFile,
        pluginDirs: ctx.pluginDirs,
        prompt: start.first,
        writeFolders: teamWriteFoldersOf(ctx.kit.paths, await ctx.store.writableHandoverFolder(id)),
    }), ctx.launcher.configEffort, where, read), ctx.launcher.configPins, ctx.launcher.projectLoosening, where, read);
    // teamrig wrote this first prompt, not the person: kept like a wake's text, so the turn log marks it teamrig's and
    // the UI does not follow it (T5388), and marked for the tab, so meeting end knows the turn is teamrig's (#921). A
    // fresh start's tab id is unknown until Claude Code starts, so any tab matches.
    if (start.first !== undefined) {
        await ctx.sent.remember(id, { ...(start.resuming === undefined ? {} : { tab: start.resuming }), text: start.first });
        await markFirstPrompt(ctx.runtime, ctx.kit, { team: ctx.team, session: id }, start.first);
    }
    const env = await startEnvOf(ctx, start.resuming);
    const launchArgs = ctx.launcher.launchArgs(session);
    if (!ctx.config.open.overlay) {
        return { command: ctx.command, args: [...ctx.prefix, ...launchArgs], cwd: ctx.project, env };
    }
    return { command: ctx.runtime.self.node, args: overlayArgsOf(ctx, launchArgs), cwd: ctx.project, env };
}
/**
 * The line that starts the host program under `teamrig run` (open.overlay), so the session's task view is one key away
 * in its own tab. It names the program bare, as `teamrig run` finds it on PATH as a shell would, and a subprocess
 * rather than this process: the session launcher, not this CLI, stays resident for the tab.
 */
function overlayArgsOf(ctx, launchArgs) {
    return [ctx.runtime.self.script, 'run', '--session', ctx.id, '--', ctx.launcher.program, ...launchArgs];
}
/**
 * The host program's environment for a start. A resume of the host session the session's record names runs in the
 * modes that host session ran in (src/open/host-modes.ts), as one started in Code Mode resumes only in it (T6048),
 * whatever the opener's environment; any other start, or a record that kept no modes, runs in the opener's.
 */
async function startEnvOf(ctx, resuming) {
    const names = modeVariablesOf(ctx.runtime);
    if (resuming === undefined || names.length === 0) {
        return ctx.hostEnv;
    }
    const record = await new SessionRecordStore(ctx.runtime.files, ctx.kit.paths).read(ctx.id);
    return record?.hostSession === resuming ? withModes(ctx.hostEnv, names, record.modes) : ctx.hostEnv;
}
/**
 * What follows the host program's end: a restart, or the tab's exit, a close said. It reads only the team's own files,
 * so a project folder or a config gone since the start never leaves a closed session's tab on screen (T8281).
 */
async function afterRunOf(runtime, paths, run) {
    const { id, command, result, startedAt } = run;
    if (await restartTaken(new RefreshStore(runtime.files, paths), id)) {
        return 'restart';
    }
    const close = await closeSince(runtime, paths, id, result, startedAt);
    if (close === undefined) {
        return hostExit(runtime, command, result);
    }
    runtime.out.stdout(`${launcherOf(runtime).programName} was closed by ${close.by} after ${close.idleMinutes} min idle (${close.freedMb} MB freed): \`${KIT_NAME} open ${id}\` resumes it`);
    return EXIT.ok;
}
/** How `--ended` says the host program ended: `exited:<code>`, `missing`, or `failed:<why>`. */
export function endedFlag(value) {
    const exited = /^exited:(-?\d+)$/.exec(value);
    if (exited?.[1] !== undefined) {
        return { kind: 'exited', code: Number(exited[1]) };
    }
    if (value === 'missing') {
        return { kind: 'missing' };
    }
    if (value.startsWith('failed:')) {
        return { kind: 'failed', error: value.slice('failed:'.length) };
    }
    throw new UsageError(`--ended "${value}" is not exited:<code>, missing or failed:<why>`);
}
/** When the host program `--ended` names started, in milliseconds since 1970. */
function startedAtFlag(value) {
    if (value === undefined || !/^\d+$/.test(value)) {
        throw new UsageError('--ended needs --started-at <milliseconds since 1970>');
    }
    return Number(value);
}
/** A command's step flags: whether `--step` is set, and the `--ended` it carries; `--ended` and `--started-at` go only with `--step`. */
export function stepFlagsOf(args) {
    const step = args.switches.has('step');
    if (!step && (args.flags.has('ended') || args.flags.has('started-at'))) {
        throw new UsageError('--ended and --started-at go only with --step');
    }
    const endedValue = args.flags.get('ended');
    return { step, ended: endedValue === undefined ? undefined : { result: endedFlag(endedValue), startedAt: startedAtFlag(args.flags.get('started-at')) } };
}
/**
 * Hands the session launcher the program to run next. A `command --step` no launcher started is refused with
 * `rerun`, the line that opens its tab properly.
 */
export async function handStep(runtime, run, command, rerun) {
    const given = await runtime.stepHandoff.give(run);
    switch (given.kind) {
        case 'given':
            return EXIT.ok;
        case 'none':
            throw new RefusedError(`${command} --step runs only under the session launcher; run ${rerun}`);
        case 'failed':
            runtime.out.stderr(`FAILED the session launcher did not take the start: ${given.error}`);
            return EXIT.failed;
    }
}
/**
 * One step of the session launcher (src/open/session-launcher.ts), which stays in the tab while this process exits:
 * the first start's plan, or, with `--ended`, what follows the host program's end: a restart's plan, or the tab's exit.
 * The end is told before anything a new start needs is checked, as an exit needs none of it.
 */
async function launchStep(args, runtime, who, flags, ended) {
    const { id, team } = who;
    if (ended !== undefined) {
        const { paths } = await openKit(homeRuntimeOf(args, runtime), team);
        const after = await afterRunOf(runtime, paths, { ...ended, id, command: launcherOf(runtime).program });
        if (after !== 'restart') {
            return after;
        }
    }
    const ctx = await launchContextOf(args, runtime, id, team);
    const start = ended === undefined ? await firstStartOf(ctx, flags) : await restartOf(ctx);
    return handStep(ctx.runtime, await runOf(ctx, start), 'launch', `${KIT_NAME} open ${ctx.id}`);
}
/**
 * `launch <id> --team <team> --project <dir> [--home <dir>] [--encoded-prompt <text> | --no-prompt] [--resume <session>] [--effort <level>] [--step [--ended <how> --started-at <ms>]]`:
 * what a tab that `open` started runs. It sets the session's variables and starts Claude Code under the
 * session's name, on its model and effort from the team config's `launch`, with its first prompt,
 * its input and output on this terminal, listing other areas' skills as `skills.otherAreas` says. `$TEAMRIG_LAUNCHED` tells the Stop hook that launch runs it:
 * when the automatic context refresh ended Claude Code for a fresh start, launch starts it again in
 * this tab with the default prompt, and the new session reads its handover first. `--resume` resumes that
 * Claude Code session on the first start only: a restart is always fresh. `--effort` overrides the configured
 * effort on the first start only: a restart starts at the config's level as it is then. `--no-prompt` starts with
 * no first prompt, as the restore after a reboot reopens an idle session.
 * When `teamrig close` or the idle pass ended Claude Code, launch says so and exits 0, so the tab closes: a tab left
 * open on the error offers to run this line again, starting a stale launch beside the session's next one. A start or
 * restart while the session runs in another Claude Code is refused.
 * With `--step`, the session launcher runs it once per start and runs Claude Code itself, so the whole CLI is not
 * held in memory for the session's life and each restart runs the newest install (T5757): see `launchStep`.
 */
export async function launch(args, runtime) {
    const id = idFlag('session', onePositional(args, 'id'));
    const team = idFlag('--team', requiredFlag(args.flags, 'team'));
    const { step, ended } = stepFlagsOf(args);
    const flags = firstStartFlagsOf(args, team, id);
    if (step) {
        return launchStep(args, runtime, { id, team }, flags, ended);
    }
    const ctx = await launchContextOf(args, runtime, id, team);
    let start = await firstStartOf(ctx, flags);
    for (;;) {
        const run = await runOf(ctx, start);
        const startedAt = runtime.clock.now();
        const after = await afterRunOf(runtime, ctx.kit.paths, { id, command: ctx.command, result: await runHostInTab(runtime, run), startedAt });
        if (after !== 'restart') {
            return after;
        }
        start = await restartOf(ctx);
    }
}
