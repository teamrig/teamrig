import type { OwnerProofRecord } from '../owner-proof/record.ts';
import type { DecisionCard } from './card.ts';
import type { OwnerAnswer } from './owner-answer.ts';
import type { DescriptionCut } from './description-cut.ts';
import { withAudit, type HandStepAudit } from './hand-step.ts';
import { namesApprovedHead, namesUnapprovedCommit } from './head-sha.ts';
import type { ProblemReview } from './review.ts';
import type { SecurityVerdict } from './security-verdict.ts';
import type { ApprovalVerdict, ImportedEvent, RegisterEvent, SizeBase, SubtaskEvent, TaskFields, UpdateEvent } from './events.ts';
import { WAIT_STATUSES, type TaskStatus } from './model.ts';
import { withSubtaskChange, type Subtask } from './subtasks.ts';
import { namesNewWait, sameWait, type WaitReason } from './waits.ts';

/** The lead's answer to a task's approval wait (T684), as `approve` wrote it. */
export interface ApprovalAnswer {
  readonly verdict: ApprovalVerdict;
  readonly by: string;
  readonly at: string;
  /** What the lead checked, or why it declined. */
  readonly note: string | null;
}

/**
 * A decision on a task (T1366): the owner's on its card, as a leader recorded it with `update --decided` or the owner
 * with `owner decide`; or, with `of`, a leader's answer to the task's wait on that leader's own decision (T4325).
 */
export interface OwnerDecision {
  /** The leader who recorded it. */
  readonly by: string;
  readonly at: string;
  /** What was decided. */
  readonly note: string | null;
  /** The leader whose own decision wait this answered (T4325); absent, it is the owner's decision. */
  readonly of?: string;
  /**
   * The owner's signed proof of this decision (T4758 C1), when the proof was on as `owner decide` wrote it. The act a
   * decision approves checks it again before it runs, against what it is about to run.
   */
  readonly ownerProof?: OwnerProofRecord;
  /** The owner's own answer (T5900), when `owner decide` wrote it; a leader's `update --decided` keeps none. */
  readonly answer?: OwnerAnswer;
}

/** A Decided that dropped approval waits (T5900): the decision, and whose approvals it dropped. */
export interface ApprovalDecision extends OwnerDecision {
  /** Who each approval wait it dropped named (`approval:<who>`), in the task's wait order. */
  readonly cleared: readonly string[];
}

/**
 * The approvals a task asked for and the latest Decided that gave one (T5900, T4758 C1 a). A merge or deploy of the
 * approved work runs after the task moved on, when a status change has cleared `decided`, so this outlives status
 * changes: the act checks the owner's signed answer against it.
 */
export interface ApprovalTrail {
  /** Who the task ever waited on for an approval (`approval:<who>`), each once, in the order first asked. */
  readonly asked: readonly string[];
  /** The latest Decided that dropped an approval wait; null when none did. */
  readonly decided: ApprovalDecision | null;
}

/** The trail of a task that never asked for an approval. */
export const NO_APPROVALS: ApprovalTrail = { asked: [], decided: null };

/** `trail` with the approvals `waits` ask for added to what it asked. */
function askedIn(trail: ApprovalTrail, waits: readonly WaitReason[]): ApprovalTrail {
  const named = waits.flatMap((reason) => (reason.kind === 'approval' ? [reason.who] : []));
  const asked = [...new Set([...trail.asked, ...named])];
  return asked.length === trail.asked.length ? trail : { ...trail, asked };
}

/** Who each approval wait of `held` named that `left` no longer holds: the approvals a Decided gave. */
function approvalsDropped(held: readonly WaitReason[], left: readonly WaitReason[]): readonly string[] {
  return held.flatMap((reason) => (reason.kind === 'approval' && !left.some((kept) => sameWait(kept, reason)) ? [reason.who] : []));
}

