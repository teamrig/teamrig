import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { ENV, KIT_NAME, resolveKitHome } from '../../core/home.ts';
import { bindByEnv } from '../../hooks/bind.ts';
import { bootstrapLineOf, hireTargetOf, openTargetOf, writerLineOf, writerRefusal, type WriterCaller, type WriterLineOf, type WriterTake } from '../../hooks/sandbox-writer.ts';
import { restrictionOf } from '../../config/launch.ts';
import type { Roster } from '../../config/roster.ts';
import type { KitConfig } from '../../config/types.ts';
import { splitAddress } from '../../core/address.ts';
import { isCallId, resultsFolder, WriterResults, type WriterResult } from '../../hooks/writer-results.ts';
import { posixQuote, powershellQuote } from '../../open/quote.ts';
import type { HookEvent, HookReply, SessionRestriction, ShellCall } from '../../ports/host/index.ts';
import type { SandboxKind } from '../../ports/host/session-launcher.ts';
import { cmdShimPath, shShimPath } from '../../restore/cli-launcher.ts';
import { hooksOf, launcherIfTold } from '../host.ts';
import { openKit, rosterOf, type Kit } from '../kit.ts';
import { EXIT, type CliRuntime, type ProcessExit } from '../runtime.ts';
import type { GuardLoad } from './hook-guard-load.ts';
import { markedSessionOf, teamSessionOf } from './hook-input.ts';
import { inboxDepsOf } from '../inbox-deps.ts';
import { loadTree } from '../tree.ts';
import { restrictionOfEvent } from './hook-restriction.ts';
import { looserThan, pinnedRestrictionOf, type ApprovalOrder } from '../../hooks/restriction-order.ts';

/**
 * The sandbox writer's hook (T6012 W1): a model in a sandboxed AI CLI cannot write the team's register, which lies
 * outside its sandbox. On a host that runs a rewritten call, this hook runs the model's one plain `teamrig` line itself,
 * as the session the hook proved, stores what it printed under the call's id, and rewrites the call to
 * `teamrig result <id>`, which only reads that store, so the sandbox runs a read. It runs in a set only after every
 * guard passed the call (hook-guard-set.ts `stage: 'after'`), and its throw refuses the call. In a folder tied to no
 * team it takes only the bootstrap (W2, security D4): `team create` of a new team, which binds the tab as its lead.
 */

/** What the hook takes from the CLI: its own run, given so this module never imports run.ts. */
export interface SandboxWriterDeps {
  readonly run: (argv: readonly string[], runtime: CliRuntime) => Promise<ProcessExit>;
}

/** The sandboxes whose shell cannot write outside the project, so the writer runs for them. */
const WRITER_SANDBOXES: ReadonlySet<SandboxKind> = new Set(['read-only', 'workspace-write']);

/** The command whose run would bind the tab to a session, which the writer never does for an unbound tab (C3). */
const BINDING_COMMAND = 'inbox read';

/** The call to answer: a shell line before it runs, on a host that runs a rewritten call. */
function writerCallOf(runtime: CliRuntime, event: HookEvent): ShellCall | undefined {
  const call = event.call;
  if (event.name !== 'tool-start' || call?.kind !== 'shell' || call.command === undefined) {
    return undefined;
  }
  return hooksOf(runtime).inputRewrite === true ? call : undefined;
}

/** The writer's one verdict over every text the shell may run: a take only when each reading takes the same words. */
function lineOfReadings<T extends WriterTake>(call: ShellCall, lineOf: (reading: string) => WriterLineOf<T>): WriterLineOf<T> {
  const readings = call.readings.length > 0 ? call.readings : [call.command ?? ''];
  const lines = readings.map(lineOf);
  const refused = lines.find((line) => line.kind === 'refuse');
  if (refused !== undefined) {
    return refused;
  }
  const takes = lines.flatMap((line) => (line.kind === 'take' ? [line] : []));
  const [first] = takes;
  if (first === undefined) {
    return { kind: 'pass' };
  }
  const same = takes.length === lines.length && takes.every((take) => take.program === first.program && take.argv.join('\0') === first.argv.join('\0'));
  return same ? first : writerRefusal('the shell may read this line more than one way');
}

/** The spellings of the kit's program a line may run it by besides a bare `teamrig`: its shims, with either slash. */
function programsOf(kitHome: string): readonly string[] {
  const shims = [cmdShimPath(kitHome), shShimPath(kitHome)];
  return [...new Set(shims.flatMap((shim) => [shim, shim.replaceAll('\\', '/')]))];
}

