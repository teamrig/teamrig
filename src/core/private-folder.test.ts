import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { modeText, NO_POSIX_MODES, nodeFolderOps, nodePrivateFolder, PRIVATE_FOLDER_MODE, posixPrivateFolder, privateFolderLine, privateFolderReport, privateFolderWrote, reportedPrivateFolder, type PosixFolderOps, type PosixFolderStat } from './private-folder.ts';

const OWN_UID = 1000;
const KIT = '/srv/user/.teamrig';
const FOLDER_TYPE = 0o040000;

/** A POSIX filesystem of folders alone, which applies a umask to each create as the real one does. */
class FakePosixFolders implements PosixFolderOps {
  readonly folders = new Map<string, PosixFolderStat>();
  readonly steps: string[] = [];
  readonly uid = OWN_UID;

  private readonly umask: number;

  constructor(umask: number) {
    this.umask = umask;
  }

  async stat(path: string): Promise<PosixFolderStat | undefined> {
    return this.folders.get(path);
  }

  async makeFolder(path: string, mode: number): Promise<void> {
    this.steps.push(`mkdir ${path} ${modeText(mode)}`);
    this.folders.set(path, { mode: FOLDER_TYPE | (mode & ~this.umask), uid: OWN_UID });
  }

  async chmod(path: string, mode: number): Promise<void> {
    this.steps.push(`chmod ${path} ${modeText(mode)}`);
    const found = this.folders.get(path);
    assert.ok(found, `chmod of a missing ${path}`);
    this.folders.set(path, { mode: FOLDER_TYPE | mode, uid: found.uid });
  }
}

describe('posixPrivateFolder (T7239)', () => {
  it('creates a missing kit home 0700, even under a umask that would leave it 0755', async () => {
    const fs = new FakePosixFolders(0o022);
    const outcome = await posixPrivateFolder(fs).ensure(KIT);
    assert.deepEqual(outcome, { kind: 'created', path: KIT });
    assert.equal(modeText(fs.folders.get(KIT)?.mode ?? 0), '700');
  });

  it('tightens a kit home the user owns that a group or other account can read, telling its old mode', async () => {
    for (const mode of [0o755, 0o750, 0o705, 0o777]) {
      const fs = new FakePosixFolders(0o022);
      fs.folders.set(KIT, { mode: FOLDER_TYPE | mode, uid: OWN_UID });
      assert.deepEqual(await posixPrivateFolder(fs).ensure(KIT), { kind: 'tightened', path: KIT, from: mode });
      assert.equal(modeText(fs.folders.get(KIT)?.mode ?? 0), '700');
    }
  });

  it('leaves a private kit home untouched', async () => {
    const fs = new FakePosixFolders(0o022);
    fs.folders.set(KIT, { mode: FOLDER_TYPE | 0o700, uid: OWN_UID });
    assert.deepEqual(await posixPrivateFolder(fs).ensure(KIT), { kind: 'private', path: KIT });
    assert.deepEqual(fs.steps, []);
  });

  it('never changes a kit home another account owns, which only that account or root may change', async () => {
    const fs = new FakePosixFolders(0o022);
    fs.folders.set(KIT, { mode: FOLDER_TYPE | 0o755, uid: 0 });
    assert.deepEqual(await posixPrivateFolder(fs).ensure(KIT), { kind: 'not-owned', path: KIT, uid: 0 });
    assert.deepEqual(fs.steps, []);
  });

  it('sets nothing where the platform has no POSIX modes', async () => {
    assert.deepEqual((await NO_POSIX_MODES.ensure('D:\\kits\\.teamrig')).outcome, { kind: 'not-posix', path: 'D:\\kits\\.teamrig' });
    assert.deepEqual((await nodePrivateFolder('win32', 1000).ensure('D:\\kits\\.teamrig')).outcome, { kind: 'not-posix', path: 'D:\\kits\\.teamrig' });
    assert.deepEqual((await nodePrivateFolder('linux', undefined).ensure(KIT)).outcome, { kind: 'not-posix', path: KIT });
  });
});

describe('privateFolderLine (T7239)', () => {
  it('tells a create, a tighten and a folder of another account; nothing for one already private', () => {
    assert.equal(privateFolderLine({ kind: 'created', path: KIT }), `created the kit home ${KIT} as 700, so only your account reads it`);
    assert.equal(privateFolderLine({ kind: 'tightened', path: KIT, from: 0o755 }), `tightened the kit home ${KIT} from 755 to 700, so only your account reads it`);
    assert.match(privateFolderLine({ kind: 'not-owned', path: KIT, uid: 0 }) ?? '', /belongs to uid 0, not to you/);
    assert.equal(privateFolderLine({ kind: 'private', path: KIT }), undefined);
    assert.equal(privateFolderLine({ kind: 'not-posix', path: KIT }), undefined);
  });
});

