import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isoDay, type SourcedChange } from './entry.ts';
import { assertGrowsLinearly } from '../../testing/time-bound.ts';
import { ENTRY_TEXT_MAX_CHARS, cappedText, changeKindOf, changeReadOf, changeTagOf, toChangeEntry } from './to-entry.ts';

/** One change of a hand-kept changelog, each field replaced by what the spec gives. */
function changeOf(fields: Partial<SourcedChange> = {}): SourcedChange {
  return { source: 'keep-a-changelog', version: '1.0.0', date: undefined, kind: 'Added', text: 'x', step: undefined, packages: [], refs: [], origin: 'CHANGELOG.md', ...fields };
}

describe('changeKindOf', () => {
  it('maps each tool\'s own headings and bumps to the port\'s kinds, whatever their case or marks', () => {
    assert.equal(changeKindOf('Added'), 'feature');
    assert.equal(changeKindOf('Features'), 'feature');
    assert.equal(changeKindOf('minor'), 'feature');
    assert.equal(changeKindOf('Removed'), 'behaviour');
    assert.equal(changeKindOf('⚠ BREAKING CHANGES'), 'behaviour');
    assert.equal(changeKindOf('major'), 'behaviour');
    assert.equal(changeKindOf('Bug Fixes'), 'fix');
    assert.equal(changeKindOf('Security'), 'fix');
  });

  it('reads a heading it does not know, or none, as other', () => {
    assert.equal(changeKindOf("What's Changed"), 'other');
    assert.equal(changeKindOf(undefined), 'other');
  });
});

describe('toChangeEntry', () => {
  it('names one package as the area, and several as general', () => {
    assert.equal(toChangeEntry(changeOf({ packages: ['@Acme/Web'] })).area, '@acme/web');
    assert.equal(toChangeEntry(changeOf({ packages: ['a', 'b'] })).area, 'general');
  });

  it('takes a bold scope as the area and out of the text, unless a package names the area', () => {
    const scoped = toChangeEntry(changeOf({ text: '**API:** paginate the list' }));
    assert.deepEqual([scoped.area, scoped.text], ['api', 'paginate the list']);
    const packaged = toChangeEntry(changeOf({ text: '**api:** paginate the list', packages: ['web'] }));
    assert.deepEqual([packaged.area, packaged.text], ['web', '**api:** paginate the list']);
  });

  it('makes the step the action of an entry tagged one, and part of the text of any other', () => {
    const action = toChangeEntry(changeOf({ text: 'Rename the key. <!-- change: kind=action -->', step: 'teamrig setup' }));
    assert.deepEqual([action.kind, action.text, action.action], ['action', 'Rename the key.', 'teamrig setup']);
    const plain = toChangeEntry(changeOf({ text: 'Rename the key.', step: 'teamrig setup' }));
    assert.deepEqual([plain.kind, plain.text, plain.action], ['feature', 'Rename the key. Do: teamrig setup', undefined]);
  });

  it('refers to what the entry names, and to its file only when it names nothing', () => {
    assert.deepEqual(toChangeEntry(changeOf({ refs: ['1a2b3c4d5', 'T7'] })).refs, ['1a2b3c4d5', 'T7']);
    assert.deepEqual(toChangeEntry(changeOf()).refs, ['CHANGELOG.md']);
  });
});

describe('changeReadOf', () => {
  it('reads an empty source with no warning as no entries, not a failure', () => {
    assert.deepEqual(changeReadOf({ changes: [], warnings: [] }), { kind: 'read', entries: [], warnings: [] });
  });

  it('passes the warnings on beside the entries, and fails with them when nothing was read', () => {
    const read = changeReadOf({ changes: [changeOf()], warnings: ['CHANGELOG.md:3: odd'] });
    assert.deepEqual(read.kind === 'read' ? [read.entries.length, read.warnings] : read, [1, ['CHANGELOG.md:3: odd']]);
    assert.deepEqual(changeReadOf({ changes: [], warnings: ['a', 'b'] }), { kind: 'failed', error: 'a; b' });
  });
});

describe('isoDay', () => {
  it('reads the day of a date or a timestamp and refuses a day that does not exist', () => {
    assert.equal(isoDay('2024-04-10T08:00:00Z'), '2024-04-10');
    assert.equal(isoDay('2024-02-30'), undefined);
    assert.equal(isoDay('April 10'), undefined);
  });
});

describe('changeTagOf', () => {
  it('takes area, kind and audience from an entry\'s own tag, wherever in the entry it sits, and drops it from the text', () => {
    assert.deepEqual(changeTagOf('Idle tabs close after an hour. <!-- change: area=idle kind=behaviour audience=all -->'), {
      text: 'Idle tabs close after an hour.',
      area: 'idle',
      kind: 'behaviour',
      audience: 'all',
    });
    assert.equal(changeTagOf('A <!-- change: kind=fix --> b').text, 'A b');
  });

  it('leaves a value it cannot read, or an entry with no tag, to the source\'s mapping', () => {
    assert.deepEqual(changeTagOf('x <!-- change: area=Bad_Area kind=huge audience=everyone -->'), { text: 'x', area: undefined, kind: undefined, audience: undefined });
    assert.deepEqual(changeTagOf('plain'), { text: 'plain', area: undefined, kind: undefined, audience: undefined });
  });

  it('finds a tag after many unclosed comment openings, and reads a long untagged entry, in linear time', () => {
    const untagged = (count: number): string => `${' '.repeat(count)}x${'<!-- change:'.repeat(count)}`;
    const tagged = (count: number): string => `<!-- note --> a ${'<!--'.repeat(count)} <!-- change: area=web -->`;
    assert.equal(changeTagOf(untagged(100)).area, undefined);
    assert.equal(changeTagOf(tagged(100)).area, 'web');
    assertGrowsLinearly('an untagged entry', untagged, changeTagOf, { base: 2_000 });
    assertGrowsLinearly('a tagged entry', tagged, changeTagOf, { base: 2_000 });
  });

  it('wins over the mapped heading in the entry', () => {
    const entry = toChangeEntry(changeOf({ text: 'Rename the key. <!-- change: area=config kind=action audience=all -->' }));
    assert.deepEqual([entry.area, entry.kind, entry.audience, entry.text], ['config', 'action', 'all', 'Rename the key.']);
  });
});

describe('cappedText', () => {
  it('cuts a text past the cap with an ellipsis, and keeps one at the cap whole', () => {
    assert.equal(cappedText('a'.repeat(ENTRY_TEXT_MAX_CHARS)).length, ENTRY_TEXT_MAX_CHARS);
    const cut = cappedText('a'.repeat(ENTRY_TEXT_MAX_CHARS + 50));
    assert.equal(cut.length, ENTRY_TEXT_MAX_CHARS);
    assert.ok(cut.endsWith('…'));
  });

  it('never cuts through a character two units long', () => {
    const kept = 'a'.repeat(ENTRY_TEXT_MAX_CHARS - 2);
    assert.equal(cappedText(`${kept}${String.fromCodePoint(0x1f600)}bbb`), `${kept}…`);
  });
});
