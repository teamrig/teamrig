import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type FileIdentity, type RegularFileReads, readRegularFile, readTextIfPresent } from './files.ts';

describe('readTextIfPresent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'teamrig-files-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('reads a file as UTF-8 text', () => {
    const path = join(dir, 'report.txt');
    writeFileSync(path, 'tests 3 – ok\n');
    assert.equal(readTextIfPresent(path), 'tests 3 – ok\n');
  });

  it('returns undefined when there is no file', () => {
    assert.equal(readTextIfPresent(join(dir, 'missing.txt')), undefined);
  });
});

const FILE: FileIdentity = { isFile: true, dev: 1n, ino: 7n };
const LINK: FileIdentity = { isFile: false, dev: 1n, ino: 8n };
const FD = 3;

/** A reads port whose path entry and opened file are given apart, recording each call. */
class FakeReads implements RegularFileReads {
  readonly calls: string[] = [];
  private readonly named: FileIdentity | undefined;
  private readonly opened: FileIdentity;
  constructor(named: FileIdentity | undefined, opened: FileIdentity = FILE) {
    this.named = named;
    this.opened = opened;
  }
  lstat(path: string): FileIdentity | undefined {
    this.calls.push(`lstat ${path}`);
    return this.named;
  }
  open(path: string): number {
    this.calls.push(`open ${path}`);
    return FD;
  }
  fstat(fd: number): FileIdentity {
    this.calls.push(`fstat ${fd}`);
    return this.opened;
  }
  read(fd: number): Buffer {
    this.calls.push(`read ${fd}`);
    return Buffer.from('text');
  }
  close(fd: number): void {
    this.calls.push(`close ${fd}`);
  }
}

describe('readRegularFile', () => {
  const dir = mkdtempSync(join(tmpdir(), 'teamrig-regular-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('reads a regular file on disk, and nothing for a folder or a missing path', () => {
    const path = join(dir, 'a.txt');
    writeFileSync(path, 'bytes\n');
    mkdirSync(join(dir, 'folder'));
    assert.equal(readRegularFile(path)?.toString('utf8'), 'bytes\n');
    assert.equal(readRegularFile(join(dir, 'folder')), undefined);
    assert.equal(readRegularFile(join(dir, 'missing.txt')), undefined);
  });

  it('reads the file the path named, through one descriptor it then closes', () => {
    const reads = new FakeReads(FILE);
    assert.equal(readRegularFile('a.txt', reads)?.toString('utf8'), 'text');
    assert.deepEqual(reads.calls, ['lstat a.txt', 'open a.txt', `fstat ${FD}`, `read ${FD}`, `close ${FD}`]);
  });

  it('never opens a symbolic link or a missing path', () => {
    for (const named of [LINK, undefined]) {
      const reads = new FakeReads(named);
      assert.equal(readRegularFile('a.txt', reads), undefined);
      assert.deepEqual(reads.calls, ['lstat a.txt']);
    }
  });

  it('reads nothing when another file stands at the path by the open, and still closes it', () => {
    for (const opened of [{ ...FILE, ino: 9n }, { ...FILE, dev: 2n }, { ...FILE, isFile: false }]) {
      const reads = new FakeReads(FILE, opened);
      assert.equal(readRegularFile('a.txt', reads), undefined);
      assert.deepEqual(reads.calls, ['lstat a.txt', 'open a.txt', `fstat ${FD}`, `close ${FD}`]);
    }
  });
});