/** The restriction of the call's session when its sandbox keeps its shell from writing the kit home, else undefined. */
async function writerRestrictionOf(runtime: CliRuntime, event: HookEvent): Promise<SessionRestriction | undefined> {
  const restriction = await restrictionOfEvent(runtime, event);
  return restriction !== undefined && WRITER_SANDBOXES.has(restriction.sandbox) ? restriction : undefined;
}

/**
 * The running host's approval order, which ranks the caller's approval word and its target's: the writer runs on the
 * caller's own host and starts its sessions there (D2). A host that declares none ranks no word, so a start is refused.
 */
function approvalOrderOf(runtime: CliRuntime): ApprovalOrder {
  return launcherIfTold(runtime)?.restrictions?.approvalOrder ?? [];
}

/** The command whose new team's sessions start under its maker's restriction (security verdict T6079 E2). */
const TEAM_CREATE = 'team create';

/** The words the writer runs for `line`, or the refusal of a line it may not run under the caller's restriction. */
type WriterRun = { readonly ok: true; readonly argv: readonly string[] } | { readonly ok: false; readonly reply: HookReply };

/**
 * The words the writer runs for `line`: a `team create` carries the caller's own sandbox, approval and network, so the team it
 * makes never starts its sessions looser than its maker; the model never sets them (E6, off the line's flag list). A
 * caller whose restriction cannot be ranked is refused before anything runs, so the keys are never left unset.
 */
function writerRunOf(line: WriterTake, caller: SessionRestriction, order: ApprovalOrder): WriterRun {
  if (line.command !== TEAM_CREATE) {
    return { ok: true, argv: line.argv };
  }
  const pinned = pinnedRestrictionOf(caller, order);
  if (!pinned.ok) {
    return { ok: false, reply: refuse(writerRefusal(`${TEAM_CREATE} gives the new team its caller's restriction, but ${pinned.problem}`).reason) };
  }
  const { sandbox, approval, network } = pinned.restriction;
  const networkArgs = network === undefined ? [] : ['--network', network ? 'on' : 'off'];
  return { ok: true, argv: [...line.argv, '--sandbox', sandbox, '--approval', approval, ...networkArgs] };
}

/** The command that starts a session, whose start the writer holds to its caller's restriction (security verdict T6079 E3). */
const OPEN = 'open';

/** A team's id, config and roster with renames applied. */
interface TeamRead {
  readonly team: string;
  readonly config: KitConfig;
  readonly roster: Roster;
}

/** The config and roster of `team` when the caller may open its sessions through the writer: its own team or a direct child. */
async function openableTeamOf(runtime: CliRuntime, own: TeamRead, team: string): Promise<Omit<TeamRead, 'team'> | string> {
  if (team === own.team) {
    return own;
  }
  const child = (await loadTree(runtime)).teams.get(team);
  if (child === undefined || child.config.team?.parent !== own.team) {
    return `team ${team} is not a team directly under ${own.team}; through the writer a lead opens only its own team's sessions or a child team's`;
  }
  return child;
}

/**
 * Why the writer will not run `line`'s `open` for a caller under `caller`, or undefined when it may: the session must
 * be on the caller's own team or a direct child, and start under a restriction no looser than the caller's (E3).
 */
async function openProblemOf(runtime: CliRuntime, own: TeamRead, line: WriterTake, caller: SessionRestriction, order: ApprovalOrder): Promise<string | undefined> {
  const target = openTargetOf(line.argv.slice(1)) ?? '';
  const address = splitAddress(target);
  if (address === undefined) {
    return `${target} is not a session to open`;
  }
  const team = await openableTeamOf(runtime, own, address.team ?? own.team);
  if (typeof team === 'string') {
    return team;
  }
  const found = team.roster.lookup(address.session);
  if (!found.ok) {
    return found.error;
  }
  const looser = looserThan(restrictionOf(team.config, found.id), caller, order);
  return looser === undefined ? undefined : `${OPEN} ${target} would start a session looser than this one: ${looser}`;
}

/** The command that adds a session, which starts under its team's restriction (security verdict T6079 E1). */
const HIRE = 'hire';

