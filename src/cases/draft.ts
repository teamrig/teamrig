import { caseBody, FIELD_MAX, TITLE_MAX, type CaseContext, type CaseKind } from './record.ts';
import type { CaseDraft } from './store.ts';

/** Who decided a finished task: the owner's own decision on its card, or the owner's request it came from. */
export const OWNER_DECIDER = 'owner';

/**
 * What a task set done tells about whether it gets a draft record (#2931 point 5): a bug (a critical one is an
 * incident), a task the owner decided, or a task done before and reopened. No other finished task gets one.
 */
export interface DoneFacts {
  readonly bug: boolean;
  readonly critical: boolean;
  /** The task's statuses in write order, the done just set last, from as far back as the log read reaches. */
  readonly statuses: readonly string[];
  /** Whether the owner decided its card, or the task is the owner's own request. */
  readonly ownerDecided: boolean;
}

/** The task a draft is written from: its note, evidence and bug review (#2931 point 5). */
export interface FinishedTask {
  readonly id: string;
  readonly title: string;
  readonly owner: string;
  readonly note: string | null;
  readonly evidence: string | null;
  /** A bug's review parts (register review.ts), by name; empty for any other task. */
  readonly review: Readonly<Record<string, string | undefined>>;
}

/** True when the task was done, then opened again, before this done: a reopened task. */
export function wasReopened(statuses: readonly string[]): boolean {
  const firstDone = statuses.indexOf('done');
  return firstDone >= 0 && statuses.slice(firstDone + 1, -1).some((status) => status !== 'done' && status !== 'dropped');
}

/**
 * The kind of draft a task set done gets, or undefined for one that gets none. One draft a done, by the first that
 * fits: an incident or bug, then a reopen, then an owner's decision, since a bug's review says the most.
 */
export function doneCaseKind(facts: DoneFacts): CaseKind | undefined {
  if (facts.bug) {
    return facts.critical ? 'incident' : 'bug';
  }
  if (wasReopened(facts.statuses)) {
    return 'reopen';
  }
  return facts.ownerDecided ? 'decision' : undefined;
}

/** A text cut to `max` characters, so a long note never makes a header the schema refuses. */
export function cut(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length <= max ? one : `${one.slice(0, max - 1)}…`;
}

/** The web links a text names, each once, in order, held to the header's field length. */
export function linksIn(text: string): string[] {
  const found = text.match(/https?:\/\/[^\s<>()"'`]+/g) ?? [];
  return [...new Set(found.map((link) => link.replace(/[.,;:]+$/, '')))].filter((link) => link.length <= FIELD_MAX);
}

function parts(...texts: ReadonlyArray<string | null | undefined>): string {
  return texts
    .filter((text): text is string => text !== null && text !== undefined && text.trim() !== '')
    .map((text) => text.trim())
    .join('\n\n');
}

/**
 * The draft record of a task set done, from its note, evidence and review. `## Why` stays empty: the owning
 * session adds it in the one step that confirms the record (`teamrig case confirm`).
 */
export function doneDraft(task: FinishedTask, kind: CaseKind, decidedBy: string, context: CaseContext, at: number): CaseDraft {
  const { review } = task;
  const body: Record<string, string> = {
    Situation: parts(`${task.id}: ${task.title}`, review['cause'] === undefined ? undefined : `Cause: ${review['cause']}`),
    'What was done': parts(task.note, task.evidence === null ? undefined : `Evidence: ${task.evidence}`),
    'What failed': parts(review['how'], review['missedTest'], review['missedMonitor'], review['missedLog']),
    'What changed': parts(review['prevent'], review['harden']),
  };
  return {
    header: {
      kind,
      title: cut(task.title, TITLE_MAX),
      tasks: [task.id],
      links: linksIn(parts(task.note, task.evidence)),
      areas: [],
      decidedBy: cut(decidedBy, FIELD_MAX),
      at,
      context,
      supersedes: [],
    },
    body: caseBody(kind, body),
  };
}
