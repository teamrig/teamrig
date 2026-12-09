import { parseSubtaskRef, type SubtaskAction, type SubtaskRequest } from '../../register/subtasks.ts';
import { onePositional, requiredFlag, UsageError, type ParsedArgs } from '../args.ts';
import { callerOf, taskIdOf } from '../inputs.ts';
import { sessionIdOf } from '../kit.ts';
import { RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { report } from './register.ts';
import { openTeam } from './register-team.ts';

/**
 * `subtask add <task> --title ".."` and `subtask done|drop|reopen <task>.<n>` (T5202): the steps of one task, kept by
 * its owner or a leader above it. An add prints the step's number, which a commit subject may end with (T5.2).
 */

/** The word each action reports with, after the step's number. */
const REPORTED: Readonly<Record<SubtaskAction, string>> = { add: 'ADDED', done: 'DONE', drop: 'DROPPED', reopen: 'REOPENED' };

/** `subtask add <task> --title "<one line>"`: the task's next step, numbered after its last one. */
export async function subtaskAdd(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const id = taskIdOf(onePositional(args, 'task'));
  return write(args, runtime, id, { action: 'add', title: requiredFlag(args.flags, 'title') });
}

/** `subtask done <task>.<n>`: the step is done. */
export function subtaskDone(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  return move(args, runtime, 'done');
}

/** `subtask drop <task>.<n>`: the step will not be done; its number stays taken. */
export function subtaskDrop(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  return move(args, runtime, 'drop');
}

/** `subtask reopen <task>.<n>`: a done or dropped step is open again. */
export function subtaskReopen(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  return move(args, runtime, 'reopen');
}

function move(args: ParsedArgs, runtime: CliRuntime, action: Exclude<SubtaskAction, 'add'>): Promise<ExitCode> {
  const text = onePositional(args, 'subtask');
  const ref = parseSubtaskRef(text);
  if (ref === undefined) {
    throw new UsageError(`"${text}" is not a subtask like T12.3: the task's id, a dot and the step's number`);
  }
  return write(args, runtime, ref.id, { action, n: ref.n });
}

async function write(args: ParsedArgs, runtime: CliRuntime, id: string, request: SubtaskRequest): Promise<ExitCode> {
  const team = await openTeam(runtime, 'write');
  const by = sessionIdOf(team.roster, callerOf(args.flags, runtime.env));
  const written = await team.register.subtask(by, id, request);
  if (!written.ok) {
    throw new RefusedError(written.error);
  }
  // Steps are numbered 1, 2, .. in the order they were added, dropped ones kept, so an add's number is the count.
  const n = request.action === 'add' ? written.value.task.subtasks.length : request.n;
  return report(runtime, written, `SUBTASK ${n} ${REPORTED[request.action]}`, team);
}
