import { join } from 'node:path';
import { paceLineOfWeek } from '../../budget/pace.ts';
import type { WeekUse } from '../../budget/snapshot.ts';
import type { WeekTrimMode } from '../../config/types.ts';
import { formatUtcMinute, parseUtcDeadline } from '../../core/time.ts';
import type { OwnerDecision, Task } from '../../register/fold.ts';
import { NO_SKILL } from '../../register/policy.ts';
import { TaskTree } from '../../register/tree.ts';
import { sizeText } from '../../register/views.ts';
import { currentWeekOf } from '../../register/week.ts';
import { keptAt, thinForecastLine, trimLines, trimMoveLine, weekTrim, type ReadForecast, type TrimKept, type WeekTrim } from '../../register/week-trim.ts';
import { openTrimCards, trimCardDay, trimCardGate, trimCardOf, type TrimCardTree } from '../../register/week-trim-card.ts';
import {
  isTrimDay,
  markUndone,
  newestRecordDay,
  parseTrimRecord,
  partsToApply,
  planPartApply,
  planTrimUndo,
  recordDaysOf,
  recordFileOf,
  trimRecordText,
  withRun,
  type TrimMode,
  type TrimPart,
  type TrimRecord,
  type TrimRun,
} from '../../register/week-trim-record.ts';
import { keptWeekStart } from '../../statusline/view.ts';
import { weekUseOnAccount } from '../account-teams.ts';
import { noPositionals, UsageError, type ParsedArgs } from '../args.ts';
import { callerOf, listOf, taskIdOf } from '../inputs.ts';
import { leadOnly, openKit, teamZone } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { trimDayOf, trimDeadlineOf, trimRunLogOf, type TrimDay } from '../week-trim-start.ts';
import { keepSetOf, partTrimsOf, quotaOf, sharedTreeTrimOf, treeTrimLines, type PartTrim, type TreeTrim, type TrimKeep } from '../week-trim-tree.ts';
import { rootTeamOf } from '../root-team.ts';
import { readRegisters } from './register.ts';
import { openTeam, tellLine, type Team } from './register-team.ts';

interface TrimRead {
  /** The team whose register the trim is of. */
  readonly team: string;
  readonly trimmed: WeekTrim;
  /** The newest status-line reading of the week on the account; undefined with none. */
  readonly use: WeekUse | undefined;
  /** `budget.weekTrim`: whether a trim asks, runs by itself or stays off. */
  readonly mode: WeekTrimMode;
  /** The tree's split when the trim is shared with other teams (T7480 design §7): the trim then moves only the own part. */
  readonly tree?: TreeTrim;
  /** On the tree's root team, each sub-team's part, picked in its register: the root's card asks them, its run records them. */
  readonly parts: readonly PartTrim[];
}

/** A trim with a read forecast and at least one move, its own or a sub-team's: the only kind anything is applied or asked for. */
interface ReadTrim {
  readonly trimmed: WeekTrim;
  readonly forecast: ReadForecast;
  readonly tree?: TreeTrim;
  readonly parts: readonly PartTrim[];
}

/**
 * The week trim of the own register read now, `keep` naming tasks it never moves. In a tree whose split counts two or
 * more teams, the own team moves only its part of the tree's need: its target is its forecast less its part, so a
 * team with no part moves nothing. On the tree's root, each sub-team's part is picked too, under the same `keep`.
 */
async function trimNow(args: ParsedArgs, runtime: CliRuntime, keep: TrimKeep = {}): Promise<TrimRead> {
  const now = new Date(runtime.clock.now());
  const { own } = await readRegisters(args, runtime);
  const zone = teamZone(own.config, runtime);
  const week = currentWeekOf(own.snapshot, now, zone);
  if (week === null) {
    throw new RefusedError('no week plan tagged yet: a trim reads the week in force');
  }
  const { budget } = own.config;
  const use = await weekUseOnAccount(runtime, budget, own.paths, now.getTime());
  const tasks = own.snapshot.state.tasks;
  const { ownerSource } = own.config.register;
  const kept = keepSetOf(keep, tasks, ownerSource);
  const trimAt = (targetPct: number): WeekTrim =>
    weekTrim({
      tasks,
      tree: new TaskTree(tasks, now, zone, week, own.elsewhere, own.ranking),
      elsewhere: own.elsewhere,
      week,
      usedPct: use?.usedPct,
      targetPct,
      ownerSource,
      ...(kept === undefined ? {} : { keep: kept }),
    });
  const alone = trimAt(budget.targetPct);
  const tree = use === undefined ? undefined : await sharedTreeTrimOf(runtime, own.team, use.usedPct);
  if (use === undefined || tree === undefined || alone.forecast.kind !== 'read') {
    return { team: own.team, trimmed: alone, use, mode: budget.weekTrim, parts: [] };
  }
  const parts = tree.root === own.team ? partTrimsOf(runtime, tree, use.usedPct, keep) : [];
  return { team: own.team, trimmed: trimAt(alone.forecast.forecastPct - quotaOf(tree, own.team)), use, mode: budget.weekTrim, tree, parts };
}

