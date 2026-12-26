import type { BudgetConfig, BurstConfig } from '../config/types.ts';
import { MS_PER_HOUR } from '../core/time.ts';
import type { TimeZone } from '../core/zone.ts';
import { DailyProfile, type ActivityProfile } from './active-time.ts';
import type { Burst, BurstKind } from './burst-record.ts';
import { formatPct } from './format.ts';
import { spanAllowancePct, type WeekWindow } from './pace.ts';
import { teamShareOf, type TeamsOnAccount } from './parts.ts';
import type { UsageState } from './store.ts';
import { wSince, type WeekReading } from './week.ts';

/**
 * A burst: the lead's time-boxed scale-out of named sessions onto helpers and hired sessions, for one of
 * two reasons. `surplus`: the week would end with budget unused, measured as the share of the week
 * projected unused at the pace end at the week's mean rate so far; it starts only from `burst.surplusHours`
 * before the reset, once the team's part of it (`surplusOf`) is at least `burst.minSparePct`, and ends at
 * the pace end.
 * `deadline`: work the user needs by a time; it names its tasks and a stop %, and ends at the deadline or
 * the reset. `rush`: the team works one goal at full speed until a set time; it names the goal, an end and a
 * stop %, and while it is in force the team's config reads with its holds turned to report only
 * (src/budget/rush.ts `rushOverlay`), so nothing is written and nothing needs restoring when it ends.
 * Every burst ends at its stop % at the latest, never above `budget.targetPct`, so it never
 * spends the reserve. Only a person starts one, by command (`burst.policy`): it spends more of the week.
 * Pure: it takes the clock's now, the week and the caps. Its record, and which one is in force, is
 * src/budget/burst-record.ts.
 */

/** The week's projected surplus at one moment. */
export interface Surplus {
  /** The reset it is measured against, which names the week. */
  readonly reset: number;
  /** When a surplus burst may start, `burst.surplusHours` before the reset. */
  readonly opensAt: number;
  readonly paceEnd: number;
  /** The week's use at the pace end at this week's mean rate so far, in %. */
  readonly projectedPct: number;
  /**
   * The team's part (src/budget/parts.ts `teamShareOf`) of what that leaves of `budget.targetPct` unused, in %; 0 for
   * none. The teams on one account split it by weight, so no two leads plan a burst or a hire with the same spare.
   */
  readonly sparePct: number;
  /** All that the projection leaves unused on the account, in %, when other teams or homes share it; undefined for a team alone. */
  readonly accountSparePct: number | undefined;
  /** A surplus burst may start now: from `opensAt` until the pace end. */
  readonly open: boolean;
  /** Open, and the team's part is at least `burst.minSparePct`. */
  readonly worth: boolean;
}

export interface SurplusInput {
  readonly window: WeekWindow;
  readonly now: number;
  /** The account's use of the week, in %. */
  readonly usedPct: number;
  readonly targetPct: number;
  readonly config: Pick<BurstConfig, 'surplusHours' | 'minSparePct'>;
  /** The team and the other teams on its account, whose weights split the spare. */
  readonly teams: TeamsOnAccount;
  /** This home's part of what the account has left of the week, in % (`budget.homePartPct`): the teams split only that part of the spare. */
  readonly homePartPct: number;
}

/**
 * The week's surplus: the use so far, plus the week's mean rate so far (its use over the time since its
 * start) until the pace end, against the target, and the team's part of what that leaves in this home's part of the
 * week. The mean counts nights and quiet days alike, so it projects the account's own rhythm; undefined at the week's
 * very start, which has no rate yet.
 */
