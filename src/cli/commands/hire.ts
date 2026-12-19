import { isDeepStrictEqual } from 'node:util';
import { describeLaunch } from '../../config/launch.ts';
import type { Roster } from '../../config/roster.ts';
import { describeNameClash, teamNodeOf } from '../../config/tree.ts';
import { EFFORT_LEVELS, isEffortLevel, type EffortLevel, type IdleMode, type KitConfig } from '../../config/types.ts';
import { activeBurst } from '../../budget/burst.ts';
import { KIT_NAME } from '../../core/home.ts';
import { burstHireOf } from '../../hiring/burst-hire.ts';
import { planKeep } from '../../hiring/keep.ts';
import { HiringLog } from '../../hiring/log.ts';
import { activeHires, retiredSessions, type HireRecord, type HiringRecord, type RetireRecord } from '../../hiring/record.ts';
import { isOversightWord, OVERSIGHT_ROLES, OVERSIGHT_WORDS, type OversightRole } from '../../hiring/oversight.ts';
import { hirerProblem, planHire, type HirePlan, type HireRequest } from '../../hiring/plan.ts';
import type { ProofState } from '../../owner-proof/state.ts';
import type { ResumeVerdict } from '../../hiring/rehire.ts';
import type { TimeZone } from '../../core/zone.ts';
import { noRoomText } from '../../sessions/headroom.ts';
import { homeCloseOf, SessionLog } from '../../sessions/log.ts';
import { refuseUnlessPerson } from '../agent-run.ts';
import { onePositional, requiredFlag, UsageError, type Flags, type ParsedArgs } from '../args.ts';
import { readBursts } from '../burst-reading.ts';
import { hostNameOf, launchHostOf, leadLaunchOf } from '../host.ts';
import { headroomOf } from '../headroom.ts';
import { callerOf } from '../inputs.ts';
import { checkedNextConfig, configFileJson, configLockOf, findTeam, openKit, requireConfig, rosterOf, sessionIdOf, teamZone, type Kit } from '../kit.ts';
import { proveOwnerAct, proveRefusalText, teamProofState } from '../owner-proof-act.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { loadTree } from '../tree.ts';
import { freshOpenOf, resumeVerdictOf } from './rehire.ts';
import { sessionProjectOf } from './setup.ts';

/**
 * `hire`: a lead adds a worker it is sure the team needs within `hiring`'s policy: the team's lead, or a
 * sub-lead, whose hire joins its own group (T509). Without
 * --yes it only shows the hire; with it, the old config is kept in the backups folder, the hire is
 * logged in the hire log, then the session and its launch are written to the config. A hire gets no fixed daily
 * budget: its part of the team's follows its share and queued work, like any session's.
 * A retired id is hired back: it shows the retire and its handover, and whether its last host session
 * can be resumed (`open --resume`) or it opens fresh on that handover. With --burst it is a hire for the burst in
 * force, within the burst's hires and on the lead's model and effort (src/hiring/burst-hire.ts).
 * With no room on the host for one more session (`open.headroom`) it is hired home (T1364): a home close in the session
 * log (src/sessions/log.ts) keeps it closed until the idle pass opens it once it has work and the host has room, or
 * `open` does; the preview says so.
 * On a hired session already on the team, `--review <day> --reason` keeps it to that new review day instead, which
 * clears its REVIEW-DUE (src/hiring/keep.ts): only the hire log changes, so it takes no room check.
 * Under `hiring.policy` owner once the owner has enrolled a key (owner.proof), a typed --approved-by name is no proof:
 * --yes runs only in the person's own run and the owner's key signs the hire (T7420), as burst start (T7419). A keep
 * adds no session, so it takes no key.
 */

/** The backup name of a config before `hire` changed it. */
export const HIRE_BACKUP_NAME = 'config.hire';

function effortFlag(flags: Flags): EffortLevel | undefined {
  const text = flags.get('effort');
  if (text !== undefined && !isEffortLevel(text)) {
    throw new UsageError(`--effort "${text}" is not one of ${EFFORT_LEVELS.join(', ')}`);
  }
  return text;
}