/** The lines a shared trim adds to the dry run: the tree's split, and the own team's part of it. */
function sharedLines(team: string, tree: TreeTrim | undefined): string[] {
  return tree === undefined ? [] : [...treeTrimLines(tree), `${team} moves its part: ${sizeText(quotaOf(tree, team))}`];
}

/** The lines a root's dry run adds for each sub-team's part: the tasks that team's day start would move. */
function partLines(parts: readonly PartTrim[]): string[] {
  return parts.flatMap(({ team, quotaPct, trimmed }) => [
    `${team}'s part ${sizeText(quotaPct)}: ${trimmed.moves.length === 0 ? 'nothing to move' : `move ${trimmed.moves.length} task(s) to next week (${trimmed.nextWeek})`}`,
    ...trimmed.moves.map(trimMoveLine),
  ]);
}

/** The trim when it, or a sub-team's part, has something to move under a read forecast; undefined when there is nothing to apply. */
function movingOf(read: Pick<TrimRead, 'trimmed' | 'tree' | 'parts'>): ReadTrim | undefined {
  const { trimmed, tree } = read;
  const { forecast } = trimmed;
  const parts = read.parts.filter((part) => part.trimmed.moves.length > 0);
  const moving = trimmed.moves.length > 0 || parts.length > 0;
  return forecast.kind === 'read' && moving ? { trimmed, forecast, parts, ...(tree === undefined ? {} : { tree }) } : undefined;
}

/**
 * `trim` (T7480): the week trim as a dry run over the own register: the week in force's forecast (the newest
 * status-line reading on the account plus the planned work), the tasks a trim would move to next week to bring it
 * under `budget.targetPct`, and the ones it never moves. Nothing is written; `budget.weekTrim` is named on the first
 * line so the reader sees whether a trim would ask, run by itself or stay off.
 */
export async function trim(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const { team, trimmed, mode, tree, parts } = await trimNow(args, runtime);
  const head = `week trim of ${trimmed.week} (budget.weekTrim ${mode}), dry run: nothing moves`;
  runtime.out.stdout([head, ...sharedLines(team, tree), ...trimLines(trimmed), ...partLines(parts)].join('\n'));
  return EXIT.ok;
}

function recordPathOf(team: Team, day: string): string {
  return join(team.paths.weekTrims, recordFileOf(day));
}

/** The record of a team day, undefined when there is none; a file that is no record is refused, never overwritten. */
async function recordOf(runtime: CliRuntime, team: Team, day: string): Promise<TrimRecord | undefined> {
  const path = recordPathOf(team, day);
  const text = await runtime.files.read(path);
  if (text === undefined) {
    return undefined;
  }
  const record = parseTrimRecord(text);
  if (record === undefined || record.day !== day) {
    throw new RefusedError(`${path} is no week trim record: fix or move it first`);
  }
  return record;
}

interface Applied {
  readonly lines: readonly string[];
  readonly refused: number;
  /** One line for the lead and the card: how many moved, and the forecast before and after. */
  readonly summary: string;
}

/**
 * Applies `read` as `by` in `mode` under the team day `day`. The day's record is written first, so an undo finds every
 * move even when a retag after it fails; an undo skips a task whose tag is not the trim's, so a move the register
 * refused is never "restored".
 */
