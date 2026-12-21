import { readTeamWeek } from '../budget/team-week-file.ts';
import type { WeekTrimMode } from '../config/types.ts';
import type { Task } from '../register/fold.ts';
import type { TeamWeekSummary } from '../budget/team-week-summary.ts';
import { TaskTree } from '../register/tree.ts';
import { currentWeekOf } from '../register/week.ts';
import { sizeText } from '../register/views.ts';
import { weekTrim, type WeekTrim } from '../register/week-trim.ts';
import { splitTrimNeed, treeNeedOf, type TeamTrimInput, type TrimSplit } from '../register/week-trim-split.ts';
import { openKit, teamZone } from './kit.ts';
import { rootTeamOf, type LoadedTeam } from './root-team.ts';
import { subtreeOf, type RolledTeam } from './roll-up.ts';
import type { CliRuntime } from './runtime.ts';
import { loadTree } from './tree.ts';

/** Why a team of the tree is not counted in the split: no week plan, no forecast, no week summary or another account's. */
export type LeftOutWhy = 'no-week' | 'no-forecast' | 'no-summary' | 'other-account';

/** A team of the tree as the split reads it: counted, with its trim and its part's input, or left out and why. */
export type TreeTeamTrim =
  | { readonly kind: 'counted'; readonly team: string; readonly trimmed: WeekTrim; readonly input: TeamTrimInput }
  | { readonly kind: 'left-out'; readonly team: string; readonly why: LeftOutWhy };

/** What one team's split input is read from: its trim, its trim with every task that may move moved, and its week summary. */
export interface TeamTrimFacts {
  readonly team: string;
  readonly trimmed: WeekTrim;
  /** The same trim with no floor: its moves are every task a trim may move. */
  readonly unfloored: WeekTrim;
  readonly summary: TeamWeekSummary | undefined;
  /** The account the tree's split is of: a summary of another is in other percents, so its team is left out. */
  readonly account: string | undefined;
  readonly off: boolean;
  readonly now: number;
}

/**
 * The team's input to the split: its forecast is its own use so far (its week summary's `usedPct`) plus its planned
 * work (the trim's), its share the summary's `plannedPct` (its use plus its part of what the account has left to the
 * target, budget/team-week-file.ts), its movable work what the unfloored trim moves. Left out with no forecast, or a
 * summary that is missing, of a week gone by or of another account.
 */
export function teamTrimInputOf(facts: TeamTrimFacts): TreeTeamTrim {
  const { team, trimmed, unfloored, summary } = facts;
  if (trimmed.forecast.kind !== 'read') {
    return { kind: 'left-out', team, why: 'no-forecast' };
  }
  if (summary === undefined || summary.resetsAt <= facts.now) {
    return { kind: 'left-out', team, why: 'no-summary' };
  }
  if (summary.account !== facts.account) {
    return { kind: 'left-out', team, why: 'other-account' };
  }
  const movablePct = unfloored.moves.reduce((sum, move) => sum + move.pct, 0);
  return {
    kind: 'counted',
    team,
    trimmed,
    input: { team, forecastPct: summary.usedPct + trimmed.forecast.plannedPct, sharePct: summary.plannedPct, movablePct, off: facts.off },
  };
}

/** The tree's week trim: each team as read, and the account's need split over the counted ones. */
export interface TreeTrim {
  /** The root team, whose lead asks the tree's one card. */
  readonly root: string;
  /** The root's `budget.weekTrim`: while it is not off, a sub-team applies the part the root's card settled, never trims alone. */
  readonly rootMode: WeekTrimMode;
  /** The registers of the counted teams, by team, which a part's trim is picked in. */
  readonly registers: ReadonlyMap<string, RolledTeam>;
  readonly teams: readonly TreeTeamTrim[];
  /** How far the counted teams' forecasts together pass their shares together: what the split gives out. */
  readonly needPct: number;
  readonly split: TrimSplit;
}