/** The oversight role `--role` names (T5477), whose brief fills an unset --scope and --reason. */
function roleFlag(flags: Flags): OversightRole | undefined {
  const text = flags.get('role');
  if (text === undefined) {
    return undefined;
  }
  if (!isOversightWord(text)) {
    throw new UsageError(`--role "${text}" is not one of ${OVERSIGHT_WORDS.join(', ')}`);
  }
  return OVERSIGHT_ROLES[text];
}

/** The request the command line makes, by the caller, at the clock's now. */
function requestOf(args: ParsedArgs, runtime: CliRuntime, id: string, by: string): HireRequest {
  const { flags } = args;
  const name = flags.get('name');
  const model = flags.get('model');
  const reviewBy = flags.get('review');
  const approvedBy = flags.get('approved-by');
  const effort = effortFlag(flags);
  const oversight = roleFlag(flags);
  return {
    id,
    scope: oversight === undefined ? requiredFlag(flags, 'scope') : (flags.get('scope') ?? oversight.brief),
    reason: oversight === undefined ? requiredFlag(flags, 'reason') : (flags.get('reason') ?? `the team has no ${oversight.title} (roles.${oversight.role})`),
    ...(oversight === undefined ? {} : { role: oversight.role }),
    ...(name === undefined ? {} : { name }),
    ...(model === undefined ? {} : { model }),
    ...(reviewBy === undefined ? {} : { reviewBy }),
    ...(approvedBy === undefined ? {} : { approvedBy }),
    ...(effort === undefined ? {} : { effort }),
    by,
    now: runtime.clock.now(),
  };
}

/** The request tied to the burst in force, for `hire --burst`; refused when the burst takes no such hire. */
async function burstRequestOf(runtime: CliRuntime, kit: Kit, config: KitConfig, request: HireRequest, active: readonly HireRecord[]): Promise<HireRequest> {
  const { records, usedPct } = await readBursts(runtime, kit.paths, config.budget, request.now);
  const checked = burstHireOf(request, activeBurst(records, request.now, usedPct), active, config, leadLaunchOf(runtime));
  if (!checked.ok) {
    throw new RefusedError(checked.problem);
  }
  return checked.value;
}

/** Refuses a name another team's session already has: Claude Code session names are machine-wide. */
async function refuseNameClash(runtime: CliRuntime, team: string, id: string, next: KitConfig, roster: Roster): Promise<void> {
  const { tree } = await loadTree(runtime);
  const clash = tree
    .with(teamNodeOf(team, next, roster))
    .nameClashesOf(team)
    .find((found) => found.holders.some((holder) => holder.team === team && holder.id === id));
  if (clash !== undefined) {
    throw new RefusedError(`nothing written: ${describeNameClash(clash, KIT_NAME)}`);
  }
}

/** A hire of a retired id: the retire it comes back from, the AI CLI it resumes in by name, and whether its last session there resumes. */
interface Rehire {
  readonly from: RetireRecord;
  readonly host: string;
  readonly verdict: ResumeVerdict;
}

/** A rehire's lines: the retire it comes back from (its day on the team's clock), its handover, and whether its last host session resumes. */
function rehireLines({ from, host, verdict }: Rehire, zone: TimeZone): string[] {
  const left = from.handover === undefined ? `it left no handover${from.noHandover === undefined ? '' : `: ${from.noHandover}`}` : `its handover: ${from.handover}`;
  const resume = verdict.kind === 'resume' ? `its last ${host} session can be resumed: ${verdict.detail}` : `it opens fresh (not resumed: ${verdict.detail})`;
  return [`REHIRE ${from.session} retired ${zone.day(new Date(from.at))} (${from.reason}); ${left}`, `  ${resume}`];
}

/** How to open the session once hired: a rehire resumes or opens fresh, as measured. */
function openStepOf(id: string, rehire: Rehire | undefined): string {
  const fresh = `${KIT_NAME} open ${id}`;
  if (rehire === undefined) {
    return `open it: ${fresh}`;
  }
  if (rehire.verdict.kind === 'resume') {
    return `resume its last ${rehire.host} session: ${fresh} --resume, or ${freshOpenOf(rehire.from)}: ${fresh}`;
  }
  return `${freshOpenOf(rehire.from)}: ${fresh}`;
}

