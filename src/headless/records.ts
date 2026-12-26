import { isNonNegativeInteger, isRecord, isStringArray, recordField, stringField, type JsonRecord } from '../core/guards.ts';
import { ASK_KINDS, type AskAnswer, type AskKind } from '../ports/host/driver.ts';
import type { CallUsage } from '../ports/host/transcript-reader.ts';

/**
 * What teamrig records of a session that runs with no tab (T7985): the messages it was sent, its final answers, its
 * asks and how each closed, its turn ends and its states. Text being written, thinking and tool output are not here:
 * the AI CLI's own transcript has them.
 */

/** The format of the files under `state/headless/` this code reads and writes. */
export const HEADLESS_FORMAT = 1;

export const HEADLESS_STATES = ['started', 'idle', 'working', 'waiting', 'ended'] as const;
export type HeadlessState = (typeof HEADLESS_STATES)[number];

const TURN_RESULTS = ['completed', 'interrupted', 'failed'] as const;
export type TurnResult = (typeof TURN_RESULTS)[number];

/** A message sent to the session. It waits from its record on, until a `working` state names it in `took`. */
export interface MessageFact {
  readonly kind: 'message';
  /** Who sent it: `owner`, or a session's name. */
  readonly from: string;
  readonly text: string;
  /** Whether it is a wake: wakes that wait together become one turn, on the newest one's text. */
  readonly wake: boolean;
}

/** How an ask closed: answered, taken back by the host, or lost with the program that asked it. */
export type AskClosing =
  | { readonly outcome: 'answered'; readonly answer: AskAnswer; readonly by: string; readonly where: string }
  | { readonly outcome: 'gone' | 'lost' };

/** What one event tells, before the log gives it its number and time. */
export type HeadlessFact =
  | MessageFact
  /** The final text of a turn. */
  | { readonly kind: 'answer'; readonly text: string }
  | { readonly kind: 'needs-user'; readonly ask: string; readonly type: AskKind; readonly text: string; readonly options: readonly string[] }
  | { readonly kind: 'answered'; readonly ask: string; readonly closing: AskClosing }
  | {
      readonly kind: 'turn-end';
      readonly result: TurnResult;
      readonly usage: CallUsage | undefined;
      readonly error: string | undefined;
      /** Whether the turn's messages are known not to have reached the host, so they wait again. */
      readonly unsent: boolean;
    }
  /** `took` holds the numbers of the messages a turn starts on; empty for a state that starts none. */
  | { readonly kind: 'state'; readonly state: HeadlessState; readonly took: readonly number[] };

export interface EventStamp {
  readonly session: string;
  /** Rises by one within the session, from 1, so a reader asks for what it missed by the last one it has. */
  readonly seq: number;
  /** When it was recorded, in ISO text. */
  readonly at: string;
}

export type HeadlessEvent = HeadlessFact & EventStamp;
export type MessageEvent = MessageFact & EventStamp;

const USAGE_COUNTS = ['input', 'cacheWrite5m', 'cacheWrite1h', 'cacheWriteUnsplit', 'cacheRead', 'output'] as const;

function usageOf(record: JsonRecord): CallUsage | undefined {
  const usage = recordField(record, 'usage');
  const counts = USAGE_COUNTS.map((key) => usage?.[key]).filter(isNonNegativeInteger);
  const [input, cacheWrite5m, cacheWrite1h, cacheWriteUnsplit, cacheRead, output] = counts;
  return input === undefined || cacheWrite5m === undefined || cacheWrite1h === undefined || cacheWriteUnsplit === undefined || cacheRead === undefined || output === undefined
    ? undefined
    : { input, cacheWrite5m, cacheWrite1h, cacheWriteUnsplit, cacheRead, output };
}

/** The ask kind `value` names; undefined for any other value. */
export function askKindOf(value: unknown): AskKind | undefined {
  return ASK_KINDS.find((kind) => kind === value);
}

/** The answer to an ask `value` holds; undefined for damage. */
export function answerOf(value: unknown): AskAnswer | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const kind = value['kind'];
  const text = stringField(value, 'text');
  switch (kind) {
    case 'allow':
    case 'retry':
    case 'stop':
      return { kind };
    case 'deny':
      return { kind, reason: stringField(value, 'reason') };
    case 'text':
      return text === undefined ? undefined : { kind, text };
    default:
      return undefined;
  }
}

/** The closing `value` holds; undefined for damage. */
export function askClosingOf(value: unknown): AskClosing | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const outcome = value['outcome'];
  if (outcome === 'gone' || outcome === 'lost') {
    return { outcome };
  }
  const answer = answerOf(value['answer']);
  const by = stringField(value, 'by');
  const where = stringField(value, 'where');
  return outcome !== 'answered' || answer === undefined || by === undefined || where === undefined ? undefined : { outcome, answer, by, where };
}

/** The message `record` holds; undefined for damage. */
export function messageOf(record: JsonRecord): MessageFact | undefined {
  const from = stringField(record, 'from');
  const text = stringField(record, 'text');
  const wake = record['wake'];
  return from === undefined || text === undefined || typeof wake !== 'boolean' ? undefined : { kind: 'message', from, text, wake };
}

