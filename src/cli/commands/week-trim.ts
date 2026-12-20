import { join } from 'node:path';
import type { WeekTrimMode } from '../../config/types.ts';
import { formatUtcMinute, parseUtcDeadline } from '../../core/time.ts';
import type { OwnerDecision, Task } from '../../register/fold.ts';
import { NO_SKILL } from '../../register/policy.ts';
import { TaskTree } from '../../register/tree.ts';
import { sizeText } from '../../register/views.ts';
import { currentWeekOf } from '../../register/week.ts';
import { trimLines, weekTrim, type ReadForecast, type WeekTrim } from '../../register/week-trim.ts';
import { openTrimCards, trimCardDay, trimCardGate, trimCardOf } from '../../register/week-trim-card.ts';
import {
  isTrimDay,
  markUndone,
  newestRecordDay,
  parseTrimRecord,
  planTrimUndo,
  recordFileOf,
  trimRecordText,
  withRun,
  type TrimMode,
  type TrimRecord,
} from '../../register/week-trim-record.ts';
import { weekUseOnAccount } from '../account-teams.ts';
import { noPositionals, UsageError, type ParsedArgs } from '../args.ts';
import { callerOf, listOf, taskIdOf } from '../inputs.ts';
import { leadOnly, teamZone } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { trimDayOf, trimDeadlineOf, trimRunLogOf, type TrimDay } from '../week-trim-start.ts';
import { quotaOf, sharedTreeTrimOf, treeTrimLines, type TreeTrim } from '../week-trim-tree.ts';
import { readRegisters } from './register.ts';
import { openTeam, tellLine, type Team } from './register-team.ts';

interface TrimRead {
  /** The team whose register the trim is of. */
  readonly team: string;
  readonly trimmed: WeekTrim;
  /** `budget.weekTrim`: whether a trim asks, runs by itself or stays off. */
  readonly mode: WeekTrimMode;
  /** The tree's split when the trim is shared with other teams (T7480 design §7): the trim then moves only the own part. */
  readonly tree?: TreeTrim;
}

/** A trim with a read forecast and at least one move: the only kind anything is applied or asked for. */
interface ReadTrim {
  readonly trimmed: WeekTrim;
  readonly forecast: ReadForecast;
}

/**
 * The week trim of the own register read now, `keep` naming tasks it never moves. In a tree whose split counts two or
 * more teams, the own team moves only its part of the tree's need: its target is its forecast less its part, so a
 * team with no part moves nothing.
 */
async function trimNow(args: ParsedArgs, runtime: CliRuntime, keep?: ReadonlySet<string>): Promise<TrimRead> {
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
  const trimAt = (targetPct: number): WeekTrim =>
    weekTrim({
      tasks,
      tree: new TaskTree(tasks, now, zone, week, own.elsewhere, own.ranking),
      elsewhere: own.elsewhere,
      week,
      usedPct: use?.usedPct,
      targetPct,
      ownerSource: own.config.register.ownerSource,
      ...(keep === undefined ? {} : { keep }),
    });
  const alone = trimAt(budget.targetPct);
  const tree = use === undefined ? undefined : await sharedTreeTrimOf(runtime, own.team, use.usedPct);
  if (tree === undefined || alone.forecast.kind !== 'read') {
    return { team: own.team, trimmed: alone, mode: budget.weekTrim };
  }
  return { team: own.team, trimmed: trimAt(alone.forecast.forecastPct - quotaOf(tree, own.team)), mode: budget.weekTrim, tree };
}

/** The lines a shared trim adds to the dry run: the tree's split, and the own team's part of it. */
function sharedLines(team: string, tree: TreeTrim | undefined): string[] {
  return tree === undefined ? [] : [...treeTrimLines(tree), `${team} moves its part: ${sizeText(quotaOf(tree, team))}`];
}

/** The trim when it has something to move under a read forecast; undefined when there is nothing to apply. */
function movingOf(trimmed: WeekTrim): ReadTrim | undefined {
  const { forecast } = trimmed;
  return forecast.kind === 'read' && trimmed.moves.length > 0 ? { trimmed, forecast } : undefined;
}

/**
 * `trim` (T7480): the week trim as a dry run over the own register: the week in force's forecast (the newest
 * status-line reading on the account plus the planned work), the tasks a trim would move to next week to bring it
 * under `budget.targetPct`, and the ones it never moves. Nothing is written; `budget.weekTrim` is named on the first
 * line so the reader sees whether a trim would ask, run by itself or stay off.
 */
