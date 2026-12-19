import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Roster } from '../../config/roster.ts';
import { ownerAsk } from '../../config/tree.ts';
import type { BurstPolicy, KitConfig } from '../../config/types.ts';
import { KIT_NAME } from '../../core/home.ts';
import type { TimeZone } from '../../core/zone.ts';
import { DailyProfile } from '../../budget/active-time.ts';
import {
  activeBurst,
  BURST_KINDS,
  burstFloorOf,
  decideBurst,
  isBurst,
  isBurstKind,
  sessionsTodayPct,
  spareShareNote,
  surplusOf,
  type Burst,
  type BurstKind,
  type Surplus,
} from '../../budget/burst.ts';
import { BurstLog } from '../../budget/burst-log.ts';
import { BURST_COMMAND, burstText } from '../../budget/burst-lines.ts';
import { formatPct } from '../../budget/format.ts';
import type { TeamsOnAccount } from '../../budget/parts.ts';
import type { WeekReading } from '../../budget/week.ts';
import { cachedWork, WORK_CACHE_FILE } from '../../budget/work.ts';
import { HiringLog } from '../../hiring/log.ts';
import { activeHires, type HireRecord } from '../../hiring/record.ts';
import type { ProofState } from '../../owner-proof/state.ts';
import { ACTIVE_STATUSES } from '../../register/model.ts';
import { refuseUnlessPerson } from '../agent-run.ts';
import { teamsOnAccountOf } from '../account-teams.ts';
import { askSourcesOf } from '../tree-asks.ts';
import { loadTree } from '../tree.ts';
import { noPositionals, onePositional, requiredFlag, UsageError, type Flags, type ParsedArgs } from '../args.ts';
import { readBursts } from '../burst-reading.ts';
import { KitTreeGoals } from '../tree-goals.ts';
import { callerOf, listOf } from '../inputs.ts';
import { proveOwnerAct, proveRefusalText, teamProofState } from '../owner-proof-act.ts';
import { leadOnly, openTeamKit, requireConfig, rosterOf, sessionIdOf, teamZone, type Kit } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { pctFlag, timeFlag, usageReadingOf } from './budget.ts';
import { ownRegister } from './register.ts';

/**
 * `burst`: the lead's time-boxed scale-out onto helpers and hired sessions (src/budget/burst.ts). `burst`
 * shows the week's surplus, the burst in force and its hires, and changes nothing; `burst start` starts one
 * within `burst`'s policy and caps (without --yes it only shows it); `burst end` ends the one in force. A
 * burst spends more of the week, so only a person starts one, by command, and under `burst.policy` owner
 * only with the owner's approval, their key's proof once one is enrolled (T7419): the hooks only suggest one.
 */

const POLICY_TEXT: Readonly<Record<BurstPolicy, string>> = {
  off: 'the team takes no bursts',
  owner: 'the lead starts one once the owner approves it (--approved-by)',
  lead: 'the lead starts one within the caps',
};

/** burst.policy owner once an owner key is enrolled (owner.proof): the key's proof approves a burst, no typed name. */
const OWNER_KEY_POLICY_TEXT = 'the owner starts one in their own run (--yes), their key signing it';


/** A count flag: a whole number of 0 or more, or undefined when it is not given. */
function countFlag(flags: Flags, name: string): number | undefined {
  const text = flags.get(name);
  if (text === undefined) {
    return undefined;
  }
  const value = Number(text);
  if (text.trim() === '' || !Number.isInteger(value) || value < 0) {
    throw new UsageError(`--${name} "${text}" is not a whole number of 0 or more`);
  }
  return value;
}

function namesOf(roster: Roster, ids: readonly string[]): string[] {
  return ids.map((id) => roster.nameOf(id) ?? id);
}

/** The hires on the team made for this burst. */
function hiresFor(burst: Burst, hires: readonly HireRecord[], config: KitConfig): HireRecord[] {
  return hires.filter((hire) => hire.burst === burst.at && config.sessions.includes(hire.session));
}

/** The week's line, or why it is unknown. */
function weekStatusLine(week: WeekReading, zone: TimeZone): string {
  const { usedPct, window } = week;
  if (usedPct === undefined || window === undefined) {
    return `WEEK the week's use or reset is unknown, so no burst can be judged: run ${KIT_NAME} statusline install, or set budget.weeklyLimitW and budget.reset`;
  }
  return `WEEK ${formatPct(usedPct)} of the week used; the pace ends ${zone.weekdayMinute(new Date(window.paceEnd))}, the reset is ${zone.weekdayMinute(new Date(window.reset))}`;
}

