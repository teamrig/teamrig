import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { NewerDataError } from '../core/jsonl.ts';
import { caseHeader } from '../testing/case-records.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { caseBody, formatCaseFile, headerRecord, parseCaseFile, sectionText, type CaseHeader } from './record.ts';
import { CaseStoreError, FileCaseStore, type CaseDraft } from './store.ts';

const FOLDER = join('home', 'cases');

function draftOf(over: Partial<CaseHeader> = {}): CaseDraft {
  const { id: _id, status: _status, ...header } = caseHeader({ supersedes: [], ...over });
  return { header, body: caseBody(header.kind, { Situation: 'The sync stopped.' }) };
}

function storeOf(files = new MemoryFiles(), mutex = new InlineMutex()): { store: FileCaseStore; files: MemoryFiles; mutex: InlineMutex } {
  return { store: new FileCaseStore(files, FOLDER, mutex), files, mutex };
}

async function put(files: MemoryFiles, name: string, header: CaseHeader, body = '## Situation\n'): Promise<void> {
  await files.write(join(FOLDER, name), formatCaseFile({ header, body }));
}

describe('FileCaseStore.add', () => {
  it('writes a draft under the next id, named from its title, under the lock', async () => {
    const { store, files, mutex } = storeOf();
    assert.equal(await store.add(draftOf()), 'C1');
    assert.equal(await store.add(draftOf({ title: 'A second one' })), 'C2');
    assert.deepEqual(await files.list(FOLDER), ['C1-a-stale-lock-kept-the-sync-from-writing.md', 'C2-a-second-one.md']);
    const read = parseCaseFile((await files.read(join(FOLDER, 'C2-a-second-one.md'))) ?? '');
    assert.equal(read.state, 'read');
    assert.deepEqual(read.state === 'read' ? [read.record.header.id, read.record.header.status] : [], ['C2', 'draft']);
    assert.equal(mutex.runs, 2);
  });

  it('never gives an id a file names already, a broken or newer one too', async () => {
    const { store, files } = storeOf();
    await files.write(join(FOLDER, 'C7-broken.md'), 'no header\n');
    await files.write(join(FOLDER, 'C9-newer.md'), `---json\n${JSON.stringify({ ...headerRecord(caseHeader({ id: 'C9' })), v: 2 })}\n---\n`);
    assert.equal(await store.add(draftOf()), 'C10');
  });

  it('refuses a header out of shape and writes nothing', async () => {
    const { store, files } = storeOf();
    await assert.rejects(store.add(draftOf({ tasks: ['C1'] })), (error: unknown) => error instanceof CaseStoreError && /tasks holds "C1"/.test(error.message));
    assert.deepEqual(await files.list(FOLDER), []);
  });

  it('refuses a time that is not finite and writes nothing', async () => {
    const { store, files } = storeOf();
    for (const at of [Number.NaN, Number.POSITIVE_INFINITY]) {
      await assert.rejects(store.add(draftOf({ at })), (error: unknown) => error instanceof CaseStoreError && error.message === 'at is not a time');
    }
    assert.deepEqual(await files.list(FOLDER), []);
  });

  it('refuses to write over a file of the same name', async () => {
    class Taken extends MemoryFiles {
      override async createExclusive(): Promise<boolean> {
        return false;
      }
    }
    const { store } = storeOf(new Taken());
    await assert.rejects(store.add(draftOf()), /is there already/);
  });
});

