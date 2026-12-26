import type { TimeZone } from '../core/zone.ts';
import type { CutOffNote } from './cut-off-note.ts';
import { UNKNOWN_TURN, type TurnState } from './turn-state.ts';

/**
 * What every way back into a session says of its turn that failed (T8061): the retry prompts, the start note and the
 * continue prompt of `restore run` all take their words from here. teamrig never runs a cut-off call again itself, so
 * a resend is safe only when the session knows what it cannot take for granted.
 */

/** Said whatever the transcript shows: the reply that was cut off, with a call in it, may never have reached it. */
const ALWAYS =
  'A call may have run and left no trace: check the register, your worktree and your queued runs first, and check again before any push, merge, post or delete. ' +
  'A question or permission ask that was open was not answered: ask it again.';

function turnWords({ state, tool }: TurnState): string {
  switch (state) {
    case 'no-call':
      return 'Its transcript shows no tool call.';
    case 'call-done':
      return 'Every tool call its transcript shows has its result: go on after them, do not repeat them.';
    case 'call-open':
      return `The outcome of ${tool === undefined ? 'a tool' : `a ${tool}`} call is unknown: check what it changed before you run it again.`;
  }
}

/**
 * The state a failed turn left, for a prompt that sends it on. With no note (none could be written or read) the
 * outcome is unknown, never "nothing ran".
 */
export function cutOffWords(note: CutOffNote | undefined): string {
  return [
    turnWords(note?.turn ?? UNKNOWN_TURN),
    ALWAYS,
    ...(note?.failure === 'too-long' ? ['Your answer passed its length limit: work in smaller steps.'] : []),
    ...(note === undefined || note.tasks.length === 0 ? [] : [`In progress when it was cut off: ${note.tasks.join(', ')}.`]),
    ...(note?.phase === 'asked' ? ['The handover you were asked for was not finished: it may be old or partly edited.'] : []),
  ].join(' ');
}

/** The start note's line on a cut-off turn: of this conversation (`own`), or of the session's one before a fresh start. */
export function cutOffStartLine(note: CutOffNote, own: boolean, zone: TimeZone): string {
  const whose = own ? 'The last turn of this conversation' : 'The last turn of your conversation before this one';
  return `${whose} was cut off by an error at ${zone.minute(new Date(note.at))}. ${cutOffWords(note)}`;
}
