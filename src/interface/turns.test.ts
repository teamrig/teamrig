import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SecretScanner } from '../core/secrets.ts';
import type { TurnLogEntry } from '../turn-log/entry.ts';
import type { PlacedEntry } from '../turn-log/store.ts';
import { cutText, isTurnId, turnsBody, type HourEntries, type TurnsBody, type TurnsInput } from './index.ts';

/** A text the shipped shapes take for a secret, built here so no secret-shaped line sits in the repository. */
const SECRET = ['pass', 'word', '=', 'hunter2'].join('');

const EIGHT = '2030-01-08T08';
const NINE = '2030-01-08T09';

/** Line `line` of `hour`'s file, written that many minutes into it. */
function placed(hour: string, line: number, text: string, changes: Partial<TurnLogEntry> = {}): PlacedEntry {
  return { line, entry: { at: `${hour}:${String(line).padStart(2, '0')}:00.000Z`, kind: 'prompt', text, claude: 'a1', ...changes } };
}

function body(hours: readonly HourEntries[], changes: Partial<TurnsInput> = {}): TurnsBody {
  return turnsBody({ session: 'alpha', conversation: 'a1', keepHours: 24, hours, page: null, missing: null, shapes: new SecretScanner(), ...changes });
}

function idsOf(served: TurnsBody): string[] {
  return served.turns.map((turn) => turn.id);
}

/** Twelve lines over two hours, so a line number of two digits is ordered as a number. */
const LONG: readonly HourEntries[] = [
  { hour: EIGHT, entries: Array.from({ length: 11 }, (_, index) => placed(EIGHT, index + 1, `line ${index + 1}`)) },
  { hour: NINE, entries: [placed(NINE, 1, 'last')] },
];

describe('turnsBody (T7950)', () => {
  it('serves the one conversation\'s lines oldest first, each with its kind, who sent it and whether it was cut short', () => {
    const served = body([
      { hour: EIGHT, entries: [placed(EIGHT, 1, 'Fix it'), placed(EIGHT, 2, 'Another\'s', { claude: 'a0' }), placed(EIGHT, 3, 'wake', { from: 'teamrig' })] },
      { hour: NINE, entries: [placed(NINE, 1, 'notice', { from: 'host' }), placed(NINE, 2, 'Fixed.', { kind: 'reply', truncated: true }), placed(NINE, 3, 'context cleared', { kind: 'clear' })] },
    ]);
    assert.deepEqual(
      served.turns.map((turn) => [turn.id, turn.kind, turn.by, turn.text, turn.truncated]),
      [
        [`${EIGHT}.1`, 'prompt', 'person', 'Fix it', false],
        [`${EIGHT}.3`, 'prompt', 'teamrig', 'wake', false],
        [`${NINE}.1`, 'prompt', 'host', 'notice', false],
        [`${NINE}.2`, 'reply', null, 'Fixed.', true],
        [`${NINE}.3`, 'clear', null, 'context cleared', false],
      ],
    );
    assert.deepEqual([served.session, served.conversation, served.next, served.empty], ['alpha', 'a1', null, null]);
    assert.equal(served.validUntil, '2030-01-09T08:01:00.001Z');
  });

  it('pages from the newest line back, losing and repeating none', () => {
    const maxBytes = 3 * new TextEncoder().encode(JSON.stringify(body(LONG).turns[9])).byteLength + 2;
    const pages: string[][] = [];
    let after: string | null = null;
    do {
      const served = body(LONG, { page: { after, maxBytes } });
      pages.unshift(idsOf(served));
      after = served.next;
    } while (after !== null);
    assert.ok(pages.length > 2);
    assert.deepEqual(pages.at(-1)?.at(-1), `${NINE}.1`);
    assert.deepEqual(pages.flat(), idsOf(body(LONG)));
  });

  it('serves one line even where it alone is past the bytes asked', () => {
    const served = body(LONG, { page: { after: null, maxBytes: 1 } });
    assert.deepEqual([idsOf(served), served.next], [[`${NINE}.1`], `${NINE}.1`]);
  });

  it('serves what is older than a line no longer kept, and says when nothing is', () => {
    const [, nine] = LONG;
    assert.ok(nine !== undefined);
    const pruned = body([nine], { page: { after: `${EIGHT}.5`, maxBytes: 1000 } });
    assert.deepEqual([pruned.turns, pruned.next, pruned.empty, pruned.validUntil], [[], null, 'none-kept', null]);
    assert.equal(body([], { missing: 'log-off' }).empty, 'log-off');
  });

  it('cuts a line with a secret\'s shape, and names only the cuts of the lines it serves', () => {
    const hours = [{ hour: EIGHT, entries: [placed(EIGHT, 1, SECRET), placed(EIGHT, 2, 'fine')] }];
    const served = body(hours);
    const [cut] = served.cuts;
    assert.ok(cut !== undefined);
    assert.deepEqual([cut.id, cut.field, served.turns[0]?.text], [`${EIGHT}.1`, 'text', cutText(cut.shape)]);
    assert.deepEqual(body(hours, { page: { after: null, maxBytes: 1 } }).cuts, []);
  });

  it('knows the form of a line\'s id', () => {
    assert.deepEqual([`${EIGHT}.12`, `${EIGHT}.0`, EIGHT, `../${EIGHT}.1`, 'T12'].map(isTurnId), [true, false, false, false, false]);
  });
});