/**
 * What a trim never moves beyond its own rules: the tasks the owner's "move some" answer named (`ids`, one numbering
 * across the tree, so one set serves every register), and with `ownerOrdered` every task the owner ordered, which
 * `auto` leaves to the owner's card (lead's answer 4).
 */
export interface TrimKeep {
  readonly ids?: ReadonlySet<string>;
  readonly ownerOrdered?: boolean;
}

/** The ids `keep` keeps in one register: its named ids, and its owner-ordered tasks when asked. */
export function keepSetOf(keep: TrimKeep, tasks: ReadonlyMap<string, Task>, ownerSource: string): ReadonlySet<string> | undefined {
  const ordered = keep.ownerOrdered === true ? [...tasks.values()].filter((task) => task.source === ownerSource).map((task) => task.id) : [];
  return keep.ids === undefined && ordered.length === 0 ? undefined : new Set([...(keep.ids ?? []), ...ordered]);
}

function trimOf(runtime: CliRuntime, rolled: RolledTeam, week: string, usedPct: number, targetPct: number, keep: TrimKeep = {}): WeekTrim {
  const tasks = rolled.snapshot.state.tasks;
  const zone = teamZone(rolled.config, runtime);
  const { ownerSource } = rolled.config.register;
  const kept = keepSetOf(keep, tasks, ownerSource);
  return weekTrim({
    tasks,
    tree: new TaskTree(tasks, new Date(runtime.clock.now()), zone, week, rolled.elsewhere, rolled.ranking),
    elsewhere: rolled.elsewhere,
    week,
    usedPct,
    targetPct,
    ownerSource,
    ...(kept === undefined ? {} : { keep: kept }),
  });
}

async function treeTeamOf(runtime: CliRuntime, rolled: RolledTeam, account: string | undefined, usedPct: number): Promise<TreeTeamTrim> {
  const now = runtime.clock.now();
  const week = currentWeekOf(rolled.snapshot, new Date(now), teamZone(rolled.config, runtime));
  if (week === null) {
    return { kind: 'left-out', team: rolled.team, why: 'no-week' };
  }
  const { budget } = rolled.config;
  return teamTrimInputOf({
    team: rolled.team,
    trimmed: trimOf(runtime, rolled, week, usedPct, budget.targetPct),
    unfloored: trimOf(runtime, rolled, week, usedPct, Number.NEGATIVE_INFINITY),
    summary: await readTeamWeek(runtime.files, rolled.paths.teamWeek),
    account,
    off: budget.weekTrim === 'off',
    now,
  });
}

/**
 * The week trim of the tree `own` sits in (T7480 design §7), read-only: every register from the root down, each
 * team's trim at the account's use (`usedPct`), and the need split over the teams on `own`'s account by their
 * overruns. Undefined when a config up the tree does not load, or the root is not in the kit home's tree.
 */
export async function treeTrimOf(runtime: CliRuntime, own: LoadedTeam, usedPct: number): Promise<TreeTrim | undefined> {
  const root = await rootTeamOf(runtime, own);
  const kitTree = await loadTree(runtime);
  const rootTeam = root === undefined ? undefined : kitTree.teams.get(root.kit.paths.team);
  if (root === undefined || rootTeam === undefined) {
    return undefined;
  }
  const account = (await readTeamWeek(runtime.files, own.kit.paths.teamWeek))?.account;
  const { teams } = await subtreeOf(runtime, rootTeam, kitTree);
  const read: TreeTeamTrim[] = [];
  const registers = new Map<string, RolledTeam>();
  for (const rolled of teams) {
    const team = await treeTeamOf(runtime, rolled, account, usedPct);
    read.push(team);
    if (team.kind === 'counted') {
      registers.set(rolled.team, rolled);
    }
  }
  const inputs = read.flatMap((team) => (team.kind === 'counted' ? [team.input] : []));
  const needPct = treeNeedOf(inputs);
  return { root: root.kit.paths.team, rootMode: root.config.budget.weekTrim, registers, teams: read, needPct, split: splitTrimNeed(needPct, inputs) };
}