/** When it opens: now, or, hired home, once the host has room, by the idle pass when it is on and work is handed to it. */
function whenOpensOf(id: string, rehire: Rehire | undefined, home: boolean, idle: IdleMode): string {
  const step = openStepOf(id, rehire);
  if (!home) {
    return `then ${step}`;
  }
  const byHand = `once the host has room, ${step}`;
  return idle === 'on' ? `the idle pass opens it once it has work and the host has room; or, ${byHand}` : byHand;
}

/** The flags a keep refuses: it changes only the review day, the job and launch stay as hired. */
const HIRE_ONLY_FLAGS = ['scope', 'role', 'name', 'model', 'effort', 'approved-by'] as const;

/** What `hire --yes` prints under hiring.policy owner while the owner proof is off: only a typed name approved the hire. */
export const OFF_NOTE =
  "NOTE no owner key is enrolled (owner.proof), so a typed --approved-by name approved this hire; once the owner enrols one, hire --yes takes that key's proof in the owner's own run";

/** The approval a hire records when the owner's key signed it. */
export const OWNER_KEY_APPROVAL = "the owner's key";

/**
 * The words of `hire` the owner's key signs: the hire as planned, review day and launch filled in, so the key signs
 * what is written rather than the flags typed; the hirer by session id, so a rename cannot shift it.
 */
export function hireAct(request: Pick<HireRequest, 'name' | 'role'>, record: HireRecord): readonly string[] {
  return [
    'hire',
    record.session,
    '--scope',
    record.scope,
    '--reason',
    record.reason,
    ...(request.role === undefined ? [] : ['--role', request.role]),
    ...(request.name === undefined ? [] : ['--name', request.name]),
    ...(record.model === undefined ? [] : ['--model', record.model]),
    ...(record.effort === undefined ? [] : ['--effort', record.effort]),
    '--review',
    record.reviewBy,
    ...(record.burst === undefined ? [] : ['--burst', new Date(record.burst).toISOString()]),
    '--session',
    record.by,
  ];
}

/**
 * The owner proof a hire takes: under hiring.policy owner once a key is enrolled (owner.proof), else none. A hire adds
 * a session, a resource the owner gates, so a typed --approved-by name is no proof then; a burst's typed approver
 * neither, so a burst hire takes the key too.
 */
async function hireProofOf(runtime: CliRuntime, kit: Kit, config: KitConfig): Promise<ProofState | undefined> {
  if (config.hiring.policy !== 'owner') {
    return undefined;
  }
  const proof = await teamProofState(runtime, kit.paths, config);
  return proof.kind === 'off' ? undefined : proof;
}

/** A hire planned on one read of the hire log and the config file. */
interface PlannedHire {
  readonly request: HireRequest;
  readonly plan: HirePlan;
  readonly nextRoster: Roster;
  readonly records: readonly HiringRecord[];
  readonly skipped: number;
  /** The words the owner's key signs for it. */
  readonly act: readonly string[];
  /** The config file's sessions it was planned on. */
  readonly sessions: unknown;
}

/** The inputs of one hire, read again for each plan. */
interface HireInputs {
  readonly runtime: CliRuntime;
  readonly kit: Kit;
  readonly config: KitConfig;
  readonly log: HiringLog;
  readonly asked: HireRequest;
  readonly burst: boolean;
}

/** Plans the hire on the hire log and the config file as they are now; refused when the plan or the name is. */
async function plannedHire({ runtime, kit, config, log, asked, burst }: HireInputs): Promise<PlannedHire> {
  const { records, skipped } = await log.read();
  const request = burst ? await burstRequestOf(runtime, kit, config, asked, activeHires(records)) : asked;
  const file = await configFileJson(runtime, kit.load.path);
  const plan = planHire(file, config, request, launchHostOf(runtime));
  if (!plan.ok) {
    throw new RefusedError(plan.problem);
  }
  const next = checkedNextConfig(plan.value.config, runtime.userHome);
  const nextRoster = await rosterOf(runtime, kit, next);
  await refuseNameClash(runtime, kit.paths.team, request.id, next, nextRoster);
  return { request, plan: plan.value, nextRoster, records, skipped, act: hireAct(request, plan.value.hire), sessions: file['sessions'] };
}