/** A task as the event log describes it after replaying every event in write order. */
export interface Task extends TaskFields {
  readonly id: string;
  readonly status: TaskStatus;
  /**
   * The mark of a description a snapshot's task line left out (T4781, description-cut.ts): not null means the task
   * has a description and `description` is null here, its text in the history. Null on a task folded from its own
   * events, and from the update that gives it a description, or clears it, on.
   */
  readonly descriptionCut: DescriptionCut | null;
  /** The note, evidence and skill of the latest status change; evidence carries over when a change gives none. */
  readonly note: string | null;
  readonly evidence: string | null;
  readonly skill: string | null;
  /**
   * What the task waits for while `waiting`, or what its proof waits for while `verifying` (WAIT_STATUSES), from its
   * latest status change; empty in any other status.
   */
  readonly waits: readonly WaitReason[];
  /** What a wait on a decision or an approval asks (card.ts), from its latest status change or card edit (#3699); null otherwise. */
  readonly card: DecisionCard | null;
  /**
   * The lead's latest answer to the approval the task waits on, since its latest status change; null otherwise. A new
   * status clears it with the waits, so an approval covers the push or merge asked for and nothing after it; a wait
   * on the same approval set again keeps it while its note names no other head (`keptAnswer`, T2117, T3044).
   */
  readonly answer: ApprovalAnswer | null;
  /**
   * The owner's decision on the task's card, recorded by a leader since its latest status change (T1366); null
   * otherwise. Its waits lost the owner's, so the next meeting asks it no more, and its owner goes on from the
   * decision; a new status clears it with the waits.
   */
  readonly decided: OwnerDecision | null;
  /** The approvals it asked for and the latest Decided that gave one (T5900): unlike `decided`, a status change keeps it. */
  readonly approvals: ApprovalTrail;
  /**
   * What will prove a `verifying` task works, from its latest status change; null in any other status, and on a
   * task set verifying before `--proof` existed, whose note says it (`proofOf` in verify.ts reads both).
   */
  readonly proof: string | null;
  /**
   * What a sighting shows once the change runs live, from its latest status change when that closed it `done` with
   * `--watch` (T1306): `verify` lists it until the owner sets it done again without one, or reopens it; null otherwise.
   */
  readonly watch: string | null;
  /**
   * How many times in a row its proof was put off: a verifying status on a task already verifying with waits, naming a
   * wait it did not have, adds one (a task naming its first waits is parked, not re-parked, and one dropping a cleared
   * wait puts nothing off); any other status starts again at 0.
   */
  readonly reparks: number;
  /** Every task its status changes named as left by the work (`--followups`), in the order first named. */
  readonly followups: readonly string[];
  /** A bug's review (review.ts): every part its status changes gave, a later one replacing it; empty when none. */
  readonly review: ProblemReview;
  /**
   * What the task had cost when the update that gave its current size was written (T649), which OVER-SIZE counts
   * from; null when it got its size at creation, or from a teamrig before T649, when all it cost counts.
   */
  readonly sizeBase: SizeBase | null;
  /**
   * The hand step files audited for the task (T2312), each pinned at its sha256, one per path in the order first
   * audited, a later audit of a path replacing the one before; a status change keeps them. Empty when none.
   */
  readonly audits: readonly HandStepAudit[];
  /**
   * The security reviewer's latest verdict on the task's card (T2761), with the card parts it read, who gave it and
   * when; a later verdict replaces it and a status change keeps it, so a card edited since prints it as stale. Null
   * when none was given.
   */
  readonly securityVerdict: SecurityVerdict | null;
  /** Its steps (T5202, subtasks.ts), in number order, done and dropped ones too; a status change keeps them. Empty when none. */
  readonly subtasks: readonly Subtask[];
  /** When the task first went in progress (or verifying): only a started task can wait on another task. */
  readonly startedAt: string | null;
  readonly createdAt: string;
  readonly createdBy: string;
  /** The newest event on the task, and who wrote it. */
  readonly updatedAt: string;
  readonly updatedBy: string;
  /** When the current owner got the task: its creation, or the latest owner change. */
  readonly assignedAt: string;
  /** When the task took its current status: its creation, or the latest status event that changed it. */
  readonly statusAt: string;
  /**
   * The milliseconds the task spent in progress before its current status took over (T5043): each in-progress stretch
   * adds its length when a status change ends it, so time spent waiting or verifying never counts, and a status set
   * back and forth keeps what came before. A task in progress now adds its current stretch: {@link timeInProgress}.
   */
  readonly inProgressMs: number;
  /**
   * When the task last asked for something new: its creation, or the latest event naming a wait it did not hold, or
   * naming its waits again after an answer, since that status clears the answer and asks anew (T2089). `statusAt` cannot
   * say this: a task waiting days on another task that adds a leader's approval keeps its status, and an update replaces
   * waits with no status at all. A wait dropped leaves it. Read from the log, never stored, so it needs no event format.
   */
  readonly waitsAt: string;
  /** When the task took its current priority: its creation, or the latest update that changed it. */
  readonly priorityAt: string;
  /** The current owner's newest event on the task since it was assigned, if any. */
  readonly ownerSeenAt: string | null;
}

export interface RegisterState {
  readonly tasks: ReadonlyMap<string, Task>;
  /** Events for an unknown id or a second create for an id: kept on disk, ignored here. */
  readonly orphans: number;
  /** The id the next create gets. */
  readonly nextId: string;
  /** Tasks that moved to another team (T1144), by id: the team whose register holds them now. */
  readonly moved: ReadonlyMap<string, string>;
}

