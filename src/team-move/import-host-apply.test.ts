import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { Files } from '../core/files.ts';
import { sha256Of } from '../setup/backup.ts';
import { FaultyFiles } from '../testing/faulty-files.ts';
import { MemoryFiles, normalisePath } from '../testing/memory-files.ts';
import { applyHostImport } from './import-host-apply.ts';
import type { PlannedHostImport } from './import-host-plan.ts';

const SKILLS = join('/', 'u', '.cli', 'skills');

function skillOf(path: string, text: string): PlannedHostImport {
  const bytes = Buffer.from(text, 'utf8');
  return {
    host: 'claude-code',
    kind: 'team-skill',
    project: undefined,
    projectFolder: undefined,
    folder: SKILLS,
    path,
    target: join(SKILLS, ...path.split('/')),
    text,
    size: bytes.length,
    sha256: sha256Of(bytes),
  };
}

const SHIP = skillOf('lead-ship/SKILL.md', 'ship it\n');
const PLAN = skillOf('lead-plan/SKILL.md', 'plan it\n');

/** Files where another writer puts text at `path` just before the import creates it. */
class RacedFiles extends FaultyFiles {
  private readonly disk: Files;
  private readonly path: string;

  constructor(disk: Files, path: string) {
    super(disk);
    this.disk = disk;
    this.path = normalisePath(path);
  }

  override async createExclusive(path: string, text: string): Promise<boolean> {
    if (normalisePath(path) === this.path) {
      await this.disk.write(path, 'theirs\n');
    }
    return super.createExclusive(path, text);
  }
}

/** Files whose read of `path` gives other text than was written. */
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

/** Files where a link replaces `folder` right after the import makes it. */
class LinkedOnMakeFiles extends FaultyFiles {
  private readonly disk: MemoryFiles;
  private readonly folder: string;
  private readonly target: string;

  constructor(disk: MemoryFiles, folder: string, target: string) {
    super(disk);
    this.disk = disk;
    this.folder = normalisePath(folder);
    this.target = target;
  }

  override async makeFolder(path: string): Promise<void> {
    await super.makeFolder(path);
    if (normalisePath(path) === this.folder) {
      this.disk.link(path, this.target);
    }
  }
}

describe('applyHostImport', () => {
  it("writes each file below its host's folder, making the folders on its way", async () => {
    const disk = new MemoryFiles();
    const applied = await applyHostImport(disk, [SHIP, PLAN]);
    assert.deepEqual(applied, { kind: 'written', files: [SHIP, PLAN] });
    assert.equal(await disk.read(SHIP.target), 'ship it\n');
    assert.equal(await disk.read(PLAN.target), 'plan it\n');
  });

  it("writes below a host folder that is itself a link, the host's to place", async () => {
    const disk = new MemoryFiles();
    const real = join('/', 'd', 'skills');
    // The fake makes and writes at a path as written; only realPath follows the link, so the real folder is made here.
    await disk.makeFolder(join(real, 'lead-ship'));
    await disk.makeFolder(join('/', 'u', '.cli'));
    disk.link(SKILLS, real);
    const applied = await applyHostImport(disk, [SHIP]);
    assert.equal(applied.kind, 'written', applied.kind === 'stopped' ? applied.reason : '');
    assert.equal(await disk.read(SHIP.target), 'ship it\n');
  });

  it('stops at a file that appeared since the dry run, keeping it and naming the files written before', async () => {
    const disk = new MemoryFiles();
    const applied = await applyHostImport(new RacedFiles(disk, PLAN.target), [SHIP, PLAN]);
    assert.equal(applied.kind, 'stopped');
    assert.deepEqual(applied.kind === 'stopped' ? applied.written : [], [SHIP]);
    assert.match(applied.kind === 'stopped' ? applied.reason : '', /SKILL\.md appeared since the dry run; the import never overwrites a file of claude-code/);
    assert.equal(await disk.read(PLAN.target), 'theirs\n');
  });

  it('stops at a file that reads back other than written', async () => {
    const disk = new MemoryFiles();
    const applied = await applyHostImport(new RewrittenFiles(disk, SHIP.target), [SHIP, PLAN]);
    assert.equal(applied.kind, 'stopped');
    assert.match(applied.kind === 'stopped' ? applied.reason : '', /changed while the import wrote it/);
    assert.equal(await disk.read(PLAN.target), undefined, 'nothing after the stop is written');
  });

  it('writes nothing through a link below the host folder, found before or after the folder is made', async () => {
    const elsewhere = join('/', 'elsewhere');
    const before = new MemoryFiles();
    await before.makeFolder(elsewhere);
    await before.makeFolder(SKILLS);
    before.link(join(SKILLS, 'lead-ship'), elsewhere);
    const linked = await applyHostImport(before, [SHIP]);
    assert.equal(linked.kind, 'stopped');
    assert.match(linked.kind === 'stopped' ? linked.reason : '', /lead-ship is a link, so .+ may land outside /);
    assert.deepEqual(await before.list(elsewhere), []);

    const after = new MemoryFiles();
    await after.makeFolder(elsewhere);
    const raced = await applyHostImport(new LinkedOnMakeFiles(after, join(SKILLS, 'lead-ship'), elsewhere), [SHIP]);
    assert.equal(raced.kind, 'stopped');
    assert.match(raced.kind === 'stopped' ? raced.reason : '', /lead-ship is a link or is missing/);
    assert.deepEqual(await after.list(elsewhere), []);
  });
});