/**
 * Under hiring.policy owner with a key enrolled, --yes runs only in the person's own run, and the owner's key signs the
 * hire before anything is written. The gesture runs outside the config lock, as the owner may take long; the caller
 * plans again under it and refuses a hire or team that changed meanwhile, since the key signed the hire it was shown.
 */
async function proveHire(inputs: HireInputs, proof: ProofState): Promise<PlannedHire> {
  const { runtime, kit, config } = inputs;
  const shown = await plannedHire(inputs);
  const outcome = await proveOwnerAct(runtime, kit.paths, config, proof, { team: kit.paths.team, act: shown.act, commit: null, cardDigest: null });
  if (outcome.kind === 'refused') {
    throw new RefusedError(`${proveRefusalText(outcome.refusal)}; nothing written`);
  }
  return shown;
}

/** `hire <id> --review <YYYY-MM-DD> --reason "<why>" [--yes]` on a session already on the team: keep its hire. */
async function keep(args: ParsedArgs, runtime: CliRuntime, kit: Kit, config: KitConfig, id: string, by: string): Promise<ExitCode> {
  const { flags } = args;
  const reviewBy = flags.get('review');
  if (reviewBy === undefined) {
    throw new RefusedError(`${id} is already on the team: a hired session is kept with --review <YYYY-MM-DD> --reason "<why>"`);
  }
  const extra = HIRE_ONLY_FLAGS.find((flag) => flags.has(flag)) ?? (args.switches.has('burst') ? 'burst' : undefined);
  if (extra !== undefined) {
    throw new UsageError(`--${extra}: a keep of ${id} changes only its review day`);
  }
  const reason = requiredFlag(flags, 'reason');
  const { files, clock } = runtime;
  const log = new HiringLog(files, kit.paths.hires);
  return configLockOf(runtime, kit, config).run(async () => {
    const { records, skipped } = await log.read();
    const plan = planKeep(config, activeHires(records), { id, reviewBy, reason, by, now: clock.now() });
    if (!plan.ok) {
      throw new RefusedError(plan.problem);
    }
    const { keep: record, hire: kept } = plan.value;
    const what = `${id} on the team, review by ${record.reviewBy} (was ${kept.reviewBy})`;
    if (skipped > 0) {
      runtime.out.stdout(`NOTE ${skipped} damaged or newer line(s) in ${log.path} were skipped, so its review day may read older than logged`);
    }
    if (!args.switches.has('yes')) {
      runtime.out.stdout(`PREVIEW keep ${what}: "${record.reason}"; nothing written (add --yes to write)`);
      return EXIT.ok;
    }
    await log.append(record);
    runtime.out.stdout(`KEPT ${what}`);
    return EXIT.ok;
  });
}

/**
 * `hire <id> --scope "<its job>" --reason "<why>" [--name] [--model] [--effort] [--review] [--approved-by] [--burst] [--yes]`;
 * on a session already on the team, a keep.
 */
