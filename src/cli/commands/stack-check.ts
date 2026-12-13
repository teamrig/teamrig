import type { Roster } from '../../config/roster.ts';
import { formatUtcDay } from '../../core/time.ts';
import { TASK_ID } from '../../register/model.ts';
import { lastRun, nextDueDay, StackCheckLog, type StackCheckRun } from '../../security/stack-check.ts';
import { stackCheckHolder } from '../../security/stack-check-flag.ts';
import { noPositionals, UsageError, type ParsedArgs } from '../args.ts';
import { callerOf } from '../inputs.ts';
import { openTeamKit, requireConfig, rosterOf, sessionIdOf } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';

/**
 * `stack-check [--done --findings <T<id>,...|none>] [--note "<what>"]`: the team's recurring stack check, run by its
 * security reviewer (else its lead) every `stackCheck.everyDays`. Bare, it prints who runs it, the last recorded run
 * and the day the next is due; `--done` records a run with the tasks its findings became, which clears the
 * STACK-CHECK-DUE flag in `check` until the next is due. Only the holder or the lead records a run.
 */
export async function stackCheck(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const done = args.switches.has('done');
  const findingsText = args.flags.get('findings');
  const note = args.flags.get('note');
  if (!done && (findingsText !== undefined || note !== undefined)) {
    throw new UsageError('--findings and --note record a run: add --done');
  }
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, done ? 'write' : 'read');
  const roster = await rosterOf(runtime, kit, config);
  const holder = stackCheckHolder(config.roles, kit.paths.team);
  const log = new StackCheckLog(runtime.files, kit.paths.stackChecks);
  const everyDays = config.stackCheck.everyDays;
  const at = runtime.clock.now();
  const now = new Date(at);
  if (done) {
    const by = recorderOf(roster, callerOf(args.flags, runtime.env), holder, config.roles.lead);
    const run: StackCheckRun = { by, at, findings: findingsOf(findingsText), ...(note === undefined ? {} : { note: noteOf(note) }) };
    await log.append(run);
    runtime.out.stdout(`recorded the stack check by ${nameOf(roster, by)}: ${findingsLine(run.findings)}`);
    runtime.out.stdout(dueLine(nextDueDay(run, everyDays, now)));
    return EXIT.ok;
  }
  const last = lastRun((await log.read()).runs);
  runtime.out.stdout(everyDays === 0 ? 'stack check: off (stackCheck.everyDays is 0)' : `stack check: every ${everyDays} day(s), run by ${nameOf(roster, holder)}`);
  runtime.out.stdout(last === undefined ? 'last run: none recorded' : `last run ${formatUtcDay(new Date(last.at))} by ${nameOf(roster, last.by)}: ${findingsLine(last.findings)}${last.note === undefined ? '' : ` (${last.note})`}`);
  runtime.out.stdout(dueLine(nextDueDay(last, everyDays, now)));
  return EXIT.ok;
}

function nameOf(roster: Roster, id: string): string {
  return roster.nameOf(id) ?? id;
}

/** The caller's id when it holds the stack check or leads the team; anyone else is refused, naming both. */
function recorderOf(roster: Roster, caller: string, holder: string, lead: string): string {
  const by = sessionIdOf(roster, caller);
  if (by !== holder && by !== lead) {
    const named = [...new Set([holder, lead])].map((id) => nameOf(roster, id));
    throw new RefusedError(`only the stack check's holder or the lead (${named.join(', ')}) records a run`);
  }
  return by;
}

/** `--findings` as task ids: `none` for a clean run, else a comma list of T<id>. */
function findingsOf(text: string | undefined): string[] {
  if (text === undefined) {
    throw new UsageError('--done needs --findings: the tasks its findings became (T<id>,...), or none');
  }
  if (text.trim().toLowerCase() === 'none') {
    return [];
  }
  const ids = text.split(',').map((part) => part.trim());
  const wrong = ids.filter((id) => !TASK_ID.test(id));
  if (wrong.length > 0) {
    throw new UsageError(`--findings takes task ids (T<id>,...) or none, not: ${wrong.map((id) => (id === '' ? '(empty)' : id)).join(', ')}`);
  }
  return [...new Set(ids)];
}

function noteOf(text: string): string {
  const note = text.trim();
  if (note === '') {
    throw new UsageError('--note is empty');
  }
  return note;
}

function findingsLine(findings: readonly string[]): string {
  return findings.length === 0 ? 'no findings' : `findings ${findings.join(', ')}`;
}

function dueLine(due: string | undefined): string {
  return due === undefined ? 'next due: never while off' : `next due ${due}`;
}
