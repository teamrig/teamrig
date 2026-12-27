import { isDefaultModel, isModel, launchModelProblem, launchOf, teamLaunchOf, type LaunchHost } from '../config/launch.ts';
import { LeadTree } from '../config/lead-tree.ts';
import type { AncestorRole } from '../config/roster.ts';
import { ownerAsk } from '../config/tree.ts';
import type { EffortLevel, KitConfig, LaunchConfig } from '../config/types.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { ID_PATTERN } from '../core/ids.ts';
import { formatUtcDay, parseUtcDay } from '../core/time.ts';
import type { Checked } from '../setup/team-create.ts';
import type { HireRecord } from './record.ts';

/**
 * The plan behind `hire`: a new session written into the team config within `hiring`'s policy. No count of hires
 * bounds it: the host's room bounds who is at the office (`hire --yes` checks it), the leader decides who is hired.
 * Pure: it takes the file's JSON and the config read from it, and returns the next JSON and the record to log, so
 * the command can preview before it writes. The new file is checked afterwards by the config parser every command
 * reads with (the id's and name's rules live there).
 */

const DAY_MS = 86_400_000;

export interface HireRequest {
  readonly id: string;
  /** Its display and Claude Code session name, when not its id. */
  readonly name?: string;
  readonly scope: string;
  readonly reason: string;
  readonly approvedBy?: string;
  /** Unset: left to the team's `open.model` when that is set, else the lead's own; for a burst, always the lead's. */
  readonly model?: string;
  /** Unset: as `model`, with `open.effort`. */
  readonly effort?: EffortLevel;
  /** `YYYY-MM-DD`; unset: `hiring.reviewDays` from now. */
  readonly reviewBy?: string;
  /** The `at` of the burst it is hired for, checked by `burstHireOf` (src/hiring/burst-hire.ts). */
  readonly burst?: number;
  /** The oversight role it is hired to hold (`hire --role`, T5477), written under `roles`; refused while another holds it. */
  readonly role?: AncestorRole;
  /** The session hiring it: the lead, or a sub-lead hiring into its own group. */
  readonly by: string;
  readonly now: number;
}

export interface HirePlan {
  /** The whole next config file. */
  readonly config: JsonRecord;
  readonly hire: HireRecord;
  /** Who leads the new session: the session that hired it, so a sub-lead's hire joins its group (T509). */
  readonly leader: string;
}

function recordAt(record: JsonRecord, key: string): JsonRecord {
  const value = record[key];
  return isRecord(value) ? value : {};
}

/** A review day given on the command line, `YYYY-MM-DD` (UTC), as written back; refused when it has passed. */
export function checkedReviewDay(text: string, now: number): Checked<string> {
  const day = parseUtcDay(text);
  if (day === undefined) {
    return { ok: false, problem: `the review day "${text}" is not a YYYY-MM-DD date` };
  }
  if (formatUtcDay(day) < formatUtcDay(new Date(now))) {
    return { ok: false, problem: `the review day ${text} has passed` };
  }
  return { ok: true, value: formatUtcDay(day) };
}

function reviewDayOf(request: HireRequest, config: KitConfig): Checked<string> {
  if (request.reviewBy === undefined) {
    return { ok: true, value: formatUtcDay(new Date(request.now + config.hiring.reviewDays * DAY_MS)) };
  }
  return checkedReviewDay(request.reviewBy, request.now);
}

/**
 * Why `by` may not hire, or undefined when it may: a lead hires, the team's lead or a sub-lead (T781), and a
 * sub-lead's hire joins its own group, so work it hires for never leaves the group (T509).
 */
export function hirerProblem(config: Pick<KitConfig, 'sessions' | 'roles' | 'leads'>, by: string): string | undefined {
  return new LeadTree(config).isLeader(by) ? undefined : `only a lead hires sessions: the lead (${config.roles.lead}), or a sub-lead into its own group`;
}

/** Whom the hirer asks for the owner's approval: a sub-lead its own leader, who takes it up; the lead {@link ownerAsk}. */
function approvalAsk(config: KitConfig, by: string): string {
  const leader = new LeadTree(config).leaderOf(by);
  return by === config.roles.lead || leader === undefined ? ownerAsk(config) : `${leader}, your leader, who takes it to the owner`;
}

/** The refusal under `hiring.policy`, or undefined when it allows this hire. */
function policyProblem(config: KitConfig, request: HireRequest): string | undefined {
  switch (config.hiring.policy) {
    case 'off':
      return 'hiring.policy is off: the team takes no hires by command';
    case 'owner':
      return request.approvedBy === undefined || request.approvedBy.trim() === ''
        ? `hiring.policy is owner: the owner approves each hire; ask ${approvalAsk(config, request.by)}, then pass --approved-by "<who>"`
        : undefined;
    case 'lead':
    case 'automatic':
      return undefined;
  }
}