/**
 * A hire's new session starts on its team's restriction (`open.restriction`), so the writer refuses one that would
 * start looser than its caller, or under what the AI CLI leaves unpinned (E1). A sessions entry left for an id before
 * its hire is no way round it: the config then has a problem, and hire refuses to run on it. The new session's host
 * is its first start's: a writer `open` runs on the caller's host, as the writer's run keeps the caller's `--host`
 * (D2), and a start on a host that cannot pass the pinned keys is refused (src/open/session-start.ts).
 */
function hireProblemOf(own: TeamRead, line: WriterTake, caller: SessionRestriction, order: ApprovalOrder): string | undefined {
  const id = hireTargetOf(line.argv.slice(1)) ?? '';
  const looser = looserThan(restrictionOf(own.config, id), caller, order);
  return looser === undefined ? undefined : `${HIRE} ${id} would add a session that starts looser than this one: ${looser}`;
}

/** Why the writer will not run a line that starts or adds a session, or undefined when it may, or the line does neither. */
async function startProblemOf(runtime: CliRuntime, own: TeamRead, line: WriterTake, caller: SessionRestriction, order: ApprovalOrder): Promise<string | undefined> {
  if (line.command === OPEN) {
    return openProblemOf(runtime, own, line, caller, order);
  }
  return line.command === HIRE ? hireProblemOf(own, line, caller, order) : undefined;
}

/** The line that reads call `id`'s result, by the program the model ran, quoted for its shell. */
export function resultLine(dialect: ShellCall['dialect'], program: string, id: string, session: string): string {
  const tail = `result ${id} --session ${session}`;
  if (program === KIT_NAME) {
    return `${KIT_NAME} ${tail}`;
  }
  return dialect === 'powershell' ? `& ${powershellQuote(program)} ${tail}` : `${posixQuote(program)} ${tail}`;
}

/**
 * Runs `argv` with `env`, its output kept rather than printed, for the store. The run takes the hook line's `--host`:
 * `runCli` chooses a run's host from its own words, and without it would take the team's first host, whose launcher
 * may not pass the caller's restriction (T6225). The line itself cannot name one: `--host` is off the writer's flags.
 */
async function runWith(runtime: CliRuntime, event: HookEvent, env: CliRuntime['env'], argv: readonly string[], deps: SandboxWriterDeps): Promise<Omit<WriterResult, 'at'>> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const hosted = runtime.hostId === undefined ? argv : [...argv, '--host', runtime.hostId];
  const code = await deps.run(hosted, {
    ...runtime,
    out: { stdout: (line) => stdout.push(line), stderr: (line) => stderr.push(line) },
    readStdin: async () => '',
    hostEvent: undefined,
    lockDeadline: undefined,
    cwd: event.cwd ?? runtime.cwd,
    env,
  });
  return { stdout, stderr, code };
}

/** Runs `argv` as `session`, its output kept rather than printed, for the store. */
function runAs(runtime: CliRuntime, event: HookEvent, session: string, argv: readonly string[], deps: SandboxWriterDeps): Promise<Omit<WriterResult, 'at'>> {
  return runWith(runtime, event, { ...runtime.env, [ENV.session]: session }, argv, deps);
}

const refuse = (reason: string): HookReply => ({ verdict: { kind: 'deny', reason } });

/** The rewrite of `call` to the read of its stored result, after the writer ran `command` as `session`. */
function rewriteTo(call: ShellCall & { readonly id: string }, line: WriterTake, session: string): HookReply {
  return {
    verdict: {
      kind: 'rewrite',
      input: { ...call.input, command: resultLine(call.dialect, line.program, call.id, session) },
      reason: `${KIT_NAME} sandbox writer ran ${line.command} as ${session} outside the sandbox; this call reads its result`,
    },
  };
}

/** The call with the id its result is kept under, or undefined when the host gave it none the store takes. */
function withId(call: ShellCall): (ShellCall & { readonly id: string }) | undefined {
  const { id } = call;
  return id !== undefined && isCallId(id) ? { ...call, id } : undefined;
}

const NO_ID = 'the host gave this call no id to keep its result under';

/**
 * Whether this run gave its call back to the client before the act, as a resident teamrig's run must (T8057): a result
 * is kept only once the line ended, so a client that gave up waiting would run a line still running a second time.
 */
function handedBack(runtime: CliRuntime): boolean {
  runtime.handBack?.();
  return runtime.handBack !== undefined;
}

/**
 * The writer's reply to a call: undefined where it does not run (no rewrite, no sandbox, no team session, no teamrig
 * line) or hands the call back; a refusal for a teamrig line it will not take; else a rewrite to the stored result's
 * read, after one run of the line, which a repeat of the same call id reads back instead of running again.
 */