async function applyTrim(runtime: CliRuntime, team: Team, by: string, read: ReadTrim, mode: TrimMode, day: string): Promise<Applied> {
  const { trimmed, forecast, parts } = read;
  const { forecastPct } = forecast;
  const afterPct = trimmed.afterPct ?? forecastPct;
  const record = withRun(await recordOf(runtime, team, day), day, {
    stamp: new Date(runtime.clock.now()).toISOString(),
    by,
    mode,
    forecastPct,
    afterPct,
    moves: trimmed.moves.map((move) => ({ id: move.task.id, weekBefore: trimmed.week, weekAfter: trimmed.nextWeek })),
    ...(parts.length === 0 ? {} : { parts: recordPartsOf(parts) }),
  });
  await runtime.files.write(recordPathOf(team, day), trimRecordText(record));
  const note = `week trim ${day}: forecast ${forecastPct}% to ${afterPct}%`;
  const lines: string[] = [];
  let refused = 0;
  for (const move of trimmed.moves) {
    const verdict = await team.register.update(by, move.task.id, { week: trimmed.nextWeek }, note);
    if (verdict.ok) {
      lines.push(`MOVED ${move.task.id} to week ${trimmed.nextWeek}`);
    } else {
      refused += 1;
      runtime.out.stderr(`WARN ${move.task.id} kept its week: ${verdict.error}`);
    }
  }
  const moved = trimmed.moves.length - refused;
  const ofParts = parts.reduce((sum, part) => sum + part.trimmed.moves.length, 0);
  const partsText = ofParts === 0 ? '' : `, and ${ofParts} task(s) of sub-teams, moved by their own day start`;
  const summary = `moved ${moved} task(s) to the week of ${trimmed.nextWeek}, forecast ${sizeText(forecastPct)} to ${sizeText(afterPct)}${partsText}`;
  return { lines, refused, summary };
}

/** The sub-teams' parts as the root's record holds them: each move with the status and priority its task has now. */
function recordPartsOf(parts: readonly PartTrim[]): TrimPart[] {
  return parts.map(({ team, quotaPct, trimmed }) => ({
    team,
    quotaPct,
    moves: trimmed.moves.map(({ task }) => ({ id: task.id, weekBefore: trimmed.week, weekAfter: trimmed.nextWeek, status: task.status, priority: task.priority })),
  }));
}

function undoLine(day: string): string {
  return `undo: teamrig trim undo ${day} --yes`;
}

/** The command that carries the owner's answer to card `id`: move all, move some (`--keep`) or keep all (`--keep-all`). */
function answerRoute(id: string): string {
  return `teamrig trim apply --card ${id} [--keep <T1,T2> | --keep-all]`;
}

/** The lead's open trim card `id`; refused before anything moves when `--card` names any other task. */
function cardNamed(tasks: ReadonlyMap<string, Task>, lead: string, id: string): Task {
  const card = openTrimCards(tasks, lead).find((task) => task.id === id);
  if (card === undefined) {
    throw new RefusedError(`${id} is no week trim card waiting on an answer: --card names the card the answer is for`);
  }
  return card;
}

/** Closes an answered or defaulted card as done; a close the register refuses is warned of, the trim standing. */
async function closeCard(runtime: CliRuntime, team: Team, lead: string, card: Task, note: string, evidence: string): Promise<string[]> {
  const verdict = await team.register.setStatus(lead, card.id, { status: 'done', note, evidence, skill: NO_SKILL, followups: [] });
  if (!verdict.ok) {
    runtime.out.stderr(`WARN ${card.id} stays open: ${verdict.error}`);
    return [];
  }
  return [`CLOSED ${card.id}: ${note}`];
}

/**
 * `trim apply [--keep T1,T2 | --keep-all] [--card T<id>]` (T7480 design §5-§6): the lead applies the week trim: each
 * move retags its task to next week. `--card` names the trim card the owner answered; it is checked before anything
 * moves and closed after. `--keep-all` is the card's "Keep all": it closes the card and moves nothing. Only the lead:
 * the week tag is a lead field.
 */
