import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SecretScanner } from '../core/secrets.ts';
import type { TurnLogEntry } from '../turn-log/entry.ts';
import { conversationsBody, cutText, OPENING_CHARS, type ConversationsBody, type ConversationsInput } from './index.ts';

/** A text the shipped shapes take for a secret, built here so no secret-shaped line sits in the repository. */
const SECRET = ['pass', 'word', '=', 'hunter2'].join('');

/** A moment of the morning, `minute` minutes past 08:00 UTC. */
function at(minute: number): string {
  return new Date(Date.parse('2030-01-08T08:00:00.000Z') + minute * 60_000).toISOString();
}

function prompt(minute: number, conversation: string, text: string, changes: Partial<TurnLogEntry> = {}): TurnLogEntry {
  return { at: at(minute), kind: 'prompt', text, claude: conversation, ...changes };
}

function reply(minute: number, conversation: string, text: string): TurnLogEntry {
  return { at: at(minute), kind: 'reply', text, claude: conversation };
}

function body(sessions: Readonly<Record<string, readonly TurnLogEntry[]>>, changes: Partial<ConversationsInput> = {}): ConversationsBody {
  return conversationsBody({ keepHours: 24, sessions: new Map(Object.entries(sessions)), marks: [], missing: null, shapes: new SecretScanner(), ...changes });
}

describe('conversationsBody (T7950)', () => {
  it('serves each conversation, newest last line first, the cleared one with when the next began', () => {
    const served = body({
      alpha: [prompt(0, 'a1', 'Fix the gate'), reply(5, 'a1', 'Fixed.'), { at: at(10), kind: 'clear', text: 'context cleared', claude: 'a2' }, prompt(11, 'a2', 'Next')],
      bravo: [prompt(7, 'b1', 'Review it')],
    });
    assert.deepEqual(
      served.conversations.map((row) => [row.session, row.conversation, row.firstAt, row.lastAt, row.nextAt, row.lines]),
      [
        ['alpha', 'a2', at(10), at(11), null, 2],
        ['bravo', 'b1', at(7), at(7), null, 1],
        ['alpha', 'a1', at(0), at(5), at(10), 2],
      ],
    );
    assert.deepEqual([served.keepHours, served.empty, served.cuts], [24, null, []]);
  });

  it('opens with the person\'s first words, passing over what teamrig or the AI CLI submitted, else with the first reply', () => {
    const served = body({
      alpha: [prompt(0, 'a1', 'wake', { from: 'teamrig' }), prompt(1, 'a1', 'notice', { from: 'host' }), reply(2, 'a1', 'On it.'), prompt(3, 'a1', '\n  Fix the gate  \nand more')],
      bravo: [prompt(0, 'b1', 'wake', { from: 'teamrig' }), reply(1, 'b1', 'Woken.')],
      charlie: [{ at: at(0), kind: 'clear', text: 'context cleared', claude: 'c1' }],
    });
    const openings = new Map(served.conversations.map((row) => [row.session, row.opening]));
    assert.deepEqual(openings.get('alpha'), { by: 'person', text: 'Fix the gate' });
    assert.deepEqual(openings.get('bravo'), { by: 'reply', text: 'Woken.' });
    assert.equal(openings.get('charlie'), null);
  });

  it('clips a long opening, and cuts one with a secret\'s shape even where the clip would have split it', () => {
    const served = body({ alpha: [prompt(1, 'a1', 'x'.repeat(OPENING_CHARS + 1))], bravo: [prompt(0, 'b1', `${'y '.repeat(OPENING_CHARS / 2 - 2)}${SECRET}`)] });
    const [long, secret] = served.conversations;
    assert.equal(long?.opening?.text.length, OPENING_CHARS);
    assert.equal(served.cuts.length, 1);
    const [cut] = served.cuts;
    assert.ok(cut !== undefined);
    assert.deepEqual([cut.id, cut.field, secret?.opening?.text], ['bravo/b1', 'opening', cutText(cut.shape)]);
  });

  it('names the tasks its session worked from its first line until the next conversation began, each once', () => {
    const mark = (session: string, task: string, minute: number): { session: string; task: string; at: number } => ({ session, task, at: Date.parse(at(minute)) });
    const served = body(
      { alpha: [prompt(1, 'a1', 'One'), prompt(10, 'a2', 'Two')], bravo: [prompt(0, 'b1', 'Three')] },
      { marks: [mark('alpha', 'T9', 0), mark('alpha', 'T2', 1), mark('bravo', 'T5', 2), mark('alpha', 'T1', 3), mark('alpha', 'T2', 9), mark('alpha', 'T3', 10)] },
    );
    assert.deepEqual(
      served.conversations.map((row) => [row.conversation, row.tasks]),
      [['a2', ['T3']], ['a1', ['T2', 'T1']], ['b1', ['T5']]],
    );
  });

  it('says when its oldest line leaves the kept hours, and why it is empty', () => {
    assert.equal(body({ alpha: [prompt(3, 'a1', 'One')], bravo: [prompt(1, 'b1', 'Two')] }).validUntil, new Date(Date.parse(at(1)) + 24 * 3_600_000 + 1).toISOString());
    const none = body({ alpha: [] });
    assert.deepEqual([none.empty, none.validUntil, none.conversations], ['none-kept', null, []]);
    assert.equal(body({}, { missing: 'log-off' }).empty, 'log-off');
  });
});
