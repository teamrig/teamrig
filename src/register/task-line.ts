import { isNonNegativeInteger, isRecord, type JsonRecord } from '../core/guards.ts';
import { parseOwnerProofRecord } from '../owner-proof/record.ts';
import { parseCard, type DecisionCard } from './card.ts';
import { parseOwnerAnswer } from './owner-answer.ts';
import { parseDescriptionCut } from './description-cut.ts';
import { diskPriority, isApprovalVerdict, parseCompleteTaskFields, parseFollowups, parseSizeBase, type SizeBase, type TaskFieldName } from './events.ts';
import { NO_APPROVALS, type ApprovalAnswer, type ApprovalTrail, type OwnerDecision, type Task } from './fold.ts';
import { parseAuditPin, type HandStepAudit } from './hand-step.ts';
import { SHORT_TASK_LINES_LAYOUT_VERSION } from './marker.ts';
import { isTaskStatus, TASK_ID } from './model.ts';
import { parseReview } from './review.ts';
import { parseSecurityVerdictPin, type SecurityVerdict } from './security-verdict.ts';
import { parseSubtasks } from './subtasks.ts';
import { parseWaits } from './waits.ts';

// No node: import here: the layout reads task lines, and the read entry (src/read) runs without Node's modules.

/**
 * A task's folded state as one line of the snapshot (T4076): the snapshot keeps one such line per task instead of its
 * events, so its size follows the tasks kept, not their history. The line holds the task whole, `{type: 'task', task}`
 * (the task has a `type` of its own), and reads back to exactly the task written. A line missing a field this code
 * folds is no task line: a snapshot written before a new fold field existed is then skipped for the history, which
 * folds it, until the next compaction writes the field. The one exception is `inProgressMs` (#2584): a snapshot
 * written before it existed (before 0.508.0) is only rewritten at the next archive, so skipping it folded the whole
 * history on every read for days. Its absence reads as 0, which only drops in-progress stretches that ended before the
 * snapshot (the current one counts from `statusAt`); `teamrig compact --from-history` restores them exactly. So is
 * `approvals` (T5900): its absence reads as no approval asked, which only forgets asks from before the snapshot. So are
 * `subtasks` (T5202): their absence reads as none, exact for every line written before subtasks existed; only a
 * snapshot an older teamrig wrote over a newer one's subtask lines forgets them.
 */

/** The `type` of a task line. */
export const TASK_LINE_TYPE = 'task';

/**
 * The task fields a line leaves out while they hold the value a create without them gets (#1497). Every reader of a
 * task line already reads a missing task field as that value (parseCompleteTaskFields), so the shorter line reads back
 * to the same task on every teamrig that reads task lines. On a busy team these fields at that value were 8% of the
 * snapshot.
 */
const TASK_FIELD_DEFAULTS: JsonRecord = {
  description: null,
  ref: null,
  due: null,
  goals: [],
  noGoal: false,
  week: null,
  after: [],
  size: null,
  type: null,
  critical: false,
  pin: null,
  exempt: null,
  workClass: null,
  prepares: null,
  level: null,
  designFile: null,
};

/**
 * The fold fields a line of layout 6 or later leaves out while they hold the value a new task starts with (fold.ts
 * `created`), and that a reader of such a line puts back. A teamrig that reads layout 5 at most never meets such a
 * line: it reads the header as a newer snapshot. A fold field added later joins only with a layout of its own, so a
 * line from before it existed still reads as missing it. On a busy team these fields at that value were 8% of the
 * snapshot.
 */
function foldFieldDefaults(): JsonRecord {
  return {
    descriptionCut: null,
    note: null,
    evidence: null,
    skill: null,
    waits: [],
    card: null,
    answer: null,
    decided: null,
    proof: null,
    watch: null,
    reparks: 0,
    followups: [],
    review: {},
    sizeBase: null,
    audits: [],
    securityVerdict: null,
    startedAt: null,
    inProgressMs: 0,
    ownerSeenAt: null,
    approvals: { asked: [], decided: null },
    subtasks: [],
  };
}