export async function trimApply(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const keepText = args.flags.get('keep');
  const keep = keepText === undefined ? undefined : new Set(listOf('--keep', keepText).map(taskIdOf));
  const cardText = args.flags.get('card');
  const keepAll = args.switches.has('keep-all');
  if (keepAll && (cardText === undefined || keep !== undefined)) {
    throw new UsageError('--keep-all answers a trim card: name it with --card, and leave out --keep');
  }
  const team = await openTeam(runtime, 'write');
  const by = leadOnly(team.roster, callerOf(args.flags, runtime.env), 'applies a week trim');
  const card = cardText === undefined ? undefined : cardNamed((await team.register.snapshot()).state.tasks, by, taskIdOf(cardText));
  if (keepAll && card !== undefined) {
    const { day } = trimDayOf(team.zone, team.config.wake.dayStartUtc, runtime.clock.now());
    const closed = await closeCard(runtime, team, by, card, 'answered: keep all, nothing moved', `week trim ${day}: kept all`);
    runtime.out.stdout(['week trim: kept all, nothing moved', ...closed].join('\n'));
    return closed.length === 0 ? EXIT.refused : EXIT.ok;
  }
  const now = await trimNow(args, runtime, keep === undefined ? {} : { ids: keep });
  const { trimmed } = now;
  const head = `week trim of ${trimmed.week}`;
  if (trimmed.forecast.kind !== 'read') {
    throw new RefusedError([`${head}: no forecast, so nothing to apply`, ...trimLines(trimmed)].join('\n'));
  }
  const { day } = trimDayOf(team.zone, team.config.wake.dayStartUtc, runtime.clock.now());
  const read = movingOf(now);
  if (read === undefined) {
    const closed = card === undefined ? [] : await closeCard(runtime, team, by, card, 'answered: nothing left to move', `week trim ${day}: nothing to move`);
    runtime.out.stdout([`${head}: nothing to move`, ...trimLines(trimmed), ...closed].join('\n'));
    return EXIT.ok;
  }
  const applied = await applyTrim(runtime, team, by, read, 'apply', day);
  const closed = card === undefined ? [] : await closeCard(runtime, team, by, card, `answered: ${applied.summary}`, `week trim record ${day}`);
  const { forecastPct } = read.forecast;
  runtime.out.stdout([...applied.lines, `${head}: forecast ${forecastPct}% to ${trimmed.afterPct ?? forecastPct}%`, undoLine(day), ...closed].join('\n'));
  return applied.refused === 0 ? EXIT.ok : EXIT.refused;
}

/** Posts one line to the lead's own inbox, who relays it to the owner: true when posted; one that cannot be is warned of. */
async function tellLead(runtime: CliRuntime, team: Team, lead: string, text: string): Promise<boolean> {
  return tellLine(runtime, team, lead, lead, text, `${lead} was not told of the week trim`);
}

/** Adds the day's card in the lead's register, waiting on the owner's decision until the day's deadline. */
async function askCard(runtime: CliRuntime, team: Team, lead: string, today: TrimDay, read: ReadTrim, ownerOnly: boolean): Promise<string[]> {
  const { config } = team;
  const { ownerSource } = config.register;
  const tree = cardTreeOf(team.paths.team, read);
  const ask = { byDefault: config.budget.weekTrimDefault, ownerOnly, gate: trimCardGate(config.ownerGates), ...(tree === undefined ? {} : { tree }) };
  const text = trimCardOf(today.day, read.trimmed, read.forecast, ask);
  const due = formatUtcMinute(new Date(trimDeadlineOf(today)));
  const added = await team.register.add(lead, { title: text.title, description: text.description, owner: lead, source: lead, priority: 1, due, noGoal: true });
  if (!added.ok) {
    runtime.out.stderr(`WARN the week trim card was not added: ${added.error}`);
    return [];
  }
  const { id } = added.value.task;
  const waiting = await team.register.setStatus(lead, id, {
    status: 'waiting',
    waits: [{ kind: 'decision', who: ownerSource }],
    card: text.card,
    note: 'the day start asks the week trim',
  });
  if (!waiting.ok) {
    runtime.out.stderr(`WARN ${id} does not wait on ${ownerSource}: ${waiting.error}`);
  }
  const count = read.trimmed.moves.length + read.parts.reduce((sum, part) => sum + part.trimmed.moves.length, 0);
  return [`ASKED ${id}: move ${count} task(s) to next week? Answer: ${answerRoute(id)}`];
}

/** The tree on the root's card: its own part first, then each sub-team's; undefined when no sub-team has a move to ask. */
function cardTreeOf(own: string, read: ReadTrim): TrimCardTree | undefined {
  const { tree, parts } = read;
  if (tree === undefined || parts.length === 0) {
    return undefined;
  }
  const ownPart = { team: own, quotaPct: quotaOf(tree, own), moves: read.trimmed.moves };
  const subParts = parts.map((part) => ({ team: part.team, quotaPct: part.quotaPct, moves: part.trimmed.moves }));
  return { needPct: tree.needPct, uncoveredPct: tree.split.uncoveredPct, parts: [ownPart, ...subParts] };
}