export function surplusOf(input: SurplusInput): Surplus | undefined {
  const { window, now, usedPct, targetPct, config, teams, homePartPct } = input;
  const elapsed = now - window.start;
  if (elapsed <= 0) {
    return undefined;
  }
  const projectedPct = usedPct + (usedPct / elapsed) * Math.max(0, window.paceEnd - now);
  const accountSparePct = Math.max(0, targetPct - projectedPct);
  // Another home of the account holds the rest of its spare, so no two homes plan a burst with the same points.
  const sparePct = teamShareOf((accountSparePct * homePartPct) / 100, teams.split, teams.others);
  const opensAt = window.reset - config.surplusHours * MS_PER_HOUR;
  const open = now >= opensAt && now < window.paceEnd;
  return {
    reset: window.reset,
    opensAt,
    paceEnd: window.paceEnd,
    projectedPct,
    sparePct,
    accountSparePct: teams.others.length === 0 && homePartPct >= 100 ? undefined : accountSparePct,
    open,
    worth: open && sparePct >= config.minSparePct,
  };
}

/** After the team's spare in a line: ", this team's part of the account's 3.0%," when other teams share it; '' for a team alone. */
export function spareShareNote(surplus: Pick<Surplus, 'accountSparePct'>): string {
  return surplus.accountSparePct === undefined ? '' : `, this team's part of the account's ${formatPct(surplus.accountSparePct)},`;
}

export interface BurstRequest {
  readonly kind: BurstKind;
  /** The sessions in it, already checked against the roster. */
  readonly sessions: readonly string[];
  /** Unset: `burst.maxHelpers`. */
  readonly helpers: number | undefined;
  /** Unset: none. */
  readonly hires: number | undefined;
  /** Unset: `budget.targetPct` for a surplus burst; a deadline burst needs one. */
  readonly stopPct: number | undefined;
  /** A deadline burst's deadline, or when a rush ends, epoch ms. */
  readonly deadline: number | undefined;
  readonly tasks: readonly string[];
  /** A rush's goal, already checked against the team's goals. */
  readonly goal: string | undefined;
  readonly reason: string;
  readonly approvedBy: string | undefined;
  readonly by: string;
  readonly now: number;
}

/** What a burst is judged against: the week now, the team's target and caps, and the burst running. */
export interface BurstContext {
  readonly usedPct: number | undefined;
  readonly window: WeekWindow | undefined;
  readonly targetPct: number;
  readonly config: BurstConfig;
  readonly active: Burst | undefined;
  /** The team's zone, which a refusal prints its times in. */
  readonly zone: TimeZone;
  /** The active time the pace counts, which a burst's floor is spread over. */
  readonly profile: ActivityProfile;
  /**
   * The requested sessions' use today inside the week, in % of the week; undefined while the week's limit is
   * unknown, when the start reading counts none, which lowers only the ceiling of a burst ending today.
   */
  readonly sessionsTodayPct: number | undefined;
  /** The team and the other teams on its account, which a surplus burst's spare is split among (`surplusOf`). */
  readonly teams: TeamsOnAccount;
  /** This home's part of what the account has left of the week, in % (`budget.homePartPct`), which bounds that spare. */
  readonly homePartPct: number;
  /** Whom the lead asks to approve a burst under `burst.policy` owner: the owner, or a child team's parent lead. */
  readonly ownerAsk: string;
}

export type BurstDecision = { readonly kind: 'burst'; readonly burst: Burst } | { readonly kind: 'refused'; readonly reason: string };

function refused(reason: string): BurstDecision {
  return { kind: 'refused', reason };
}

/** The refusal under `burst.policy`, or undefined when it allows a burst. */
function policyProblem(config: BurstConfig, approvedBy: string | undefined, ownerAsk: string): string | undefined {
  switch (config.policy) {
    case 'off':
      return 'burst.policy is off: the team takes no bursts';
    case 'owner':
      return approvedBy === undefined || approvedBy.trim() === ''
        ? `burst.policy is owner: a burst spends more of the week, so the owner approves each one; ask ${ownerAsk}, then pass --approved-by "<who>"`
        : undefined;
    case 'lead':
      return undefined;
  }
}

