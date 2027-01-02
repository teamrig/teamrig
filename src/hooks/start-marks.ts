import { instantField, stringField, type JsonRecord } from '../core/guards.ts';
import { hostSessionOf } from '../core/host-session.ts';
import { parseJsonl, toJsonlLine } from '../core/jsonl.ts';
import type { LogFile } from '../core/log-file.ts';
import { START_KINDS, type StartKind } from '../ports/host/index.ts';
import type { SessionRecord } from '../sessions/record.ts';
import { HINT_VERSION } from './hint-log.ts';

/**
 * Whether each conversation got its start (T8093). The session-start hook prints once, at its very end, so a hook the
 * host cut at its time limit gave the session nothing, and nothing said so: the tab went on without its rules, its
 * handover or its inbox mark. So a start is marked begun before its slow reads and given once it printed, and a prompt
 * that finds one begun and not given gives it then.
 *
 * The marks are lines of `bind-hints.jsonl`, keyed by the host session like the hints beside them, so a tab that is no
 * team session yet has its marks too and is given no second start once it is bound.
 */

const BEGUN = 'start-begun';
const GIVEN = 'start-given';

/** A start that began and was not given. */
export interface OpenStart {
  /** Undefined when the host did not say why the session started. */
  readonly kind: StartKind | undefined;
  /** When it began, epoch ms. */
  readonly since: number;
}

/** What the marks say of one conversation. */
export interface StartMarksRead {
  /** Whether it has any mark: with none, teamrig saw no start of it. */
  readonly marked: boolean;
  /** When its newest given start was given, epoch ms. */
  readonly givenAt: number | undefined;
  /** The first start begun after that one: nothing was given since, so the conversation still misses it. */
  readonly open: OpenStart | undefined;
}

export const NO_START_MARKS: StartMarksRead = { marked: false, givenAt: undefined, open: undefined };

function begunReason(kind: StartKind | undefined): string {
  return kind === undefined ? BEGUN : `${BEGUN} ${kind}`;
}

/** The marks of `conversation` among the log's `records`, in the order they were written. */
export function startMarksOf(records: readonly JsonRecord[], conversation: string): StartMarksRead {
  let read = NO_START_MARKS;
  for (const record of records) {
    const at = instantField(record, 'at');
    const [mark, word] = (stringField(record, 'reason') ?? '').split(' ');
    if (at === undefined || hostSessionOf(record, 'claudeSession') !== conversation) {
      continue;
    }
    if (mark === GIVEN) {
      read = { marked: true, givenAt: at, open: undefined };
    } else if (mark === BEGUN) {
      read = { ...read, marked: true, open: read.open ?? { kind: START_KINDS.find((kind) => kind === word), since: at } };
    }
  }
  return read;
}

/** The start marks in the team's hint log. */
export class StartMarks {
  private readonly log: LogFile;

  constructor(log: LogFile) {
    this.log = log;
  }

  async of(conversation: string): Promise<StartMarksRead> {
    return startMarksOf(parseJsonl((await this.log.read()) ?? '').records.map(({ record }) => record), conversation);
  }

  async begin(conversation: string, kind: StartKind | undefined, at: Date): Promise<void> {
    await this.mark(conversation, begunReason(kind), at);
  }

  async give(conversation: string, at: Date): Promise<void> {
    await this.mark(conversation, GIVEN, at);
  }

  private async mark(conversation: string, reason: string, at: Date): Promise<void> {
    await this.log.append(toJsonlLine({ v: HINT_VERSION, claudeSession: conversation, reason, at: at.toISOString() }));
  }
}

/**
 * The kind of the start `conversation` missed when it has no mark at all, as its hook was cut before the first one: its
 * prompt moved the session's record here from another conversation (`before`, `after`: the record around that move).
 * The same process means the context was wiped in it, another one that the session opened anew. Undefined when no start
 * was missed: a second tab, a fork or a headless run leaves the live tab's record alone, and a tab from before the marks
 * has its record on its own conversation already.
 */
export function movedStartOf(before: SessionRecord | undefined, after: SessionRecord | undefined, conversation: string): StartKind | undefined {
  if (before === undefined || before.hostSession === conversation || after?.hostSession !== conversation) {
    return undefined;
  }
  return before.claudePid === after.claudePid ? 'cleared' : 'new';
}