export async function sandboxWriterReplyOf(runtime: CliRuntime, guard: GuardLoad, event: HookEvent, deps: SandboxWriterDeps): Promise<HookReply | undefined> {
  const call = writerCallOf(runtime, event);
  const { kit } = guard;
  if (call === undefined || kit === undefined || kit.load.status !== 'loaded') {
    return undefined;
  }
  const restriction = await writerRestrictionOf(runtime, event);
  if (restriction === undefined) {
    return undefined;
  }
  const roster = await rosterOf(runtime, kit, kit.load.config);
  const session = await teamSessionOf(runtime, kit, roster, event.session ?? null);
  if (session === undefined) {
    return undefined;
  }
  const name = roster.nameOf(session);
  const caller: WriterCaller = {
    team: kit.paths.team,
    sessions: [session, ...(name === undefined ? [] : [name]), ...roster.formerNamesOf(session), `${kit.paths.team}/${session}`],
    lead: kit.load.config.roles.lead === session,
  };
  const line = lineOfReadings(call, (reading) => writerLineOf(reading, call.dialect, caller, programsOf(kit.paths.kitHome)));
  if (line.kind === 'pass') {
    return undefined;
  }
  if (line.kind === 'refuse') {
    return refuse(line.reason);
  }
  if (line.command === BINDING_COMMAND && (await markedSessionOf(runtime, kit, roster, event.session ?? null)) !== session) {
    return refuse(writerRefusal(`${BINDING_COMMAND} would bind this tab to ${session}; run it outside the sandbox once`).reason);
  }
  const order = approvalOrderOf(runtime);
  const startProblem = await startProblemOf(runtime, { team: kit.paths.team, config: kit.load.config, roster }, line, restriction, order);
  if (startProblem !== undefined) {
    return refuse(writerRefusal(startProblem).reason);
  }
  const run = writerRunOf(line, restriction, order);
  if (!run.ok) {
    return run.reply;
  }
  const kept = withId(call);
  if (kept === undefined) {
    return refuse(writerRefusal(NO_ID).reason);
  }
  const results = new WriterResults(runtime.files, runtime.clock, resultsFolder(kit.paths.state, session));
  if ((await results.read(kept.id)) === undefined) {
    if (handedBack(runtime)) {
      return undefined;
    }
    await results.write(kept.id, await runAs(runtime, event, session, run.argv, deps));
  }
  return rewriteTo(kept, line, session);
}

/**
 * The `<team>/<session>` a tab is bound to in any team of the kit home, or undefined (security D4): a bound session,
 * such as a worker in a folder no team is tied to, may never make itself the lead of a new team. A team whose config
 * is there but does not read could hold the tab's binding unseen, so it counts as one.
 */
async function teamBindingOf(runtime: CliRuntime, tab: string): Promise<string | undefined> {
  const { teams, leftOut } = await loadTree(runtime);
  for (const [team, { kit, roster }] of teams) {
    const session = await markedSessionOf(runtime, kit, roster, tab);
    if (session !== undefined) {
      return `${team}/${session}`;
    }
  }
  const unread = [...leftOut].find(([, load]) => load.status !== 'missing');
  return unread === undefined ? undefined : `maybe team ${unread[0]}, whose config does not read`;
}

/**
 * Why a bootstrap may not tie `folder` to a new team (security D1), or undefined: it takes only a git top-level or an
 * empty folder, and never the user home, a folder above it or a drive root, each of which would tie every untied
 * folder below it.
 */
async function unfitFolderOf(runtime: CliRuntime, folder: string): Promise<string | undefined> {
  const full = resolve(folder);
  const toHome = relative(full, resolve(runtime.userHome));
  if (dirname(full) === full || toHome === '' || (!isAbsolute(toHome) && !toHome.startsWith('..'))) {
    return `${full} is the user home, a folder above it or a drive root; create a team only in its project's folder`;
  }
  if ((await runtime.probe.kind(join(full, '.git'))) !== 'none' || (await runtime.files.list(full)).length === 0) {
    return undefined;
  }
  return `${full} is neither a git repository's top folder nor an empty folder; create a team only in its project's folder`;
}

