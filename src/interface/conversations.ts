import { clipEnd } from '../core/clip.ts';
import type { WorkMark } from '../register/work-marks.ts';
import type { TurnLogEntry } from '../turn-log/entry.ts';
import { ServedText, type Cut, type SecretShapes } from './text.ts';

/** The most characters a conversation's opening line is served with. */
export const OPENING_CHARS = 200;

/** How a conversation opened: the first words a person wrote in it, or, with none, the AI CLI's first reply. */
export interface ServedOpening {
  readonly by: 'person' | 'reply';
  /** The text's first line with words, at most {@link OPENING_CHARS} characters. */
  readonly text: string;
}

/** One conversation a session held in its tab, as the team's turn log keeps it. */
export interface ServedConversation {
  readonly session: string;
  /** The AI CLI's own id of the conversation, opaque; `turns` is asked its lines by the session and this id. */
  readonly conversation: string;
  /** Its first and last line's time inside the kept hours, ISO in UTC. */
  readonly firstAt: string;
  readonly lastAt: string;
  /** When the session's next conversation began, ISO in UTC; null for its newest. */
  readonly nextAt: string | null;
  /** How many lines it has inside the kept hours. */
  readonly lines: number;
  /** Null when it holds neither a person's words nor a reply's. */
  readonly opening: ServedOpening | null;
  /**
   * The tasks the session worked in it, in the order first worked: it wrote a status or an update on a task it owned
   * at that moment, from the conversation's first line until its next conversation began.
   */
  readonly tasks: readonly string[];
}

/** Why no conversation is served: the turn log is off, it has no folder yet, or it holds nothing in the kept hours. */
export type NoTurnsReason = 'log-off' | 'no-log' | 'none-kept';

/** The `conversations` document's own fields. */
export interface ConversationsBody {
  /** How many hours back the turn log is kept and served (`turnLog.keepHours`). */
  readonly keepHours: number;
  /** When the body next changes by the clock alone, as its oldest line passes the kept hours, ISO in UTC; null with no line. */
  readonly validUntil: string | null;
  /** The conversation with the newest last line first. */
  readonly conversations: readonly ServedConversation[];
  /** Why `conversations` is empty; null when it is not. */
  readonly empty: NoTurnsReason | null;
  readonly cuts: readonly Cut[];
}

export interface ConversationsInput {
  readonly keepHours: number;
  /** Each session's entries inside the kept hours, in the order written. */
  readonly sessions: ReadonlyMap<string, readonly TurnLogEntry[]>;
  /** What the sessions worked, oldest first (`workMarksOf`). */
  readonly marks: readonly WorkMark[];
  /** Why there is no entry, when the log is off or has no folder; null when it was read. */
  readonly missing: NoTurnsReason | null;
  readonly shapes: SecretShapes;
}

/** One conversation's entries, times in epoch ms. */
interface Group {
  readonly conversation: string;
  readonly entries: readonly TurnLogEntry[];
  readonly firstAt: number;
  readonly lastAt: number;
}

/**
 * The `conversations` document's body: each session's entries grouped by the AI CLI's conversation id. Every opening
 * is scanned whole before it is clipped, so a secret's shape is never cut in two; a cut names the conversation as
 * `<session>/<conversation id>`.
 */
export function conversationsBody(input: ConversationsInput): ConversationsBody {
  const served = new ServedText(input.shapes);
  const found = [...input.sessions].flatMap(([session, entries]) => {
    const groups = groupsOf(entries);
    const marks = input.marks.filter((mark) => mark.session === session);
    return groups.map((group, index) => ({ session, group, nextAt: groups[index + 1]?.firstAt ?? null, marks }));
  });
  found.sort((a, b) => b.group.lastAt - a.group.lastAt || compareText(a.session, b.session) || compareText(a.group.conversation, b.group.conversation));
  const oldest = found.reduce((least, { group }) => Math.min(least, group.firstAt), Number.POSITIVE_INFINITY);
  return {
    keepHours: input.keepHours,
    validUntil: validUntilOf(oldest, input.keepHours),
    conversations: found.map(({ session, group, nextAt, marks }) => ({
      session,
      conversation: group.conversation,
      firstAt: new Date(group.firstAt).toISOString(),
      lastAt: new Date(group.lastAt).toISOString(),
      nextAt: nextAt === null ? null : new Date(nextAt).toISOString(),
      lines: group.entries.length,
      opening: openingOf(`${session}/${group.conversation}`, group.entries, served),
      tasks: workedIn(marks, group.firstAt, nextAt),
    })),
    empty: found.length > 0 ? null : (input.missing ?? 'none-kept'),
    cuts: served.cuts,
  };
}

const HOUR_MS = 3_600_000;

/** The first moment the line at `oldest` (ms) is past the kept hours; null with no line. */
export function validUntilOf(oldest: number, keepHours: number): string | null {
  // A line exactly `keepHours` old is still served.
  return Number.isFinite(oldest) ? new Date(oldest + keepHours * HOUR_MS + 1).toISOString() : null;
}

/** A session's conversations, the one that began first first. */
function groupsOf(entries: readonly TurnLogEntry[]): readonly Group[] {
  const byConversation = new Map<string, TurnLogEntry[]>();
  for (const entry of entries) {
    const held = byConversation.get(entry.claude);
    if (held === undefined) {
      byConversation.set(entry.claude, [entry]);
    } else {
      held.push(entry);
    }
  }
  return [...byConversation]
    .map(([conversation, held]) => {
      const times = held.map((entry) => Date.parse(entry.at));
      return {
        conversation,
        entries: held,
        firstAt: times.reduce((least, at) => Math.min(least, at)),
        lastAt: times.reduce((most, at) => Math.max(most, at)),
      };
    })
    .sort((a, b) => a.firstAt - b.firstAt);
}

function openingOf(id: string, entries: readonly TurnLogEntry[], served: ServedText): ServedOpening | null {
  const person = firstWords(entries.filter((entry) => entry.kind === 'prompt' && entry.from === undefined));
  const line = person ?? firstWords(entries.filter((entry) => entry.kind === 'reply'));
  return line === undefined ? null : { by: person === undefined ? 'reply' : 'person', text: clipEnd(served.plain(id, 'opening', line), OPENING_CHARS) };
}

/** The first line with words among the entries' texts. */
function firstWords(entries: readonly TurnLogEntry[]): string | undefined {
  for (const entry of entries) {
    const line = entry.text.split('\n').find((part) => part.trim() !== '');
    if (line !== undefined) {
      return line.trim();
    }
  }
  return undefined;
}

/** The tasks marked from `from` until `until` (null: no end), each once, in the order first marked. */
function workedIn(marks: readonly WorkMark[], from: number, until: number | null): readonly string[] {
  return [...new Set(marks.filter((mark) => mark.at >= from && (until === null || mark.at < until)).map((mark) => mark.task))];
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