/** The numeric part of a task id (`T12` → 12). */
export function taskNumber(id: string): number {
  return Number(id.slice(1));
}

/**
 * Replays events in write order, one at a time. A task's state depends on its own events only, so
 * replaying one task's events gives the same task as replaying the whole log: a compaction keeps the
 * events of the tasks it keeps and nothing else (compaction.ts). A moved event takes its task out of the
 * register: the id is the other team's from then on, and any event on it here is an orphan, a create too.
 */
export class RegisterFold {
  private readonly tasks: Map<string, Task>;
  private readonly moved: Map<string, string>;
  private orphans: number;
  private maxId: number;

  /**
   * `from`: the state to go on from (its tasks are copied, never changed). `seenIds` are ids found on
   * lines that did not parse (damaged or newer records): they still count towards the next id, so an
   * id is never handed out twice.
   */
  constructor(from?: RegisterState, seenIds: readonly string[] = []) {
    this.tasks = new Map(from?.tasks);
    this.moved = new Map(from?.moved);
    this.orphans = from?.orphans ?? 0;
    const floor = from === undefined ? 0 : taskNumber(from.nextId) - 1;
    this.maxId = seenIds.reduce((max, id) => Math.max(max, taskNumber(id)), floor);
  }

  /** Applies one event; false when it names no task, creates one twice or names one that moved: an orphan, counted and ignored. */
  apply(event: RegisterEvent): boolean {
    this.maxId = Math.max(this.maxId, taskNumber(event.id));
    if (this.moved.has(event.id)) {
      return this.orphan();
    }
    const current = this.tasks.get(event.id);
    if (event.type === 'create') {
      if (current !== undefined) {
        return this.orphan();
      }
      this.tasks.set(event.id, created(event.id, event.task, event.at, event.by));
      return true;
    }
    if (current === undefined) {
      return this.orphan();
    }
    if (event.type === 'moved') {
      this.tasks.delete(event.id);
      this.moved.set(event.id, event.to);
      return true;
    }
    if (event.type === 'imported') {
      this.tasks.set(event.id, imported(current, event));
      return true;
    }
    if (event.type === 'subtask') {
      this.tasks.set(event.id, withSubtask(current, event));
      return true;
    }
    this.tasks.set(event.id, event.type === 'status' ? withStatus(current, event) : withChanges(current, event));
    return true;
  }

  /**
   * One task as the events so far left it; undefined for an id never created here, or one that moved. A replay that
   * reads each task before and after its events asks this, as {@link state} copies the whole register each time.
   */
  task(id: string): Task | undefined {
    return this.tasks.get(id);
  }

  /** The state so far. Its maps are copies, so later events never change a state already handed out. */
  state(): RegisterState {
    return { tasks: new Map(this.tasks), orphans: this.orphans, nextId: `T${this.maxId + 1}`, moved: new Map(this.moved) };
  }

  private orphan(): false {
    this.orphans += 1;
    return false;
  }
}

/** Replays events in write order, from an empty register or from `from`; `seenIds` as in RegisterFold. */
export function foldEvents(events: readonly RegisterEvent[], seenIds: readonly string[] = [], from?: RegisterState): RegisterState {
  const fold = new RegisterFold(from, seenIds);
  events.forEach((event) => fold.apply(event));
  return fold.state();
}

function created(id: string, fields: TaskFields, at: string, by: string): Task {
  return {
    ...fields,
    id,
    status: 'open',
    descriptionCut: null,
    note: null,
    evidence: null,
    skill: null,
    waits: [],
    card: null,
    answer: null,
    decided: null,
    approvals: NO_APPROVALS,
    proof: null,
    watch: null,
    reparks: 0,
    followups: [],
    review: {},
    sizeBase: null,
    audits: [],
    securityVerdict: null,
    subtasks: [],
    startedAt: null,
    createdAt: at,
    createdBy: by,
    updatedAt: at,
    updatedBy: by,
    assignedAt: at,
    statusAt: at,
    inProgressMs: 0,
    waitsAt: at,
    priorityAt: at,
    ownerSeenAt: by === fields.owner ? at : null,
  };
}

