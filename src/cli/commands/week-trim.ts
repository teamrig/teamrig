import { TaskTree } from '../../register/tree.ts';
import { currentWeekOf } from '../../register/week.ts';
import { trimLines, weekTrim } from '../../register/week-trim.ts';
import { weekUseOnAccount } from '../account-teams.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { teamZone } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { readRegisters } from './register.ts';

/**
 * `trim` (T7480): the week trim as a dry run over the own register: the week in force's forecast (the newest
 * status-line reading on the account plus the planned work), the tasks a trim would move to next week to bring it
 * under `budget.targetPct`, and the ones it never moves. Nothing is written; `budget.weekTrim` is named on the first
 * line so the reader sees whether a trim would ask, run by itself or stay off.
 */
export async function trim(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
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
  });
  runtime.out.stdout([`week trim of ${week} (budget.weekTrim ${budget.weekTrim}), dry run: nothing moves`, ...trimLines(trimmed)].join('\n'));
  return EXIT.ok;
}
