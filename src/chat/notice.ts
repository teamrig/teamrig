import type { TimeZone } from '../core/zone.ts';
import type { ChatBody, ChatMark } from '../plugin-api/chat.ts';
import { NOTICE_KIND_SPECS, type NoticeField, type NoticeKind } from './kind.ts';
import { redactText, safeLinkTarget, unsafeShape, type RedactDeps } from './redact.ts';

/**
 * A chat notice built from structured fields (#2473 slice 1, C3), and the body it is sent as. The first line tells
 * senders apart (rule 6): `team · session · T<id>`, then the time with its zone and the notice's short id (`N42`).
 * The second line starts with the kind's word and shows its fields in the kind's order. The text reads well with no
 * marks; the first line is bold and a link is marked on its own text.
 */

/** What raises a notice: the sender, the task it is about, and the kind's fields, by name. */
export interface NoticeInput {
  readonly kind: NoticeKind;
  /** The sender's team id, shown as its alias when the config names one. */
  readonly team: string;
  /** The sending session's name, or `alerts` for the host's alert jobs. */
  readonly session: string;
  /** The task the notice is about, `T<n>`; left out for one about none (a page). */
  readonly task?: string;
  readonly fields: Readonly<Record<string, string | number>>;
}

/** A run of a body's text, and the mark on it if any. */
export interface Segment {
  readonly text: string;
  readonly mark?: { readonly kind: ChatMark['kind']; readonly target?: string };
}

/** A notice ready to send: its short id, its kind and its line, kept as segments so a digest can fold several. */
export interface BuiltNotice {
  readonly id: number;
  readonly kind: NoticeKind;
  readonly team: string;
  readonly session: string;
  readonly task?: string;
  readonly at: number;
  readonly line: readonly Segment[];
}

export type BuildResult = { readonly kind: 'built'; readonly notice: BuiltNotice } | { readonly kind: 'refused'; readonly reason: string };

export interface BuildDeps extends RedactDeps {
  readonly zone: TimeZone;
  /** A team's short name in the chat, by team id (`chat.aliases`). */
  readonly aliases: Readonly<Record<string, string>>;
}

const ID_VALUE = /^[A-Za-z0-9][A-Za-z0-9.:_-]{0,39}$/;
const TASK = /^T\d{1,9}$/;
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
/** The longest free text a notice carries, in UTF-16 code units: a phone screen's worth, not a document. */
export const MAX_NOTICE_TEXT = 600;

/** Why `value` is not a value of `field`'s type, or undefined when it is. */
function fieldProblem(field: NoticeField, value: string | number): string | undefined {
  switch (field.type) {
    case 'id':
      return typeof value === 'string' && ID_VALUE.test(value) ? undefined : `${field.name} must be a short id`;
    case 'count':
      return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? undefined : `${field.name} must be a whole number from 0`;
    case 'text':
      return typeof value === 'string' && value.trim() !== '' && value.length <= MAX_NOTICE_TEXT ? undefined : `${field.name} must be text of 1 to ${MAX_NOTICE_TEXT} characters`;
    case 'link':
      return typeof value === 'string' && value.startsWith('https://') ? undefined : `${field.name} must be an https link`;
  }
}

/**
 * The segments of one field, redacted: an id or a count as it is (its shape holds no free text, and the check on the
 * whole message reads it), free text redacted and checked, a link cleaned and checked. A text that still fails is a
 * refusal, so the notice is not sent; a link that fails is left out, as the notice reads whole without it.
 */
function fieldSegments(field: NoticeField, value: string | number, deps: RedactDeps): readonly Segment[] | string {
  const lead = field.label === undefined ? '' : `${field.label} `;
  if (field.type === 'link') {
    const target = safeLinkTarget(String(value), deps);
    return target === undefined ? [] : [{ text: lead }, { text: target, mark: { kind: 'link', target } }];
  }
  if (field.type !== 'text') {
    return [{ text: `${lead}${String(value)}` }];
  }
  const text = redactText(String(value).replace(/\s+/g, ' ').trim(), deps);
  const unsafe = unsafeShape(text, deps);
  return unsafe === undefined ? [{ text: `${lead}${text}` }] : `${field.name} still holds ${unsafe} once redacted`;
}

