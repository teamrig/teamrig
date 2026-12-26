import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TimeZone } from '../core/zone.ts';
import { JERUSALEM } from '../testing/zone.ts';
import type { CutOffNote } from './cut-off-note.ts';
import { cutOffStartLine, cutOffWords } from './cut-off-words.ts';
import { TURN_STATES } from './turn-state.ts';

const MAY_HAVE_RUN = /A call may have run and left no trace: check the register, your worktree and your queued runs first, and check again before any push, merge, post or delete\./;
const ASK_AGAIN = /A question or permission ask that was open was not answered: ask it again\./;

function noteOf(changes: Partial<CutOffNote> = {}): CutOffNote {
  return {
    hostSession: '0123abcd-0000-4000-8000-00000000000a',
    at: Date.parse('2030-01-08T10:00:00Z'),
    failure: 'transient',
    retries: 0,
    turn: { state: 'no-call', tool: undefined },
    phase: 'none',
    tasks: [],
    ...changes,
  };
}

describe('the words of a cut-off turn', () => {
  it('says in every state, and with no note, that a call may have run and that an open question is asked again', () => {
    for (const words of [cutOffWords(undefined), ...TURN_STATES.map((state) => cutOffWords(noteOf({ turn: { state, tool: undefined } })))]) {
      assert.match(words, MAY_HAVE_RUN);
      assert.match(words, ASK_AGAIN);
    }
  });

  it('says what the transcript shows of the turn', () => {
    assert.match(cutOffWords(noteOf()), /^Its transcript shows no tool call\. /);
    assert.match(cutOffWords(noteOf({ turn: { state: 'call-done', tool: undefined } })), /^Every tool call its transcript shows has its result: go on after them, do not repeat them\. /);
    assert.match(cutOffWords(noteOf({ turn: { state: 'call-open', tool: 'Bash' } })), /^The outcome of a Bash call is unknown: check what it changed before you run it again\. /);
    assert.match(cutOffWords(noteOf({ turn: { state: 'call-open', tool: undefined } })), /^The outcome of a tool call is unknown: /);
  });

  it('takes a missing note for an unknown outcome, never for a turn that ran nothing', () => {
    assert.equal(cutOffWords(undefined), cutOffWords(noteOf({ turn: { state: 'call-open', tool: undefined } })));
  });

  it('adds smaller steps, the tasks in progress and the unfinished handover only where they hold', () => {
    const plain = cutOffWords(noteOf());
    assert.equal(cutOffWords(noteOf({ failure: 'too-long' })), `${plain} Your answer passed its length limit: work in smaller steps.`);
    assert.equal(cutOffWords(noteOf({ tasks: ['T12', 'T340'] })), `${plain} In progress when it was cut off: T12, T340.`);
    assert.equal(cutOffWords(noteOf({ phase: 'asked' })), `${plain} The handover you were asked for was not finished: it may be old or partly edited.`);
    assert.equal(cutOffWords(noteOf({ phase: 'ready' })), plain);
  });

  it("starts the start note with whose turn it was and when, on the team's clock", () => {
    assert.equal(cutOffStartLine(noteOf(), true, TimeZone.UTC), `The last turn of this conversation was cut off by an error at 2030-01-08 10:00 UTC. ${cutOffWords(noteOf())}`);
    assert.match(cutOffStartLine(noteOf(), false, JERUSALEM), /^The last turn of your conversation before this one was cut off by an error at 2030-01-08 12:00 IST\. /);
  });
});