/**
 * The answer a status keeps: an approval, when the task stays waiting and names the approved wait again. A new hold
 * behind another task or a time (T2117) keeps it while its note names no commit the approval's note does not, and
 * `check` flags the task READY once the hold clears, the owner's wake to merge. The same waits set again keep it only
 * when the note names the approved head (T3044, T3094): say a merge a classifier
 * refused, logged with the head. A restated wait with no head in its note reads as "new head ready, please
 * re-approve", the way to ask anew, so it clears the answer and the lead is asked; a note naming another head is a new
 * ask too, as `ship.ts merge` takes only the head the answer's note names. A decision or approval of someone other
 * than the approver, say the owner's hand step before the merge (T7126), holds the task the same way and keeps it: the
 * approver is asked nothing new and the head is unchanged. Any other status, a new decision or approval of the
 * approver, or a declined answer clears it.
 */
function keptAnswer(task: Task, status: TaskStatus, waits: readonly WaitReason[], note: string | null): ApprovalAnswer | null {
  const { answer } = task;
  if (answer === null || answer.verdict !== 'approved' || status !== 'waiting' || task.status !== 'waiting') {
    return null;
  }
  const approved: WaitReason = { kind: 'approval', who: answer.by };
  const holds = [task.waits, waits].every((each) => each.some((reason) => sameWait(reason, approved)));
  const added = waits.filter((reason) => !task.waits.some((held) => sameWait(held, reason)));
  const sameHead = added.length === 0 ? namesApprovedHead(note, answer.note) : !namesUnapprovedCommit(note, answer.note);
  return holds && sameHead && added.every((reason) => holdsBeside(reason, answer.by)) ? answer : null;
}

/** True when `reason` holds an approved task without asking its approver (`by`) anything new: a task, a time, or another person's step. */
function holdsBeside(reason: WaitReason, by: string): boolean {
  return reason.kind === 'task' || reason.kind === 'time' || reason.who !== by;
}

/** The statuses that end the step an approval was for: the change merged and waits on its proof, landed, or was given up. */
const STEP_ENDS: readonly TaskStatus[] = ['verifying', 'done', 'dropped'];

/**
 * The approval a status change would clear before its step ends (T3207): a set that only records progress, such as
 * in-progress with a note once the approved merge is queued, clears the approval as any new status does, and the merge
 * is then refused. Null when the task holds no approval, the status ends its step, or it keeps the answer (`keptAnswer`,
 * which reads the set's note for a head the approval does not name).
 */
export function droppedApproval(task: Task, status: TaskStatus, waits: readonly WaitReason[], note: string | null): ApprovalAnswer | null {
  const { answer } = task;
  if (answer === null || answer.verdict !== 'approved' || STEP_ENDS.includes(status)) {
    return null;
  }
  return keptAnswer(task, status, waits, note) === null ? answer : null;
}

function withStatus(task: Task, event: Extract<RegisterEvent, { type: 'status' }>): Task {
  const waits = WAIT_STATUSES.includes(event.status) ? (event.waits ?? []) : [];
  const answer = keptAnswer(task, event.status, waits, event.note);
  return {
    ...task,
    status: event.status,
    statusAt: event.status === task.status ? task.statusAt : event.at,
    inProgressMs: event.status === task.status ? task.inProgressMs : timeInProgress(task, Date.parse(event.at)),
    waitsAt: namesNewWait(task.answer === null || answer !== null ? task.waits : [], waits) ? event.at : task.waitsAt,
    note: event.note,
    evidence: event.evidence ?? task.evidence,
    skill: event.skill,
    waits,
    card: WAIT_STATUSES.includes(event.status) ? (event.card ?? null) : null,
    answer,
    decided: null,
    approvals: askedIn(task.approvals, waits),
    proof: event.status === 'verifying' ? (event.proof ?? null) : null,
    watch: event.status === 'done' ? (event.watch ?? null) : null,
    reparks: reparksAfter(task, event),
    followups: event.followups === undefined ? task.followups : [...new Set([...task.followups, ...event.followups])],
    review: event.review === undefined ? task.review : { ...task.review, ...event.review },
    startedAt: task.startedAt ?? (event.status === 'in-progress' || event.status === 'verifying' ? event.at : null),
    updatedAt: event.at,
    updatedBy: event.by,
    ownerSeenAt: event.by === task.owner ? event.at : task.ownerSeenAt,
  };
}

/**
 * The milliseconds the task has spent in progress up to `at` (T5043): the stretches before its current status, plus the
 * current one while it is in progress. A clock that went back before the status change counts the current stretch as 0.
 */
export function timeInProgress(task: Pick<Task, 'status' | 'statusAt' | 'inProgressMs'>, at: number): number {
  return task.status === 'in-progress' ? task.inProgressMs + Math.max(0, at - Date.parse(task.statusAt)) : task.inProgressMs;
}

