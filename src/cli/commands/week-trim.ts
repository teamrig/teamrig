import { join } from 'node:path';
import type { WeekTrimMode } from '../../config/types.ts';
import { TaskTree } from '../../register/tree.ts';
import { currentWeekOf } from '../../register/week.ts';
import { trimLines, weekTrim, type WeekTrim } from '../../register/week-trim.ts';
import {
  isTrimDay,
  markUndone,
  newestRecordDay,
  parseTrimRecord,
  planTrimUndo,
  recordFileOf,
  trimRecordText,
  withRun,
  type TrimRecord,
} from '../../register/week-trim-record.ts';
import { weekUseOnAccount } from '../account-teams.ts';
import { noPositionals, UsageError, type ParsedArgs } from '../args.ts';
import { callerOf, listOf, taskIdOf } from '../inputs.ts';
import { leadOnly, teamZone } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { readRegisters } from './register.ts';
import { openTeam, type Team } from './register-team.ts';

interface TrimRead {
  readonly trimmed: WeekTrim;
  /** `budget.weekTrim`: whether a trim asks, runs by itself or stays off. */
  readonly mode: WeekTrimMode;
}

/** The week trim of the own register read now, `keep` naming tasks it never moves. */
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
  const trimmed = weekTrim({
    tasks,
    tree: new TaskTree(tasks, now, zone, week, own.elsewhere, own.ranking),
    elsewhere: own.elsewhere,
    week,
    usedPct: use?.usedPct,
    targetPct: budget.targetPct,
    ownerSource: own.config.register.ownerSource,
    ...(keep === undefined ? {} : { keep }),
  });
  return { trimmed, mode: budget.weekTrim };
}

/**
 * `trim` (T7480): the week trim as a dry run over the own register: the week in force's forecast (the newest
 * status-line reading on the account plus the planned work), the tasks a trim would move to next week to bring it
 * under `budget.targetPct`, and the ones it never moves. Nothing is written; `budget.weekTrim` is named on the first
 * line so the reader sees whether a trim would ask, run by itself or stay off.
 */
export async function trim(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const { trimmed, mode } = await trimNow(args, runtime);
  runtime.out.stdout([`week trim of ${trimmed.week} (budget.weekTrim ${mode}), dry run: nothing moves`, ...trimLines(trimmed)].join('\n'));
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

/**
 * `trim apply [--keep T1,T2]` (T7480 design §6): the lead applies the week trim: each move retags its task to next
 * week. The day's record is written first, so an undo finds every move even when a retag after it fails; an undo skips
 * a task whose tag is not the trim's, so a move the register refused is never "restored". Only the lead: the week tag
 * is a lead field.
 */
export async function trimApply(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const keepText = args.flags.get('keep');
  const keep = keepText === undefined ? undefined : new Set(listOf('--keep', keepText).map(taskIdOf));
  const team = await openTeam(runtime, 'write');
  const by = leadOnly(team.roster, callerOf(args.flags, runtime.env), 'applies a week trim');
  const { trimmed } = await trimNow(args, runtime, keep);
  const head = `week trim of ${trimmed.week}`;
  if (trimmed.forecast.kind !== 'read') {
    throw new RefusedError([`${head}: no forecast, so nothing to apply`, ...trimLines(trimmed)].join('\n'));
  }
  if (trimmed.moves.length === 0) {
    runtime.out.stdout([`${head}: nothing to move`, ...trimLines(trimmed)].join('\n'));
    return EXIT.ok;
  }
  const now = new Date(runtime.clock.now());
  const day = team.zone.day(now);
  const { forecastPct } = trimmed.forecast;
  const afterPct = trimmed.afterPct ?? forecastPct;
  const record = withRun(await recordOf(runtime, team, day), day, {
    stamp: now.toISOString(),
    by,
    mode: 'apply',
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
  lines.push(`${head}: forecast ${forecastPct}% to ${afterPct}%`, `undo: teamrig trim undo ${day} --yes`);
  runtime.out.stdout(lines.join('\n'));
  return refused === 0 ? EXIT.ok : EXIT.refused;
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
