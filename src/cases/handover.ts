import { SecretScanner } from '../core/secrets.ts';
import { TASK_ID } from '../register/model.ts';
import { cut, linksIn } from './draft.ts';
import { caseBody, FIELD_MAX, TITLE_MAX, type CaseContext, type CaseHeader } from './record.ts';
import type { CaseDraft } from './store.ts';

/**
 * The handover capture (#2931 point 6): a handover may name the work block's decisions and dead ends under one
 * heading, a line each, and the fresh start writes each as a draft case record linked to its tasks, which that
 * session confirms or drops. Reasons a session decided or gave up are what a refresh loses first; a line in the
 * handover is the cheapest moment to keep them.
 */
export const HANDOVER_CASES_SECTION = 'Decisions and dead ends';

/** The most lines one handover turns into drafts: a short list, so a fresh start is not handed a backlog to sort. */
export const HANDOVER_CASES_MAX = 10;

/** The kinds a handover line can name. */
export type HandoverCaseKind = 'decision' | 'dead-end';

/** One line of the section, read. */
export interface HandoverCase {
  readonly kind: HandoverCaseKind;
  readonly title: string;
  readonly tasks: readonly string[];
}

/** What the section held: the lines read, those past the cap, the lines that did not read as one, and those holding a secret. */
export interface HandoverCases {
  readonly cases: readonly HandoverCase[];
  readonly overCap: number;
  readonly unread: number;
  readonly secret: number;
}

const HEADING = /^#{1,6}[ \t]+(.*)$/;
/** `- decision: <what>` or `- dead-end: <what>`, `dead end` spelt either way, any case. */
const ENTRY = /^[-*][ \t]+(decision|dead[- ]end)[ \t]*:[ \t]*(.*\S)[ \t]*$/i;
/** The tasks a line ends with, in parentheses: `(T12)` or `(T12, T14)`. */
const TASKS_TAIL = /[ \t]*\(([^()]*)\)$/;

/** The section's lines: from its heading (any level, the name as a whole word) to the next heading. */
function sectionLines(handover: string): readonly string[] {
  const lines = handover.split(/\r?\n/);
  const name = HANDOVER_CASES_SECTION.toLowerCase();
  const start = lines.findIndex((line) => {
    const heading = HEADING.exec(line.trim())?.[1]?.trim().toLowerCase();
    return heading !== undefined && heading.startsWith(name) && !/^[\p{L}\p{N}]/u.test(heading.slice(name.length));
  });
  if (start < 0) {
    return [];
  }
  const after = lines.slice(start + 1);
  const end = after.findIndex((line) => HEADING.test(line.trim()));
  return (end < 0 ? after : after.slice(0, end)).map((line) => line.trim()).filter((line) => line !== '');
}

/** One line as a case, or undefined when it is not `- decision: ..` or `- dead-end: ..` with some text. */
function caseOf(line: string): HandoverCase | undefined {
  const match = ENTRY.exec(line);
  if (match === null) {
    return undefined;
  }
  const kind: HandoverCaseKind = (match[1] ?? '').toLowerCase() === 'decision' ? 'decision' : 'dead-end';
  let text = match[2] ?? '';
  let tasks: string[] = [];
  const tail = TASKS_TAIL.exec(text);
  const named = tail?.[1]?.split(',').map((part) => part.trim().toUpperCase()) ?? [];
  // Only a tail of task ids alone is the tasks: `(see the log)` stays in the title.
  if (tail !== null && named.length > 0 && named.every((id) => TASK_ID.test(id))) {
    tasks = [...new Set(named)];
    text = text.slice(0, tail.index);
  }
  const title = cut(text, TITLE_MAX);
  return title === '' ? undefined : { kind, title, tasks };
}

/**
 * The decisions and dead ends a handover names, up to `HANDOVER_CASES_MAX`; none when it has no such section. A line
 * `scanner` finds a secret in is left out and counted, since a record's file and slug are read by the whole team.
 */
export function handoverCases(handover: string, scanner: Pick<SecretScanner, 'find'> = new SecretScanner()): HandoverCases {
  const lines = sectionLines(handover);
  const clean = lines.filter((line) => scanner.find(line) === undefined);
  const read = clean.map(caseOf);
  const cases = read.filter((one): one is HandoverCase => one !== undefined);
  return {
    cases: cases.slice(0, HANDOVER_CASES_MAX),
    overCap: Math.max(0, cases.length - HANDOVER_CASES_MAX),
    unread: read.length - cases.length,
    secret: lines.length - clean.length,
  };
}

/** The id of this session's record of the same kind and title, as an earlier start of the same handover wrote; undefined when none. */
export function capturedAs(existing: readonly CaseHeader[], one: HandoverCase, session: string): string | undefined {
  return existing.find((header) => header.kind === one.kind && header.title === one.title && header.decidedBy === session)?.id;
}

/** The draft record of one handover line: decided by the session that wrote the handover, linked to its tasks. */
export function handoverDraft(one: HandoverCase, session: string, context: CaseContext, at: number): CaseDraft {
  const situation = `Named in ${session}'s handover at a context refresh${one.tasks.length === 0 ? '' : `, about ${one.tasks.join(', ')}`}.`;
  const texts: Record<string, string> = one.kind === 'dead-end' ? { Situation: situation, 'What failed': one.title } : { Situation: situation, 'What was done': one.title };
  return {
    header: { kind: one.kind, title: one.title, tasks: one.tasks, links: linksIn(one.title), areas: [], decidedBy: cut(session, FIELD_MAX), at, context, supersedes: [] },
    body: caseBody(one.kind, texts),
  };
}