/**
 * The team and the other teams on its account (src/cli/account-teams.ts `teamsOnAccountOf`), split by the roster, lifts
 * in force at the week's use and each session's queued work and asks as the hooks read them (`cachedWork`, with the asks
 * across the team tree, src/cli/tree-asks.ts).
 */
async function teamsOf(runtime: CliRuntime, kit: Kit, config: KitConfig, roster: Roster, now: number, usedPct: number | undefined): Promise<TeamsOnAccount> {
  const loaded = await loadTree(runtime);
  const { weights: work, awaited: asks } = await cachedWork(runtime.files, kit.paths.events, join(kit.paths.usage, WORK_CACHE_FILE), config.register.priorities, now, askSourcesOf(loaded, kit.paths.team));
  return teamsOnAccountOf(runtime, { team: kit.paths.team, config, usageDir: kit.paths.usage, ids: roster.ids, liftsPath: kit.paths.lifts, work, asks }, now, usedPct, loaded);
}

/** The week's surplus with the team's part of its spare (`surplusOf`); undefined while the week is unknown or has no rate yet. */
async function teamSurplusOf(runtime: CliRuntime, kit: Kit, config: KitConfig, roster: Roster, week: WeekReading, now: number): Promise<Surplus | undefined> {
  const { usedPct, window } = week;
  if (usedPct === undefined || window === undefined) {
    return undefined;
  }
  const teams = await teamsOf(runtime, kit, config, roster, now, usedPct);
  return surplusOf({ window, now, usedPct, targetPct: config.budget.targetPct, config: config.burst, teams, homePartPct: config.budget.homePartPct });
}

/** The surplus line: the team's part of the spare, and whether a surplus burst may start now. */
function surplusStatusLine(surplus: Surplus, config: KitConfig, zone: TimeZone): string {
  const projected = `about ${formatPct(surplus.sparePct)} of the week${spareShareNote(surplus)} projected unused at the pace end (budget.targetPct ${formatPct(config.budget.targetPct)})`;
  if (!surplus.open) {
    return `SURPLUS ${projected}; a surplus burst may start from ${zone.weekdayMinute(new Date(surplus.opensAt))} (burst.surplusHours ${config.burst.surplusHours} before the reset)`;
  }
  return surplus.worth
    ? `SURPLUS ${projected}: worth a surplus burst now`
    : `SURPLUS ${projected}: below burst.minSparePct (${formatPct(config.burst.minSparePct)}), so no surplus burst`;
}

/** What to run next: end the burst in force, else start one the week allows. */
function nextLine(config: KitConfig, inForce: Burst | undefined, surplus: Surplus | undefined, ownerKey: boolean): string | undefined {
  if (inForce !== undefined) {
    return `NEXT end it early: ${BURST_COMMAND} end --reason "<why>"`;
  }
  if (config.burst.policy === 'off') {
    return undefined;
  }
  const approval = config.burst.policy === 'owner' && !ownerKey ? ' --approved-by "<who>"' : '';
  if (surplus?.worth === true) {
    return `NEXT preview a surplus burst: ${BURST_COMMAND} start surplus --reason "<why>"${approval}`;
  }
  return `NEXT for work due by a time, preview a deadline burst: ${BURST_COMMAND} start deadline --task <ids> --by <time> --stop-pct <n> --reason "<why>"${approval}`;
}

/** `burst`: the policy, the week, its surplus, the burst in force and its hires; read-only. */
export async function burst(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const roster = await rosterOf(runtime, kit, config);
  const now = runtime.clock.now();
  const zone = teamZone(config, runtime);
  const { week, bySession } = await usageReadingOf(runtime, kit, config, roster);
  const { records } = await new BurstLog(runtime.files, kit.paths.bursts).read();
  const inForce = activeBurst(records, now, week.usedPct);
  const ownerKey = (await burstProofOf(runtime, kit, config)) !== undefined;
  const lines = [`POLICY burst.policy ${config.burst.policy}: ${ownerKey ? OWNER_KEY_POLICY_TEXT : POLICY_TEXT[config.burst.policy]}`, weekStatusLine(week, zone)];
  const surplus = await teamSurplusOf(runtime, kit, config, roster, week, now);
  if (surplus !== undefined) {
    lines.push(surplusStatusLine(surplus, config, zone));
  }
  if (inForce === undefined) {
    const last = records.filter(isBurst).at(-1);
    lines.push(last === undefined ? 'BURST none yet' : `BURST none in force; the last, a ${last.kind} burst, started ${zone.weekdayMinute(new Date(last.at))} (${last.reason})`);
  } else {
    const approved = inForce.approvedBy === undefined ? '' : `, approved by ${inForce.approvedBy}`;
    const floorPct = burstFloorOf(inForce, week, bySession, config.budget, now);
    lines.push(`BURST in force: ${burstText(inForce, namesOf(roster, inForce.sessions), zone, floorPct)}`);
    lines.push(`  started ${zone.weekdayMinute(new Date(inForce.at))} by ${roster.nameOf(inForce.by) ?? inForce.by}${approved}: ${inForce.reason}`);
    const hired = hiresFor(inForce, activeHires((await new HiringLog(runtime.files, kit.paths.hires).read()).records), config);
    if (hired.length > 0) {
      lines.push(`  its hires: ${namesOf(roster, hired.map((hire) => hire.session)).join(', ')} (${hired.length} of ${inForce.hires})`);
    }
  }
  const next = nextLine(config, inForce, surplus, ownerKey);
  if (next !== undefined) {
    lines.push(next);
  }
  lines.forEach((line) => runtime.out.stdout(line));
  return EXIT.ok;
}

