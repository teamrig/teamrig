import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { caseHeader as header } from '../testing/case-records.ts';
import { fieldPaths } from '../testing/field-paths.ts';
import {
  CASE_RECORD_FORMAT,
  CASE_SECTIONS,
  CHANGE_SECTIONS,
  caseBody,
  formatCaseFile,
  headerProblems,
  headerRecord,
  parseCaseFile,
  sectionSafe,
  sectionText,
  withSection,
} from './record.ts';

function fileOf(record: Readonly<Record<string, unknown>>, body = '## Situation\n'): string {
  return `---json\n${JSON.stringify(record, null, 2)}\n---\n${body}`;
}

describe('a case record file', () => {
  it('reads back what it writes, header and body', () => {
    const record = { header: header(), body: caseBody('bug', { Situation: 'The sync stopped.', Why: '' }) };
    const read = parseCaseFile(formatCaseFile(record));
    assert.deepEqual(read, { state: 'read', record });
  });

  it('writes the header as indented JSON between ---json and ---, then the body', () => {
    const text = formatCaseFile({ header: header(), body: '## Situation\n\nx' });
    assert.ok(text.startsWith('---json\n{\n  "v": 1,\n  "id": "C3",'));
    assert.ok(text.endsWith('}\n---\n## Situation\n\nx\n'));
  });

  it('reads a change record with its change object, and holds its own fields as #2590 sets them', () => {
    const change = { subject: 'a guard rule', claim: 'unmeasured' };
    const record = { header: header({ kind: 'change', change }), body: caseBody('change', {}) };
    const read = parseCaseFile(formatCaseFile(record));
    assert.equal(read.state, 'read');
    assert.deepEqual(read.state === 'read' ? read.record.header.change : undefined, change);
  });

  it('reads a dead-end record, which holds the sections of every kind but change', () => {
    const record = { header: header({ kind: 'dead-end' }), body: caseBody('dead-end', { 'What failed': 'A retry loop hid the lock.' }) };
    assert.deepEqual(parseCaseFile(formatCaseFile(record)), { state: 'read', record });
    assert.ok(CASE_SECTIONS.every((name) => record.body.includes(`## ${name}\n`)));
  });

  it('pins the stored header fields: a field added to the file raises CASE_RECORD_FORMAT', () => {
    assert.equal(CASE_RECORD_FORMAT, 1);
    assert.deepEqual(fieldPaths(headerRecord(header({ kind: 'change', change: { subject: 'x' } }))), [
      'areas[]',
      'at',
      'change.subject',
      'context.cli',
      'context.model',
      'context.teamSize',
      'decidedBy',
      'id',
      'kind',
      'links[]',
      'status',
      'supersedes[]',
      'tasks[]',
      'title',
      'v',
    ]);
  });

  it('reads a newer format as newer, and a file with no header, a broken one or a non-object as unreadable', () => {
    const good = headerRecord(header());
    assert.deepEqual(parseCaseFile(fileOf({ ...good, v: 2, extra: true })), { state: 'newer', version: 2 });
    const states = ['# no header\n', '---json\n{ not json\n---\n', '---json\n[1]\n---\n', `---json\n${JSON.stringify(good)}\n`].map((text) => parseCaseFile(text).state);
    assert.deepEqual(states, ['unreadable', 'unreadable', 'unreadable', 'unreadable']);
  });

  it('reads a CRLF file as one with LF lines', () => {
    const text = formatCaseFile({ header: header(), body: '## Situation\n' }).replace(/\n/g, '\r\n');
    assert.equal(parseCaseFile(text).state, 'read');
  });
});