/** A sub-team's part of the tree's trim: what the split asks of it, and the moves its register gives to meet it. */
export interface PartTrim {
  readonly team: string;
  readonly quotaPct: number;
  readonly trimmed: WeekTrim;
}

/**
 * Each sub-team's part, picked in its own register by the same rules at its forecast less its quota (`keep` held):
 * every counted team but the root, whose own part is its own trim. A team with no quota, or with `budget.weekTrim`
 * off, has no part.
 */
export function partTrimsOf(runtime: CliRuntime, tree: TreeTrim, usedPct: number, keep: TrimKeep = {}): PartTrim[] {
  return tree.teams.flatMap((team) => {
    const rolled = team.kind === 'counted' && team.team !== tree.root ? tree.registers.get(team.team) : undefined;
    const quotaPct = quotaOf(tree, team.team);
    if (team.kind !== 'counted' || rolled === undefined || team.input.off || quotaPct <= 0 || team.trimmed.forecast.kind !== 'read') {
      return [];
    }
    const targetPct = team.trimmed.forecast.forecastPct - quotaPct;
    return [{ team: team.team, quotaPct, trimmed: trimOf(runtime, rolled, team.trimmed.week, usedPct, targetPct, keep) }];
  });
}

/** The teams the split counts: only with two or more does a team trim its part rather than the whole account's need. */
function countedOf(tree: TreeTrim): number {
  return tree.teams.filter((team) => team.kind === 'counted').length;
}

/**
 * The tree's trim when it is shared: two or more of its teams counted, so each moves only its part. Undefined for a
 * team alone in its tree, or one whose tree cannot be read: it trims the account's need by itself, as before.
 */
export async function sharedTreeTrimOf(runtime: CliRuntime, team: string, usedPct: number): Promise<TreeTrim | undefined> {
  const kit = await openKit(runtime, team);
  if (kit.load.status !== 'loaded') {
    return undefined;
  }
  const tree = await treeTrimOf(runtime, { kit, config: kit.load.config }, usedPct);
  return tree !== undefined && countedOf(tree) >= 2 ? tree : undefined;
}

/** The part `team` is asked to save, % of the weekly limit; 0 for a team the split leaves out. */
export function quotaOf(tree: TreeTrim, team: string): number {
  return tree.split.parts.find((part) => part.team === team)?.quotaPct ?? 0;
}

const LEFT_OUT_WORDS: Readonly<Record<LeftOutWhy, string>> = {
  'no-week': 'no week plan tagged',
  'no-forecast': 'no forecast of its week',
  'no-summary': 'no week summary of this week yet',
  'other-account': 'its week is on another account',
};

/** The split as the dry run prints it: the tree's need, each team's overrun and part or why it is left out, and what falls on whom. */
export function treeTrimLines(tree: TreeTrim): string[] {
  const parts = new Map(tree.split.parts.map((part) => [part.team, part]));
  const teamLines = tree.teams.map((team) => {
    if (team.kind === 'left-out') {
      return `  ${team.team}: left out (${LEFT_OUT_WORDS[team.why]}), moves nothing`;
    }
    const { input } = team;
    const part = parts.get(team.team);
    const off = input.off ? ', budget.weekTrim off' : '';
    const over = sizeText(part?.overrunPct ?? 0);
    return `  ${team.team}: forecast ${sizeText(input.forecastPct)} against its share ${sizeText(input.sharePct)} (over by ${over}${off}), its part ${sizeText(part?.quotaPct ?? 0)}`;
  });
  const { fromOffPct, uncoveredPct } = tree.split;
  return [
    `team tree of ${tree.root}: its teams together are ${sizeText(tree.needPct)} over their shares`,
    ...teamLines,
    ...(fromOffPct > 0 ? [`${sizeText(fromOffPct)} of it is of teams with budget.weekTrim off, so it falls on the others`] : []),
    ...(uncoveredPct > 0 ? [`not covered: ${sizeText(uncoveredPct)} stays over after every team moved all it may`] : []),
  ];
}