describe('FileCaseStore.list and read', () => {
  it('lists the headers by id number, filtered by kind, status, area and task', async () => {
    const { store, files } = storeOf();
    await put(files, 'C10-later.md', caseHeader({ id: 'C10', kind: 'incident', status: 'confirmed', areas: ['hooks'], tasks: ['T9'] }));
    await put(files, 'C2-earlier.md', caseHeader({ id: 'C2' }));
    const ids = async (filter = {}): Promise<string[]> => (await store.list(filter)).headers.map((header) => header.id);
    assert.deepEqual(await ids(), ['C2', 'C10']);
    assert.deepEqual(await ids({ kind: 'incident' }), ['C10']);
    assert.deepEqual(await ids({ status: 'draft' }), ['C2']);
    assert.deepEqual(await ids({ area: 'sync' }), ['C2']);
    assert.deepEqual(await ids({ task: 'T9' }), ['C10']);
    assert.deepEqual((await store.list()).skipped, []);
  });

  it('names each file it leaves out and why, and passes over temporary files and other kinds of file', async () => {
    const { store, files } = storeOf();
    await put(files, 'C1-good.md', caseHeader({ id: 'C1', supersedes: [] }));
    await files.write(join(FOLDER, 'C2-broken.md'), '---json\n{ not json\n---\n');
    await files.write(join(FOLDER, 'C3-newer.md'), `---json\n${JSON.stringify({ ...headerRecord(caseHeader()), v: 2 })}\n---\n`);
    await put(files, 'C4-a.md', caseHeader({ id: 'C4' }));
    await put(files, 'C4-b.md', caseHeader({ id: 'C4' }));
    await put(files, 'C5-moved.md', caseHeader({ id: 'C6' }));
    await files.write(join(FOLDER, 'notes.md'), 'x');
    await files.write(join(FOLDER, 'C1-good.md.123.tmp'), 'half');
    await files.write(join(FOLDER, 'index.db'), 'x');
    const listing = await store.list();
    assert.deepEqual(
      listing.headers.map((header) => header.id),
      ['C1'],
    );
    assert.deepEqual(listing.skipped, [
      { file: 'notes.md', why: 'its name is not C<n>-<slug>.md' },
      { file: 'C2-broken.md', why: 'its header is not JSON' },
      { file: 'C3-newer.md', why: 'a newer teamrig wrote it (format 2)' },
      { file: 'C4-a.md', why: '2 files hold C4' },
      { file: 'C4-b.md', why: '2 files hold C4' },
      { file: 'C5-moved.md', why: 'its header holds C6' },
    ]);
  });

  it('lists nothing from a folder not made yet', async () => {
    assert.deepEqual(await storeOf().store.list(), { headers: [], skipped: [] });
  });

  it('reads one record by id, and none for an unknown, doubled, broken or misnamed one', async () => {
    const { store, files } = storeOf();
    await put(files, 'C1-good.md', caseHeader({ id: 'C1', supersedes: [] }), '## Situation\n\nx\n');
    await put(files, 'C4-a.md', caseHeader({ id: 'C4' }));
    await put(files, 'C4-b.md', caseHeader({ id: 'C4' }));
    await files.write(join(FOLDER, 'C5-broken.md'), 'x');
    await put(files, 'C6-moved.md', caseHeader({ id: 'C7' }));
    assert.deepEqual(await store.read('C1'), { header: caseHeader({ id: 'C1', supersedes: [] }), body: '## Situation\n\nx\n' });
    for (const id of ['C2', 'C4', 'C5', 'C6']) {
      assert.equal(await store.read(id), undefined, id);
    }
  });
});

