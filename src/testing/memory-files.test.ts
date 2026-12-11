import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryFiles, MemoryPathProbe, memoryFileBytes } from './memory-files.ts';

describe('MemoryFiles reads', () => {
  it('reads at most the first bytes of a file, by either separator, and a missing one as undefined', async () => {
    const files = new MemoryFiles({ '/kit/fix.sql': 'DELETE FROM rows;\nSELECT 1;\n' });
    const heads = [await files.readHead('/kit/fix.sql', 18), await files.readHead('\\kit\\fix.sql', 1000), await files.readHead('/kit/nope.sql', 10)];
    assert.deepEqual(heads, ['DELETE FROM rows;\n', 'DELETE FROM rows;\nSELECT 1;\n', undefined]);
  });
});

describe('MemoryFiles realPath', () => {
  it('resolves a drive, root or relative path held on the disk to itself, through a link to its target', async () => {
    const files = new MemoryFiles({ 'C:/work/app/a.spec.ts': 'x', '/work/app/b.ts': 'y', 'work/c.ts': 'z' });
    files.link('C:/work/app/test/real.ts', 'C:/work/app/a.spec.ts');
    const paths = ['C:\\work\\app\\a.spec.ts', '/work/app/b.ts', 'work/c.ts', 'C:/work/app/test/real.ts', 'C:/work/app/none.ts'];
    const resolved = await Promise.all(paths.map((path) => files.realPath(path)));
    assert.deepEqual(resolved, ['C:/work/app/a.spec.ts', '/work/app/b.ts', 'work/c.ts', 'C:/work/app/a.spec.ts', undefined]);
  });
});

describe('MemoryFiles folders', () => {
  it('lists a made folder before any file is in it, and probes it as a folder', async () => {
    const files = new MemoryFiles();
    const probe = new MemoryPathProbe(files);
    await files.makeFolder('/kit/teams/a/tasks/T12');
    await files.makeFolder('/kit/teams/a/tasks/T12/');
    assert.deepEqual([await files.list('/kit/teams/a/tasks'), await files.list('/kit/teams/a/tasks/T12')], [['T12'], []]);
    assert.deepEqual([await probe.kind('/kit/teams/a/tasks/T12'), await probe.kind('/kit/teams/a/tasks/T13')], ['folder', 'none']);
    assert.equal(files.madeFolder('\\kit\\teams\\a\\tasks\\T12'), true);
  });

  it('removes an empty made folder, and leaves a missing one or one with a file or folder below it', async () => {
    const files = new MemoryFiles({ '/t/full/kept.txt': 'x' });
    await files.makeFolder('/t/empty/inner');
    assert.deepEqual(
      [await files.removeFolder('/t/full'), await files.removeFolder('/t/empty'), await files.removeFolder('/t/empty/inner'), await files.removeFolder('/t/empty/inner')],
      [false, false, true, false],
    );
    assert.deepEqual([files.madeFolder('/t/empty/inner'), await files.list('/t/full')], [false, ['kept.txt']]);
  });

  it('refuses a folder where a file is, or below one', async () => {
    const files = new MemoryFiles({ '/kit/notes.md': 'x' });
    await assert.rejects(files.makeFolder('/kit/notes.md'), /\/kit\/notes\.md is a file/);
    await assert.rejects(files.makeFolder('/kit/notes.md/inner'), /\/kit\/notes\.md is a file/);
  });

  it('moves a made folder with the folders below it, and never onto one', async () => {
    const files = new MemoryFiles();
    await files.makeFolder('/kit/a/T12/evidence');
    await files.makeFolder('/kit/b/T12');
    assert.equal(await files.move('/kit/a/T12', '/kit/c/T12'), true);
    assert.deepEqual([await files.list('/kit/a'), await files.list('/kit/c/T12')], [[], ['evidence']]);
    await assert.rejects(files.move('/kit/c/T12', '/kit/b/T12'), /exists already/);
  });
});

describe('MemoryFiles bytes', () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe]);

  it('reads back a file written as bytes exactly, sized by its bytes, through a move', async () => {
    const files = new MemoryFiles();
    const bytes = memoryFileBytes(files);
    await bytes.write('/t/a/logo.png', png);
    assert.deepEqual([await bytes.read('/t/a/logo.png'), await files.size('/t/a/logo.png'), await files.list('/t/a')], [png, png.length, ['logo.png']]);
    assert.equal(await files.move('/t/a', '/t/b'), true);
    assert.deepEqual([await bytes.read('/t/b/logo.png'), await bytes.read('/t/a/logo.png')], [png, undefined]);
  });

  it('creates a bytes file only where none is, and a text write replaces the bytes', async () => {
    const files = new MemoryFiles({ '/t/held.txt': 'old' });
    const bytes = memoryFileBytes(files);
    assert.deepEqual([await bytes.createExclusive('/t/held.txt', png), await bytes.createExclusive('/t/new.png', png)], [false, true]);
    await files.write('/t/new.png', 'text now');
    assert.deepEqual([await bytes.read('/t/new.png'), await files.size('/t/new.png')], [new TextEncoder().encode('text now'), 8]);
  });

  it('reads a text file as its UTF-8 bytes, a missing one as undefined, and fails a denied one', async () => {
    const files = new MemoryFiles({ '/t/a.md': 'é' });
    files.denyRead('/t/locked.bin');
    await files.writeBytes('/t/locked.bin', png, false);
    const bytes = memoryFileBytes(files);
    assert.deepEqual([await bytes.read('/t/a.md'), await bytes.read('/t/none')], [Uint8Array.from([0xc3, 0xa9]), undefined]);
    await assert.rejects(bytes.read('/t/locked.bin'), { code: 'EACCES' });
  });
});
