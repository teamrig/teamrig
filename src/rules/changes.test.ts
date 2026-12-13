import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TimeZone } from '../core/zone.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { diffShares, readRulesChanges, RULES_DIFF_MAX_LINES, rulesChangeLines, RulesChangeLog, rulesDiff, type RulesChange, type TeamRulesChanges } from './changes.ts';

const PATH = '/team/state/rules-changes.jsonl';
const SINCE = Date.parse('2030-01-07T10:00:00Z');
const CHANGE: RulesChange = { v: 1, at: '2030-01-07T12:00:00.000Z', session: 'lead', before: '- Ship small.\n', after: '- Ship small.\n- Test first.\n' };

function entryOf(changes: readonly RulesChange[], team?: string, skipped = 0): TeamRulesChanges {
  return { team, path: team === undefined ? PATH : `/${team}/state/rules-changes.jsonl`, log: { changes, skipped } };
}

describe('RulesChangeLog', () => {
  it('reads nothing from a missing log, and reads back each append in order with its whole texts', async () => {
    const files = new MemoryFiles();
    const log = new RulesChangeLog(files, PATH);
    assert.deepEqual(await log.read(), { changes: [], skipped: 0 });
    await log.append({ at: CHANGE.at, session: 'lead', before: '', after: 'a\nb' });
    await log.append({ at: CHANGE.at, session: 'lead', before: 'a\nb', after: 'c' });
    assert.deepEqual((await log.read()).changes, [
      { v: 1, at: CHANGE.at, session: 'lead', before: '', after: 'a\nb' },
      { v: 1, at: CHANGE.at, session: 'lead', before: 'a\nb', after: 'c' },
    ]);
  });

  it('gives a last line left without its newline its own line before the next record', async () => {
    const files = new MemoryFiles({ [PATH]: '{"torn":' });
    await new RulesChangeLog(files, PATH).append({ at: CHANGE.at, session: 'lead', before: '', after: 'x' });
    const read = await new RulesChangeLog(files, PATH).read();
    assert.equal(read.changes.length, 1);
    assert.equal(read.skipped, 1);
  });
});

describe('readRulesChanges', () => {
  it('skips a damaged line, a newer version, a bad session or time, and a record missing a text', () => {
    const lines = [
      JSON.stringify(CHANGE),
      'not json',
      JSON.stringify({ ...CHANGE, v: 2 }),
      JSON.stringify({ ...CHANGE, session: 'Not An Id' }),
      JSON.stringify({ ...CHANGE, at: 'yesterday' }),
      JSON.stringify({ v: 1, at: CHANGE.at, session: 'lead', after: 'x' }),
    ];
    assert.deepEqual(readRulesChanges(lines.join('\n')), { changes: [CHANGE], skipped: 5 });
  });
});

describe('rulesDiff', () => {
  it('lists the removed and added lines in their file order, leaving kept, moved and blank lines out', () => {
    assert.deepEqual(rulesDiff('a\nb\n\nc\n', 'c\na\nd\n\ne'), { removed: ['b'], added: ['d', 'e'] });
    assert.deepEqual(rulesDiff('', 'x'), { removed: [], added: ['x'] });
  });
});

describe('rulesChangeLines', () => {
  it('prints nothing with no change since the agenda start', () => {
    assert.deepEqual(rulesChangeLines([entryOf([{ ...CHANGE, at: '2030-01-07T09:59:00.000Z' }])], SINCE, TimeZone.UTC), []);
  });

  it("lists each change with its sizes and diff, the lead's team's first, then a team under it by address", () => {
    const web: RulesChange = { ...CHANGE, at: '2030-01-07T13:00:00.000Z', session: 'chief', before: '- Old.', after: '' };
    assert.deepEqual(rulesChangeLines([entryOf([CHANGE]), entryOf([web], 'web', 2)], SINCE, TimeZone.UTC), [
      'RULES 2 team rules change(s) since Mon 01-07 10:00 UTC, each one undone by writing its old text back; 2 unreadable line(s) skipped in /web/state/rules-changes.jsonl',
      '  Mon 01-07 12:00 UTC lead: 14 -> 28 characters, 0 line(s) removed, 1 added',
      '    + - Test first.',
      '  Mon 01-07 13:00 UTC web/chief: 6 -> 0 characters, 1 line(s) removed, 0 added',
      '    - - Old.',
    ]);
  });

  it('shows a long diff up to its cap and points at the log for the rest', () => {
    const after = Array.from({ length: RULES_DIFF_MAX_LINES + 3 }, (_, index) => `- Rule ${index}.`).join('\n');
    const lines = rulesChangeLines([entryOf([{ ...CHANGE, before: '', after }])], SINCE, TimeZone.UTC);
    assert.equal(lines.length, 2 + RULES_DIFF_MAX_LINES + 1);
    assert.equal(lines.at(-1), `    +3 more lines (0 removed, 3 added): the whole text before and after is in ${PATH}`);
  });

  it('escapes a control character or bidi mark a diff line holds', () => {
    const lines = rulesChangeLines([entryOf([{ ...CHANGE, before: '', after: '- Run \u001b[2Jit \u202eevil' }])], SINCE, TimeZone.UTC);
    assert.equal(lines.at(-1), '    + - Run \\x1b[2Jit \\u202eevil');
  });

  it('keeps added lines in view when a change removes more lines than the cap', () => {
    const before = Array.from({ length: 10 }, (_, index) => `- Old ${index}.`).join('\n');
    const after = Array.from({ length: 3 }, (_, index) => `- New ${index}.`).join('\n');
    const lines = rulesChangeLines([entryOf([{ ...CHANGE, before, after }])], SINCE, TimeZone.UTC);
    assert.deepEqual(lines.slice(2), [
      '    - - Old 0.',
      '    - - Old 1.',
      '    - - Old 2.',
      '    - - Old 3.',
      '    - - Old 4.',
      '    + - New 0.',
      '    + - New 1.',
      '    + - New 2.',
      `    +5 more lines (5 removed, 0 added): the whole text before and after is in ${PATH}`,
    ]);
  });
});

describe('diffShares', () => {
  it('splits the cap in half when both sides overflow it', () => {
    assert.deepEqual(diffShares(20, 20), { removedShown: 4, addedShown: 4 });
  });

  it("gives a short side's unused share to the other", () => {
    assert.deepEqual(diffShares(1, 20), { removedShown: 1, addedShown: 7 });
    assert.deepEqual(diffShares(20, 1), { removedShown: 7, addedShown: 1 });
  });

  it('shows every line of a diff within the cap', () => {
    assert.deepEqual(diffShares(3, 2), { removedShown: 3, addedShown: 2 });
  });
});