describe('privateFolderWrote (T7239)', () => {
  it('says a create and a tighten wrote to the disk, and nothing else did', () => {
    assert.equal(privateFolderWrote({ kind: 'created', path: KIT }), true);
    assert.equal(privateFolderWrote({ kind: 'tightened', path: KIT, from: 0o755 }), true);
    assert.equal(privateFolderWrote({ kind: 'private', path: KIT }), false);
    assert.equal(privateFolderWrote({ kind: 'not-owned', path: KIT, uid: 0 }), false);
    assert.equal(privateFolderWrote({ kind: 'not-posix', path: KIT }), false);
  });
});

describe('reportedPrivateFolder (T7239)', () => {
  it('hands each outcome over with its line and whether it wrote, so a caller needs no runtime import', async () => {
    const created = { kind: 'created', path: KIT } as const;
    assert.deepEqual(privateFolderReport(created), { outcome: created, line: privateFolderLine(created), wrote: true });
    const folder = reportedPrivateFolder({ ensure: async (path) => ({ kind: 'tightened', path, from: 0o755 }) });
    assert.deepEqual(await folder.ensure(KIT), {
      outcome: { kind: 'tightened', path: KIT, from: 0o755 },
      line: `tightened the kit home ${KIT} from 755 to 700, so only your account reads it`,
      wrote: true,
    });
    assert.deepEqual(await NO_POSIX_MODES.ensure(KIT), { outcome: { kind: 'not-posix', path: KIT }, line: undefined, wrote: false });
  });
});

describe('nodePrivateFolder on this machine (T7239)', () => {
  const uid = process.getuid?.();
  it('creates a real folder user-only and tightens it again after a chmod 755, and on Windows sets nothing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'teamrig-private-'));
    try {
      const kit = join(root, 'nested', '.teamrig');
      const folder = nodePrivateFolder(process.platform, uid);
      if (process.platform === 'win32' || uid === undefined) {
        assert.deepEqual((await folder.ensure(kit)).outcome, { kind: 'not-posix', path: kit });
        return;
      }
      assert.equal((await folder.ensure(kit)).outcome.kind, 'created');
      assert.equal(modeText((await stat(kit)).mode), '700');
      await chmod(kit, 0o755);
      assert.deepEqual((await folder.ensure(kit)).outcome, { kind: 'tightened', path: kit, from: 0o755 });
      assert.equal(modeText((await stat(kit)).mode), '700');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('refuses a file where the kit home should be, and passes on a stat error other than a missing path', async () => {
    const root = await mkdtemp(join(tmpdir(), 'teamrig-private-'));
    try {
      const file = join(root, 'file');
      await writeFile(file, '');
      const folder = nodePrivateFolder(process.platform, uid);
      if (process.platform === 'win32' || uid === undefined) {
        assert.deepEqual((await folder.ensure(file)).outcome, { kind: 'not-posix', path: file });
        return;
      }
      await assert.rejects(folder.ensure(file), { message: `${file} is not a folder` });
      await assert.rejects(folder.ensure(join(file, '.teamrig')), { code: 'ENOTDIR' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('nodeFolderOps on this machine, on every platform (T7239)', () => {
  const ops = nodeFolderOps(OWN_UID);

  it('makes nested folders, stats a folder, and gives undefined for a missing path', async () => {
    const root = await mkdtemp(join(tmpdir(), 'teamrig-private-'));
    try {
      const kit = join(root, 'nested', '.teamrig');
      assert.equal(await ops.stat(kit), undefined);
      await ops.makeFolder(kit, PRIVATE_FOLDER_MODE);
      const found = await ops.stat(kit);
      assert.ok(found !== undefined);
      assert.equal(found.mode & FOLDER_TYPE, FOLDER_TYPE);
      assert.equal(typeof found.uid, 'number');
      await ops.chmod(kit, PRIVATE_FOLDER_MODE);
      assert.equal(ops.uid, OWN_UID);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('refuses a file in the folder\'s place and passes on an error other than a missing path', async () => {
    const root = await mkdtemp(join(tmpdir(), 'teamrig-private-'));
    try {
      const file = join(root, 'file');
      await writeFile(file, '');
      await assert.rejects(ops.stat(file), { message: `${file} is not a folder` });
      await assert.rejects(ops.stat(`${root}\0bad`), { code: 'ERR_INVALID_ARG_VALUE' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