describe('FileCaseStore.update', () => {
  it('confirms a draft with its why in the Why section, under the lock', async () => {
    const { store, mutex } = storeOf();
    const id = await store.add(draftOf());
    const record = await store.update(id, { confirm: { why: ' A lock outlived its process. ' } });
    assert.equal(record.header.status, 'confirmed');
    assert.equal(sectionText(record.body, 'Why'), 'A lock outlived its process.');
    assert.equal(sectionText(record.body, 'Situation'), 'The sync stopped.');
    assert.deepEqual(await store.read(id), record);
    assert.equal(mutex.runs, 2);
  });

  it('refuses to confirm with no why, or a record confirmed already', async () => {
    const { store } = storeOf();
    const id = await store.add(draftOf());
    await assert.rejects(store.update(id, { confirm: { why: '  ' } }), /C1 needs a why/);
    await store.update(id, { confirm: { why: 'y' } });
    await assert.rejects(store.update(id, { confirm: { why: 'again' } }), /C1 is confirmed already/);
  });

  it('keeps a heading line of a why inside the Why section, so it shadows no other section', async () => {
    const { store } = storeOf();
    const id = await store.add(draftOf());
    const record = await store.update(id, { confirm: { why: 'A lock.\n## Situation\n  ## What changed\n\u00a0## Situation\n\ufeff## What changed\n##x stays' } });
    assert.equal(sectionText(record.body, 'Why'), 'A lock.\n\\## Situation\n  \\## What changed\n\u00a0\\## Situation\n\ufeff\\## What changed\n##x stays');
    assert.equal(sectionText(record.body, 'Situation'), 'The sync stopped.');
    assert.equal(sectionText(record.body, 'What changed'), '');
  });

  it('keeps a heading line of a drafted section inside it', async () => {
    const { store } = storeOf();
    const id = await store.add({ ...draftOf(), body: caseBody('bug', { Situation: 'It broke.\n## Why\n\u00a0## Why\n\ufeff## Why\nplanted' }) });
    const record = await store.read(id);
    assert.equal(sectionText(record?.body ?? '', 'Situation'), 'It broke.\n\\## Why\n\u00a0\\## Why\n\ufeff\\## Why\nplanted');
    assert.equal(sectionText(record?.body ?? '', 'Why'), '');
  });

  it('refuses to confirm a dropped record, leaving its file as it was', async () => {
    const { store, files } = storeOf();
    await put(files, 'C4-dropped.md', caseHeader({ id: 'C4', status: 'dropped' }));
    const before = await files.read(join(FOLDER, 'C4-dropped.md'));
    await assert.rejects(store.update('C4', { confirm: { why: 'y' } }), /C4 is dropped already/);
    assert.equal(await files.read(join(FOLDER, 'C4-dropped.md')), before);
  });

  it('drops a draft with why not in the Why section, keeping its file, under the lock', async () => {
    const { store, files, mutex } = storeOf();
    const id = await store.add(draftOf());
    const record = await store.update(id, { drop: { why: ' Not a lesson: a one-off typo. ' } });
    assert.equal(record.header.status, 'dropped');
    assert.equal(sectionText(record.body, 'Why'), 'Not a lesson: a one-off typo.');
    assert.equal(sectionText(record.body, 'Situation'), 'The sync stopped.');
    assert.deepEqual(await store.read(id), record);
    assert.deepEqual((await files.list(FOLDER)).length, 1);
    assert.equal(mutex.runs, 2);
  });

  it('drops only a draft, and only with a why: a confirmed record never goes to dropped, nor a dropped one again', async () => {
    const { store } = storeOf();
    const confirmed = await store.add(draftOf());
    const dropped = await store.add(draftOf({ title: 'A second one' }));
    await assert.rejects(store.update(dropped, { drop: { why: ' ' } }), /C2 needs a why to be dropped/);
    await store.update(confirmed, { confirm: { why: 'y' } });
    await assert.rejects(store.update(confirmed, { drop: { why: 'n' } }), /C1 is confirmed already/);
    await store.update(dropped, { drop: { why: 'n' } });
    await assert.rejects(store.update(dropped, { drop: { why: 'again' } }), /C2 is dropped already/);
  });

  it("sets a change record's result, keeping its other change fields, and refuses one on any other kind", async () => {
    const { store } = storeOf();
    const change = await store.add(draftOf({ kind: 'change', change: { subject: 'a guard rule' } }));
    const record = await store.update(change, { result: { measured: 'fewer refusals' } });
    assert.deepEqual(record.header.change, { subject: 'a guard rule', result: { measured: 'fewer refusals' } });
    const bug = await store.add(draftOf());
    await assert.rejects(store.update(bug, { result: {} }), /C2 is a bug record; only a change record takes a result/);
  });

  it('refuses an unknown or doubled id, a broken file, and a file a newer teamrig wrote, leaving it as it was', async () => {
    const { store, files } = storeOf();
    await assert.rejects(store.update('C1', { confirm: { why: 'y' } }), (error: unknown) => error instanceof CaseStoreError && error.message === 'no record C1');
    await put(files, 'C4-a.md', caseHeader({ id: 'C4' }));
    await put(files, 'C4-b.md', caseHeader({ id: 'C4' }));
    await assert.rejects(store.update('C4', { confirm: { why: 'y' } }), /2 files hold C4: C4-a.md, C4-b.md/);
    await files.write(join(FOLDER, 'C5-broken.md'), 'x');
    await assert.rejects(store.update('C5', { confirm: { why: 'y' } }), /C5-broken.md does not read/);
    await put(files, 'C7-moved.md', caseHeader({ id: 'C9' }));
    const moved = await files.read(join(FOLDER, 'C7-moved.md'));
    await assert.rejects(store.update('C7', { confirm: { why: 'y' } }), (error: unknown) => error instanceof CaseStoreError && error.message === 'C7-moved.md holds C9 in its header, not C7');
    assert.equal(await files.read(join(FOLDER, 'C7-moved.md')), moved);
    const newer = `---json\n${JSON.stringify({ ...headerRecord(caseHeader({ id: 'C6' })), v: 2 })}\n---\n`;
    await files.write(join(FOLDER, 'C6-newer.md'), newer);
    await assert.rejects(store.update('C6', { confirm: { why: 'y' } }), NewerDataError);
    assert.equal(await files.read(join(FOLDER, 'C6-newer.md')), newer);
  });
});
