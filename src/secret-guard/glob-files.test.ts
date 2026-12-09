import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeGuardFolders } from '../testing/fake-guard-folders.ts';
import { DISK_FOLDERS, globFiles, NO_FOLDERS } from './glob-files.ts';

const TREE = [
  'C:/w/tools/ship/ship.ts',
  'C:/w/tools/ship/token-check.ts',
  'C:/w/tools/ship/notes.md',
  'C:/w/tools/ship/deep/inner.ts',
  'C:/w/docs/guide.md',
  'C:/w/docs/.env',
  'C:/w/docs/pages/hooks.md',
  'C:/w/src/a/app.ts',
  'C:/w/src/b/app.ts',
  'C:/w/src/b/c/app.ts',
  'C:/w/certs/SERVER.PEM',
];

function folders(): FakeGuardFolders {
  return new FakeGuardFolders({ files: TREE });
}

describe('globFiles', () => {
  it('walks straight into the folders a glob spells out, and no deeper than its parts without **', () => {
    const disk = folders();
    assert.deepEqual(globFiles('C:/w', 'tools/ship/*.ts', false, disk)?.sort(), ['C:/w/tools/ship/ship.ts', 'C:/w/tools/ship/token-check.ts']);
    assert.deepEqual(disk.read, ['C:/w/tools/ship']);
  });

  it('picks every file below a folder a ** glob names, a hidden one too', () => {
    assert.deepEqual(globFiles('C:/w', 'docs/**', false, folders())?.sort(), ['C:/w/docs/.env', 'C:/w/docs/guide.md', 'C:/w/docs/pages/hooks.md']);
  });

  it('walks a wildcard folder part to its own depth only', () => {
    assert.deepEqual(globFiles('C:/w', 'src/*/app.ts', false, folders())?.sort(), ['C:/w/src/a/app.ts', 'C:/w/src/b/app.ts']);
  });

  it('reads a glob with no / at any depth by the file name, ignoring case, and a leading / as an anchor only', () => {
    assert.deepEqual(globFiles('C:/w', '*.pem', true, folders()), ['C:/w/certs/SERVER.PEM']);
    assert.deepEqual(globFiles('C:/w', '.env', true, folders()), ['C:/w/docs/.env']);
    assert.deepEqual(globFiles('C:\\w', '/docs/*.md', false, folders()), ['C:/w/docs/guide.md']);
  });

  it('picks nothing in a folder that is not there', () => {
    assert.deepEqual(globFiles('C:/w', 'gone/**', false, folders()), []);
    assert.deepEqual(globFiles('C:/none', '*.pem', true, folders()), []);
  });

  it('settles nothing past a link, an unreadable folder or the entry budget, so the caller reads the text', () => {
    const linked = new FakeGuardFolders({ files: TREE, links: ['C:/w/docs/shared'] });
    assert.equal(globFiles('C:/w', 'docs/**', false, linked), undefined);
    const unreadable = new FakeGuardFolders({ files: TREE, unreadable: ['C:/w/docs/pages'] });
    assert.equal(globFiles('C:/w', 'docs/**', false, unreadable), undefined);
    assert.equal(globFiles('C:/w', '*.ts', true, folders(), 5), undefined);
    assert.ok(globFiles('C:/w', '*.ts', true, folders(), TREE.length * 2) !== undefined, 'a walk inside the budget settles');
    assert.equal(globFiles('C:/w', '*.ts', true, NO_FOLDERS), undefined);
  });

  it('settles no glob it cannot walk as written: a . or .. part, a trailing /, an empty one', () => {
    for (const glob of ['../w/*.pem', 'docs/./*.md', 'docs/', '']) {
      assert.equal(globFiles('C:/w', glob, false, folders()), undefined, glob);
    }
  });
});

describe('DISK_FOLDERS', () => {
  it('reads a real folder by kind, a junction or symlink as a link, and a missing folder or a file as empty', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'glob-files-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, 'inner'));
    writeFileSync(join(root, 'a.txt'), 'x');
    // A junction needs no privilege on Windows; elsewhere the type is ignored and a symlink is made.
    symlinkSync(join(root, 'inner'), join(root, 'linked'), 'junction');
    const entries = [...(DISK_FOLDERS.entries(root) ?? [])].sort((a, b) => a.name.localeCompare(b.name));
    assert.deepEqual(entries, [
      { name: 'a.txt', kind: 'file' },
      { name: 'inner', kind: 'folder' },
      { name: 'linked', kind: 'link' },
    ]);
    assert.deepEqual(DISK_FOLDERS.entries(join(root, 'gone')), []);
    assert.deepEqual(DISK_FOLDERS.entries(join(root, 'a.txt')), []);
  });
});