/**
 * What a hire told neither way writes for one launch key: nothing where the team has a default, so a later change of
 * it reaches the session, else the lead's own value. A burst hire is held to the lead's (src/hiring/burst-hire.ts), so
 * it writes that where the team's differs.
 */
function unaskedValue<T extends string>(team: T | undefined, leads: T | undefined, burst: boolean): T | undefined {
  return team === undefined || (burst && team !== leads) ? leads : undefined;
}

/** The new session's `launch` entry: each flag as given, a key left out as `unaskedValue` has it. */
function hiredLaunch(config: KitConfig, request: HireRequest, leadDefault: LaunchConfig): Pick<LaunchConfig, 'model' | 'effort'> {
  const { lead } = config.roles;
  const leads = lead === undefined ? {} : launchOf(config, lead, leadDefault);
  const team = teamLaunchOf(config);
  const burst = request.burst !== undefined;
  const model = request.model ?? unaskedValue(team.model, leads.model, burst);
  const effort = request.effort ?? unaskedValue(team.effort, leads.effort, burst);
  // `default` says nothing the unset key does not, unless the team's model would fill that key.
  const unsaid = model === undefined || (isDefaultModel(model) && team.model === undefined);
  return { ...(unsaid ? {} : { model }), ...(effort === undefined ? {} : { effort }) };
}

/**
 * The new session written into `sessions`, `names` and `launch`, and its hire record; or why not. A sub-lead's hire is
 * also listed under it in `leads`, and a hire for an unheld oversight role (`role`) is written as its holder. Unless
 * told otherwise it launches on the team's default model and effort, or on the lead's own where the team sets none,
 * whoever hires it; a burst hire stays on the lead's. It gets no fixed daily budget: like any session,
 * its part of the team's daily budget follows its share and its queued work (src/budget/parts.ts).
 */
export function planHire(file: JsonRecord, config: KitConfig, request: HireRequest, host: LaunchHost): Checked<HirePlan> {
  const refusal = hirerProblem(config, request.by) ?? policyProblem(config, request);
  if (refusal !== undefined) {
    return { ok: false, problem: refusal };
  }
  if (request.scope.trim() === '' || request.reason.trim() === '') {
    return { ok: false, problem: 'a hire needs its job (--scope) and why it is needed (--reason)' };
  }
  if (!ID_PATTERN.test(request.id)) {
    return { ok: false, problem: `"${request.id}" is not a session id: a lowercase letter, then up to 31 lowercase letters, digits or -` };
  }
  if (config.sessions.includes(request.id)) {
    return { ok: false, problem: `${request.id} is already on the team` };
  }
  const holder = request.role === undefined ? undefined : config.roles[request.role];
  if (request.role !== undefined && holder !== undefined) {
    return { ok: false, problem: `roles.${request.role} is held by ${holder} already: hire without --role (no command frees or moves a role yet)` };
  }
  const sessions = file['sessions'];
  if (!Array.isArray(sessions)) {
    return { ok: false, problem: 'the config has no sessions list to add to' };
  }
  // The name's shape first, then whether this host runs it: a name of another provider's would not start.
  const modelProblem = request.model === undefined ? undefined : (isModel(request.model) ?? launchModelProblem({ model: request.model }, host));
  if (modelProblem !== undefined) {
    return { ok: false, problem: `--model ${request.model}: ${modelProblem}` };
  }
  const reviewBy = reviewDayOf(request, config);
  if (!reviewBy.ok) {
    return reviewBy;
  }
  const launch = hiredLaunch(config, request, host.leadDefault);
  const subLead = request.by === config.roles.lead ? undefined : request.by;
  const next: JsonRecord = {
    ...file,
    sessions: [...sessions, request.id],
    ...(request.name === undefined ? {} : { names: { ...recordAt(file, 'names'), [request.id]: request.name } }),
    launch: { ...recordAt(file, 'launch'), [request.id]: launch },
    ...(subLead === undefined ? {} : { leads: { ...recordAt(file, 'leads'), [subLead]: [...(config.leads[subLead] ?? []), request.id] } }),
    ...(request.role === undefined ? {} : { roles: { ...recordAt(file, 'roles'), [request.role]: request.id } }),
  };
  const hire: HireRecord = {
    kind: 'hire',
    session: request.id,
    scope: request.scope.trim(),
    reason: request.reason.trim(),
    ...(request.approvedBy === undefined ? {} : { approvedBy: request.approvedBy.trim() }),
    ...launch,
    reviewBy: reviewBy.value,
    ...(request.burst === undefined ? {} : { burst: request.burst }),
    by: request.by,
    at: request.now,
  };
  return { ok: true, value: { config: next, hire, leader: request.by } };
}