/** Lands an unanswered card's default (`budget.weekTrimDefault`): `apply` re-picks the trim fresh, `skip` moves nothing. */
async function cardDefault(args: ParsedArgs, runtime: CliRuntime, team: Team, lead: string, card: Task, today: TrimDay): Promise<string[]> {
  if (team.config.budget.weekTrimDefault === 'skip') {
    const closed = await closeCard(runtime, team, lead, card, 'no answer by the deadline: skipped by default, nothing moved', 'budget.weekTrimDefault skip');
    await tellLead(runtime, team, lead, `Week trim ${today.day}: no answer by the deadline, so nothing moved (budget.weekTrimDefault skip).`);
    return closed;
  }
  const read = (await weekInForce(runtime, team)) ? movingOf(await trimNow(args, runtime)) : undefined;
  if (read === undefined) {
    return closeCard(runtime, team, lead, card, 'no answer by the deadline, and nothing is left to move', `week trim ${today.day}: nothing to move`);
  }
  const applied = await applyTrim(runtime, team, lead, read, 'default', today.day);
  const closed = await closeCard(runtime, team, lead, card, `no answer by the deadline: ${applied.summary}`, `week trim record ${today.day}`);
  await tellLead(runtime, team, lead, `Week trim ${today.day}: no answer by the deadline, so the default ${applied.summary}. ${undoLine(today.day)}`);
  return [...applied.lines, ...closed];
}

/** The line of a card the owner answered: the answer is the lead's to act on, so the run neither drops nor defaults it. */
function answeredLine(card: Task, decided: OwnerDecision): string {
  const answer = decided.note === null ? '' : ` "${decided.note}"`;
  return `ANSWERED ${card.id}: the owner answered${answer}; the lead acts on it: ${answerRoute(card.id)}`;
}

/**
 * Drops an earlier day's open card (the new day's trim replaces it) and lands the default of a card past its deadline.
 * A card the owner answered is left to the lead whatever its day or deadline: a default landing over a "Keep all" or a
 * "Move some" not acted on yet would undo the owner's own answer.
 */
async function settleCards(args: ParsedArgs, runtime: CliRuntime, team: Team, lead: string, today: TrimDay): Promise<string[]> {
  const now = runtime.clock.now();
  const lines: string[] = [];
  for (const card of openTrimCards((await team.register.snapshot()).state.tasks, lead)) {
    if (card.decided !== null) {
      lines.push(answeredLine(card, card.decided));
      continue;
    }
    const cardDay = trimCardDay(card) ?? today.day;
    if (cardDay < today.day) {
      const verdict = await team.register.setStatus(lead, card.id, { status: 'dropped', note: `replaced by the week trim of ${today.day}`, followups: [] });
      lines.push(verdict.ok ? `DROPPED ${card.id}: replaced by the week trim of ${today.day}` : `WARN ${card.id} stays open: ${verdict.error}`);
      continue;
    }
    const due = card.due === null ? undefined : parseUtcDeadline(card.due)?.getTime();
    if (due === undefined || due > now) {
      continue;
    }
    lines.push(...(await cardDefault(args, runtime, team, lead, card, today)));
  }
  return lines;
}

/** The day start's line for a team with no week plan in force: nothing to trim, which is no failure of the run. */
const NO_WEEK = 'no week plan tagged: nothing to trim';

/** Whether the team has a week plan in force; a trim reads that week, and with none there is nothing to move. */
async function weekInForce(runtime: CliRuntime, team: Team): Promise<boolean> {
  return currentWeekOf(await team.register.snapshot(), new Date(runtime.clock.now()), team.zone) !== null;
}

/** Whether the day's trim already ran: a card titled today, or a run of the day start (auto) or a default today; a part applied from the root's trim is not the team's own. */
async function ranToday(runtime: CliRuntime, team: Team, today: TrimDay): Promise<boolean> {
  const tasks = (await team.register.snapshot()).state.tasks;
  if ([...tasks.values()].some((task) => trimCardDay(task) === today.day)) {
    return true;
  }
  const record = await recordOf(runtime, team, today.day);
  return record?.runs.some((run) => run.mode === 'auto' || run.mode === 'default') === true;
}

/**
 * The day start's lines when nothing moves. A trim with no planned work to forecast by says why, and tells the lead
 * when the week is over pace: the card that would have flagged it cannot be made. A shared tree's own empty plan is no
 * such case, since the other teams may hold the planned work.
 */
