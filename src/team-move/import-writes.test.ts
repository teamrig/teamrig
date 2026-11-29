import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { parseObject, toJsonlLine } from '../core/jsonl.ts';
import { EVENT_VERSION } from '../register/events.ts';
import { sha256Of } from '../setup/backup.ts';
import { checkImport } from './import-checks.ts';
import type { ImportPlan, PlannedImportFile, PlannedTeam } from './import-plan.ts';
import { IMPORT_RECORD_FORMAT, IMPORT_RECORD_PATH, importWrites, type TeamImportWrites } from './import-writes.ts';

async function schemaOf(): Promise<JsonRecord> {
  const raw: unknown = JSON.parse(await readFile(new URL('../../plugins/teamrig/config.schema.json', import.meta.url), 'utf8'));
  assert.ok(isRecord(raw), 'the schema must be a JSON object');
  return raw;
}

function teamOf(name: string, parent: string | undefined, bundleParent: string | undefined = parent): PlannedTeam {
  return { name, parent, bundleParent, madeRoot: parent === undefined && bundleParent !== undefined, folder: `/w/.teamrig/teams/${name}` };
}

function fileOf(team: string, path: string, text: string): PlannedImportFile {
  const bytes = Buffer.from(text, 'utf8');
  return { team, path, target: `/w/.teamrig/teams/${team}/${path}`, text, size: bytes.length, sha256: sha256Of(bytes) };
}

function configOf(team: string, record: JsonRecord): PlannedImportFile {
  return fileOf(team, 'config.json', JSON.stringify(record));
}

function eventsOf(team: string, id: string, owner: string): PlannedImportFile {
  const task = { title: `Task ${id}`, owner, source: owner, ref: null, priority: 2, due: null, goals: [], week: null, after: [] };
  return fileOf(team, 'state/events.jsonl', toJsonlLine({ v: EVENT_VERSION, type: 'create', id, at: '2030-01-07T09:00:00.000Z', by: owner, task }));
}

const APP: JsonRecord = { team: { id: 'app' }, sessions: ['lead', 'po'], roles: { lead: 'lead', deliveryOwner: 'po' } };
const WEB: JsonRecord = { team: { id: 'web', parent: 'app' }, sessions: ['ann'], roles: { lead: 'ann', deliveryOwner: 'app/po' } };
const SHA = 'a'.repeat(64);
const AT = '2030-01-08T10:00:00.000Z';

function planOf(teams: readonly PlannedTeam[], files: readonly PlannedImportFile[]): ImportPlan {
  return { teams, files, tokens: [], refusals: [], highestId: 41 };
}

async function writesOf(plan: ImportPlan): Promise<TeamImportWrites[]> {
  const checks = await checkImport({ day: '2030-01-08', plan, schema: await schemaOf() });
  assert.deepEqual(checks.refusals, []);
  return importWrites({ plan, checks, manifestSha256: SHA, at: AT });
}

function fileIn(writes: readonly TeamImportWrites[], team: string, path: string): string | undefined {
  return writes.find((written) => written.team === team)?.files.find((file) => file.path === path)?.text;
}

function recordIn(writes: readonly TeamImportWrites[], team: string): JsonRecord {
  const record = parseObject(writes.find((written) => written.team === team)?.record.text ?? '');
  assert.ok(record !== undefined, `team ${team} has an import record`);
  return record;
}

describe('importWrites', () => {
  it('writes a team that keeps its place as bundled, and records each file with the sha256 of its text', async () => {
    const plan = planOf([teamOf('app', undefined), teamOf('web', 'app')], [configOf('app', APP), fileOf('app', 'notes/board.md', 'the board\n'), configOf('web', WEB)]);
    const writes = await writesOf(plan);
    assert.deepEqual(
      writes.map((written) => [written.team, written.files.map((file) => file.path)]),
      [
        ['app', ['config.json', 'notes/board.md']],
        ['web', ['config.json']],
      ],
    );
    assert.equal(fileIn(writes, 'app', 'notes/board.md'), 'the board\n');
    assert.equal(fileIn(writes, 'web', 'config.json'), JSON.stringify(WEB), 'a team under its bundled parent is written as bundled');
    const record = recordIn(writes, 'app');
    assert.deepEqual(record, {
      format: IMPORT_RECORD_FORMAT,
      team: 'app',
      at: AT,
      manifestSha256: SHA,
      files: plan.files.filter((file) => file.team === 'app').map((file) => ({ path: file.path, sha256: file.sha256 })),
    });
    assert.equal(writes[0]?.record.path, IMPORT_RECORD_PATH);
  });

  it("writes a team made root with its detach's config and the rules of the teams above appended", async () => {
    const plan = planOf(
      [teamOf('app', undefined), teamOf('web', undefined, 'app')],
      [configOf('app', APP), fileOf('app', 'rules.md', '- app rule\n'), configOf('web', WEB), fileOf('web', 'rules.md', '- web rule\n'), eventsOf('web', 'T41', 'ann')],
    );
    const writes = await writesOf(plan);
    const link = parseObject(fileIn(writes, 'web', 'config.json') ?? '')?.['team'];
    assert.ok(isRecord(link), 'the made-root config is a JSON object with its team link');
    assert.equal(link['parent'], undefined, 'a root team names no parent');
    assert.deepEqual(link['detached'], { from: 'app', firstId: 42, away: [] });
    const rules = fileIn(writes, 'web', 'rules.md') ?? '';
    assert.ok(rules.startsWith('- web rule\n'), rules);
    assert.ok(rules.includes('- app rule'), rules);
    const recorded = recordIn(writes, 'web')['files'];
    assert.ok(Array.isArray(recorded));
    const rulesEntry = recorded.find((entry) => isRecord(entry) && entry['path'] === 'rules.md');
    assert.deepEqual(rulesEntry, { path: 'rules.md', sha256: sha256Of(Buffer.from(rules, 'utf8')) }, 'the record holds the sha256 of the text written, not the bundled one');
  });

  it('adds a rules.md to a team made root that carries none, when the teams above have rules', async () => {
    const plan = planOf([teamOf('app', undefined), teamOf('web', undefined, 'app')], [configOf('app', APP), fileOf('app', 'rules.md', '- app rule\n'), configOf('web', WEB), eventsOf('web', 'T41', 'ann')]);
    const rules = fileIn(await writesOf(plan), 'web', 'rules.md') ?? '';
    assert.ok(rules.includes('- app rule'), rules);
  });

  it('names the new parent in the config of a team hung under another team', async () => {
    const plan = planOf([teamOf('app', undefined), teamOf('web', 'ops', 'app')], [configOf('app', APP), configOf('web', WEB)]);
    const link = parseObject(fileIn(await writesOf(plan), 'web', 'config.json') ?? '')?.['team'];
    assert.deepEqual(link, { id: 'web', parent: 'ops' });
  });

  it("leaves out an import record the bundle carries, an earlier import's, and writes its own", async () => {
    const plan = planOf([teamOf('app', undefined)], [configOf('app', APP), fileOf('app', IMPORT_RECORD_PATH, '{"format":1}\n')]);
    const writes = await writesOf(plan);
    assert.deepEqual(writes[0]?.files.map((file) => file.path), ['config.json']);
    assert.equal(recordIn(writes, 'app')['manifestSha256'], SHA);
  });
});