/** The refusal of a bootstrap that made no team: what its run printed, so the model reads why. */
function unmadeReply(line: WriterTake, run: Omit<WriterResult, 'at'>): HookReply {
  const printed = [...run.stdout, ...run.stderr].join('\n');
  return refuse(`${KIT_NAME} sandbox writer ran ${line.command} outside the sandbox (exit ${run.code}) and bound this tab to no team. It printed:\n${printed}`);
}

/**
 * The writer's reply to a call in a folder tied to no team (security D4): undefined where it does not run or hands the
 * call back; a refusal for any teamrig line but the bootstrap, `team create` of a new top-level team on this folder.
 * The bootstrap runs once per call id, outside the sandbox; when it made the team, the hook binds this tab to the new
 * team's lead, the only binding the writer ever makes, keeps the run's result for that lead and rewrites the call to
 * read it. A team that already exists is refused before anything runs, and the run's `--new` refuses one made
 * meanwhile, so no tab binds itself to a team someone else made; the team is tied to the folder checked, which must be
 * a git top folder or empty (D1). A run that made none (a dry run, a refusal) is refused with what it printed, and
 * binds nothing.
 */
export async function sandboxBootstrapReplyOf(runtime: CliRuntime, event: HookEvent, deps: SandboxWriterDeps): Promise<HookReply | undefined> {
  const call = writerCallOf(runtime, event);
  const restriction = call === undefined ? undefined : await writerRestrictionOf(runtime, event);
  if (call === undefined || restriction === undefined) {
    return undefined;
  }
  const programs = programsOf(resolveKitHome(runtime.env, runtime.userHome));
  const line = lineOfReadings(call, (reading) => bootstrapLineOf(reading, call.dialect, programs));
  if (line.kind === 'pass') {
    return undefined;
  }
  if (line.kind === 'refuse') {
    return refuse(line.reason);
  }
  const kept = withId(call);
  const tab = event.session;
  if (kept === undefined || tab === undefined) {
    return refuse(writerRefusal(kept === undefined ? NO_ID : 'the host named no session for this tab to bind').reason);
  }
  const before = await openKit(runtime, line.team);
  if (before.load.status !== 'missing') {
    return (await keptBootstrap(runtime, before, kept, line, tab)) ?? refuse(writerRefusal(`team ${line.team} already exists; a tab bound to no team may only create a new one`).reason);
  }
  // The folder the guard set found tied to no team is the one the team is tied to (D1), never the host's project
  // folder team create would take by default; --new makes a team another process made meanwhile a refusal (D4).
  const boundTo = await teamBindingOf(runtime, tab);
  if (boundTo !== undefined) {
    return refuse(writerRefusal(`this tab is already bound to ${boundTo}; only a tab bound to no team may create a new team`).reason);
  }
  const folder = event.cwd ?? runtime.cwd;
  const unfit = await unfitFolderOf(runtime, folder);
  if (unfit !== undefined) {
    return refuse(writerRefusal(unfit).reason);
  }
  const pinned = writerRunOf(line, restriction, approvalOrderOf(runtime));
  if (!pinned.ok) {
    return pinned.reply;
  }
  if (handedBack(runtime)) {
    return undefined;
  }
  const run = await runWith(runtime, event, runtime.env, [...pinned.argv, '--new', '--project', folder], deps);
  const made = await openKit(runtime, line.team);
  if (run.code !== EXIT.ok || made.load.status !== 'loaded') {
    return unmadeReply(line, run);
  }
  const lead = made.load.config.roles.lead;
  await bindByEnv(inboxDepsOf(runtime, made.paths).marks, lead, tab, new Date(runtime.clock.now()));
  await new WriterResults(runtime.files, runtime.clock, resultsFolder(made.paths.state, lead)).write(kept.id, run);
  return rewriteTo(kept, line, lead);
}

/** A repeat of a bootstrap call that already made its team and bound this tab to its lead: the read of its kept result. */
async function keptBootstrap(runtime: CliRuntime, kit: Kit, call: ShellCall & { readonly id: string }, line: WriterTake, tab: string): Promise<HookReply | undefined> {
  if (kit.load.status !== 'loaded') {
    return undefined;
  }
  const lead = kit.load.config.roles.lead;
  const roster = await rosterOf(runtime, kit, kit.load.config);
  if ((await markedSessionOf(runtime, kit, roster, tab)) !== lead) {
    return undefined;
  }
  const stored = await new WriterResults(runtime.files, runtime.clock, resultsFolder(kit.paths.state, lead)).read(call.id);
  return stored === undefined ? undefined : rewriteTo(call, line, lead);
}
