import type { InputEntry, TranscriptReader } from '../ports/host/index.ts';
import { machineInput } from '../refresh/owner-turns.ts';
import { runningKindsOf, type BackgroundKind } from '../refresh/running.ts';

/**
 * What a turn that failed had done by its transcript, so the prompt that sends it on never has a tool call run twice
 * unseen: `no-call` when the transcript shows no call since the turn's prompt, `call-done` when every call it shows
 * has its result, `call-open` when one has none or the transcript cannot tell. None of them says that nothing ran: the
 * reply that was cut off, with a call in it, may never have reached the transcript.
 */
export const TURN_STATES = ['no-call', 'call-done', 'call-open'] as const;
export type TurnStateName = (typeof TURN_STATES)[number];

export interface TurnState {
  readonly state: TurnStateName;
  /** The host's own name of the open call's tool; undefined unless every open call is of the one tool. */
  readonly tool: string | undefined;
}

/** What a transcript that is missing, torn or does not hold the turn's prompt reads as: an outcome nobody knows. */
export const UNKNOWN_TURN: TurnState = { state: 'call-open', tool: undefined };

/** Background work that makes tool calls of its own: while it runs, their outcomes are open whatever the turn's own calls say. */
const CALLING_KINDS: ReadonlySet<BackgroundKind> = new Set<BackgroundKind>(['helper', 'workflow']);

/**
 * Whether an input is the prompt a turn began with. One the host marks as nobody's (a notification, a peer's message),
 * or with a mark teamrig has no name for, can arrive while a turn runs, so it is passed over: the scan then goes
 * further back and can only see more calls.
 */
function beginsTurn(input: InputEntry): boolean {
  return input.results.length === 0 && !machineInput(input) && input.origin !== 'unknown' && input.turnOrigin !== 'unknown';
}

/**
 * The state of the last turn in `text`, read from its end back to the prompt the turn began with. Every line on the
 * way is read whole, not only the kinds that matter, since a reader asked for a few kinds may pass over a torn line
 * without a word. A helper waited for shows as its own open call; one left running in the background is found by
 * `runningKindsOf`, at `now`. `cut` marks a text that is the tail of a longer transcript.
 */
export function turnStateOf(reader: TranscriptReader, text: string, cut: boolean, now: number): TurnState {
  const answered = new Set<string>();
  const calls: { readonly id: string; readonly name: string }[] = [];
  for (const line of text.split('\n').slice(cut ? 1 : 0).reverse()) {
    const entry = reader.entry(line);
    if (entry?.kind === 'unread') {
      return UNKNOWN_TURN;
    }
    if (entry?.kind === 'reply') {
      calls.push(...entry.calls);
    } else if (entry?.kind === 'input') {
      if (beginsTurn(entry)) {
        return stateOf(calls, answered, runningKindsOf(reader, text, cut, now));
      }
      for (const { call } of entry.results) {
        if (call !== undefined) {
          answered.add(call);
        }
      }
    }
  }
  return UNKNOWN_TURN;
}

/** The state the turn's calls, the ids that have a result and the background work still running give. */
function stateOf(calls: readonly { readonly id: string; readonly name: string }[], answered: ReadonlySet<string>, running: readonly BackgroundKind[]): TurnState {
  const open = new Set(calls.filter(({ id }) => !answered.has(id)).map(({ name }) => name));
  const working = running.some((kind) => CALLING_KINDS.has(kind));
  if (open.size === 0 && !working) {
    return { state: calls.length === 0 ? 'no-call' : 'call-done', tool: undefined };
  }
  const [tool] = open;
  return { state: 'call-open', tool: open.size === 1 && !working ? tool : undefined };
}
