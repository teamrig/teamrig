import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { FileBytes } from '../core/file-bytes.ts';
import type { Files } from '../core/files.ts';
import { sha256Of } from '../setup/backup.ts';
import { FaultyFiles } from '../testing/faulty-files.ts';
import { MemoryFiles, memoryFileBytes, normalisePath } from '../testing/memory-files.ts';
import { textFileBytes } from '../testing/text-file-bytes.ts';
import { applyImport, type ImportTarget } from './import-apply.ts';
import { IMPORT_RECORD_PATH } from './import-places.ts';
import type { ImportWrite, TeamImportWrites } from './import-writes.ts';

const HOME = join('/', 'w', '.teamrig');
const TEAMS = join(HOME, 'teams');
const STAGING = join(HOME, 'import-staging', 'run');

function writeOf(path: string, text: string): ImportWrite {
  const bytes = Uint8Array.from(Buffer.from(text, 'utf8'));
  return { path, bytes, sha256: sha256Of(bytes) };
}

/** The files and their bytes: a plain disk byte for byte, a fake through its text calls, so its fault still fires. */
function withBytes(files: Files): { files: Files; bytes: FileBytes } {
  return { files, bytes: files instanceof MemoryFiles ? memoryFileBytes(files) : textFileBytes(files) };
}

function teamWrites(team: string): TeamImportWrites {
  return { team, files: [writeOf('config.json', `{"team":{"id":"${team}"}}\n`), writeOf('notes/board.md', `${team} board\n`)], record: writeOf(IMPORT_RECORD_PATH, `{"team":"${team}"}\n`) };
}

function targetOf(team: string): ImportTarget {
  return { team, folder: join(TEAMS, team) };
}

const WRITES = [teamWrites('app'), teamWrites('web')];
const TARGETS = [targetOf('app'), targetOf('web')];

/** Files where another writer puts `text` at `path` just before the import creates or moves something there. */
class RacedFiles extends FaultyFiles {
  private readonly disk: Files;
  private readonly path: string;
  private readonly text: string;

  constructor(disk: Files, path: string, text: string) {
    super(disk);
    this.disk = disk;
    this.path = normalisePath(path);
    this.text = text;
  }

  override async createExclusive(path: string, text: string): Promise<boolean> {
    if (normalisePath(path) === this.path) {
      await this.disk.write(path, this.text);
    }
    return super.createExclusive(path, text);
  }

  override async move(from: string, to: string): Promise<boolean> {
    if (normalisePath(join(to, 'config.json')) === this.path) {
      await this.disk.write(this.path, this.text);
    }
    return super.move(from, to);
  }
}

/** Files that note each folder the import makes, so a spec sees whether one was made before a refusal. */
class FolderNotingFiles extends FaultyFiles {
  readonly made: string[] = [];

  override async makeFolder(path: string): Promise<void> {
    this.made.push(path);
    return super.makeFolder(path);
  }
}

/** Files whose read of `path` gives other text than was written, as a disk another process rewrites would. */
class RewrittenFiles extends FaultyFiles {
  private readonly path: string;

  constructor(disk: Files, path: string) {
    super(disk);
    this.path = normalisePath(path);
  }

  override async read(path: string): Promise<string | undefined> {
    return normalisePath(path) === this.path ? 'rewritten\n' : super.read(path);
  }
}

/** Files where another writer rewrites `path` once the import created `after`, as a process racing the staging would. */
class RewrittenAfterFiles extends FaultyFiles {
  private readonly disk: Files;
  private readonly after: string;
  private readonly path: string;

  constructor(disk: Files, after: string, path: string) {
    super(disk);
    this.disk = disk;
    this.after = normalisePath(after);
    this.path = path;
  }

  override async createExclusive(path: string, text: string): Promise<boolean> {
    const created = await super.createExclusive(path, text);
    if (normalisePath(path) === this.after) {
      await this.disk.write(this.path, 'rewritten\n');
    }
    return created;
  }
}

/** Files where a link replaces `path` once the import created `after`, its read still giving the staged text. */
class LinkedAfterFiles extends FaultyFiles {
  private readonly disk: MemoryFiles;
  private readonly after: string;
  private readonly path: string;
  private readonly target: string;

