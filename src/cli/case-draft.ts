import { snapshotDirOf } from '../budget/snapshot.ts';
import { doneCaseKind, doneDraft, OWNER_DECIDER } from '../cases/draft.ts';
import { capturedAs, HANDOVER_CASES_MAX, HANDOVER_CASES_SECTION, handoverCases, handoverDraft } from '../cases/handover.ts';
import type { CaseContext } from '../cases/record.ts';
import { FileCaseStore } from '../cases/store.ts';
import { errorMessage } from '../core/guards.ts';
import { KIT_NAME } from '../core/home.ts';
import { SecretScanner } from '../core/secrets.ts';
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
    const context = await contextOf(runtime, team);
    const decidedBy = ownerDecided && kind === 'decision' ? OWNER_DECIDER : task.owner;
    const finished = { id: task.id, title: task.title, owner: task.owner, note: task.note, evidence: task.evidence, review: { ...task.review } };
    const id = await caseStoreOf(runtime, team).add(doneDraft(finished, kind, decidedBy, context, runtime.clock.now()));
    runtime.out.stdout(`CASE ${id} drafted (${kind}) from ${task.id}: ${task.owner} confirms it with ${KIT_NAME} case confirm ${id} --why ".."`);
  } catch (error) {
    runtime.out.stderr(`WARN ${task.id} is done, but its case record was not drafted: ${errorMessage(error)}`);
  }
}

/** Who writes a record now: the model and AI CLI of the session's latest turn, and the team's size. */
async function contextOf(runtime: CliRuntime, team: Pick<Team, 'config' | 'paths'>): Promise<CaseContext> {
  const maker = await makerOf(runtime, snapshotDirOf(team.config.budget, team.paths));
  return { model: maker?.model ?? STAMP_UNKNOWN, cli: maker === undefined ? STAMP_UNKNOWN : `${maker.program} ${maker.version ?? STAMP_UNKNOWN}`, teamSize: team.config.sessions.length };
}

/**
 * The handover capture at a fresh start (#2931 point 6): each decision and dead end the handover names becomes a
 * draft case record decided by `session`, and the note's lines list them with the two commands that settle each. A
 * line an earlier start of the same handover wrote is not written twice, and the note names its record. A line
 * holding a secret is left out and counted. Says, never throws, when it cannot read the handover or write a record:
 * the start's note must still reach the session.
 */
export async function handoverCaseLines(runtime: CliRuntime, team: Pick<Team, 'config' | 'paths'>, session: string, handoverPath: string): Promise<readonly string[]> {
  try {
    const text = await runtime.files.read(handoverPath);
    const read = text === undefined ? undefined : handoverCases(text, new SecretScanner(team.config.register.secretPatterns));
    if (read === undefined || read.cases.length + read.unread + read.secret === 0) {
      return [];
    }
    const store = caseStoreOf(runtime, team);
    const existing = (await store.list({})).headers;
    const context = await contextOf(runtime, team);
    const written: string[] = [];
    const before: string[] = [];
    for (const one of read.cases) {
      const earlier = capturedAs(existing, one, session);
      if (earlier !== undefined) {
        before.push(earlier);
        continue;
      }
      const id = await store.add(handoverDraft(one, session, context, runtime.clock.now()));
      written.push(`- ${id} (${one.kind}) ${one.title}`);
    }
    const left = read.unread + read.overCap + read.secret;
    return [
      ...(written.length === 0
        ? []
        : [
            `Your handover named ${written.length} decision(s) and dead end(s); each is a draft case record now. Settle each: ${KIT_NAME} case confirm C<n> --why "<why it went so>" keeps it, ${KIT_NAME} case drop C<n> --why "<why not>" turns it down:`,
            ...written,
          ]),
      ...(before.length === 0 ? [] : [`(${before.length} line(s) under ## ${HANDOVER_CASES_SECTION} were captured at an earlier start already: ${before.join(', ')})`]),
      ...(left === 0
        ? []
        : [
            `(${left} line(s) under ## ${HANDOVER_CASES_SECTION} were left out: ${read.overCap} past the first ${HANDOVER_CASES_MAX}, ${read.unread} not "- decision: <what> (T<id>)" or "- dead-end: <what> (T<id>)", ${read.secret} held a secret)`,
          ]),
    ];
  } catch (error) {
    return [`${KIT_NAME} could not draft the decisions and dead ends your handover names (${errorMessage(error)}): read its ## ${HANDOVER_CASES_SECTION} section yourself.`];
  }
}