/** The fields a line written at layout `v` leaves out at their default, with that default. */
function defaultsAt(v: unknown): JsonRecord {
  return typeof v === 'number' && v >= SHORT_TASK_LINES_LAYOUT_VERSION ? { ...TASK_FIELD_DEFAULTS, ...foldFieldDefaults() } : TASK_FIELD_DEFAULTS;
}

function atDefault(defaults: JsonRecord, key: string, value: unknown): boolean {
  if (!Object.hasOwn(defaults, key)) {
    return false;
  }
  const empty = defaults[key];
  if (Array.isArray(empty)) {
    return Array.isArray(value) && value.length === 0;
  }
  // A record default with fields (approvals) matches only the same fields; key order is the create order.
  return isRecord(empty) ? isRecord(value) && JSON.stringify(value) === JSON.stringify(empty) : value === empty;
}

/**
 * The record a task line holds, under the layout version `v` the snapshot it sits in was written at. Its priority is
 * written as an event line writes it (a blocker as p0 with its mark), since parseTaskLine reads it with the same
 * field parser (T5541), and the defaults are left out of that disk form.
 */
export function taskLineRecord(v: number, task: Task): JsonRecord {
  const defaults = defaultsAt(v);
  const kept = Object.entries(diskPriority(task)).filter(([key, value]) => !atDefault(defaults, key, value));
  return { v, type: TASK_LINE_TYPE, task: Object.fromEntries(kept) };
}

/** True for a record a task line holds, whatever it says of its task. */
export function isTaskLine(record: JsonRecord): boolean {
  return record['type'] === TASK_LINE_TYPE;
}

type TextKey = 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'assignedAt' | 'statusAt' | 'waitsAt' | 'priorityAt';
const TEXT_KEYS: readonly TextKey[] = ['createdAt', 'createdBy', 'updatedAt', 'updatedBy', 'assignedAt', 'statusAt', 'waitsAt', 'priorityAt'];

type NullableTextKey = 'note' | 'evidence' | 'skill' | 'proof' | 'watch' | 'startedAt' | 'ownerSeenAt';
const NULLABLE_TEXT_KEYS: readonly NullableTextKey[] = ['note', 'evidence', 'skill', 'proof', 'watch', 'startedAt', 'ownerSeenAt'];

function textsOf(record: JsonRecord): Record<TextKey, string> | string {
  const texts: Record<TextKey, string> = { createdAt: '', createdBy: '', updatedAt: '', updatedBy: '', assignedAt: '', statusAt: '', waitsAt: '', priorityAt: '' };
  for (const key of TEXT_KEYS) {
    const value = record[key];
    if (typeof value !== 'string') {
      return `${key} is not text`;
    }
    texts[key] = value;
  }
  return texts;
}

function nullableTextsOf(record: JsonRecord): Record<NullableTextKey, string | null> | string {
  const texts: Record<NullableTextKey, string | null> = { note: null, evidence: null, skill: null, proof: null, watch: null, startedAt: null, ownerSeenAt: null };
  for (const key of NULLABLE_TEXT_KEYS) {
    const value = record[key];
    if (value !== null && typeof value !== 'string') {
      return `${key} is neither text nor null`;
    }
    texts[key] = value;
  }
  return texts;
}

/** Who wrote a part and when, as an answer, a decision, an audit and a verdict each carry them. */
function signed(value: JsonRecord): { readonly by: string; readonly at: string } | undefined {
  const { by, at } = value;
  return typeof by === 'string' && typeof at === 'string' ? { by, at } : undefined;
}

function noteOf(value: JsonRecord): string | null | undefined {
  const note = value['note'];
  return note === null || typeof note === 'string' ? note : undefined;
}

