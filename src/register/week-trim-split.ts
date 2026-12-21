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

/** One team's place in the split: its overrun, fixed, and the quota the split builds up. */
interface TrimEntry {
  readonly input: TeamTrimInput;
  readonly overrunPct: number;
  quotaPct: number;
}

/** Splits the account's need (`needPct`: its forecast less its target) over the teams, as the design §7 orders. */
export function splitTrimNeed(needPct: number, teams: readonly TeamTrimInput[]): TrimSplit {
  const entries: TrimEntry[] = teams.map((input) => ({ input, overrunPct: Math.max(0, input.forecastPct - input.sharePct), quotaPct: 0 }));
  const totalOverrun = sum(entries.map((entry) => entry.overrunPct));
  const offOverrun = sum(entries.filter((entry) => entry.input.off).map((entry) => entry.overrunPct));
  const need = Math.max(0, needPct);
  const fromOffPct = totalOverrun > EPSILON ? (need * offOverrun) / totalOverrun : 0;
  const giving = entries.filter((entry) => !entry.input.off);
  const over = giving.filter((entry) => entry.overrunPct > EPSILON);
  let left = fillByWeight(need, over, (entry) => entry.overrunPct);
  const inside = giving.filter((entry) => !over.includes(entry));
  left = fillByWeight(left, [...inside, ...over], roomOf);
  return {
    parts: entries.map((entry) => ({ team: entry.input.team, overrunPct: entry.overrunPct, quotaPct: entry.quotaPct })),
    fromOffPct,
    uncoveredPct: left > EPSILON ? left : 0,
  };
}

/**
 * Gives `amount` to `entries` in proportion to `weightOf`, none past what it can still move; what a capped team cannot
 * take goes round again to the rest. Adds to each entry's quota and returns what is left once every team is full.
 */
function fillByWeight(amount: number, entries: readonly TrimEntry[], weightOf: (entry: TrimEntry) => number): number {
  let left = amount;
  let open = entries.filter((entry) => roomOf(entry) > EPSILON && weightOf(entry) > EPSILON);
  while (left > EPSILON && open.length > 0) {
    const weighted = open.map((entry) => ({ entry, weight: weightOf(entry) }));
    const total = sum(weighted.map(({ weight }) => weight));
    let given = 0;
    for (const { entry, weight } of weighted) {
      const share = Math.min((left * weight) / total, roomOf(entry));
      entry.quotaPct += share;
      given += share;
    }
    left -= given;
    open = open.filter((entry) => roomOf(entry) > EPSILON);
  }
  return left;
}

/** What a team can still move: its movable work less the quota it was given. */
function roomOf(entry: TrimEntry): number {
  return entry.input.movablePct - entry.quotaPct;
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
