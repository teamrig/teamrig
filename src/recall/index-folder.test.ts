import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { fieldPaths } from '../testing/field-paths.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { IndexFolder, RECALL_FORMAT } from './index-folder.ts';

const FOLDER = join('/t', 'state', 'recall');
const POINTER = join(FOLDER, 'current.json');

function folderOf(files: Readonly<Record<string, string>> = {}): { readonly folder: IndexFolder; readonly files: MemoryFiles } {
  const memory = new MemoryFiles(Object.fromEntries(Object.entries(files).map(([name, text]) => [join(FOLDER, name), text])));
  return { folder: new IndexFolder(memory, FOLDER), files: memory };
}

async function pointerOf(text: string): Promise<string> {
  const read = await folderOf({ 'current.json': text }).folder.current();
  return read.state === 'other-format' ? `${read.state} ${read.format}` : read.state;
}

describe('the pointer to the index in use', () => {
  it('names the file it was given, with its format and time, in these fields alone', async () => {
    const { folder, files } = folderOf();
    assert.deepEqual(await folder.current(), { state: 'missing' });
    await folder.point(folder.fileOf('b1'), 9_000);
    assert.deepEqual(await folder.current(), { state: 'read', file: 'index-b1.sqlite', builtAt: 9_000 });
    const written: unknown = JSON.parse(files.get(POINTER) ?? '');
    assert.deepEqual(fieldPaths(written), ['builtAt', 'file', 'v']);
  });

  it('of another format is told by its number, whatever else it holds', async () => {
    assert.equal(await pointerOf(`{"v":${RECALL_FORMAT + 1},"files":[]}`), `other-format ${RECALL_FORMAT + 1}`);
  });

  it('that does not read is damaged, one that names a file elsewhere too', async () => {
    for (const text of ['', '{', '[]', '{"file":"index-b1.sqlite","builtAt":1}', '{"v":1,"file":"../index-b1.sqlite","builtAt":1}', '{"v":1,"file":"index-b1.sqlite"}']) {
      assert.equal(await pointerOf(text), 'damaged', text);
    }
    const { folder, files } = folderOf({ 'current.json': '{}' });
    files.denyRead(POINTER);
    assert.equal((await folder.current()).state, 'damaged');
  });

  it('takes only a build id that fits a file name', () => {
    assert.throws(() => folderOf().folder.fileOf('../b1'), /does not fit/);
  });
});

describe('sweeping the folder of the index files', () => {
  const OLD = { 'index-old.sqlite': 'o', 'index-old.sqlite-journal': 'j', 'current.json.7.1.tmp': 't', 'index-now.sqlite': 'n', 'build.lock': 'l', 'notes.txt': 'x' };

  it('removes every index file but the one in use, and what a stopped write left; nothing else', async () => {
    const { folder, files } = folderOf(OLD);
    await folder.point('index-now.sqlite', 1);
    assert.equal(await folder.sweep(), 0);
    assert.deepEqual(await files.list(FOLDER), ['build.lock', 'current.json', 'index-now.sqlite', 'notes.txt']);
  });

  it('removes nothing while the file in use is not known', async () => {
    for (const pointer of ['{', '{"v":2}']) {
      const { folder, files } = folderOf({ ...OLD, 'current.json': pointer });
      assert.equal(await folder.sweep(), 0);
      assert.equal((await files.list(FOLDER)).length, 7, pointer);
    }
  });

  it('counts a file the system will not remove, and never throws', async () => {
    const { files } = folderOf(OLD);
    const faulty = new FaultyFiles(files).fail('remove', join(FOLDER, 'index-old.sqlite'), systemError('EBUSY'));
    const folder = new IndexFolder(faulty, FOLDER);
    await folder.point('index-now.sqlite', 1);
    assert.equal(await folder.sweep(), 1);
    faulty.fail('list', FOLDER, systemError('EACCES'));
    assert.equal(await folder.sweep(), 0);
  });
});