function parseAnswer(value: unknown): ApprovalAnswer | null | string {
  if (value === null) {
    return null;
  }
  const by = isRecord(value) ? signed(value) : undefined;
  const note = isRecord(value) ? noteOf(value) : undefined;
  if (!isRecord(value) || by === undefined || note === undefined || !isApprovalVerdict(value['verdict'])) {
    return `bad answer ${JSON.stringify(value)}`;
  }
  return { verdict: value['verdict'], ...by, note };
}

function parseDecided(value: unknown): OwnerDecision | null | string {
  if (value === null) {
    return null;
  }
  const by = isRecord(value) ? signed(value) : undefined;
  const note = isRecord(value) ? noteOf(value) : undefined;
  if (by === undefined || note === undefined) {
    return `bad decision ${JSON.stringify(value)}`;
  }
  const storedAnswer = isRecord(value) ? value['answer'] : undefined;
  const answer = storedAnswer === undefined ? undefined : parseOwnerAnswer(storedAnswer);
  if (typeof answer === 'string') {
    return `bad decision: ${answer}`;
  }
  const storedOf = isRecord(value) ? value['of'] : undefined;
  if (storedOf !== undefined && (typeof storedOf !== 'string' || storedOf === '')) {
    return `bad decision: of is ${JSON.stringify(storedOf)}, not a leader`;
  }
  const answered = { ...(answer === undefined ? {} : { answer }), ...(storedOf === undefined ? {} : { of: storedOf }) };
  const stored = isRecord(value) ? value['ownerProof'] : undefined;
  if (stored === undefined) {
    return { ...by, note, ...answered };
  }
  const ownerProof = parseOwnerProofRecord(stored);
  return typeof ownerProof === 'string' ? `bad decision: ${ownerProof}` : { ...by, note, ownerProof, ...answered };
}

function isTextList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** A task line's approval trail (T5900); absent on a line written before it existed, read as none, see the file comment. */
function parseApprovals(task: JsonRecord): ApprovalTrail | string {
  if (!Object.hasOwn(task, 'approvals')) {
    return NO_APPROVALS;
  }
  const value = task['approvals'];
  if (!isRecord(value) || !isTextList(value['asked'])) {
    return `bad approvals ${JSON.stringify(value)}`;
  }
  const stored = value['decided'];
  if (stored === null) {
    return { asked: value['asked'], decided: null };
  }
  const decision = parseDecided(stored);
  const cleared = isRecord(stored) ? stored['cleared'] : undefined;
  if (typeof decision === 'string' || decision === null || !isTextList(cleared)) {
    return typeof decision === 'string' ? `bad approvals: ${decision}` : `bad approvals ${JSON.stringify(value)}`;
  }
  return { asked: value['asked'], decided: { ...decision, cleared } };
}

function parseCardOrNull(value: unknown): DecisionCard | null | string {
  const card = parseCard(value);
  return card ?? null;
}

function parseSizeBaseOrNull(value: unknown): SizeBase | null | string {
  return value === null ? null : parseSizeBase(value);
}

function parseAudits(value: unknown): readonly HandStepAudit[] | string {
  if (!Array.isArray(value)) {
    return 'audits is not a list';
  }
  const audits: HandStepAudit[] = [];
  for (const item of value) {
    const pin = parseAuditPin(item);
    const by = isRecord(item) ? signed(item) : undefined;
    if (typeof pin === 'string' || by === undefined) {
      return typeof pin === 'string' ? pin : `bad audit ${JSON.stringify(item)}`;
    }
    audits.push({ ...pin, ...by });
  }
  return audits;
}

function parseVerdict(value: unknown): SecurityVerdict | null | string {
  if (value === null) {
    return null;
  }
  const pin = parseSecurityVerdictPin(value);
  const by = isRecord(value) ? signed(value) : undefined;
  if (typeof pin === 'string' || by === undefined) {
    return typeof pin === 'string' ? pin : `bad security verdict ${JSON.stringify(value)}`;
  }
  return { ...pin, ...by };
}