/** The notice of `input`, numbered `id` at `at`; refused when a field is not its kind's or its text fails the check. */
export function buildNotice(input: NoticeInput, id: number, at: number, deps: BuildDeps): BuildResult {
  const spec = NOTICE_KIND_SPECS[input.kind];
  const refused = (reason: string): BuildResult => ({ kind: 'refused', reason: `a ${input.kind} notice: ${reason}` });
  if (!NAME.test(input.team) || !NAME.test(input.session)) {
    return refused('its team and session must be ids');
  }
  if (input.task !== undefined && !TASK.test(input.task)) {
    return refused('its task must be a task id');
  }
  const stray = Object.keys(input.fields).filter((name) => !spec.fields.some((field) => field.name === name));
  if (stray.length > 0) {
    return refused(`${stray.join(', ')} is no field of the kind; it takes ${spec.fields.map((field) => field.name).join(', ')}`);
  }
  const line: Segment[] = [{ text: spec.title }];
  let first = true;
  for (const field of spec.fields) {
    const value = input.fields[field.name];
    if (value === undefined) {
      continue;
    }
    const problem = fieldProblem(field, value);
    if (problem !== undefined) {
      return refused(problem);
    }
    const segments = fieldSegments(field, value, deps);
    if (typeof segments === 'string') {
      return refused(segments);
    }
    if (segments.length > 0) {
      line.push({ text: first ? ': ' : ' · ' }, ...segments);
      first = false;
    }
  }
  const notice: BuiltNotice = { id, kind: input.kind, team: input.team, session: input.session, at, line, ...(input.task === undefined ? {} : { task: input.task }) };
  // The check again on the whole message as it would go, first line included: an id field, the session or a team's
  // alias goes out as typed, never redacted, so the finished text is held to the same shapes as free text.
  const unsafe = unsafeShape(singleBody(notice, deps).text, deps);
  return unsafe === undefined ? { kind: 'built', notice } : refused(`its message holds ${unsafe}`);
}

/** `HH:MM ZONE` of `at` on the team's clock. */
function clockOf(at: number, zone: TimeZone): string {
  const date = new Date(at);
  const wall = zone.wall(date);
  return `${String(wall.hour).padStart(2, '0')}:${String(wall.minute).padStart(2, '0')} ${zone.label(date)}`;
}

function teamName(team: string, aliases: Readonly<Record<string, string>>): string {
  return Object.hasOwn(aliases, team) ? (aliases[team] ?? team) : team;
}

/** The segments joined into one body, each mark placed on its own run in UTF-16 code units. */
export function bodyOf(segments: readonly Segment[]): ChatBody {
  let text = '';
  const marks: ChatMark[] = [];
  for (const segment of segments) {
    const start = text.length;
    text += segment.text;
    if (segment.mark !== undefined && segment.text.length > 0) {
      marks.push({ kind: segment.mark.kind, start, end: text.length, ...(segment.mark.target === undefined ? {} : { target: segment.mark.target }) });
    }
  }
  return { text, marks };
}

/** One notice as its own message: the bold first line, then its line. */
export function singleBody(notice: BuiltNotice, deps: Pick<BuildDeps, 'zone' | 'aliases'>): ChatBody {
  const task = notice.task === undefined ? '' : ` · ${notice.task}`;
  const head = `${teamName(notice.team, deps.aliases)} · ${notice.session}${task} · ${clockOf(notice.at, deps.zone)} · N${notice.id}`;
  return bodyOf([{ text: head, mark: { kind: 'bold' } }, { text: '\n' }, ...notice.line]);
}

/**
 * Several notices of one sender as one digest (rule 7): the bold first line names the sender, how many it folds and
 * the time; each notice is a list item led by its short id and task, so a reply can name the one it answers. One
 * notice alone goes as itself.
 */
export function digestBody(notices: readonly BuiltNotice[], at: number, deps: Pick<BuildDeps, 'zone' | 'aliases'>): ChatBody {
  const [only] = notices;
  if (only === undefined) {
    throw new Error('a digest folds one notice or more');
  }
  if (notices.length === 1) {
    return singleBody(only, deps);
  }
  const head = `${teamName(only.team, deps.aliases)} · ${only.session} · ${notices.length} notices · ${clockOf(at, deps.zone)}`;
  let text = head;
  const marks: ChatMark[] = [{ kind: 'bold', start: 0, end: head.length }];
  for (const notice of notices) {
    const task = notice.task === undefined ? '' : ` · ${notice.task}`;
    const item = bodyOf([{ text: `N${notice.id}${task} · ` }, ...notice.line]);
    text += '\n';
    const start = text.length;
    text += item.text;
    marks.push({ kind: 'list', start, end: text.length }, ...item.marks.map((mark) => ({ ...mark, start: start + mark.start, end: start + mark.end })));
  }
  return { text, marks };
}
