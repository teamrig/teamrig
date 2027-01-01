import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NODE_PROGRAMS, readStoredProgramFile } from './program-file.ts';

function sha256Of(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

describe('NODE_PROGRAMS', () => {
  let dir = '';

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'program-file-'));
  });

  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('reads the real path and the hash of the file a link leads to, anew on each call', async () => {
    await mkdir(join(dir, 'v1'));
    const file = join(dir, 'v1', 'tool');
    await writeFile(file, 'first build');
    // A folder junction, which Windows makes without Developer Mode or elevation; elsewhere the type is ignored.
    await symlink(join(dir, 'v1'), join(dir, 'current'), 'junction');
    const linked = join(dir, 'current', 'tool');
    const real = await realpath(file);
    assert.deepEqual(await NODE_PROGRAMS.read(linked), { path: real, sha256: sha256Of('first build') });
    await writeFile(file, 'second build');
    assert.deepEqual(await NODE_PROGRAMS.read(linked), { path: real, sha256: sha256Of('second build') });
  });

  it('answers undefined for a missing file and for a folder', async () => {
    assert.equal(await NODE_PROGRAMS.read(join(dir, 'missing')), undefined);
    assert.equal(await NODE_PROGRAMS.read(dir), undefined);
  });
});

describe('readStoredProgramFile', () => {
  it('reads a stored file, and refuses one whose path or hash does not fit', () => {
    const stored = { path: '/usr/bin/tool', sha256: 'a'.repeat(64) };
    assert.deepEqual(readStoredProgramFile({ ...stored }), stored);
    for (const bad of [{ path: ' ' }, { path: 7 }, { sha256: 'abc' }, { sha256: 'A'.repeat(64) }, { sha256: null }]) {
      assert.equal(readStoredProgramFile({ ...stored, ...bad }), undefined, JSON.stringify(bad));
    }
    assert.equal(readStoredProgramFile(null), undefined);
    assert.equal(readStoredProgramFile('/usr/bin/tool'), undefined);
  });
});
