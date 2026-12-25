import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { sha256Of } from '../setup/backup.ts';
import { MemoryFiles, memoryFileBytes, normalisePath } from '../testing/memory-files.ts';
import { IMPORT_RECORD_PATH } from './import-places.ts';
import { IMPORT_RECORD_FORMAT } from './import-writes.ts';
import { applyUndo, planUndo, type HostFolderOf, type UndoPlan } from './import-undo.ts';

const HOME = join('/', 'w', '.teamrig');
const TEAMS = join(HOME, 'teams');
const SHOP = join(TEAMS, 'shop');
const MANIFEST_SHA = 'a'.repeat(64);

const WRITTEN: Readonly<Record<string, string>> = { 'config.json': '{"team":{"id":"shop"}}\n', 'notes/board.md': 'the board\n', 'state/events.jsonl': '{"id":"T1"}\n' };

function shaOf(text: string): string {
  return sha256Of(Buffer.from(text, 'utf8'));
}

function recordText(files: readonly { path: string; sha256: string }[], overrides: Readonly<Record<string, unknown>> = {}): string {
  return `${JSON.stringify({ format: IMPORT_RECORD_FORMAT, team: 'shop', at: '2026-12-04T10:00:00.000Z', manifestSha256: MANIFEST_SHA, files, hostFiles: [], ...overrides }, null, 2)}\n`;
}

/** Team shop's folder as an import wrote it, with its record listing every file. */
function imported(extra: Readonly<Record<string, string>> = {}): MemoryFiles {
  const disk = new MemoryFiles();
  const listed = Object.entries(WRITTEN).map(([path, text]) => ({ path, sha256: shaOf(text) }));
  for (const [path, text] of Object.entries({ ...WRITTEN, [IMPORT_RECORD_PATH]: recordText(listed), ...extra })) {
    void disk.write(join(SHOP, ...path.split('/')), text);
  }
  return disk;
}

async function planOf(disk: MemoryFiles, team = 'shop', hostFolderOf: HostFolderOf = () => undefined): Promise<UndoPlan> {
  return planUndo({ files: disk, bytes: memoryFileBytes(disk), home: HOME, teamsFolder: TEAMS, team, hostFolderOf });
}

function planned(plan: UndoPlan): Extract<UndoPlan, { kind: 'planned' }> {
  assert.equal(plan.kind, 'planned', plan.kind === 'refused' ? plan.reason : '');
  if (plan.kind !== 'planned') {
    throw new Error('not planned');
  }
  return plan;
}

function refusal(plan: UndoPlan): string {
  return plan.kind === 'refused' ? plan.reason : `planned: ${JSON.stringify(plan)}`;
}

