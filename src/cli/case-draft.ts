import { snapshotDirOf } from '../budget/snapshot.ts';
import { doneCaseKind, doneDraft, OWNER_DECIDER } from '../cases/draft.ts';
import { FileCaseStore } from '../cases/store.ts';
import { errorMessage } from '../core/guards.ts';
import { KIT_NAME } from '../core/home.ts';
import { STAMP_UNKNOWN } from '../core/stamp.ts';
import type { Task } from '../register/fold.ts';
import { itemTypeOf } from '../register/item-types.ts';
import type { RegisterEvent, StatusEvent } from '../register/events.ts';
import type { Team } from './commands/register-team.ts';
import { fileLockOf } from './file-locks.ts';
import type { CliRuntime } from './runtime.ts';
import { makerOf } from './session-maker.ts';

/** The team's case records, written under the team's id lock so a record's id never collides with another's. */
export function caseStoreOf(runtime: CliRuntime, team: Pick<Team, 'config' | 'paths'>): FileCaseStore {
  return new FileCaseStore(runtime.files, team.paths.cases, fileLockOf(runtime, team.paths.idsLock, team.config.lock));
}

/** What {@link statusesOf} reads of a snapshot: the window's starting statuses and the status lines after it. */
export interface StatusLog {
  readonly window: { readonly tasks: ReadonlyMap<string, Pick<Task, 'status'>> } | null;
  readonly read: { readonly events: readonly (Pick<StatusEvent, 'type' | 'id' | 'status'> | { readonly type: Exclude<RegisterEvent['type'], 'status'> })[] };
}

/** A task's statuses in write order, from its status at the start of the log's window (when windowed) on. */
export function statusesOf(snapshot: StatusLog, id: string): string[] {
  const start = snapshot.window?.tasks.get(id)?.status;
  const written = snapshot.read.events.flatMap((event) => (event.type === 'status' && event.id === id ? [event.status] : []));
  return start === undefined ? written : [start, ...written];
}

/**
 * The draft case record of a task just set done, when it is a bug, an incident, a reopened task or one the owner
 * decided (#2931 point 5): written and named on stdout, so the owning session confirms it with its why. A failure
 * warns and leaves the done as written, since the record is a reader's aid and the done is the work.
 */
export async function draftCaseOnDone(runtime: CliRuntime, team: Team, task: Task, before: Task | null): Promise<void> {
  try {
    const decided = before?.decided ?? null;
    const ownerDecided = (decided !== null && decided.of === undefined) || task.source === team.config.register.ownerSource;
    const kind = doneCaseKind({
      bug: itemTypeOf(task) === 'bug',
      critical: task.critical,
      statuses: statusesOf(await team.register.snapshot(), task.id),
      ownerDecided,
    });
    if (kind === undefined) {
      return;
    }
    const maker = await makerOf(runtime, snapshotDirOf(team.config.budget, team.paths));
    const context = { model: maker?.model ?? STAMP_UNKNOWN, cli: maker === undefined ? STAMP_UNKNOWN : `${maker.program} ${maker.version ?? STAMP_UNKNOWN}`, teamSize: team.config.sessions.length };
    const decidedBy = ownerDecided && kind === 'decision' ? OWNER_DECIDER : task.owner;
    const finished = { id: task.id, title: task.title, owner: task.owner, note: task.note, evidence: task.evidence, review: { ...task.review } };
    const id = await caseStoreOf(runtime, team).add(doneDraft(finished, kind, decidedBy, context, runtime.clock.now()));
    runtime.out.stdout(`CASE ${id} drafted (${kind}) from ${task.id}: ${task.owner} confirms it with ${KIT_NAME} case confirm ${id} --why ".."`);
  } catch (error) {
    runtime.out.stderr(`WARN ${task.id} is done, but its case record was not drafted: ${errorMessage(error)}`);
  }
}