export async function trim(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const { team, trimmed, mode, tree } = await trimNow(args, runtime);
  runtime.out.stdout([`week trim of ${trimmed.week} (budget.weekTrim ${mode}), dry run: nothing moves`, ...sharedLines(team, tree), ...trimLines(trimmed)].join('\n'));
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
  const { trimmed, forecast } = read;
  const { forecastPct } = forecast;
  const afterPct = trimmed.afterPct ?? forecastPct;
  const record = withRun(await recordOf(runtime, team, day), day, {
    stamp: new Date(runtime.clock.now()).toISOString(),
    by,
    mode,
    forecastPct,
    afterPct,
    moves: trimmed.moves.map((move) => ({ id: move.task.id, weekBefore: trimmed.week, weekAfter: trimmed.nextWeek })),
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
  const summary = `moved ${moved} task(s) to the week of ${trimmed.nextWeek}, forecast ${sizeText(forecastPct)} to ${sizeText(afterPct)}`;
  return { lines, refused, summary };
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
  const { trimmed } = await trimNow(args, runtime, keep);
  const head = `week trim of ${trimmed.week}`;
  if (trimmed.forecast.kind !== 'read') {
    throw new RefusedError([`${head}: no forecast, so nothing to apply`, ...trimLines(trimmed)].join('\n'));
  }
  const { day } = trimDayOf(team.zone, team.config.wake.dayStartUtc, runtime.clock.now());
  const read = movingOf(trimmed);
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

/** The tasks the owner ordered: `auto` never moves one of them without the owner's answer (lead's answer 4). */
function ownerOrdered(tasks: ReadonlyMap<string, Task>, ownerSource: string): Set<string> {
  return new Set([...tasks.values()].filter((task) => task.source === ownerSource).map((task) => task.id));
}

/** Posts one line to the lead's own inbox, who relays it to the owner; a line that cannot be posted is warned of. */
async function tellLead(runtime: CliRuntime, team: Team, lead: string, text: string): Promise<void> {
  await tellLine(runtime, team, lead, lead, text, `${lead} was not told of the week trim`);
}

/** Adds the day's card in the lead's register, waiting on the owner's decision until the day's deadline. */
async function askCard(runtime: CliRuntime, team: Team, lead: string, today: TrimDay, read: ReadTrim, ownerOnly: boolean): Promise<string[]> {
  const { config } = team;
  const { ownerSource } = config.register;
  const text = trimCardOf(today.day, read.trimmed, read.forecast, { byDefault: config.budget.weekTrimDefault, ownerOnly, gate: trimCardGate(config.ownerGates) });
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
  return [`ASKED ${id}: move ${read.trimmed.moves.length} task(s) to next week? Answer: ${answerRoute(id)}`];
}

/** Lands an unanswered card's default (`budget.weekTrimDefault`): `apply` re-picks the trim fresh, `skip` moves nothing. */
async function cardDefault(args: ParsedArgs, runtime: CliRuntime, team: Team, lead: string, card: Task, today: TrimDay): Promise<string[]> {
  if (team.config.budget.weekTrimDefault === 'skip') {
    const closed = await closeCard(runtime, team, lead, card, 'no answer by the deadline: skipped by default, nothing moved', 'budget.weekTrimDefault skip');
    await tellLead(runtime, team, lead, `Week trim ${today.day}: no answer by the deadline, so nothing moved (budget.weekTrimDefault skip).`);
    return closed;
  }
  const read = (await weekInForce(runtime, team)) ? movingOf((await trimNow(args, runtime)).trimmed) : undefined;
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

/** Whether the day's trim already ran: a card titled today, or a run of the day start (auto) or a default today. */
async function ranToday(runtime: CliRuntime, team: Team, today: TrimDay): Promise<boolean> {
  const tasks = (await team.register.snapshot()).state.tasks;
  if ([...tasks.values()].some((task) => trimCardDay(task) === today.day)) {
    return true;
  }
  const record = await recordOf(runtime, team, today.day);
  return record?.runs.some((run) => run.mode !== 'apply') === true;
}

/** The day's trim: `ask` cards every move; `auto` moves what it may alone and cards the owner-ordered rest. */
async function dayTrim(args: ParsedArgs, runtime: CliRuntime, team: Team, lead: string, today: TrimDay, mode: 'ask' | 'auto'): Promise<string[]> {
  if (mode === 'ask') {
    const read = movingOf((await trimNow(args, runtime)).trimmed);
    return read === undefined ? ['nothing to move'] : askCard(runtime, team, lead, today, read, false);
  }
  const ordered = ownerOrdered((await team.register.snapshot()).state.tasks, team.config.register.ownerSource);
  const auto = movingOf((await trimNow(args, runtime, ordered)).trimmed);
  const lines: string[] = [];
  if (auto !== undefined) {
    const applied = await applyTrim(runtime, team, lead, auto, 'auto', today.day);
    await tellLead(runtime, team, lead, `Week trim ${today.day}: ${applied.summary}. ${undoLine(today.day)}`);
    lines.push(...applied.lines, undoLine(today.day));
  }
  const rest = movingOf((await trimNow(args, runtime)).trimmed);
  if (rest !== undefined) {
    lines.push(...(await askCard(runtime, team, lead, today, rest, true)));
  }
  return lines.length === 0 ? ['nothing to move'] : lines;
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
  if (now < trimDeadlineOf(today) && !(await ranToday(runtime, team, today))) {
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
  if (by === undefined) {
    const restores = plan.restore.map((restore) => `RESTORE ${restore.id} to week ${restore.week}`);
    runtime.out.stdout([`undo of the week trim of ${day}, dry run: nothing moves (--yes to restore)`, ...restores, ...skips].join('\n'));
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
  runtime.out.stdout([...lines, ...skips, `UNDONE week trim of ${day}`].join('\n'));
  return refused === 0 ? EXIT.ok : EXIT.refused;
}
