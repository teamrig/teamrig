import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { describe, it } from 'node:test';
import { MemoryFiles } from '../testing/memory-files.ts';
import { MemoryFolderListing } from '../testing/memory-folder-listing.ts';
import { NODE_FOLDER_LISTING, walkFolder } from './folder-walk.ts';

describe('walkFolder', () => {
  it('lists every file under the folder in name order, entering real folders', async () => {
    const files = new MemoryFiles({ '/t/b.md': 'b', '/t/a/z.md': 'z', '/t/a/y/x.md': 'x' });
    const walked = await walkFolder(new MemoryFolderListing(files), '/t', posix.join);
    assert.deepEqual(walked, { files: ['/t/a/y/x.md', '/t/a/z.md', '/t/b.md'], links: [], others: [] });
  });

  it('names a link and never walks into it', async () => {
    const files = new MemoryFiles({ '/t/a.md': 'a', '/elsewhere/secret.md': 's' });
    files.link('/t/out', '/elsewhere');
    const walked = await walkFolder(new MemoryFolderListing(files), '/t', posix.join);
    assert.deepEqual(walked, { files: ['/t/a.md'], links: ['/t/out'], others: [] });
  });

  it('enters a folder that holds nothing but a link, and names the link', async () => {
    const files = new MemoryFiles({ '/elsewhere/secret.md': 's' });
    files.link('/t/notes/out', '/elsewhere');
    const walked = await walkFolder(new MemoryFolderListing(files), '/t', posix.join);
    assert.deepEqual(walked, { files: [], links: ['/t/notes/out'], others: [] });
  });

  it('gives nothing for a folder that does not exist', async () => {
    const walked = await walkFolder(new MemoryFolderListing(new MemoryFiles()), '/none', posix.join);
    assert.deepEqual(walked, { files: [], links: [], others: [] });
  });
});

describe('NODE_FOLDER_LISTING', () => {
  it('reads a link on disk as a link, never as the folder it points to', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'folder-walk-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, 'team', 'notes'), { recursive: true });
    await mkdir(join(root, 'outside'));
    await writeFile(join(root, 'team', 'notes', 'a.md'), 'a');
    await writeFile(join(root, 'outside', 'b.md'), 'b');
    // A junction needs no privilege on Windows; elsewhere the type is ignored and a symlink is made.
    await symlink(join(root, 'outside'), join(root, 'team', 'out'), 'junction');
    const walked = await walkFolder(NODE_FOLDER_LISTING, join(root, 'team'));
    assert.deepEqual(walked, { files: [join(root, 'team', 'notes', 'a.md')], links: [join(root, 'team', 'out')], others: [] });
  });

  it('gives no entries for a missing folder', async () => {
    assert.deepEqual(await NODE_FOLDER_LISTING.entries(join(tmpdir(), 'folder-walk-none', 'missing')), []);
  });
});
