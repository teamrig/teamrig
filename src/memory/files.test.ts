import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FakeClock } from '../testing/fake-clock.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { memoryFilePaths, memoryFiles } from './files.ts';

const FOLDER = join('/u', 'memory');
const INDEX = join(FOLDER, 'INDEX.md');

function folder(): MemoryFiles {
  const files = new MemoryFiles({ [join(FOLDER, 'relay.md')]: 'The relay binds é.\n', [INDEX]: '- relay\n', [join(FOLDER, 'notes.txt')]: 'no memory', [join(FOLDER, 'old.md', 'kept.md')]: 'below a folder' }, new FakeClock(5_000));
  files.link(join(FOLDER, 'linked.md'), join(FOLDER, 'relay.md'));
  return files;
}

describe('the files of a memory folder', () => {
  it('are its plain .md files, without the index, a link, a folder or another kind of file', async () => {
    assert.deepEqual(await memoryFilePaths(folder(), FOLDER, INDEX), [{ name: 'relay.md', path: join(FOLDER, 'relay.md') }]);
  });

  it('keep every .md file where the host names no index', async () => {
    assert.deepEqual((await memoryFilePaths(folder(), FOLDER, undefined)).map(({ name }) => name), ['INDEX.md', 'relay.md']);
  });

  it('come with their text, size in bytes and time', async () => {
    assert.deepEqual(await memoryFiles(folder(), FOLDER, INDEX), [{ name: 'relay.md', text: 'The relay binds é.\n', size: 20, modifiedAt: 5_000 }]);
  });
});