/** The task a task line's record holds, or why it holds none. Never throws. */
export function parseTaskLine(record: JsonRecord): Task | string {
  const written = record['task'];
  if (!isTaskLine(record) || !isRecord(written)) {
    return 'not a task line';
  }
  // Task fields left out read as their default in parseCompleteTaskFields; fold fields are put back here.
  const task = typeof record['v'] === 'number' && record['v'] >= SHORT_TASK_LINES_LAYOUT_VERSION ? { ...foldFieldDefaults(), ...written } : written;
  const { id, status, reparks } = task;
  // Absent on a line written before 0.508.0 (#2584): read as none spent, see the file comment. A short line (layout 6)
  // leaves it out at 0 like the other fold fields, and the defaults above put it back.
  const inProgressMs = Object.hasOwn(task, 'inProgressMs') ? task['inProgressMs'] : 0;
  if (typeof id !== 'string' || !TASK_ID.test(id)) {
    return `id ${JSON.stringify(id)} is not a task id`;
  }
  const problem = (text: string): string => `${id}: ${text}`;
  if (!isTaskStatus(status)) {
    return problem(`status ${JSON.stringify(status)} is not a status`);
  }
  if (!isNonNegativeInteger(reparks)) {
    return problem('reparks is not a count');
  }
  if (!isNonNegativeInteger(inProgressMs)) {
    return problem('inProgressMs is not a count');
  }
  const fields = parseCompleteTaskFields(task);
  if (typeof fields === 'string') {
    return problem(fields);
  }
  const texts = textsOf(task);
  if (typeof texts === 'string') {
    return problem(texts);
  }
  const nullable = nullableTextsOf(task);
  if (typeof nullable === 'string') {
    return problem(nullable);
  }
  const waits = parseWaits(task['waits']);
  if (typeof waits === 'string') {
    return problem(waits);
  }
  const card = parseCardOrNull(task['card']);
  if (typeof card === 'string') {
    return problem(card);
  }
  const answer = parseAnswer(task['answer']);
  if (typeof answer === 'string') {
    return problem(answer);
  }
  const decided = parseDecided(task['decided']);
  if (typeof decided === 'string') {
    return problem(decided);
  }
  const approvals = parseApprovals(task);
  if (typeof approvals === 'string') {
    return problem(approvals);
  }
  const followups = parseFollowups(task['followups']) ?? 'followups is missing';
  if (typeof followups === 'string') {
    return problem(followups);
  }
  const review = parseReview(task['review']) ?? 'review is missing';
  if (typeof review === 'string') {
    return problem(review);
  }
  const sizeBase = parseSizeBaseOrNull(task['sizeBase']);
  if (typeof sizeBase === 'string') {
    return problem(sizeBase);
  }
  const audits = parseAudits(task['audits']);
  if (typeof audits === 'string') {
    return problem(audits);
  }
  const securityVerdict = parseVerdict(task['securityVerdict']);
  if (typeof securityVerdict === 'string') {
    return problem(securityVerdict);
  }
  // Absent on a line written before subtasks existed (T5202): read as none, see the file comment.
  const subtasks = Object.hasOwn(task, 'subtasks') ? parseSubtasks(task['subtasks']) : [];
  if (typeof subtasks === 'string') {
    return problem(subtasks);
  }
  const descriptionCut = parseDescriptionCut(task['descriptionCut']);
  if (typeof descriptionCut === 'string') {
    return problem(descriptionCut);
  }
  if (descriptionCut !== null && fields.description !== null) {
    return problem('holds a description and the mark of a cut one');
  }
  return { ...fields, id, status, descriptionCut, ...nullable, waits, card, answer, decided, approvals, reparks, inProgressMs, followups, review, sizeBase, audits, securityVerdict, subtasks, ...texts };
}