function kindOf(args: ParsedArgs): BurstKind {
  const kind = onePositional(args, 'kind');
  if (!isBurstKind(kind)) {
    throw new UsageError(`"${kind}" is not a burst kind: ${BURST_KINDS.slice(0, -1).join(', ')} or ${BURST_KINDS.slice(-1).join('')}`);
  }
  return kind;
}

/** A deadline burst's tasks: each a task of the team still open. */
async function tasksOf(runtime: CliRuntime, text: string | undefined): Promise<{ readonly ids: string[]; readonly owners: string[] }> {
  if (text === undefined) {
    return { ids: [], owners: [] };
  }
  const ids = [...new Set(listOf('--task', text))];
  const { tasks } = (await ownRegister(runtime)).own.snapshot.state;
  const owners = ids.map((id) => {
    const task = tasks.get(id);
    if (task === undefined) {
      throw new RefusedError(`${id} is not a task of the team`);
    }
    if (!ACTIVE_STATUSES.includes(task.status)) {
      throw new RefusedError(`${id} is ${task.status}: a burst works on open tasks only`);
    }
    return task.owner;
  });
  return { ids, owners };
}

/**
 * A rush's goal: a goal the team's tasks may serve, its own or one of a team above it (`KitTreeGoals`), so a rush
 * never names a tag no task can carry. Undefined when --goal is absent; decideBurst refuses a rush without one.
 */
async function goalOf(runtime: CliRuntime, kit: Kit, config: KitConfig, text: string | undefined): Promise<string | undefined> {
  if (text === undefined) {
    return undefined;
  }
  const goal = text.trim();
  const known = await new KitTreeGoals(runtime, kit.paths, config).recorded();
  if (!known.has(goal)) {
    const tags = [...known].sort();
    throw new RefusedError(`"${goal}" is not a goal of the team${tags.length === 0 ? ': it has none yet' : `: ${tags.join(', ')}`}`);
  }
  return goal;
}

/**
 * The sessions a burst names: --sessions, else the whole team for a surplus or a rush, whose goal any session's task
 * may serve, and the tasks' owners for a deadline.
 */
function sessionsOf(roster: Roster, flags: Flags, kind: BurstKind, owners: readonly string[]): string[] {
  const text = flags.get('sessions');
  if (text !== undefined) {
    return [...new Set(listOf('--sessions', text).map((each) => sessionIdOf(roster, each)))];
  }
  return kind === 'deadline' ? [...new Set(owners)].filter((owner) => roster.ids.includes(owner)) : [...roster.ids];
}

/**
 * `burst start <surplus|deadline|rush> --reason "<why>" [--sessions <ids>] [--helpers <n>] [--hires <n>] [--stop-pct <n>]
 * [--by <time>] [--task <ids>] [--goal <tag>] [--approved-by "<who>"] [--yes]`: the lead only.
 */