/** True when setting `status` with `waits` re-parks the task's proof, as {@link Task.reparks} counts it. */
export function isRepark(task: Task, status: TaskStatus, waits: readonly WaitReason[]): boolean {
  return status === 'verifying' && task.status === 'verifying' && task.waits.length > 0 && namesNewWait(task.waits, waits);
}

function reparksAfter(task: Task, event: Extract<RegisterEvent, { type: 'status' }>): number {
  if (event.status !== 'verifying') {
    return 0;
  }
  return isRepark(task, event.status, event.waits ?? []) ? task.reparks + 1 : task.reparks;
}

/**
 * A task a team import carried here (T5950): what was audited, asked or answered on the old machine is cleared, as
 * its audits pin bytes the import rewrote and its card, decision, approval and verdict were given there; its status
 * and waits stay, so the task asks anew.
 */
function imported(task: Task, { at, by }: ImportedEvent): Task {
  return { ...task, audits: [], card: null, answer: null, decided: null, securityVerdict: null, updatedAt: at, updatedBy: by, ownerSeenAt: by === task.owner ? at : task.ownerSeenAt };
}

/** A step added, done, dropped or opened again (T5202): the task's own status, waits and answers stay as they are. */
function withSubtask(task: Task, event: SubtaskEvent): Task {
  const { at, by } = event;
  return { ...task, subtasks: withSubtaskChange(task.subtasks, event, at, by), updatedAt: at, updatedBy: by, ownerSeenAt: by === task.owner ? at : task.ownerSeenAt };
}

/**
 * An update's note from the task's owner is its note from then on, as a restated one on `set` is, so show and the
 * waiting text print it at once; a note from any other session adds context to the history only, since the note a
 * task shows is its owner's (T630). An update with a `verdict` is the lead's answer to the task's approval wait, its
 * note what the lead checked (T684). An update's `waits` (a Later, T1295, or a Decided, T1366) replace a waiting or
 * verifying task's, so the time the owner put it off to is one of its waits, or the owner's wait is gone; a Decided
 * marks the task `decided`. On a task in any other status they mean nothing. A pin holds for the owner it was set for:
 * handing the task on clears it, unless the same update pins it (T637). An update that gives a size, or clears it,
 * gives its size base too (T649). An update with an `audit` pins a hand step file for the task, by the session that
 * wrote it (T2312). An update that gives a description, or clears it, ends the mark of a cut one (T4781): the task
 * holds its text whole again. An update's `card` (#3699) replaces a waiting or verifying task's card, its waits kept.
 */
function withChanges(task: Task, { changes, note, at, by, verdict, waits, decided, decidedOf, ownerProof, answer: ownerAnswer, sizeBase, audit, securityVerdict, card }: UpdateEvent): Task {
  const priorityAt = changes.priority === undefined || changes.priority === task.priority ? task.priorityAt : at;
  const shown = note !== null && by === task.owner ? note : task.note;
  const answer = verdict === undefined ? task.answer : { verdict, by, at, note };
  const waitable = WAIT_STATUSES.includes(task.status);
  const kept = waits !== undefined && waitable ? waits : task.waits;
  const decision =
    decided === true && waitable
      ? {
          by,
          at,
          note,
          ...(decidedOf === undefined ? {} : { of: decidedOf }),
          ...(ownerProof === undefined ? {} : { ownerProof }),
          ...(ownerAnswer === undefined ? {} : { answer: ownerAnswer }),
        }
      : task.decided;
  const cleared = decided === true && waitable ? approvalsDropped(task.waits, kept) : [];
  const asked = waits !== undefined && waitable ? askedIn(task.approvals, kept) : task.approvals;
  const approvals = cleared.length > 0 && decision !== null ? { ...asked, decided: { ...decision, cleared } } : asked;
  const base = changes.size === undefined ? task.sizeBase : (sizeBase ?? null);
  const next: Task = {
    ...task,
    ...changes,
    descriptionCut: changes.description === undefined ? task.descriptionCut : null,
    note: shown,
    answer,
    decided: decision,
    approvals,
    waits: kept,
    card: card !== undefined && waitable ? card : task.card,
    waitsAt: namesNewWait(task.waits, kept) ? at : task.waitsAt,
    sizeBase: base,
    audits: audit === undefined ? task.audits : withAudit(task.audits, { ...audit, by, at }),
    securityVerdict: securityVerdict === undefined ? task.securityVerdict : { ...securityVerdict, by, at },
    updatedAt: at,
    updatedBy: by,
    priorityAt,
  };
  if (next.owner !== task.owner) {
    return { ...next, pin: changes.pin ?? null, assignedAt: at, ownerSeenAt: by === next.owner ? at : null };
  }
  return { ...next, ownerSeenAt: by === next.owner ? at : task.ownerSeenAt };
}
