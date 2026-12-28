import type { PromptSender, TurnLogKind } from '../turn-log/entry.ts';
import type { PlacedEntry } from '../turn-log/store.ts';
import { validUntilOf, type NoTurnsReason } from './conversations.ts';
import { jsonBytesOf } from './json-bytes.ts';
import { ServedText, type Cut, type SecretShapes } from './text.ts';

/** One line of a conversation, as the team's turn log keeps it. */
export interface ServedTurn {
  /** Its place in the session's log, `<UTC hour>.<line number>`: it never changes, as a log is only appended to. */
  readonly id: string;
  /** ISO in UTC. */
  readonly at: string;
  /** What it records: `prompt`, `reply` or `clear`. A plain string, as a minor may add a kind. */
  readonly kind: TurnLogKind;
  /** Who submitted a prompt: `person`, `teamrig` (a wake) or `host` (the AI CLI itself); null on any other kind. */
  readonly by: 'person' | PromptSender | null;
  readonly text: string;
  /** Whether teamrig logged only the text's end. */
  readonly truncated: boolean;
}

/** The `turns` document's own fields: one conversation's lines inside the kept hours. */
export interface TurnsBody {
  readonly session: string;
  readonly conversation: string;
  /** How many hours back the turn log is kept and served (`turnLog.keepHours`). */
  readonly keepHours: number;
  /** When the oldest line served passes the kept hours, ISO in UTC; null with no line. */
  readonly validUntil: string | null;
  /** Oldest first. */
  readonly turns: readonly ServedTurn[];
  /** On a paged read, the id the page of older lines is asked with (`--after`); null when no older line is left. */
  readonly next: string | null;
  /** Why `turns` is empty; null when it is not. */
  readonly empty: NoTurnsReason | null;
  readonly cuts: readonly Cut[];
}

/**
 * One page of a conversation: its newest lines, or those older than the line `after` names, as many as fit in
 * `maxBytes` of their JSON, and always at least one, so a page always moves on.
 */
export interface TurnsPage {
  readonly after: string | null;
  readonly maxBytes: number;
}

/** The entries of one UTC hour of the session's log, as its file is named. */
export interface HourEntries {
  readonly hour: string;
  readonly entries: readonly PlacedEntry[];
}

export interface TurnsInput {
  readonly session: string;
  readonly conversation: string;
  readonly keepHours: number;
  /** The session's entries inside the kept hours, every conversation's, the oldest hour first. */
  readonly hours: readonly HourEntries[];
  /** The one page to serve; null serves every line in one answer. */
  readonly page: TurnsPage | null;
  /** Why there is no entry, when the log is off or has no folder; null when it was read. */
  readonly missing: NoTurnsReason | null;
  readonly shapes: SecretShapes;
}

const TURN_ID = /^\d{4}-\d{2}-\d{2}T\d{2}\.[1-9]\d{0,8}$/u;

/** Whether `text` has the form of a served line's id, the only text a page of `turns` is asked after. */
export function isTurnId(text: string): boolean {
  return TURN_ID.test(text);
}

/** An entry with the two halves of its id, which are its order in the log. */
interface Placed extends PlacedEntry {
  readonly hour: string;
}

/**
 * The `turns` document's body. A page is filled from the newest line back and served oldest first. Its `after` need
 * not name a line still kept: the lines before that place are served, so a file pruned between two pages means no
 * older line, never an error. Each line is scanned on its own, so `cuts` lists those of the lines served alone.
 */
export function turnsBody(input: TurnsInput): TurnsBody {
  const older = placedOf(input);
  const turns: ServedTurn[] = [];
  const cuts: Cut[] = [];
  let bytes = 0;
  let next: string | null = null;
  for (const placed of older.reverse()) {
    const served = new ServedText(input.shapes);
    const turn = servedTurn(placed, served);
    const last = turns.at(-1);
    if (input.page !== null) {
      bytes += jsonBytesOf(turn) + (last === undefined ? 0 : 1);
      if (last !== undefined && bytes > input.page.maxBytes) {
        next = last.id;
        break;
      }
    }
    turns.push(turn);
    cuts.push(...served.cuts);
  }
  const oldest = turns.reduce((least, turn) => Math.min(least, Date.parse(turn.at)), Number.POSITIVE_INFINITY);
  return {
    session: input.session,
    conversation: input.conversation,
    keepHours: input.keepHours,
    validUntil: validUntilOf(oldest, input.keepHours),
    turns: turns.reverse(),
    next,
    empty: turns.length > 0 ? null : (input.missing ?? 'none-kept'),
    cuts: cuts.reverse(),
  };
}

/** The conversation's entries before the page's `after`, in the order written. */
function placedOf({ hours, conversation, page }: TurnsInput): Placed[] {
  const after = page?.after ?? null;
  return hours
    .flatMap(({ hour, entries }) => entries.map((placed) => ({ hour, ...placed })))
    .filter((placed) => placed.entry.claude === conversation && (after === null || isBefore(placed, after)));
}

/** Whether an entry was written before the line `id` names: hours compare as text, line numbers as numbers. */
function isBefore({ hour, line }: Placed, id: string): boolean {
  const dot = id.lastIndexOf('.');
  const otherHour = id.slice(0, dot);
  return hour < otherHour || (hour === otherHour && line < Number(id.slice(dot + 1)));
}

function servedTurn({ hour, line, entry }: Placed, served: ServedText): ServedTurn {
  const id = `${hour}.${line}`;
  return {
    id,
    at: entry.at,
    kind: entry.kind,
    by: entry.kind === 'prompt' ? (entry.from ?? 'person') : null,
    text: served.plain(id, 'text', entry.text),
    truncated: entry.truncated === true,
  };
}
