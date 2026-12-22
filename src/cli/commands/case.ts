import { OWNER_DECIDER } from '../../cases/draft.ts';
import { CASE_ID, type CaseRecord } from '../../cases/record.ts';
import { CaseStoreError } from '../../cases/store.ts';
import { SecretScanner } from '../../core/secrets.ts';
import type { Register } from '../../register/register.ts';
import { onePositional, requiredFlag, UsageError, type ParsedArgs } from '../args.ts';
import { caseStoreOf } from '../case-draft.ts';
import { callerOf } from '../inputs.ts';
import { sessionIdOf } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { openTeam } from './register-team.ts';

/** The longest why a confirm takes, in characters: a few sentences, which a later reader weighs the record by. */
export const CASE_WHY_MAX = 2000;

/**
 * The session a record is the owning session's of: the session that decided it, which holds the context its why
 * needs (a handover line about a peer's task is still its writer's to settle); for one the owner decided, its first
 * task's owner, read from the working set and then the archive, and the lead when the register holds that task
 * nowhere (one written by hand, or a task of another register), so every record has a session that confirms it.
 */
async function owningSession(register: Register, record: CaseRecord, lead: string): Promise<string> {
  if (record.header.decidedBy !== OWNER_DECIDER) {
    return record.header.decidedBy;
  }
  const task = record.header.tasks[0];
  const owner = task === undefined ? undefined : ((await register.snapshot()).state.tasks.get(task)?.owner ?? (await register.history()).state.tasks.get(task)?.owner);
  return owner ?? lead;
}

/** What the owning session does with a draft: keep it with its why (`confirm`), or turn it down with why not (`drop`). */
type Settle = 'confirm' | 'drop';

const SETTLED: Readonly<Record<Settle, { readonly word: string; readonly why: string }>> = {
  confirm: { word: 'CONFIRMED', why: 'the reason the case went as it did' },
  drop: { word: 'DROPPED', why: 'why the draft is no lesson to keep' },
};

/** `case confirm <C<n>> --why "<why>"`: the owning session confirms a draft case record, adding the why, in one step. */
export async function caseConfirm(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  return settleCase(args, runtime, 'confirm');
}

/**
 * `case drop <C<n>> --why "<why not>"`: the owning session turns a draft down, as after a handover capture it does
 * not stand by. The file stays, so what was proposed and turned down stays readable, and recall skips it.
 */
export async function caseDrop(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  return settleCase(args, runtime, 'drop');
}

async function settleCase(args: ParsedArgs, runtime: CliRuntime, settle: Settle): Promise<ExitCode> {
  const id = onePositional(args, 'case id').trim().toUpperCase();
  if (!CASE_ID.test(id)) {
    throw new UsageError(`${id} is no case id: a case record's id is C<n>, such as C3`);
  }
  const why = requiredFlag(args.flags, 'why').trim();
  if (why === '' || [...why].length > CASE_WHY_MAX) {
    throw new UsageError(`--why is ${SETTLED[settle].why}, 1 to ${CASE_WHY_MAX} characters`);
  }
  const team = await openTeam(runtime, 'write');
  const refusal = new SecretScanner(team.config.register.secretPatterns).refusal('--why', why);
  if (refusal !== undefined) {
    throw new RefusedError(refusal);
  }
  const by = sessionIdOf(team.roster, callerOf(args.flags, runtime.env));
  const store = caseStoreOf(runtime, team);
  const record = await store.read(id);
  if (record === undefined) {
    throw new RefusedError(`there is no readable case record ${id}`);
  }
  const owner = await owningSession(team.register, record, team.config.roles.lead);
  if (owner !== by) {
    throw new RefusedError(`${id} is ${settle === 'confirm' ? 'confirmed' : 'dropped'} by its owning session, ${owner}, not ${by}`);
  }
  try {
    const settled = await store.update(id, settle === 'confirm' ? { confirm: { why } } : { drop: { why } });
    runtime.out.stdout(`${SETTLED[settle].word} ${id} (${settled.header.kind}) ${settled.header.title}`);
    return EXIT.ok;
  } catch (error) {
    if (error instanceof CaseStoreError) {
      throw new RefusedError(error.message);
    }
    throw error;
  }
}