export async function start(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const kind = kindOf(args);
  const { flags } = args;
  const reason = requiredFlag(flags, 'reason').trim();
  if (reason === '') {
    throw new UsageError('--reason needs a reason');
  }
  if (kind === 'surplus' && (flags.has('task') || flags.has('by'))) {
    throw new UsageError("--task and --by name a deadline burst's work: a surplus burst takes neither");
  }
  if (kind !== 'rush' && flags.has('goal')) {
    throw new UsageError('--goal names the goal a rush works: only a rush takes it');
  }
  if (kind === 'rush' && flags.has('task')) {
    throw new UsageError("--task names a deadline burst's work: a rush works its --goal's tasks");
  }
  const now = runtime.clock.now();
  const helpers = countFlag(flags, 'helpers');
  const hires = countFlag(flags, 'hires');
  const stopPct = pctFlag(flags, 'stop-pct');
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'write');
  const zone = teamZone(config, runtime);
  const deadline = timeFlag(flags, 'by', { nowMs: now, zone });
  const roster = await rosterOf(runtime, kit, config);
  const starter = await starterOf(args, runtime, kit, config, roster);
  const { by } = starter;
  const tasks = await tasksOf(runtime, flags.get('task'));
  const goal = await goalOf(runtime, kit, config, flags.get('goal'));
  const sessions = sessionsOf(roster, flags, kind, tasks.owners);
  const { week, bySession } = await usageReadingOf(runtime, kit, config, roster);
  const log = new BurstLog(runtime.files, kit.paths.bursts);
  const { records } = await log.read();
  const decision = decideBurst(
    { kind, sessions, helpers, hires, stopPct, deadline, tasks: tasks.ids, goal, reason, approvedBy: starter.approvedBy, by, now },
    {
      usedPct: week.usedPct,
      window: week.window,
      targetPct: config.budget.targetPct,
      homePartPct: config.budget.homePartPct,
      config: config.burst,
      active: activeBurst(records, now, week.usedPct),
      zone,
      profile: DailyProfile.ofQuietHours(config.budget.quietHours),
      sessionsTodayPct: sessionsTodayPct(sessions, week, bySession, now),
      teams: await teamsOf(runtime, kit, config, roster, now, week.usedPct),
      ownerAsk: ownerAsk(config),
    },
  );
  if (decision.kind === 'refused') {
    throw new RefusedError(decision.reason);
  }
  const started = decision.burst;
  const what = burstText(started, namesOf(roster, started.sessions), zone, started.dailyPct);
  const spend = `  the week is at ${formatPct(week.usedPct ?? 0)}; the burst may take it to ${formatPct(started.stopPct)} by ${zone.weekdayMinute(new Date(started.endsAt))} (budget.targetPct ${formatPct(config.budget.targetPct)})`;
  if (!args.switches.has('yes')) {
    const add = starter.kind === 'owner-key' ? "add --yes: the owner's key signs it" : 'add --yes to write';
    runtime.out.stdout(`PREVIEW ${what} Nothing written (${add}).`);
    runtime.out.stdout(spend);
    return EXIT.ok;
  }
  if (starter.kind === 'owner-key') {
    await proveStart(runtime, kit, config, starter.proof, started);
    // The gesture may take long: bursts written meanwhile were not what the owner's key signed against.
    if (!isDeepStrictEqual((await log.read()).records, records)) {
      throw new RefusedError("the bursts changed while the owner's key was asked; nothing written, run burst start again");
    }
  }
  await log.append(started);
  runtime.out.stdout(`STARTED ${what}${starter.kind === 'owner-key' ? " The owner's key signed it." : ''}`);
  runtime.out.stdout(spend);
  const hire = started.hires === 0 ? '' : `; hire for it: ${KIT_NAME} hire <id> --burst --scope "<its job>" --reason "<why>"`;
  runtime.out.stdout(`NEXT its sessions read it at their next turn; end it early: ${BURST_COMMAND} end --reason "<why>"${hire}`);
  if (starter.kind === 'session' && config.burst.policy === 'owner') {
    runtime.out.stdout(OFF_NOTE);
  }
  return EXIT.ok;
}

/** What a write under burst.policy owner prints while the owner proof is off: only a typed name approved the burst. */
export const OFF_NOTE =
  "NOTE no owner key is enrolled (owner.proof), so a typed --approved-by name approved this burst; once the owner enrols one, burst start --yes takes that key's proof in the owner's own run";

/** The approval a burst records when the owner's key signed it: the hires made for it inherit it (hire --burst). */
const OWNER_KEY_APPROVAL = "the owner's key";

/**
 * Who starts a burst. Under burst.policy owner with an owner key enrolled (owner.proof), the owner does, in their own
 * run, their key's proof approving it: a typed --approved-by name is no proof, and an agent's --yes is refused, since
 * a burst spends more of the week, an owner gate (T7419). The burst is the lead's, as one the lead starts. Otherwise
 * the lead starts it, with --approved-by under burst.policy owner.
 */
type Starter =
  | { readonly kind: 'session'; readonly by: string; readonly approvedBy: string | undefined }
  | { readonly kind: 'owner-key'; readonly by: string; readonly approvedBy: string; readonly proof: ProofState };