  constructor(disk: MemoryFiles, after: string, path: string, target: string) {
    super(disk);
    this.disk = disk;
    this.after = normalisePath(after);
    this.path = path;
    this.target = target;
  }

  override async createExclusive(path: string, text: string): Promise<boolean> {
    const created = await super.createExclusive(path, text);
    if (normalisePath(path) === this.after) {
      this.disk.link(this.path, this.target);
    }
    return created;
  }
}

describe('applyImport', () => {
  it('moves every staged team into place with its files and its import record', async () => {
    const disk = new MemoryFiles();
    const applied = await applyImport({ ...withBytes(disk), home: HOME, staging: STAGING, targets: TARGETS, writes: WRITES });
    assert.deepEqual(applied, { kind: 'written', teams: ['app', 'web'] });
    assert.equal(await disk.read(join(TEAMS, 'web', 'notes', 'board.md')), 'web board\n');
    assert.equal(await disk.read(join(TEAMS, 'app', 'state', 'imported.json')), '{"team":"app"}\n');
    assert.deepEqual(await disk.list(join(STAGING)), [], 'nothing stays staged');
  });

  it('moves nothing when a staged file appears while it stages, and overwrites nothing', async () => {
    const disk = new MemoryFiles();
    const board = join(STAGING, 'web', 'notes', 'board.md');
    const applied = await applyImport({ ...withBytes(new RacedFiles(disk, board, 'another writer\n')), home: HOME, staging: STAGING, targets: TARGETS, writes: WRITES });
    assert.equal(applied.kind, 'stopped');
    assert.match(applied.kind === 'stopped' ? applied.reason : '', /board\.md appeared while the import staged it; nothing was moved into the teams folder/);
    assert.equal(await disk.read(board), 'another writer\n');
    assert.deepEqual(await disk.list(TEAMS), [], 'the teams folder is as it was');
    assert.equal(await disk.read(join(STAGING, 'web', IMPORT_RECORD_PATH)), undefined, 'no record names a staged team it did not finish');
  });

  it('moves nothing when a staged file reads back other than written', async () => {
    const disk = new MemoryFiles();
    const config = join(STAGING, 'app', 'config.json');
    const applied = await applyImport({ ...withBytes(new RewrittenFiles(disk, config)), home: HOME, staging: STAGING, targets: TARGETS, writes: WRITES });
    assert.equal(applied.kind, 'stopped');
    assert.match(applied.kind === 'stopped' ? applied.reason : '', /config\.json changed while the import staged it/);
    assert.deepEqual(await disk.list(TEAMS), []);
  });

  it('stops at a team folder that appeared since the dry run, keeping it, and names the teams moved before it', async () => {
    const disk = new MemoryFiles();
    const theirs = join(TEAMS, 'web', 'config.json');
    const applied = await applyImport({ ...withBytes(new RacedFiles(disk, theirs, 'their team\n')), home: HOME, staging: STAGING, targets: TARGETS, writes: WRITES });
    assert.equal(applied.kind, 'stopped');
    assert.deepEqual(applied.kind === 'stopped' ? applied.moved : [], ['app']);
    assert.match(applied.kind === 'stopped' ? applied.reason : '', /team web could not move into .+; app was moved, the rest stays staged in /);
    assert.equal(await disk.read(theirs), 'their team\n', 'the folder that appeared is kept');
    assert.equal(await disk.read(join(STAGING, 'web', 'notes', 'board.md')), 'web board\n', 'the team not moved stays staged whole');
    assert.equal(await disk.read(join(TEAMS, 'app', IMPORT_RECORD_PATH)), '{"team":"app"}\n', 'the team moved carries its record for an undo');
  });

  it('refuses a target the writes do not hold before it stages anything', async () => {
    const disk = new MemoryFiles();
    const applied = await applyImport({ ...withBytes(disk), home: HOME, staging: STAGING, targets: [targetOf('ops')], writes: WRITES });
    assert.deepEqual(applied, { kind: 'stopped', reason: 'the import has no writes for team ops; nothing was moved', moved: [] });
    assert.deepEqual(await disk.list(STAGING), []);
  });

  it('writes nothing when a folder on the staging path is a link out of the kit home', async () => {
    const disk = new MemoryFiles();
    const elsewhere = join('/', 'elsewhere');
    await disk.makeFolder(elsewhere);
    await disk.makeFolder(HOME);
    disk.link(join(HOME, 'import-staging'), elsewhere);
    const noting = new FolderNotingFiles(disk);
    const applied = await applyImport({ ...withBytes(noting), home: HOME, staging: STAGING, targets: TARGETS, writes: WRITES });
    assert.equal(applied.kind, 'stopped');
    assert.match(applied.kind === 'stopped' ? applied.reason : '', /import-staging is a link or is missing, so the import would stage outside the kit home; nothing was written/);
    assert.deepEqual(await disk.list(STAGING), [], 'no team was staged');
    assert.deepEqual(await disk.list(TEAMS), []);
    assert.deepEqual(noting.made, [], 'no folder is made through the link before the refusal (T6023 N1)');
  });

  it('stops before moving a staged team folder that is a link, keeping the teams moved before it', async () => {
    const disk = new MemoryFiles();
    const elsewhere = join('/', 'elsewhere');
    await disk.makeFolder(elsewhere);
    disk.link(join(STAGING, 'web'), elsewhere);
    const applied = await applyImport({ ...withBytes(disk), home: HOME, staging: STAGING, targets: TARGETS, writes: WRITES });
    assert.equal(applied.kind, 'stopped');
    assert.deepEqual(applied.kind === 'stopped' ? applied.moved : [], ['app']);
    assert.match(applied.kind === 'stopped' ? applied.reason : '', /web is a link or is missing, so team web is not the folder the import staged; app was moved/);
    assert.deepEqual(await disk.list(join(TEAMS, 'web')), [], 'the linked team is not moved');
  });

  it('stops before moving a team whose staged file changed after the import staged it', async () => {
    const disk = new MemoryFiles();
    const config = join(STAGING, 'app', 'config.json');
    const lastStaged = join(STAGING, 'web', IMPORT_RECORD_PATH);
    const applied = await applyImport({ ...withBytes(new RewrittenAfterFiles(disk, lastStaged, config)), home: HOME, staging: STAGING, targets: TARGETS, writes: WRITES });
    assert.equal(applied.kind, 'stopped');
    assert.deepEqual(applied.kind === 'stopped' ? applied.moved : [], []);
    assert.match(applied.kind === 'stopped' ? applied.reason : '', /config\.json changed after the import staged it; no team was moved/);
    assert.deepEqual(await disk.list(TEAMS), [], 'the teams folder is as it was');
  });

  it('stops before moving a team whose staged folder holds a file the import did not write (T6023 N2)', async () => {
    const disk = new MemoryFiles();
    const extra = join(STAGING, 'app', 'notes', 'extra.md');
    const lastStaged = join(STAGING, 'web', IMPORT_RECORD_PATH);
    const applied = await applyImport({ ...withBytes(new RewrittenAfterFiles(disk, lastStaged, extra)), home: HOME, staging: STAGING, targets: TARGETS, writes: WRITES });
    assert.equal(applied.kind, 'stopped');
    assert.deepEqual(applied.kind === 'stopped' ? applied.moved : [], []);
    assert.match(applied.kind === 'stopped' ? applied.reason : '', /extra\.md is no file the import staged; no team was moved/);
    assert.deepEqual(await disk.list(TEAMS), [], 'the team with the added file stays staged');
  });

  it('stops before moving a team whose staged folder holds a link where a written file was (T6023 N2)', async () => {
    const disk = new MemoryFiles();
    const elsewhere = join('/', 'elsewhere');
    await disk.write(join(elsewhere, 'board.md'), 'web board\n');
    const board = join(STAGING, 'web', 'notes', 'board.md');
    const lastStaged = join(STAGING, 'web', IMPORT_RECORD_PATH);
    const files = new LinkedAfterFiles(disk, lastStaged, board, join(elsewhere, 'board.md'));
    const applied = await applyImport({ ...withBytes(files), home: HOME, staging: STAGING, targets: TARGETS, writes: WRITES });
    assert.equal(applied.kind, 'stopped');
    assert.deepEqual(applied.kind === 'stopped' ? applied.moved : [], ['app']);
    assert.match(applied.kind === 'stopped' ? applied.reason : '', /board\.md is no file the import staged; app was moved/);
  });
});