describe('a case record header', () => {
  const good = headerRecord(header());

  it('passes a good header', () => {
    assert.deepEqual(headerProblems(good), []);
  });

  it('names each missing field and stops there', () => {
    const { title: _title, at: _at, ...rest } = good;
    assert.deepEqual(headerProblems(rest), ['the header has no title', 'the header has no at']);
  });

  it('refuses an unknown field, as the schema does, so a new field must raise the format', () => {
    assert.deepEqual(headerProblems({ ...good, owner: 'api' }), ['the header holds an unknown field owner']);
  });

  it('refuses each field out of shape', () => {
    const cases: readonly [Readonly<Record<string, unknown>>, string][] = [
      [{ v: 0 }, 'v is not 1'],
      [{ id: 'T3' }, 'id is not C<n>'],
      [{ id: 'C0' }, 'id is not C<n>'],
      [{ kind: 'feature' }, 'kind is not one of bug, incident, decision, reopen, dead-end, change'],
      [{ title: '' }, 'title is not one line of at most 200 characters'],
      [{ title: 'two\nlines' }, 'title is not one line of at most 200 characters'],
      [{ title: 'x'.repeat(201) }, 'title is not one line of at most 200 characters'],
      [{ title: 'bell\u0007' }, 'title is not one line of at most 200 characters'],
      [{ status: 'done' }, 'status is not one of draft, confirmed, dropped'],
      [{ tasks: 'T1' }, 'tasks is not a list of text'],
      [{ tasks: ['C1'] }, 'tasks holds "C1", not a task id'],
      [{ tasks: ['T1', 'T1'] }, 'tasks names T1 twice'],
      [{ links: [''] }, 'links holds "", not one line of text'],
      [{ areas: ['Sync'] }, 'areas holds "Sync", not an area tag'],
      [{ supersedes: ['C3'] }, 'supersedes holds "C3", not another record id'],
      [{ decidedBy: 7 }, 'decidedBy is not one line of text'],
      [{ at: 'yesterday' }, 'at is not a UTC time'],
      [{ at: '2026-12-04T10:00:00-05:00' }, 'at is not a UTC time'],
      [{ context: 'x' }, 'context is not an object'],
      [{ context: { model: 'm', cli: 'c', teamSize: 0 } }, 'context.teamSize is not a whole number of at least 1'],
      [{ context: { model: '', cli: 'c', teamSize: 1 } }, 'context.model is not one line of text'],
      [{ context: { model: 'm', cli: 'c', teamSize: 1, host: 'x' } }, 'context holds an unknown field host'],
      [{ kind: 'change' }, 'a change record has no change object'],
      [{ change: {} }, 'only a change record holds a change object'],
    ];
    for (const [over, problem] of cases) {
      assert.deepEqual(headerProblems({ ...good, ...over }), [problem], JSON.stringify(over));
    }
  });

  it('reads a file whose header breaks the format as unreadable, with every problem', () => {
    assert.deepEqual(parseCaseFile(fileOf({ ...good, id: 'x', status: 'gone' })), { state: 'unreadable', problems: ['id is not C<n>', 'status is not one of draft, confirmed, dropped'] });
  });
});

describe('a case record body', () => {
  it('holds every section of its kind in order, an empty one as a bare heading', () => {
    assert.equal(caseBody('bug', { Situation: ' It broke. ' }), '## Situation\n\nIt broke.\n\n## What was done\n\n## What failed\n\n## Why\n\n## What changed\n');
    assert.deepEqual(
      caseBody('change', {})
        .split('\n')
        .filter((line) => line.startsWith('## '))
        .map((line) => line.slice(3)),
      [...CHANGE_SECTIONS],
    );
    assert.equal(CASE_SECTIONS.length, 5);
  });

  it('escapes a heading line after any indent the section reader trims, and no other line', () => {
    for (const indent of ['', ' ', '\t', '\u00a0', '\ufeff', '\v', '\f', '\u2003', '\u3000']) {
      const body = withSection(caseBody('bug', { Situation: 'It broke.' }), 'Why', `w\n${indent}## Situation\nplanted`);
      assert.equal(sectionText(body, 'Situation'), 'It broke.', JSON.stringify(indent));
      assert.equal(sectionText(body, 'Why'), `w\n${indent}\\## Situation\nplanted`, JSON.stringify(indent));
    }
    assert.equal(sectionSafe('a\r## b\n##c\nx ## d'), 'a\r\\## b\n##c\nx ## d');
  });

  it('reads a section, and none for a section the body lacks', () => {
    const body = caseBody('bug', { Why: 'A lock outlived its process.', 'What failed': 'A retry.' });
    assert.equal(sectionText(body, 'Why'), 'A lock outlived its process.');
    assert.equal(sectionText(body, 'Situation'), '');
    assert.equal(sectionText(body, 'Expected effect'), undefined);
  });

  it('replaces one section and leaves the others, and adds a missing one at the end', () => {
    const body = caseBody('bug', { Situation: 'It broke.', 'What changed': 'A rule.' });
    const filled = withSection(body, 'Why', 'A lock outlived its process.');
    assert.equal(sectionText(filled, 'Why'), 'A lock outlived its process.');
    assert.equal(sectionText(filled, 'Situation'), 'It broke.');
    assert.equal(sectionText(filled, 'What changed'), 'A rule.');
    assert.equal(withSection('## Situation\n\nx\n', 'Why', 'y'), '## Situation\n\nx\n\n## Why\n\ny\n');
    assert.equal(withSection('', 'Why', 'y'), '## Why\n\ny\n');
    assert.equal(withSection('## Why\n\nold\n', 'Why', 'new'), '## Why\n\nnew\n');
  });
});
