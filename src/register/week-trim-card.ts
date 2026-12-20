import type { WeekTrimDefault } from '../config/types.ts';
import type { DecisionCard } from './card.ts';
import type { Task } from './fold.ts';
import { sizeText } from './views.ts';
import type { ReadForecast, TrimMove, WeekTrim } from './week-trim.ts';

/**
 * The week trim's owner card (T7480 design §5): one task in the lead's register, waiting on the owner's decision under
 * the budget gate, asking whether the day's trim moves its tasks to next week. Its title carries the team day it was
 * asked on, so a day's run finds the card it already wrote, and a card of an earlier day is the one a new card replaces.
 */

const TITLE_HEAD = 'Week trim ';
const TITLE_TAIL = ': move planned tasks to next week?';
const TITLE = /^Week trim (\d{4}-\d{2}-\d{2}): move planned tasks to next week\?$/;

/** The owner gate the card asks under, matched case-blind against `ownerGates`: the week's spend is the budget's. */
export const TRIM_CARD_GATE = 'budget';

/** How long after the day start the card's default lands: the morning meeting sees it, the default lands mid-day. */
export const TRIM_CARD_HOURS = 8;

export function trimCardTitle(day: string): string {
  return `${TITLE_HEAD}${day}${TITLE_TAIL}`;
}

/** The team day a trim card was asked on, from its title; undefined for any other task. */
export function trimCardDay(task: Pick<Task, 'title'>): string | undefined {
  return TITLE.exec(task.title)?.[1];
}

/** The lead's trim cards still waiting on an answer. */
export function openTrimCards(tasks: ReadonlyMap<string, Task>, lead: string): Task[] {
  return [...tasks.values()].filter((task) => task.owner === lead && task.status === 'waiting' && trimCardDay(task) !== undefined);
}

/** The card's words: the title and description of its task, and the decision it asks. */
export interface TrimCardText {
  readonly title: string;
  readonly description: string;
  readonly card: Omit<DecisionCard, 'run'>;
}

function moveLine(move: TrimMove): string {
  const { task } = move;
  const size = `${sizeText(move.pct)}${move.estimated ? ' estimated' : ''}`;
  const along = move.with === undefined ? '' : `, moves with ${move.with}`;
  return `${task.id} "${task.title}" (p${task.priority}, ${size}, owner ${task.owner}${along})`;
}

/** What the card's silence does, as `budget.weekTrimDefault` sets it. */
export function trimDefaultText(byDefault: WeekTrimDefault): string {
  return byDefault === 'apply'
    ? 'at the deadline the trim is applied: each task is checked again then, and one started or waited on since stays'
    : 'at the deadline nothing moves, and the card closes';
}

/** The team's spelling of the budget gate among `ownerGates`; undefined when the team names no such gate. */
export function trimCardGate(ownerGates: readonly string[]): string | undefined {
  return ownerGates.find((gate) => gate.toLowerCase() === TRIM_CARD_GATE);
}

/** One team's part of a tree's trim on the card: what the split asked of it and the moves it makes. */
export interface TrimCardPart {
  readonly team: string;
  readonly quotaPct: number;
  readonly moves: readonly TrimMove[];
}

/**
 * A trim shared by a tree of teams (T7480 design §7): the root lead's one card holds every team's part, grouped by
 * team, so the owner gets one card a day, never one per team.
 */
export interface TrimCardTree {
  /** How far the counted teams' forecasts together pass their shares. */
  readonly needPct: number;
  /** What stays over after every team moved all it may: the card says the moves are not enough. */
  readonly uncoveredPct: number;
  /** Each team's part, the root's own first. */
  readonly parts: readonly TrimCardPart[];
}

/** How the card asks: what silence does, whether it asks only for owner-ordered moves, and the gate it names. */
export interface TrimCardAsk {
  readonly byDefault: WeekTrimDefault;
  /** The card asks in `auto` mode for the moves only the owner may make (owner-sourced tasks), so it says why it asks at all. */
  readonly ownerOnly: boolean;
  /** The team's budget gate ({@link trimCardGate}); undefined leaves the card with no gate named. */
  readonly gate: string | undefined;
  /** The tree's split, when the trim is shared with sub-teams: the card then asks every team's moves. */
  readonly tree?: TrimCardTree;
}