async function idleLines(runtime: CliRuntime, team: Team, lead: string, today: TrimDay, read: TrimRead): Promise<string[]> {
  const thin = read.tree === undefined ? thinForecastLine(read.trimmed.forecast) : undefined;
  if (thin === undefined) {
    return ['nothing to move'];
  }
  return [thin, ...(await tellOverPace(runtime, team, lead, today, read, thin))];
}

/** Tells the lead once a team day that the week is over the pace line the status line shows, with no plan to trim. */
async function tellOverPace(runtime: CliRuntime, team: Team, lead: string, today: TrimDay, { use, trimmed }: TrimRead, thin: string): Promise<string[]> {
  if (use === undefined) {
    return [];
  }
  const from = await keptWeekStart(runtime.files, (line) => runtime.out.stderr(line), team.paths.teamWeek, use.resetsAt);
  const linePct = paceLineOfWeek(use.resetsAt, team.config.budget, runtime.clock.now(), from);
  const marker = join(team.paths.weekTrims, `${today.day}.over-pace.told`);
  if (linePct === undefined || use.usedPct <= linePct || (await runtime.files.read(marker)) !== undefined) {
    return [];
  }
  const pace = `the week is over pace (${sizeText(use.usedPct)} used, pace line ${sizeText(Math.round(linePct))}), and the week trim cannot help`;
  const fix = `Tag the week's tasks with --week ${trimmed.week} and give them a --size, then run teamrig trim.`;
  // Marked only once posted, so a line the inbox refused is tried again by the day's next run.
  if (!(await tellLead(runtime, team, lead, `Week trim ${today.day}: ${pace}: ${thin}. ${fix}`))) {
    return [];
  }
  await runtime.files.write(marker, `${lead}\n`);
  return [`TOLD ${lead}: the week is over pace`];
}

/** The day's trim: `ask` cards every move; `auto` moves what it may alone and cards the owner-ordered rest. */
async function dayTrim(args: ParsedArgs, runtime: CliRuntime, team: Team, lead: string, today: TrimDay, mode: 'ask' | 'auto'): Promise<string[]> {
  if (mode === 'ask') {
    const read = await trimNow(args, runtime);
    const moving = movingOf(read);
    return moving === undefined ? idleLines(runtime, team, lead, today, read) : askCard(runtime, team, lead, today, moving, false);
  }
  const auto = movingOf(await trimNow(args, runtime, { ownerOrdered: true }));
  const lines: string[] = [];
  if (auto !== undefined) {
    const applied = await applyTrim(runtime, team, lead, auto, 'auto', today.day);
    await tellLead(runtime, team, lead, `Week trim ${today.day}: ${applied.summary}. ${undoLine(today.day)}`);
    lines.push(...applied.lines, undoLine(today.day));
  }
  const read = await trimNow(args, runtime);
  const rest = movingOf(withoutParts(read, auto?.parts ?? []));
  if (rest !== undefined) {
    lines.push(...(await askCard(runtime, team, lead, today, rest, true)));
  }
  return lines.length === 0 ? idleLines(runtime, team, lead, today, read) : lines;
}

/**
 * The fresh trim `read` less the sub-teams' moves the auto run already recorded: those teams apply them at their own
 * day start, so the owner's card asks only the rest. A move picked again after its team applied it is skipped there.
 */
function withoutParts(read: TrimRead, recorded: readonly PartTrim[]): TrimRead {
  const ids = new Set(recorded.flatMap((part) => part.trimmed.moves.map((move) => move.task.id)));
  const parts = read.parts.map((part) => ({ ...part, trimmed: { ...part.trimmed, moves: part.trimmed.moves.filter((move) => !ids.has(move.task.id)) } }));
  return { ...read, parts };
}

/**
 * The root team above `team` when its day start trims for the tree (its `budget.weekTrim` is not off): `team` then
 * applies the parts the root's runs recorded for it. Undefined for a root, or when a config up the tree does not load.
 */
async function rootTrimAbove(runtime: CliRuntime, team: Team): Promise<string | undefined> {
  const kit = await openKit(runtime, team.paths.team);
  const root = kit.load.status === 'loaded' ? await rootTeamOf(runtime, { kit, config: kit.load.config }) : undefined;
  const rootTeam = root?.kit.paths.team;
  return root !== undefined && rootTeam !== team.paths.team && root.config.budget.weekTrim !== 'off' ? rootTeam : undefined;
}

/**
 * Whether the root's card already trims `team`'s week: the tree is shared (two or more teams counted). A sub-team left
 * alone by the split (no other team counted, another account) trims the account's need itself, as a root does.
 */