export async function hire(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const caller = callerOf(args.flags, runtime.env);
  const found = await findTeam(runtime);
  const kit = await openKit(runtime, found.team);
  const config = requireConfig(kit, runtime, 'write');
  const roster = await rosterOf(runtime, kit, config);
  const by = sessionIdOf(roster, caller);
  const id = onePositional(args, 'id');
  if (config.sessions.includes(id)) {
    return keep(args, runtime, kit, config, id, by);
  }
  const refusal = hirerProblem(config, by);
  if (refusal !== undefined) {
    throw new RefusedError(refusal);
  }
  const proof = await hireProofOf(runtime, kit, config);
  if (proof !== undefined && args.flags.has('approved-by')) {
    throw new UsageError("an owner key is enrolled (owner.proof), so the owner's key approves a hire under hiring.policy owner: drop --approved-by; the owner runs hire --yes in their own terminal");
  }
  const yes = args.switches.has('yes');
  const command = `${KIT_NAME} hire`;
  if (yes && proof !== undefined) {
    refuseUnlessPerson(
      runtime,
      command,
      (mark) => `a hire adds a session, an owner gate under hiring.policy owner, so ${command} --yes is refused where an agent runs it (${mark} is set: an agent's tool call, a script it runs or a hook); the owner types it in their own terminal with --session <the hiring lead>`,
    );
  }
  const typed = requestOf(args, runtime, id, by);
  const asked = proof === undefined ? typed : { ...typed, approvedBy: OWNER_KEY_APPROVAL };
  // Outside the hire lock: listing the host's processes takes about a second.
  const headroom = await headroomOf(runtime, kit.paths, config, roster.ids);
  const { files } = runtime;
  const inputs: HireInputs = { runtime, kit, config, log: new HiringLog(files, kit.paths.hires), asked, burst: args.switches.has('burst') };
  const signed = yes && proof !== undefined ? await proveHire(inputs, proof) : undefined;
  return configLockOf(runtime, kit, config).run(async (writer) => {
    const planned = await plannedHire(inputs);
    if (signed !== undefined && (!isDeepStrictEqual(planned.act, signed.act) || !isDeepStrictEqual(planned.sessions, signed.sessions))) {
      throw new RefusedError("the hire or the team changed while the owner's key was asked; nothing written, run hire again");
    }
    const { request, plan, nextRoster, records, skipped } = planned;
    const { log } = inputs;
    const { hire: record, leader } = plan;
    const ledBy = leader === config.roles.lead ? '' : `, led by ${nextRoster.nameOf(leader) ?? leader}`;
    const what = `${record.session} (name ${nextRoster.nameOf(record.session) ?? record.session}) for "${record.scope}"${ledBy}: ${describeLaunch(record)}, review by ${record.reviewBy}${record.burst === undefined ? '' : `, for the burst started ${teamZone(config, runtime).weekdayMinute(new Date(record.burst))}`}`;
    const from = retiredSessions(records).find((record) => record.session === request.id);
    // Measured before anything is written, so the preview shows it too.
    const rehire: Rehire | undefined =
      from === undefined ? undefined : { from, host: hostNameOf(runtime), verdict: await resumeVerdictOf(runtime, kit.paths, config.hiring, request.id, await sessionProjectOf(runtime, config, request.id, undefined, found.from)) };
    const rehireText = rehire === undefined ? [] : rehireLines(rehire, teamZone(config, runtime));
    if (skipped > 0) {
      runtime.out.stdout(`NOTE ${skipped} damaged or newer line(s) in ${log.path} were skipped, so a burst's hires may count too few`);
    }
    const home = headroom.short.length > 0;
    const noRoom = noRoomText(`open ${request.id}`, headroom);
    if (!yes) {
      const add = proof === undefined ? 'add --yes to write' : "add --yes: the owner's key signs it";
      runtime.out.stdout(`PREVIEW hire ${what}; nothing written (${add})`);
      rehireText.forEach((line) => runtime.out.stdout(line));
      if (home) {
        runtime.out.stdout(`NOTE ${noRoom}; with --yes it is hired home, closed until there is room`);
      }
      return EXIT.ok;
    }
    // The log first: a hire logged for a session the config does not hold counts toward no burst's hires.
    await log.append(record);
    const backup = await writer.write(plan.config, HIRE_BACKUP_NAME);
    // After the config: a home close of a session the config does not hold keeps nothing closed.
    if (home) {
      await new SessionLog(files, kit.paths.sessionLog).append(homeCloseOf(record.session, by, new Date(request.now).toISOString()));
    }
    const signedBy = signed === undefined ? '' : ", signed by the owner's key";
    runtime.out.stdout(`HIRED ${what}${home ? ', home until the host has room' : ''}${signedBy}; the old config is at ${backup}`);
    rehireText.forEach((line) => runtime.out.stdout(line));
    if (home) {
      runtime.out.stdout(`NOTE ${noRoom}`);
    }
    const opens = whenOpensOf(record.session, rehire, home, config.open.idle.mode);
    runtime.out.stdout(`NEXT give it its first task: ${KIT_NAME} add --owner ${record.session} --title "<task>" --description "<what and why>" --session ${by}; ${opens}`);
    if (signed === undefined && config.hiring.policy === 'owner') {
      runtime.out.stdout(OFF_NOTE);
    }
    return EXIT.ok;
  });
}