describe('planUndo', () => {
  it('plans the removal of every file the record lists that still holds what the import wrote', async () => {
    const plan = planned(await planOf(imported()));
    assert.deepEqual(plan.files, Object.keys(WRITTEN).map((path) => ({ path, state: 'remove' })));
    assert.deepEqual([plan.extras, plan.at, plan.manifestSha256], [[], '2026-12-04T10:00:00.000Z', MANIFEST_SHA]);
  });

  it('marks a changed file and a removed one, and lists what the import did not write', async () => {
    const disk = imported({ 'notes/new.md': 'added since\n', 'inbox/lead.md': 'a line\n' });
    await disk.write(join(SHOP, 'state', 'events.jsonl'), '{"id":"T1"}\n{"id":"T2"}\n');
    await disk.remove(join(SHOP, 'notes', 'board.md'));
    const plan = planned(await planOf(disk));
    assert.deepEqual(plan.files, [
      { path: 'config.json', state: 'remove' },
      { path: 'notes/board.md', state: 'gone' },
      { path: 'state/events.jsonl', state: 'changed' },
    ]);
    assert.deepEqual([...plan.extras].sort(), ['inbox', 'notes/new.md']);
  });

  it('names each task the team added since the import in the changed events file, none while it is unchanged (T6524)', async () => {
    const listed = Object.entries(WRITTEN).map(([path, text]) => ({ path, sha256: shaOf(text) }));
    const disk = imported({ [IMPORT_RECORD_PATH]: recordText(listed, { tasks: ['T1'] }) });
    assert.deepEqual(planned(await planOf(disk)).addedTasks, []);
    await disk.write(join(SHOP, 'state', 'events.jsonl'), '{"id":"T1"}\n{"id":"T2"}\n{"id":"T1"}\n{"id":"T3"}\n');
    assert.deepEqual(planned(await planOf(disk)).addedTasks, ['T2', 'T3']);
  });

  it('cannot name the added tasks from a record written before T6524, which lists none', async () => {
    const disk = imported();
    await disk.write(join(SHOP, 'state', 'events.jsonl'), '{"id":"T1"}\n{"id":"T2"}\n');
    assert.equal(planned(await planOf(disk)).addedTasks, undefined);
  });

  it('refuses a record whose tasks is no list of task ids (T6524)', async () => {
    const listed = Object.entries(WRITTEN).map(([path, text]) => ({ path, sha256: shaOf(text) }));
    for (const [tasks, reason] of [
      ['T1', /its tasks is no list/],
      [['T1', 'X2'], /a tasks entry is no task id/],
      [[1], /a tasks entry is no task id/],
    ] as const) {
      assert.match(refusal(await planOf(imported({ [IMPORT_RECORD_PATH]: recordText(listed, { tasks }) }))), reason);
    }
  });

  it('refuses a team with no record, a name that is no team, and a record of another team or format', async () => {
    assert.match(refusal(await planOf(new MemoryFiles({ [join(SHOP, 'config.json')]: '{}' }))), /has no import record/);
    assert.match(refusal(await planOf(imported(), '../shop')), /is no team name/);
    for (const [overrides, said] of [
      [{ team: 'web' }, /names another team than shop/],
      [{ format: IMPORT_RECORD_FORMAT + 1 }, /its format is not/],
      [{ at: 3 }, /has no at, manifestSha256 and files/],
    ] as const) {
      const disk = imported({ [IMPORT_RECORD_PATH]: recordText([], overrides) });
      assert.match(refusal(await planOf(disk)), said);
    }
  });

  it('refuses a record path that is no bundle path, the record itself, a bad sha256 and a path listed twice (T6023 C3)', async () => {
    const sha = shaOf('x');
    for (const [files, said] of [
      [[{ path: '../web/config.json', sha256: sha }], /holds a \.\. segment/],
      [[{ path: '/etc/passwd', sha256: sha }], /is absolute/],
      [[{ path: 'C:/x', sha256: sha }], /holds a colon/],
      [[{ path: 'notes\\a.md', sha256: sha }], /holds a backslash/],
      [[{ path: 'STATE/imported.json', sha256: sha }], /it lists itself/],
      [[{ path: 'config.json', sha256: 'nope' }], /has no path and sha256/],
      [[{ path: 'Config.json', sha256: sha }, { path: 'config.json', sha256: sha }], /lists config\.json twice/],
    ] as const) {
      const disk = imported({ [IMPORT_RECORD_PATH]: recordText(files) });
      assert.match(refusal(await planOf(disk)), said, JSON.stringify(files));
    }
  });

  it('refuses a link on the way to a listed file, a linked file, and a linked team folder (T6023 C3)', async () => {
    const outside = join('/', 'elsewhere');
    const linkedNotes = imported();
    await linkedNotes.write(join(outside, 'board.md'), 'the board\n');
    linkedNotes.link(join(SHOP, 'notes'), outside);
    assert.match(refusal(await planOf(linkedNotes)), /notes is a link, so notes\/board\.md may lie outside team shop's folder/);

    const linkedFile = imported();
    await linkedFile.write(join(outside, 'board.md'), 'the board\n');
    linkedFile.link(join(SHOP, 'notes', 'board.md'), join(outside, 'board.md'));
    assert.match(refusal(await planOf(linkedFile)), /board\.md is a link or a folder, not the file the import wrote/);

    const linkedTeam = imported();
    await linkedTeam.write(join(outside, 'shop', ...IMPORT_RECORD_PATH.split('/')), recordText([]));
    linkedTeam.link(SHOP, join(outside, 'shop'));
    assert.match(refusal(await planOf(linkedTeam)), /shop is a link or is missing/);
  });
});

describe('applyUndo', () => {
  it('removes every file, the record and the folders they leave empty, then the team folder', async () => {
    const disk = imported();
    const applied = await applyUndo(disk, memoryFileBytes(disk), HOME, planned(await planOf(disk)));
    assert.deepEqual(applied, { removed: Object.keys(WRITTEN), kept: [], folderRemoved: true });
    assert.deepEqual([disk.paths(), await disk.list(TEAMS)], [[], []]);
  });

  it('keeps a changed file, an extra one and the record, so the undo can run again', async () => {
    const disk = imported({ 'notes/new.md': 'added since\n' });
    await disk.write(join(SHOP, 'config.json'), '{"changed":true}\n');
    const applied = await applyUndo(disk, memoryFileBytes(disk), HOME, planned(await planOf(disk)));
    assert.deepEqual(applied, { removed: ['notes/board.md', 'state/events.jsonl'], kept: ['config.json', 'notes/new.md'], folderRemoved: false });
    assert.deepEqual(disk.paths().map((path) => path.slice(normalisePath(SHOP).length + 1)), ['config.json', 'notes/new.md', IMPORT_RECORD_PATH]);
    assert.equal(planned(await planOf(disk)).files.filter((file) => file.state === 'gone').length, 2, 'a second run finds the removed files gone');
  });

  it('keeps a file changed between the plan and its removal', async () => {
    const disk = imported();
    const plan = planned(await planOf(disk));
    await disk.write(join(SHOP, 'notes', 'board.md'), 'rewritten\n');
    const applied = await applyUndo(disk, memoryFileBytes(disk), HOME, plan);
    assert.deepEqual([applied.kept, applied.folderRemoved], [['notes/board.md'], false]);
    assert.equal(await disk.read(join(SHOP, 'notes', 'board.md')), 'rewritten\n');
    assert.notEqual(await disk.read(join(SHOP, IMPORT_RECORD_PATH)), undefined);
  });

  it('keeps a file whose folder became a link after the plan', async () => {
    const disk = imported();
    const plan = planned(await planOf(disk));
    await disk.write(join('/', 'elsewhere', 'board.md'), 'the board\n');
    disk.link(join(SHOP, 'notes'), join('/', 'elsewhere'));
    const applied = await applyUndo(disk, memoryFileBytes(disk), HOME, plan);
    assert.deepEqual(applied.kept, ['notes/board.md']);
    assert.equal(await disk.read(join('/', 'elsewhere', 'board.md')), 'the board\n', 'nothing outside the team folder is removed');
  });

  it('removes a binary file the import wrote, matching the sha256 of its bytes', async () => {
    const logo = Uint8Array.from([0x89, 0x50, 0x00, 0xff, 0xfe]);
    const disk = new MemoryFiles();
    await disk.writeBytes(join(SHOP, 'notes', 'logo.png'), logo, false);
    await disk.write(join(SHOP, ...IMPORT_RECORD_PATH.split('/')), recordText([{ path: 'notes/logo.png', sha256: sha256Of(logo) }]));
    const plan = planned(await planOf(disk));
    assert.deepEqual(plan.files, [{ path: 'notes/logo.png', state: 'remove' }]);
    const applied = await applyUndo(disk, memoryFileBytes(disk), HOME, plan);
    assert.deepEqual([applied.removed, applied.folderRemoved, disk.paths()], [['notes/logo.png'], true, []]);
  });
});

describe("the undo of an AI CLI's own files (T6608)", () => {
  const SKILLS = join('/', 'w', '.fake-cli', 'skills');
  const SKILL_TEXT = 'the skill\n';
  const SKILL_PATH = 'lead-ship/SKILL.md';
  const TARGET = join(SKILLS, 'lead-ship', 'SKILL.md');
  const ENTRY = { host: 'claude-code', kind: 'team-skill', path: SKILL_PATH, sha256: shaOf(SKILL_TEXT) };
  /** The port names the skills folder for the person's team skills, and nothing else. */
  const skillsFolder: HostFolderOf = (file) => (file.kind === 'team-skill' && file.project === undefined ? SKILLS : undefined);

  /** Team shop imported with one skill of the AI CLI, its record listing it; the skills folder holds another skill too. */
  function withSkill(hostFiles: readonly unknown[] = [ENTRY]): MemoryFiles {
    const listed = Object.entries(WRITTEN).map(([path, sha256]) => ({ path, sha256: shaOf(sha256) }));
    const disk = imported({ [IMPORT_RECORD_PATH]: recordText(listed, { hostFiles }) });
    void disk.write(TARGET, SKILL_TEXT);
    void disk.write(join(SKILLS, 'mine', 'SKILL.md'), 'the person\'s own\n');
    return disk;
  }

  it('plans each listed file below the folder the port names, as removed, changed or gone', async () => {
    const plan = planned(await planOf(withSkill(), 'shop', skillsFolder));
    assert.deepEqual(plan.hostFiles, [{ host: 'claude-code', folder: SKILLS, target: TARGET, sha256: ENTRY.sha256, state: 'remove' }]);
    const changed = withSkill();
    await changed.write(TARGET, 'edited\n');
    assert.equal(planned(await planOf(changed, 'shop', skillsFolder)).hostFiles[0]?.state, 'changed');
    const gone = withSkill();
    await gone.remove(TARGET);
    assert.equal(planned(await planOf(gone, 'shop', skillsFolder)).hostFiles[0]?.state, 'gone');
  });

  it('still reads a format 1 record, which lists no AI CLI file, and refuses a format 2 one with no hostFiles', async () => {
    const one = imported({ [IMPORT_RECORD_PATH]: recordText([], { format: 1, hostFiles: undefined }) });
    assert.deepEqual(planned(await planOf(one)).hostFiles, []);
    const two = imported({ [IMPORT_RECORD_PATH]: recordText([], { hostFiles: undefined }) });
    assert.match(refusal(await planOf(two)), /it has no hostFiles/);
  });

  it('refuses an entry of an unknown kind, a bad project or path, one listed twice, and one whose folder the port does not name', async () => {
    for (const [hostFiles, said] of [
      [[{ ...ENTRY, kind: 'settings' }], /names no host and kind this teamrig knows/],
      [[{ ...ENTRY, host: '../x' }], /names no host and kind this teamrig knows/],
      [[{ ...ENTRY, project: '../app' }], /a project that is no project name/],
      [[{ ...ENTRY, path: '../settings.json' }], /holds a \.\. segment/],
      [[{ ...ENTRY, path: '/etc/passwd' }], /is absolute/],
      [[ENTRY, { ...ENTRY, path: 'Lead-ship/SKILL.md' }], /lists claude-code's Lead-ship\/SKILL\.md twice/],
      [[{ ...ENTRY, kind: 'project-memory', project: 'app' }], /claude-code names no project-memory folder of project app on this machine/],
    ] as const) {
      assert.match(refusal(await planOf(withSkill(hostFiles), 'shop', skillsFolder)), said, JSON.stringify(hostFiles));
    }
  });

  it('refuses a link below the port folder, which could send the removal outside it', async () => {
    const disk = withSkill();
    await disk.write(join('/', 'elsewhere', 'SKILL.md'), SKILL_TEXT);
    disk.link(join(SKILLS, 'lead-ship'), join('/', 'elsewhere'));
    assert.match(refusal(await planOf(disk, 'shop', skillsFolder)), /lead-ship is a link, so .+ may lie outside/);
  });

  it("removes a listed file and the folders it leaves empty below the port folder, never the port folder or the person's own", async () => {
    const disk = withSkill();
    const applied = await applyUndo(disk, memoryFileBytes(disk), HOME, planned(await planOf(disk, 'shop', skillsFolder)));
    assert.deepEqual([applied.removed[0], applied.kept, applied.folderRemoved], [TARGET, [], true]);
    assert.equal(await disk.realPath(join(SKILLS, 'lead-ship')), undefined);
    assert.equal(await disk.read(join(SKILLS, 'mine', 'SKILL.md')), "the person's own\n");
    assert.notEqual(await disk.realPath(SKILLS), undefined);
  });

  it('keeps a file changed since the import, and with it the record, so the undo can run again', async () => {
    const disk = withSkill();
    await disk.write(TARGET, 'edited\n');
    const applied = await applyUndo(disk, memoryFileBytes(disk), HOME, planned(await planOf(disk, 'shop', skillsFolder)));
    assert.deepEqual([applied.kept, applied.folderRemoved], [[TARGET], false]);
    assert.equal(await disk.read(TARGET), 'edited\n');
    assert.notEqual(await disk.read(join(SHOP, IMPORT_RECORD_PATH)), undefined);
  });

  it('keeps a file changed between the plan and its removal', async () => {
    const disk = withSkill();
    const plan = planned(await planOf(disk, 'shop', skillsFolder));
    await disk.write(TARGET, 'rewritten\n');
    const applied = await applyUndo(disk, memoryFileBytes(disk), HOME, plan);
    assert.deepEqual(applied.kept, [TARGET]);
    assert.equal(await disk.read(TARGET), 'rewritten\n');
  });
});
