import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { JsonRecord } from '../core/guards.ts';
import { toJsonlLine } from '../core/jsonl.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { rotateRegister } from '../testing/rotation.ts';
import { cutOf } from './description-cut.ts';
import { remarkedSnapshot } from './description-marks.ts';
import { EVENT_VERSION } from './events.ts';
import { layoutPaths, readSnapshotText } from './layout.ts';

const EVENTS = '/team/state/events.jsonl';
const PATHS = layoutPaths(EVENTS);
const NOW = new Date('2030-01-20T09:00:00.000Z');

function day(n: number): string {
  return `2030-01-${String(n).padStart(2, '0')}T09:00:00.000Z`;
}

function create(id: string, n: number, description: string | null): string {
  const task: JsonRecord = { title: id, description, owner: 'po', source: 'po', ref: null, priority: 2, due: null, goals: [], week: null, after: [] };
  return toJsonlLine({ v: EVENT_VERSION, type: 'create', id, at: day(n), by: 'po', task });
}

function describeAgain(id: string, n: number, description: string): string {
  return toJsonlLine({ v: EVENT_VERSION, type: 'update', id, at: day(n), by: 'po', changes: { description }, note: null });
}

/** A register rotated once, its tail then `events`. */
async function rotated(events: string): Promise<MemoryFiles> {
  const files = new MemoryFiles({ [EVENTS]: events });
  await rotateRegister(files, EVENTS, { now: NOW });
  return files;
}

function snapshotOf(files: MemoryFiles): string {
  const text = files.get(PATHS.snapshot);
  assert.ok(text !== undefined, 'the rotation wrote a snapshot');
  return text;
}

function marksOf(text: string): unknown[] {
  const read = readSnapshotText(text);
  assert.ok(read.kind === 'usable', 'the snapshot is usable');
  return [...read.tasks.values()].map((task) => task.descriptionCut);
}

/** The segments of `files` with every text of `from` as `to`, as an import's path rewrite leaves them. */
function rewritten(files: MemoryFiles, from: string, to: string): (n: number) => string | undefined {
  return (n) => files.get(PATHS.segment(n))?.replaceAll(from, to);
}

describe('remarkedSnapshot', () => {
  it('makes each mark again from the rewritten history, and keeps every other line byte for byte (T7882)', async () => {
    const files = await rotated(create('T1', 2, 'read /old/a.md') + create('T2', 2, 'no path') + create('T3', 2, null) + create('T4', 19, 'see /old/b.md'));
    const before = snapshotOf(files);
    const after = remarkedSnapshot(before, rewritten(files, '/old/', '/newer/'));
    assert.deepEqual(marksOf(before), [cutOf('read /old/a.md'), cutOf('no path'), null]);
    assert.deepEqual(marksOf(after), [cutOf('read /newer/a.md'), cutOf('no path'), null]);
    const [was, is] = [before.split('\n'), after.split('\n')];
    assert.equal(is.length, was.length);
    assert.equal(is.filter((line, index) => line !== was[index]).length, 1, 'only the line of T1 changed');
  });

  it('marks the text a task had where the window starts, not one an event of the window gives', async () => {
    const files = await rotated(create('T1', 2, 'first /old/') + describeAgain('T1', 5, 'second /old/') + describeAgain('T1', 19, 'third /old/'));
    const after = remarkedSnapshot(snapshotOf(files), rewritten(files, '/old/', '/newer/'));
    assert.deepEqual(marksOf(after), [cutOf('second /newer/')]);
  });

  it('folds every segment the snapshot covers', async () => {
    const files = await rotated(create('T1', 2, 'first /old/'));
    await files.write(PATHS.tail, `${files.get(PATHS.tail) ?? ''}${describeAgain('T1', 5, 'second /old/')}`);
    await rotateRegister(files, EVENTS, { now: new Date('2030-01-25T09:00:00.000Z') });
    assert.deepEqual(marksOf(snapshotOf(files)), [cutOf('second /old/')]);
    assert.deepEqual(marksOf(remarkedSnapshot(snapshotOf(files), rewritten(files, '/old/', '/newer/'))), [cutOf('second /newer/')]);
  });

  it('gives a snapshot whose marks are right back as it is', async () => {
    const files = await rotated(create('T1', 2, 'the text'));
    const text = snapshotOf(files);
    assert.equal(remarkedSnapshot(text, (n) => files.get(PATHS.segment(n))), text);
  });

  it('leaves a snapshot alone when a segment it covers is not there, or the history holds no text for the task', async () => {
    const files = await rotated(create('T1', 2, 'the text'));
    const text = snapshotOf(files);
    assert.equal(remarkedSnapshot(text, () => undefined), text);
    assert.equal(remarkedSnapshot(text, () => create('T2', 2, 'another task')), text);
    assert.equal(remarkedSnapshot(text, () => create('T1', 2, null)), text);
  });

  it('leaves a damaged snapshot, and one from before task lines, alone', () => {
    const header = { type: 'snapshot', covered: 1, events: 1, nextId: 'T2', orphans: 0, unreadable: 0, newer: 0, newestVersion: 1, retired: 0, retiredLastWeek: null, at: day(3) };
    const old = `${toJsonlLine({ v: 4, ...header })}${create('T1', 2, 'the text')}`;
    assert.equal(readSnapshotText(old).kind, 'usable');
    for (const text of ['not json\n', '', old]) {
      assert.equal(remarkedSnapshot(text, () => create('T1', 2, 'other')), text);
    }
  });
});
