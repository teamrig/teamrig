/**
 * The week trim over a team tree (T7480 design §7): the account's forecast is what the weekly limit counts, so the
 * saving the account needs is split over the tree's teams. A team over its share of the target gives first, in
 * proportion to how far over it is; a team inside its share gives only what the over-share teams cannot (they ran out
 * of tasks that may move); a team whose `budget.weekTrim` is `off` gives nothing, and its part falls on the others.
 * Pure: the caller reads each team's forecast, share and movable work.
 */

export interface TeamTrimInput {
  readonly team: string;
  /** The team's own forecast: its use so far plus its planned work, % of the weekly limit. */
  readonly forecastPct: number;
  /** The team's share of the target (`teamShareOf`), % of the weekly limit. */
  readonly sharePct: number;
  /** The most the team can move: the summed size of its tasks a trim may move, % of the weekly limit. */
  readonly movablePct: number;
  /** `budget.weekTrim` is `off` for the team: none of its tasks move. */
  readonly off: boolean;
}

export interface TeamTrimPart {
  readonly team: string;
  /** How far its forecast is over its share; 0 inside it. */
  readonly overrunPct: number;
  /** The saving it is asked to make, % of the weekly limit; 0 when it gives nothing. */
  readonly quotaPct: number;
}

export interface TrimSplit {
  /** One part per input team, in input order. */
  readonly parts: readonly TeamTrimPart[];
  /** What the `off` teams' overrun would have given, now on the others: the card says so. */
  readonly fromOffPct: number;
  /** What no team can give: the forecast stays this far over the target after every team moved all it may. */
  readonly uncoveredPct: number;
}

/** Shares below this are rounding, not saving. */
const EPSILON = 1e-9;

/**
 * The tree's need: how far its teams' forecasts together pass their shares together, an `off` team's included (its
 * overrun still counts on the account). The shares of every team on the account add up to its target, so with one
 * team this is the account's forecast less its target, and two trees on one account each trim their own overrun.
 */
export function treeNeedOf(teams: readonly TeamTrimInput[]): number {
  return Math.max(0, sum(teams.map((team) => team.forecastPct - team.sharePct)));
}

/** Splits the account's need (`needPct`: its forecast less its target) over the teams, as the design §7 orders. */
export function splitTrimNeed(needPct: number, teams: readonly TeamTrimInput[]): TrimSplit {
  const overrun = new Map(teams.map((team) => [team.team, Math.max(0, team.forecastPct - team.sharePct)]));
  const quota = new Map(teams.map((team) => [team.team, 0]));
  const totalOverrun = sum(teams.map((team) => overrun.get(team.team) ?? 0));
  const offOverrun = sum(teams.filter((team) => team.off).map((team) => overrun.get(team.team) ?? 0));
  const need = Math.max(0, needPct);
  const fromOffPct = totalOverrun > EPSILON ? (need * offOverrun) / totalOverrun : 0;
  const giving = teams.filter((team) => !team.off);
  const over = giving.filter((team) => (overrun.get(team.team) ?? 0) > EPSILON);
  let left = fillByWeight(need, over, (team) => overrun.get(team.team) ?? 0, quota);
  const inside = giving.filter((team) => !over.includes(team));
  left = fillByWeight(left, [...inside, ...over], (team) => team.movablePct - (quota.get(team.team) ?? 0), quota);
  return {
    parts: teams.map((team) => ({ team: team.team, overrunPct: overrun.get(team.team) ?? 0, quotaPct: quota.get(team.team) ?? 0 })),
    fromOffPct,
    uncoveredPct: left > EPSILON ? left : 0,
  };
}

/**
 * Gives `amount` to `teams` in proportion to `weightOf`, none past what it can still move; what a capped team cannot
 * take goes round again to the rest. Adds to `quota` and returns what is left once every team is full.
 */
function fillByWeight(amount: number, teams: readonly TeamTrimInput[], weightOf: (team: TeamTrimInput) => number, quota: Map<string, number>): number {
  let left = amount;
  let open = teams.filter((team) => roomOf(team, quota) > EPSILON && weightOf(team) > EPSILON);
  while (left > EPSILON && open.length > 0) {
    const weights = open.map((team) => weightOf(team));
    const total = sum(weights);
    let given = 0;
    open.forEach((team, index) => {
      const share = Math.min((left * (weights[index] ?? 0)) / total, roomOf(team, quota));
      quota.set(team.team, (quota.get(team.team) ?? 0) + share);
      given += share;
    });
    left -= given;
    open = open.filter((team) => roomOf(team, quota) > EPSILON);
  }
  return left;
}

function roomOf(team: TeamTrimInput, quota: ReadonlyMap<string, number>): number {
  return team.movablePct - (quota.get(team.team) ?? 0);
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