/** The card of the day's trim `trim`, whose forecast is read and which has moves (its own, or with `ask.tree` any team's). */
export function trimCardOf(day: string, trim: WeekTrim, forecast: ReadForecast, ask: TrimCardAsk): TrimCardText {
  if (ask.tree !== undefined) {
    return treeCardOf(day, trim, ask, ask.tree);
  }
  const { byDefault, ownerOnly, gate } = ask;
  const count = trim.moves.length;
  const savedPct = trim.moves.reduce((sum, move) => sum + move.pct, 0);
  const afterPct = trim.afterPct ?? forecast.forecastPct;
  const target = `the week's target (${sizeText(trim.targetPct)})`;
  const estimated = trim.moves.filter((move) => move.estimated).length;
  const description = [
    `The week of ${trim.week} is forecast at ${sizeText(forecast.forecastPct)} of the weekly limit (used ${sizeText(forecast.usedPct)} + planned ${sizeText(forecast.plannedPct)}), over ${target}.`,
    ownerOnly ? 'The day start moved what it may on its own; these are tasks the owner ordered, so only the owner moves them.' : '',
    `Moving ${count} task(s) (${sizeText(savedPct)}) to the week of ${trim.nextWeek} brings it to ${sizeText(afterPct)}:`,
    ...trim.moves.map((move) => `- ${moveLine(move)}`),
    estimated === 0 ? '' : `${estimated} of them have no size and count the typical one.`,
    trim.gapPct > 0 ? `Not enough: ${sizeText(trim.gapPct)} stays over ${target} after every task that may move.` : '',
  ].filter((line) => line !== '');
  return {
    title: trimCardTitle(day),
    description: description.join('\n'),
    card: {
      question: `The week's forecast is ${sizeText(forecast.forecastPct)}, over ${target}. Move these ${count} planned task(s) (${sizeText(savedPct)}) to next week?`,
      options: [`Move all ${count} (forecast ${sizeText(afterPct)})`, `Keep all (forecast ${sizeText(forecast.forecastPct)})`, 'Move some: name the ones to keep'],
      recommend: `1: it brings the planned work under ${target}, and the lowest-priority tasks go first`,
      byDefault: trimDefaultText(byDefault),
      ...(gate === undefined ? {} : { gate }),
    },
  };
}

/** The card of a trim shared by a tree: the tree's need, then each team's moves under its name. */
function treeCardOf(day: string, trim: WeekTrim, ask: TrimCardAsk, tree: TrimCardTree): TrimCardText {
  const { byDefault, ownerOnly, gate } = ask;
  const moves = tree.parts.flatMap((part) => part.moves);
  const count = moves.length;
  const savedPct = moves.reduce((sum, move) => sum + move.pct, 0);
  const target = `the week's target (${sizeText(trim.targetPct)})`;
  const need = `${sizeText(tree.needPct)} over their shares of ${target}`;
  const estimated = moves.filter((move) => move.estimated).length;
  const description = [
    `The week of ${trim.week}: the teams of the tree together are ${need}. Each team over its share moves its part, its own lowest-priority tasks first.`,
    ownerOnly ? 'The day start moved what it may on its own; these are tasks the owner ordered, so only the owner moves them.' : '',
    `Moving ${count} task(s) (${sizeText(savedPct)}) to the week of ${trim.nextWeek}; each sub-team moves its own at its next day start:`,
    ...tree.parts.filter((part) => part.moves.length > 0).flatMap((part) => [`${part.team} (its part ${sizeText(part.quotaPct)}):`, ...part.moves.map((move) => `- ${moveLine(move)}`)]),
    estimated === 0 ? '' : `${estimated} of them have no size and count the typical one.`,
    tree.uncoveredPct > 0 ? `Not enough: ${sizeText(tree.uncoveredPct)} stays over after every task that may move.` : '',
  ].filter((line) => line !== '');
  return {
    title: trimCardTitle(day),
    description: description.join('\n'),
    card: {
      question: `The teams of the tree together plan ${need}. Move these ${count} planned task(s) (${sizeText(savedPct)}) to next week?`,
      options: [`Move all ${count} (saves ${sizeText(savedPct)})`, `Keep all (stays ${sizeText(tree.needPct)} over)`, 'Move some: name the ones to keep'],
      recommend: `1: it brings the tree's planned work under ${target}, and each team's lowest-priority tasks go first`,
      byDefault: trimDefaultText(byDefault),
      ...(gate === undefined ? {} : { gate }),
    },
  };
}