/** The refusal of the request's helpers and hires, or undefined when the caps allow them. */
function capsProblem(request: BurstRequest, config: BurstConfig): string | undefined {
  const helpers = request.helpers ?? config.maxHelpers;
  const hires = request.hires ?? 0;
  if (helpers > config.maxHelpers) {
    return `--helpers ${helpers} is above burst.maxHelpers (${config.maxHelpers})`;
  }
  if (hires > config.maxHires) {
    return `--hires ${hires} is above burst.maxHires (${config.maxHires})`;
  }
  // A rush adds its overlay and goal focus even with no helpers or hires, so only the other kinds need one.
  return request.kind !== 'rush' && helpers === 0 && hires === 0 ? 'a burst with no helpers and no hires adds nothing: give --helpers or --hires' : undefined;
}

/** When the burst ends at the latest, or why it cannot start. */
function endOf(request: BurstRequest, context: BurstContext, window: WeekWindow, usedPct: number): { readonly endsAt: number } | { readonly problem: string } {
  const { now } = request;
  if (request.kind === 'surplus') {
    const surplus = surplusOf({ window, now, usedPct, targetPct: context.targetPct, config: context.config, teams: context.teams, homePartPct: context.homePartPct });
    if (surplus === undefined || !surplus.open) {
      const from = context.zone.weekdayMinute(new Date(window.reset - context.config.surplusHours * MS_PER_HOUR));
      return { problem: `a surplus burst starts only from ${from} (burst.surplusHours ${context.config.surplusHours} before the reset) until the pace end` };
    }
    if (!surplus.worth) {
      return {
        problem:
          `only ${formatPct(surplus.sparePct)} of the week${spareShareNote(surplus)} is projected unused at the pace end, below burst.minSparePct ` +
          `(${formatPct(context.config.minSparePct)}): there is no surplus to spend`,
      };
    }
    return { endsAt: window.paceEnd };
  }
  if (request.deadline === undefined) {
    return { problem: request.kind === 'rush' ? 'a rush needs --by <time>: when it ends' : 'a deadline burst needs --by <time>: when its tasks are due' };
  }
  if (request.deadline <= now) {
    return { problem: `--by ${context.zone.minute(new Date(request.deadline))} has passed` };
  }
  if (request.kind === 'rush') {
    return request.goal === undefined ? { problem: 'a rush needs --goal <tag>: the goal the team works at full speed' } : { endsAt: Math.min(request.deadline, window.reset) };
  }
  if (request.tasks.length === 0) {
    return { problem: 'a deadline burst needs --task <ids>: the tasks due by --by' };
  }
  return { endsAt: Math.min(request.deadline, window.reset) };
}

/** The week as a burst's floor reads it now. */
export interface BurstPace {
  readonly window: WeekWindow;
  readonly now: number;
  /** The week's use now, in %. */
  readonly usedPct: number;
  /** The burst sessions' use today inside the week, in % of the week. */
  readonly todayPct: number;
  /** The active time the pace counts. */
  readonly profile: ActivityProfile;
}

/**
 * Each burst session's daily budget floor now, in % of the week, never a fixed number: the team's pace rule
 * (`spanAllowancePct`) over the burst, from what is left to its stop % spread over the active time to its end,
 * shared evenly by its sessions. Their spending ahead lowers it and spending less raises it, so a deadline burst
 * spends to its deadline, neither early nor short.
 */
export function burstFloorPct(burst: Pick<Burst, 'sessions' | 'stopPct' | 'endsAt'>, pace: BurstPace): number {
  const { window, ...reading } = pace;
  return spanAllowancePct({ ...reading, start: window.start, end: burst.endsAt, stopPct: burst.stopPct }) / Math.max(1, burst.sessions.length);
}

/**
 * The sessions' use today inside the week, in % of the week at today's rate (`WeekReading.todayWPerPct`); undefined
 * while the week's limit is unknown.
 */
export function sessionsTodayPct(
  sessions: readonly string[],
  week: Pick<WeekReading, 'todayWPerPct' | 'todayFrom'>,
  states: ReadonlyMap<string, UsageState>,
  now: number,
): number | undefined {
  return week.todayWPerPct === undefined ? undefined : wSince(sessions.flatMap((id) => states.get(id) ?? []), week.todayFrom, now) / week.todayWPerPct;
}

/**
 * The burst's floor now (`burstFloorPct`), read from the week and its sessions' usage stores; its start reading
 * (`dailyPct`) while the week's window, use or limit is unknown, as nothing newer can be read.
 */
