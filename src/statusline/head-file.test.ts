import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { gitDirOfPointer, headFileCheckout, NODE_HEAD_FILE_DISK, parseHeadFile, type HeadFileDisk } from './head-file.ts';

const SHA = '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d';

/** A disk holding only `files` (path -> text) and the folders named in `folders`, counting every read. */
function fakeDisk(files: Record<string, string>, folders: readonly string[] = []) {
  const reads: string[] = [];
  const disk: HeadFileDisk = {
    kind: (path) => (folders.includes(path) ? 'folder' : files[path] === undefined ? undefined : 'file'),
    read: (path, maxBytes) => {
      reads.push(path);
      return files[path]?.slice(0, maxBytes);
    },
  };
  return { disk, reads };
}

const REPO = resolve('/repo');
const DOT_GIT = join(REPO, '.git');
const onDrive = () => true;

describe('parseHeadFile', () => {
  it('reads a branch, another ref, a detached commit and anything else as git would', () => {
    assert.deepEqual(parseHeadFile('ref: refs/heads/feat/x\n'), { kind: 'branch', name: 'feat/x' });
    assert.deepEqual(parseHeadFile('ref: refs/remotes/origin/main\r\n'), { kind: 'branch', name: 'refs/remotes/origin/main' });
    assert.deepEqual(parseHeadFile(`${SHA}\n`), { kind: 'commit', id: SHA });
    assert.equal(parseHeadFile('').kind, 'unreadable');
    assert.equal(parseHeadFile('not a head').kind, 'unreadable');
  });

  it("reads a reftable repository's placeholder as unreadable, never as a branch named .invalid", () => {
    assert.equal(parseHeadFile('ref: refs/heads/.invalid\n').kind, 'unreadable');
  });
});

describe('gitDirOfPointer', () => {
  it("resolves a worktree's gitdir line against the folder holding the .git file", () => {
    assert.equal(gitDirOfPointer('gitdir: ../main/.git/worktrees/wt\n', join(REPO, 'wt')), join(REPO, 'main', '.git', 'worktrees', 'wt'));
    assert.equal(gitDirOfPointer('nothing here', REPO), undefined);
  });
});

describe('headFileCheckout', () => {
  it('names the branch of the nearest repository above the folder, with no commit asked', () => {
    const { disk } = fakeDisk({ [join(DOT_GIT, 'HEAD')]: 'ref: refs/heads/main\n' }, [DOT_GIT]);
    const checkout = headFileCheckout(disk, onDrive);
    assert.deepEqual(checkout.branch(join(REPO, 'src', 'cli')), { ok: true, value: 'main' });
    assert.equal(checkout.head(REPO), undefined);
  });

  it("shows a detached HEAD's short commit and no branch", () => {
    const { disk } = fakeDisk({ [join(DOT_GIT, 'HEAD')]: `${SHA}\n` }, [DOT_GIT]);
    const checkout = headFileCheckout(disk, onDrive);
    assert.deepEqual(checkout.branch(REPO), { ok: true, value: undefined });
    assert.equal(checkout.head(REPO), '1a2b3c4');
  });

  it("follows a worktree's .git file to its own HEAD", () => {
    const wt = join(REPO, 'wt');
    const gitDir = join(REPO, '.git', 'worktrees', 'wt');
    const { disk } = fakeDisk({ [join(wt, '.git')]: 'gitdir: ../.git/worktrees/wt\n', [join(gitDir, 'HEAD')]: 'ref: refs/heads/feat/y\n' });
    assert.deepEqual(headFileCheckout(disk, onDrive).branch(wt), { ok: true, value: 'feat/y' });
  });

  it('reads no repository as no branch and no commit, as git answers there', () => {
    const { disk } = fakeDisk({});
    const checkout = headFileCheckout(disk, onDrive);
    assert.deepEqual(checkout.branch(REPO), { ok: true, value: undefined });
    assert.equal(checkout.head(REPO), undefined);
  });

  it('reads a missing or unreadable HEAD as a read not answered, which the status line shows as nothing', () => {
    assert.equal(headFileCheckout(fakeDisk({}, [DOT_GIT]).disk, onDrive).branch(REPO).ok, false);
    const reftable = fakeDisk({ [join(DOT_GIT, 'HEAD')]: 'ref: refs/heads/.invalid\n' }, [DOT_GIT]).disk;
    assert.equal(headFileCheckout(reftable, onDrive).branch(REPO).ok, false);
  });

  it("reads nothing in a folder off this host's drives (T3339)", () => {
    const { disk, reads } = fakeDisk({ [join(DOT_GIT, 'HEAD')]: 'ref: refs/heads/main\n' }, [DOT_GIT]);
    const checkout = headFileCheckout(disk, () => false);
    assert.equal(checkout.branch(REPO).ok, false);
    assert.equal(checkout.head(REPO), undefined);
    assert.deepEqual(reads, []);
  });
});

describe('NODE_HEAD_FILE_DISK', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('tells a folder from a file, reads at most the bytes asked, and reads a missing path or a folder as nothing', () => {
    dir = mkdtempSync(join(tmpdir(), 'head-file-'));
    const folder = join(dir, '.git');
    mkdirSync(folder);
    const head = join(folder, 'HEAD');
    writeFileSync(head, 'ref: refs/heads/main\n');
    assert.deepEqual([NODE_HEAD_FILE_DISK.kind(folder), NODE_HEAD_FILE_DISK.kind(head), NODE_HEAD_FILE_DISK.kind(join(dir, 'none'))], ['folder', 'file', undefined]);
    assert.equal(NODE_HEAD_FILE_DISK.read(head, 4), 'ref:');
    assert.deepEqual([NODE_HEAD_FILE_DISK.read(folder, 64), NODE_HEAD_FILE_DISK.read(join(dir, 'none'), 64)], [undefined, undefined]);
  });
});