async function starterOf(args: ParsedArgs, runtime: CliRuntime, kit: Kit, config: KitConfig, roster: Roster): Promise<Starter> {
  const approvedBy = args.flags.get('approved-by');
  const proof = await burstProofOf(runtime, kit, config);
  if (proof === undefined) {
    return { kind: 'session', by: leadOnly(roster, callerOf(args.flags, runtime.env), 'starts a burst'), approvedBy };
  }
  if (approvedBy !== undefined) {
    throw new UsageError("an owner key is enrolled (owner.proof), so the owner's key approves a burst under burst.policy owner: drop --approved-by; the owner runs burst start --yes in their own terminal");
  }
  const lead = roster.holderOf('lead');
  if (lead === undefined) {
    throw new RefusedError('the team has no lead (roles.lead): a burst is the lead\'s, so none starts');
  }
  if (args.switches.has('yes')) {
    const command = `${BURST_COMMAND} start`;
    refuseUnlessPerson(
      runtime,
      command,
      (mark) => `a burst spends more of the week, an owner gate, so ${command} --yes is refused where an agent runs it (${mark} is set: an agent's tool call, a script it runs or a hook); the owner types it in their own terminal`,
    );
  }
  return { kind: 'owner-key', by: lead, approvedBy: OWNER_KEY_APPROVAL, proof };
}

/** The owner proof a burst start takes: under burst.policy owner once a key is enrolled, else none. */
async function burstProofOf(runtime: CliRuntime, kit: Kit, config: KitConfig): Promise<ProofState | undefined> {
  if (config.burst.policy !== 'owner') {
    return undefined;
  }
  const proof = await teamProofState(runtime, kit.paths, config);
  return proof.kind === 'off' ? undefined : proof;
}

async function proveStart(runtime: CliRuntime, kit: Kit, config: KitConfig, proof: ProofState, started: Burst): Promise<void> {
  const outcome = await proveOwnerAct(runtime, kit.paths, config, proof, { team: kit.paths.team, act: burstStartAct(started), commit: null, cardDigest: null });
  if (outcome.kind === 'refused') {
    throw new RefusedError(`${proveRefusalText(outcome.refusal)}; no burst started`);
  }
}

/**
 * The words of `burst start` the owner's key signs: the burst as decided, caps and end filled in, so the key signs what
 * starts rather than the flags typed; sessions by id, so a rename cannot shift it.
 */
export function burstStartAct(burst: Burst): readonly string[] {
  return [
    'burst',
    'start',
    burst.kind,
    '--reason',
    burst.reason,
    '--sessions',
    burst.sessions.join(','),
    '--helpers',
    String(burst.helpers),
    '--hires',
    String(burst.hires),
    '--stop-pct',
    String(burst.stopPct),
    '--ends',
    new Date(burst.endsAt).toISOString(),
    ...(burst.tasks.length === 0 ? [] : ['--task', burst.tasks.join(',')]),
    ...(burst.goal === undefined ? [] : ['--goal', burst.goal]),
  ];
}

/** `burst end --reason "<why>"`: the lead ends the burst in force; its sessions' daily budgets are the shared ones again. */
export async function end(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const caller = callerOf(args.flags, runtime.env);
  const reason = requiredFlag(args.flags, 'reason').trim();
  if (reason === '') {
    throw new UsageError('--reason needs a reason');
  }
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'write');
  const roster = await rosterOf(runtime, kit, config);
  const by = leadOnly(roster, caller, 'ends a burst');
  const now = runtime.clock.now();
  const { records, usedPct } = await readBursts(runtime, kit.paths, config.budget, now);
  const inForce = activeBurst(records, now, usedPct);
  if (inForce === undefined) {
    throw new RefusedError('no burst is in force: nothing to end');
  }
  await new BurstLog(runtime.files, kit.paths.bursts).append({ kind: 'end', burstAt: inForce.at, reason, by, at: now });
  runtime.out.stdout(`ENDED the ${inForce.kind} burst started ${teamZone(config, runtime).weekdayMinute(new Date(inForce.at))}: its sessions' daily budgets are the shared ones again`);
  const hired = hiresFor(inForce, activeHires((await new HiringLog(runtime.files, kit.paths.hires).read()).records), config);
  if (hired.length > 0) {
    runtime.out.stdout(`NEXT retire its hires: ${hired.map((each) => `${KIT_NAME} retire ${each.session}`).join('; ')}`);
  }
  return EXIT.ok;
}