export function burstFloorOf(
  burst: Burst,
  week: Pick<WeekReading, 'window' | 'usedPct' | 'todayWPerPct' | 'todayFrom'>,
  states: ReadonlyMap<string, UsageState>,
  budget: Pick<BudgetConfig, 'quietHours'>,
  now: number,
): number {
  const { window, usedPct } = week;
  const todayPct = sessionsTodayPct(burst.sessions, week, states, now);
  if (window === undefined || usedPct === undefined || todayPct === undefined) {
    return burst.dailyPct;
  }
  return burstFloorPct(burst, { window, now, usedPct, todayPct, profile: DailyProfile.ofQuietHours(budget.quietHours) });
}

/** A session's place in the burst in force: the burst, and its floor now (`burstFloorOf`). */
export interface InBurst {
  readonly burst: Burst;
  readonly floorPct: number;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Whether the burst may start, and its record. */
export function decideBurst(request: BurstRequest, context: BurstContext): BurstDecision {
  const { config, active, targetPct, usedPct, window } = context;
  const policy = policyProblem(config, request.approvedBy, context.ownerAsk);
  if (policy !== undefined) {
    return refused(policy);
  }
  if (request.reason.trim() === '') {
    return refused('a burst needs --reason "<why>"');
  }
  if (active !== undefined) {
    return refused(`a ${active.kind} burst runs until ${context.zone.weekdayMinute(new Date(active.endsAt))} or ${formatPct(active.stopPct)} of the week; end it first: teamrig burst end --reason "<why>"`);
  }
  if (request.sessions.length === 0) {
    return refused('a burst needs at least one session');
  }
  const caps = capsProblem(request, config);
  if (caps !== undefined) {
    return refused(caps);
  }
  if (usedPct === undefined || window === undefined) {
    return refused("the week's use or reset is unknown, so the burst cannot be judged: run teamrig statusline install, or set budget.weeklyLimitW and budget.reset");
  }
  if (request.kind !== 'surplus' && request.stopPct === undefined) {
    return refused(`a ${request.kind === 'rush' ? 'rush' : 'deadline burst'} needs --stop-pct <n>: the share of the week, in %, at which it ends`);
  }
  const stopPct = request.stopPct ?? targetPct;
  if (stopPct > targetPct) {
    return refused(`--stop-pct ${stopPct} is above budget.targetPct (${targetPct}): a burst never spends the reserve`);
  }
  if (usedPct >= stopPct) {
    return refused(`the week is at ${formatPct(usedPct)}, already at or past the stop % ${stopPct}`);
  }
  const end = endOf(request, context, window, usedPct);
  if ('problem' in end) {
    return refused(end.problem);
  }
  const approvedBy = request.approvedBy?.trim();
  return {
    kind: 'burst',
    burst: {
      kind: request.kind,
      sessions: request.sessions,
      helpers: request.helpers ?? config.maxHelpers,
      hires: request.hires ?? 0,
      dailyPct: round2(
        burstFloorPct(
          { sessions: request.sessions, stopPct, endsAt: end.endsAt },
          { window, now: request.now, usedPct, todayPct: context.sessionsTodayPct ?? 0, profile: context.profile },
        ),
      ),
      stopPct,
      endsAt: end.endsAt,
      tasks: request.kind === 'deadline' ? request.tasks : [],
      ...(request.kind === 'deadline' && request.deadline !== undefined ? { deadline: request.deadline } : {}),
      ...(request.kind === 'rush' && request.goal !== undefined ? { goal: request.goal } : {}),
      reason: request.reason.trim(),
      ...(approvedBy === undefined || approvedBy === '' ? {} : { approvedBy }),
      by: request.by,
      at: request.now,
    },
  };
}

/** A session's daily budget with the burst: at least the floor (`burstFloorOf`) for a session in it, else the shared one. */
export function withBurst(shared: number | undefined, floorPct: number | undefined): number | undefined {
  return floorPct === undefined ? shared : Math.max(shared ?? 0, floorPct);
}
