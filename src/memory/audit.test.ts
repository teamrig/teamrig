import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { auditMemory, isOneOff, repeatsLoaded, shinglesOf, type AuditInput, type MemoryFile } from './audit.ts';

const RULE = 'Every push to main is refused by the push guard of the team config';

function file(name: string, text: string): MemoryFile {
  return { name, text, size: text.length, modifiedAt: 1 };
}

function input(over: Partial<AuditInput>): AuditInput {
  return { files: [], index: undefined, reads: new Map(), loaded: [RULE], today: '2030-01-08', procedureReads: 5, indexBudget: 100, ...over };
}

describe('auditMemory', () => {
  it('marks a file no transcript read in the window stale, and leaves out a read file with nothing to say', () => {
    const report = auditMemory(input({ files: [file('a.md', 'kept fact'), file('b.md', 'read fact')], reads: new Map([['b.md', 2]]) }));
    assert.deepEqual(report.rows.map((row) => [row.file, row.findings]), [['a.md', ['stale']]]);
    assert.equal(report.files, 2);
  });

  it('marks a file that repeats a loaded rule line, its frontmatter not weighed', () => {
    const repeat = file('r.md', `---\ndescription: ${RULE}\n---\nRemember: every push to main is refused by the push guard here`);
    const frontOnly = file('f.md', `---\ndescription: ${RULE}\n---\nown words only`);
    const report = auditMemory(input({ files: [repeat, frontOnly], reads: new Map([['r.md', 1], ['f.md', 1]]) }));
    assert.deepEqual(report.rows.map((row) => [row.file, row.findings]), [['r.md', ['duplicates-rule']]]);
  });

  it('offers a file read at least procedureReads times with ordered steps as a procedure, and not one read less', () => {
    const steps = file('p.md', '1. open it\n2. run it\n3. check it');
    assert.deepEqual(auditMemory(input({ files: [steps], reads: new Map([['p.md', 5]]) })).rows[0]?.findings, ['procedure']);
    assert.deepEqual(auditMemory(input({ files: [steps], reads: new Map([['p.md', 4]]) })).rows, []);
  });

  it('names an index line whose file is gone and a file no index line links', () => {
    const index = '# Index\n- [A](a.md) — a\n- [Gone](gone.md) — g';
    const report = auditMemory(input({ files: [file('a.md', 'x'), file('b.md', 'y')], index, reads: new Map([['a.md', 1], ['b.md', 1]]) }));
    assert.deepEqual(report.orphanLines, ['- [Gone](gone.md) — g']);
    assert.deepEqual(report.rows.map((row) => [row.file, row.findings, row.indexLine]), [['b.md', ['unindexed'], undefined]]);
  });

  it('flags no file unindexed when the folder has no index', () => {
    assert.deepEqual(auditMemory(input({ files: [file('a.md', 'x')], reads: new Map([['a.md', 1]]) })).rows, []);
  });

  it('weighs the index against its budget and without the lines of droppable files and orphans', () => {
    const index = ['- [A](a.md) — a', '- [B](b.md) — b', '- [P](p.md) — p', '- [G](gone.md) — g'].join('\n');
    const files = [file('a.md', 'stale'), file('b.md', 'kept'), file('p.md', '1. a\n2. b\n3. c')];
    const report = auditMemory(input({ files, index, reads: new Map([['b.md', 1], ['p.md', 9]]) }));
    assert.deepEqual(report.index, { chars: index.length, budget: 100, charsWithout: '- [B](b.md) — b\n- [P](p.md) — p'.length });
    assert.equal(report.rows.find((row) => row.file === 'a.md')?.indexLine, '- [A](a.md) — a');
  });

  it('keeps each row the size and modified time it read, for a later changed-since check', () => {
    const row = auditMemory(input({ files: [{ name: 'a.md', text: 'x', size: 7, modifiedAt: 42 }] })).rows[0];
    assert.deepEqual([row?.size, row?.modifiedAt], [7, 42]);
  });
});

describe('isOneOff', () => {
  it('holds for a note naming one task, not two or none', () => {
    assert.equal(isOneOff('root cause in T7253, twice T7253', '2030-01-08'), true);
    assert.equal(isOneOff('T1 and T2', '2030-01-08'), false);
    assert.equal(isOneOff('no task', '2030-01-08'), false);
  });

  it('holds when every date the note runs until is past, not when one is still ahead', () => {
    assert.equal(isOneOff('hold until 2030-01-07', '2030-01-08'), true);
    assert.equal(isOneOff('hold until 2030-01-08', '2030-01-08'), false);
    assert.equal(isOneOff('expires 2030-01-01, due 2030-02-01', '2030-01-08'), false);
    assert.equal(isOneOff('written 2020-01-01', '2030-01-08'), false);
  });
});

describe('repeatsLoaded', () => {
  it('needs a long enough line: a short one sharing a phrase is not a repeat', () => {
    const loaded = new Set(shinglesOf(RULE));
    assert.equal(repeatsLoaded('push to main is refused', loaded), false);
    assert.equal(repeatsLoaded('note: every push to main is refused by the push guard', loaded), true);
  });

  it('weighs words, not case or punctuation', () => {
    assert.deepEqual(shinglesOf('One, two. THREE four five six'), ['one two three four five', 'two three four five six']);
  });
});