async function trimmedByRoot(runtime: CliRuntime, team: Team): Promise<boolean> {
  const use = await weekUseOnAccount(runtime, team.config.budget, team.paths, runtime.clock.now());
  return use !== undefined && (await sharedTreeTrimOf(runtime, team.paths.team, use.usedPct)) !== undefined;
}

/** How many of the root's newest record days a sub-team's day start reads: today's and the day before, run late. */
const PART_DAYS = 2;

/** Applies every part of the root's newest records this team has not applied yet, each once. */
async function applyParts(runtime: CliRuntime, team: Team, lead: string, root: string): Promise<string[]> {
  const rootPaths = (await openKit(runtime, root)).paths;
  const lines: string[] = [];
  for (const day of recordDaysOf(await runtime.files.list(rootPaths.weekTrims)).slice(0, PART_DAYS)) {
    const text = await runtime.files.read(join(rootPaths.weekTrims, recordFileOf(day)));
    const rootRecord = text === undefined ? undefined : parseTrimRecord(text);
    if (rootRecord === undefined || rootRecord.day !== day) {
      lines.push(`WARN ${root}'s week trim record of ${day} is no record: its parts wait until it is fixed`);
      continue;
    }
    for (const { run, part } of partsToApply(rootRecord, team.paths.team, await recordOf(runtime, team, day))) {
      lines.push(...(await applyPart(runtime, team, lead, root, day, run, part)));
    }
  }
  return lines.length === 0 ? [`no part of ${root}'s week trim to apply`] : lines;
}

/**
 * Applies one part: the record's `part` run first (so a part is applied once and an undo finds it), then each move
 * whose task is as the root picked it; a task this team's lead changed since keeps its week, named as skipped.
 */
async function applyPart(runtime: CliRuntime, team: Team, lead: string, root: string, day: string, run: TrimRun, part: TrimPart): Promise<string[]> {
  const [snapshot, elsewhere] = await Promise.all([team.register.snapshot(), team.register.elsewhere()]);
  const tasks = snapshot.state.tasks;
  const now = new Date(runtime.clock.now());
  const tree = new TaskTree(tasks, now, team.zone, currentWeekOf(snapshot, now, team.zone), elsewhere);
  // The keep rules run again here, in this team's register as it stands: the root's pick may be stale or wrong.
  const kept = new Map<string, TrimKept>();
  for (const week of new Set(part.moves.map((move) => move.weekBefore))) {
    for (const [id, entry] of keptAt({ tasks, tree, elsewhere, week })) {
      kept.set(id, entry);
    }
  }
  const plan = planPartApply(part, tasks, kept);
  const record = withRun(await recordOf(runtime, team, day), day, {
    stamp: now.toISOString(),
    by: lead,
    mode: 'part',
    forecastPct: run.forecastPct,
    afterPct: run.afterPct,
    moves: plan.apply,
    from: { team: root, day, stamp: run.stamp },
  });
  await runtime.files.write(recordPathOf(team, day), trimRecordText(record));
  const lines: string[] = [];
  for (const move of plan.apply) {
    const verdict = await team.register.update(lead, move.id, { week: move.weekAfter }, `week trim ${day} of ${root}: this team's part`);
    lines.push(verdict.ok ? `MOVED ${move.id} to week ${move.weekAfter}` : `WARN ${move.id} kept its week: ${verdict.error}`);
  }
  const moved = lines.filter((line) => line.startsWith('MOVED')).length;
  lines.push(...plan.skipped.map((skip) => `SKIP ${skip.id}: ${skip.why}`));
  const summary = `Week trim ${day} of ${root}: applied this team's part, moved ${moved} task(s), skipped ${plan.skipped.length}.`;
  await tellLead(runtime, team, lead, `${summary} ${undoLine(day)}`);
  return [...lines, summary, undoLine(day)];
}

/**
 * `trim day` (T7480 design §3-§5): the run the day start starts hidden. It settles the open cards (an earlier day's is
 * dropped, one past its deadline lands its default), then, before the day's deadline and once a day, trims by
 * `budget.weekTrim`. Its output goes to the runs log too, since a hidden program's output is seen by no one.
 */