function needsUserOf(record: JsonRecord): HeadlessFact | undefined {
  const ask = stringField(record, 'ask');
  const type = askKindOf(record['type']);
  const text = stringField(record, 'text');
  const options = record['options'];
  return ask === undefined || type === undefined || text === undefined || !isStringArray(options) ? undefined : { kind: 'needs-user', ask, type, text, options };
}

function answeredOf(record: JsonRecord): HeadlessFact | undefined {
  const ask = stringField(record, 'ask');
  const closing = askClosingOf(record['closing']);
  return ask === undefined || closing === undefined ? undefined : { kind: 'answered', ask, closing };
}

function turnEndOf(record: JsonRecord): HeadlessFact | undefined {
  const result = TURN_RESULTS.find((known) => known === record['result']);
  return result === undefined ? undefined : { kind: 'turn-end', result, usage: usageOf(record), error: stringField(record, 'error'), unsent: record['unsent'] === true };
}

function stateOf(record: JsonRecord): HeadlessFact | undefined {
  const state = HEADLESS_STATES.find((known) => known === record['state']);
  const took = record['took'];
  return state === undefined || !Array.isArray(took) || !took.every(isNonNegativeInteger) ? undefined : { kind: 'state', state, took };
}

function factOf(record: JsonRecord): HeadlessFact | undefined {
  const text = stringField(record, 'text');
  switch (record['kind']) {
    case 'message':
      return messageOf(record);
    case 'answer':
      return text === undefined ? undefined : { kind: 'answer', text };
    case 'needs-user':
      return needsUserOf(record);
    case 'answered':
      return answeredOf(record);
    case 'turn-end':
      return turnEndOf(record);
    case 'state':
      return stateOf(record);
    default:
      return undefined;
  }
}

/** The event a log line holds; undefined for a damaged one or a kind this code does not know. */
export function headlessEventOf(record: JsonRecord): HeadlessEvent | undefined {
  const session = stringField(record, 'session');
  const seq = record['seq'];
  const at = stringField(record, 'at');
  const fact = factOf(record);
  return session === undefined || !isNonNegativeInteger(seq) || at === undefined || fact === undefined ? undefined : { ...fact, session, seq, at };
}

/** `answer` with its own words, if any, put through `redact`. */
function redactedAnswer(answer: AskAnswer, redact: (text: string) => string): AskAnswer {
  switch (answer.kind) {
    case 'text':
      return { kind: 'text', text: redact(answer.text) };
    case 'deny':
      return { kind: 'deny', reason: answer.reason === undefined ? undefined : redact(answer.reason) };
    default:
      return answer;
  }
}

/** `closing` with the words of its answer put through `redact`. */
export function redactedClosing(closing: AskClosing, redact: (text: string) => string): AskClosing {
  return closing.outcome === 'answered' ? { ...closing, answer: redactedAnswer(closing.answer, redact) } : closing;
}

/** `fact` as it may be stored: every text a person, a session or a host wrote put through `redact`. */
export function redactedFact(fact: HeadlessFact, redact: (text: string) => string): HeadlessFact {
  switch (fact.kind) {
    case 'message':
    case 'answer':
      return { ...fact, text: redact(fact.text) };
    case 'needs-user':
      return { ...fact, text: redact(fact.text), options: fact.options.map(redact) };
    case 'answered':
      return { ...fact, closing: redactedClosing(fact.closing, redact) };
    case 'turn-end':
      return { ...fact, error: fact.error === undefined ? undefined : redact(fact.error) };
    case 'state':
      return fact;
  }
}

/** Where a session stands, told from its events alone, so a restarted runner reads it back from the log. */
export interface Conversation {
  /** The number of its last event; 0 before the first. */
  readonly last: number;
  /** The messages no turn took yet, in the order sent. */
  readonly waiting: readonly MessageEvent[];
  /** The messages the running turn started on; undefined while none runs. */
  readonly running: readonly MessageEvent[] | undefined;
}

export const NO_CONVERSATION: Conversation = { last: 0, waiting: [], running: undefined };

/** `before` once `event` happened. */
export function conversationAfter(before: Conversation, event: HeadlessEvent): Conversation {
  const now = { ...before, last: Math.max(before.last, event.seq) };
  if (event.kind === 'message') {
    return { ...now, waiting: [...before.waiting, event] };
  }
  if (event.kind === 'turn-end') {
    // A turn can take two wakes sent around a message that waits on, so the ones given back are put in order again.
    const back = event.unsent ? (before.running ?? []) : [];
    return { ...now, waiting: [...back, ...before.waiting].sort((a, b) => a.seq - b.seq), running: undefined };
  }
  if (event.kind === 'state' && event.took.length > 0) {
    const took = new Set(event.took);
    return { ...now, waiting: before.waiting.filter(({ seq }) => !took.has(seq)), running: before.waiting.filter(({ seq }) => took.has(seq)) };
  }
  return now;
}
