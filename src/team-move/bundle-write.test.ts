import assert from 'node:assert/strict';
import { posix } from 'node:path';
import { describe, it } from 'node:test';
import { sha256Of } from '../setup/backup.ts';
import { BUNDLE_MANIFEST, readManifest } from './bundle-format.ts';
import { parseBundleManifest } from './bundle-manifest.ts';
import { bundleWrites, manifestText } from './bundle-write.ts';
import { planExport, type ExportFile, type ExportPlan } from './export-plan.ts';
import type { InventoryEntry } from './inventory.ts';

const FOLDER = '/u/.teamrig/teams/a';

const INVENTORY: readonly InventoryEntry[] = [
  { path: `${FOLDER}/config.json`, kind: { side: 'team', folder: false } },
  { path: `${FOLDER}/notes`, kind: { side: 'team', folder: true } },
];

function planOf(files: readonly ExportFile[]): ExportPlan {
  return planExport({
    teams: [{ name: 'a', parent: undefined, folder: FOLDER, inventory: INVENTORY, files }],
    roots: [{ name: 'kitHome', path: '/u/.teamrig' }],
    platform: 'linux',
    namings: new Map(),
    includePrivate: false,
    skip: [],
    reviewed: [],
    finders: [],
    highestId: 7,
    writer: '9.9.9',
    rules: posix,
  });
}

describe('bundleWrites', () => {
  it("puts each planned file under its team's folder of the bundle, with the text the manifest hashed", () => {
    const plan = planOf([
      { path: `${FOLDER}/config.json`, text: '{"dir":"/u/.teamrig/x"}' },
      { path: `${FOLDER}/notes/board.md`, text: 'café ✓\n' },
    ]);
    const writes = bundleWrites(plan);
    assert.deepEqual(
      writes.files.map((file) => file.path),
      ['teams/a/config.json', 'teams/a/notes/board.md'],
    );
    for (const [index, file] of writes.files.entries()) {
      assert.equal(sha256Of(file.bytes), plan.files[index]?.sha256, file.path);
    }
    assert.equal(Buffer.from(writes.files[1]?.bytes ?? []).toString('utf8'), 'café ✓\n');
  });

  it('writes a binary file byte for byte, and marks it binary in the manifest', () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x0a]);
    const plan = planOf([{ path: `${FOLDER}/notes/logo.png`, bytes: png }]);
    const writes = bundleWrites(plan);
    assert.deepEqual(writes.files.map((file) => [file.path, [...file.bytes]]), [['teams/a/notes/logo.png', [...png]]]);
    const text = Buffer.from(writes.manifest.bytes).toString('utf8');
    const read = readManifest(text);
    assert.equal(read.kind, 'read');
    if (read.kind !== 'read') {
      return;
    }
    const parsed = parseBundleManifest(read.format, read.manifest);
    assert.ok(parsed.ok, parsed.ok ? '' : parsed.problem);
    if (!parsed.ok) {
      return;
    }
    assert.deepEqual(parsed.value.files.map((file) => [file.path, file.binary, file.sha256]), [['notes/logo.png', true, sha256Of(png)]]);
  });

  it("puts an AI CLI's planned file under its host folder of the bundle", () => {
    const skills = '/u/.claude/skills';
    const plan = planExport({
      teams: [],
      hostFolders: [{ host: 'claude-code', kind: 'team-skill', project: undefined, folder: skills, files: [{ path: `${skills}/team-x/SKILL.md`, text: 'x\n' }] }],
      roots: [{ name: 'kitHome', path: '/u/.teamrig' }],
      platform: 'linux',
      namings: new Map(),
      includePrivate: false,
      skip: [],
      reviewed: [],
      finders: [],
      highestId: 0,
      writer: '9.9.9',
      rules: posix,
    });
    assert.deepEqual(bundleWrites(plan).files, [{ path: 'hosts/claude-code/team-skill/-/team-x/SKILL.md', bytes: Uint8Array.from(Buffer.from('x\n', 'utf8')) }]);
  });

  it('puts the context of a team above under above/, and the importer reads its entry back (T5979)', () => {
    const plan = planExport({
      teams: [{ name: 'a', parent: 'top', folder: FOLDER, inventory: INVENTORY, files: [] }],
      above: [
        {
          name: 'top',
          parent: undefined,
          rules: { path: '/u/top/rules.md', text: 'rules\n' },
          config: { path: '/u/top/config.json', text: '{}' },
          context: { ruleConflicts: [] },
        },
      ],
      roots: [],
      platform: 'linux',
      namings: new Map(),
      includePrivate: false,
      skip: [],
      reviewed: [],
      finders: [],
      highestId: 0,
      writer: '9.9.9',
      rules: posix,
    });
    const writes = bundleWrites(plan);
    assert.deepEqual(
      writes.files.map((file) => file.path),
      ['above/top/rules.md', 'above/top/context.json'],
    );
    const read = readManifest(Buffer.from(writes.manifest.bytes).toString('utf8'));
    assert.equal(read.kind, 'read');
    if (read.kind !== 'read') {
      return;
    }
    const parsed = parseBundleManifest(read.format, read.manifest);
    assert.ok(parsed.ok, parsed.ok ? '' : parsed.problem);
    if (!parsed.ok) {
      return;
    }
    const files = writes.files.map((file) => ({ path: file.path.replace('above/top/', ''), size: file.bytes.length, sha256: sha256Of(file.bytes) }));
    assert.deepEqual(parsed.value.above, [{ name: 'top', parent: undefined, files }]);
  });

  it('writes a manifest the importer reads back field for field, and hashes its exact bytes', () => {
    const plan = planOf([{ path: `${FOLDER}/notes/board.md`, text: 'the board\n' }]);
    const { manifest } = bundleWrites(plan);
    assert.equal(manifest.path, BUNDLE_MANIFEST);
    const text = Buffer.from(manifest.bytes).toString('utf8');
    assert.equal(text, manifestText(plan.manifest));
    assert.ok(text.endsWith('}\n'));
    assert.equal(manifest.sha256, sha256Of(manifest.bytes));
    const read = readManifest(text);
    assert.equal(read.kind, 'read');
    if (read.kind !== 'read') {
      return;
    }
    const parsed = parseBundleManifest(read.format, read.manifest);
    assert.ok(parsed.ok, parsed.ok ? '' : parsed.problem);
    if (!parsed.ok) {
      return;
    }
    assert.deepEqual(parsed.value.teams, [{ name: 'a', parent: undefined }]);
    assert.equal(parsed.value.highestId, 7);
    assert.equal(parsed.value.writer, '9.9.9');
    assert.deepEqual(
      parsed.value.files.map((file) => [file.team, file.path, file.sha256]),
      plan.files.map((file) => [file.team, file.path, file.sha256]),
    );
  });

  it('gives one plan the same manifest sha256 each time, and another plan another one', () => {
    const files: readonly ExportFile[] = [{ path: `${FOLDER}/notes/board.md`, text: 'the board\n' }];
    assert.equal(bundleWrites(planOf(files)).manifest.sha256, bundleWrites(planOf(files)).manifest.sha256);
    const other = bundleWrites(planOf([{ path: `${FOLDER}/notes/board.md`, text: 'another board\n' }]));
    assert.notEqual(other.manifest.sha256, bundleWrites(planOf(files)).manifest.sha256);
  });
});