export async function trimDay(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const team = await openTeam(runtime, 'write');
  const mode = team.config.budget.weekTrim;
  if (mode === 'off') {
    runtime.out.stdout('week trim: budget.weekTrim is off, so the day start runs none');
    return EXIT.ok;
  }
  const lead = team.roster.holderOf('lead');
  if (lead === undefined) {
    throw new RefusedError('the team has no lead (roles.lead) to trim its week for');
  }
  const now = runtime.clock.now();
  const today = trimDayOf(team.zone, team.config.wake.dayStartUtc, now);
  const lines = await settleCards(args, runtime, team, lead, today);
  const root = await rootTrimAbove(runtime, team);
  if (root !== undefined) {
    lines.push(...(await applyParts(runtime, team, lead, root)));
  }
  const byRoot = root !== undefined && (await trimmedByRoot(runtime, team));
  if (!byRoot && now < trimDeadlineOf(today) && !(await ranToday(runtime, team, today))) {
    lines.push(...((await weekInForce(runtime, team)) ? await dayTrim(args, runtime, team, lead, today, mode) : [NO_WEEK]));
  }
  const text = [`week trim ${today.day} (budget.weekTrim ${mode})`, ...lines];
  await runtime.files.append(trimRunLogOf(team), `${new Date(now).toISOString()} ${text.join(' | ')}\n`);
  runtime.out.stdout(text.join('\n'));
  return EXIT.ok;
}

/** The day `trim undo` names, else the newest day with a record; a word that is no day is a usage error. */
async function undoDayOf(args: ParsedArgs, runtime: CliRuntime, team: Team): Promise<string> {
  const [named, extra] = args.positionals;
  if (extra !== undefined) {
    throw new UsageError(`unexpected "${extra}"`);
  }
  if (named !== undefined) {
    if (!isTrimDay(named)) {
      throw new UsageError(`"${named}" is no day: name it YYYY-MM-DD`);
    }
    return named;
  }
  const newest = newestRecordDay(await runtime.files.list(team.paths.weekTrims));
  if (newest === undefined) {
    throw new RefusedError('no week trim applied yet: nothing to undo');
  }
  return newest;
}

/**
 * `trim undo [<day>] [--yes]` (T7480 design §6): puts the tasks of a team day's newest standing trim back to their
 * week, the newest day with a record when none is named. A dry run unless `--yes`; a task replanned by hand since is
 * skipped, its new tag standing. The run is marked undone after the restores, so a second undo is refused.
 */
export async function trimUndo(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const team = await openTeam(runtime, 'write');
  const day = await undoDayOf(args, runtime, team);
  const record = await recordOf(runtime, team, day);
  if (record === undefined) {
    throw new RefusedError(`no week trim applied on ${day}: nothing to undo`);
  }
  const yes = args.switches.has('yes');
  const by = yes ? leadOnly(team.roster, callerOf(args.flags, runtime.env), 'undoes a week trim') : undefined;
  const plan = planTrimUndo(record, (await team.register.snapshot()).state.tasks);
  if (plan.kind === 'refused') {
    throw new RefusedError(plan.reason);
  }
  const skips = plan.skipped.map((skip) => `SKIP ${skip.id}: ${skip.why}`);
  const parts = record.runs[plan.run]?.parts ?? [];
  const partsLine = parts.length === 0 ? [] : [`the parts of ${parts.map((part) => part.team).join(', ')} stand: each sub-team undoes its own with teamrig trim undo ${day}`];
  if (by === undefined) {
    const restores = plan.restore.map((restore) => `RESTORE ${restore.id} to week ${restore.week}`);
    runtime.out.stdout([`undo of the week trim of ${day}, dry run: nothing moves (--yes to restore)`, ...restores, ...skips, ...partsLine].join('\n'));
    return EXIT.ok;
  }
  const lines: string[] = [];
  let refused = 0;
  for (const restore of plan.restore) {
    const verdict = await team.register.update(by, restore.id, { week: restore.week }, `week trim ${day} undone`);
    if (verdict.ok) {
      lines.push(`RESTORED ${restore.id} to week ${restore.week}`);
    } else {
      refused += 1;
      runtime.out.stderr(`WARN ${restore.id} not restored: ${verdict.error}`);
    }
  }
  const undone = markUndone(record, plan.run, new Date(runtime.clock.now()).toISOString());
  await runtime.files.write(recordPathOf(team, day), trimRecordText(undone));
  runtime.out.stdout([...lines, ...skips, `UNDONE week trim of ${day}`, ...partsLine].join('\n'));
  return refused === 0 ? EXIT.ok : EXIT.refused;
}
