import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { parseConfig } from '../config/parse.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { parseObject, toJsonlLine } from '../core/jsonl.ts';
import { TimeZone } from '../core/zone.ts';
import { RETAIN_DAYS } from '../register/compaction.ts';
import { EVENT_VERSION, parseEvent, TASK_LINE_VERSION, type RegisterEvent } from '../register/events.ts';
import { layoutPaths } from '../register/layout.ts';
import { planRotation } from '../register/rotate.ts';
import { sha256Of } from '../setup/backup.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { rotateRegister } from '../testing/rotation.ts';
import { checkImport, EVENTS_PATH } from './import-checks.ts';
import type { PlannedHostImport } from './import-host-plan.ts';
import { IMPORT_RECORD_PATH } from './import-places.ts';
import type { ImportPlan, PlannedImportFile, PlannedTeam } from './import-plan.ts';
import { IMPORT_RECORD_FORMAT, importWrites, taskIdsIn, type TeamImportWrites } from './import-writes.ts';

async function schemaOf(): Promise<JsonRecord> {
  const raw: unknown = JSON.parse(await readFile(new URL('../../plugins/teamrig/config.schema.json', import.meta.url), 'utf8'));
  assert.ok(isRecord(raw), 'the schema must be a JSON object');
  return raw;
}

function teamOf(name: string, parent: string | undefined, bundleParent: string | undefined = parent): PlannedTeam {
  return { name, parent, bundleParent, madeRoot: parent === undefined && bundleParent !== undefined, folder: `/w/.teamrig/teams/${name}` };
}

function fileOf(team: string, path: string, text: string): PlannedImportFile {
  const bytes = Uint8Array.from(Buffer.from(text, 'utf8'));
  return { team, path, target: `/w/.teamrig/teams/${team}/${path}`, text, bytes, size: bytes.length, sha256: sha256Of(bytes) };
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
const BY = { kind: 'session', id: 'lead' } as const;

function planOf(teams: readonly PlannedTeam[], files: readonly PlannedImportFile[]): ImportPlan {
  return { teams, files, above: [], tokens: [], refusals: [], highestId: 41 };
}

async function writesOf(plan: ImportPlan, drops: ReadonlyMap<string, readonly string[]> = new Map(), hostFiles: readonly PlannedHostImport[] = []): Promise<TeamImportWrites[]> {
  const checks = await checkImport({ day: '2030-01-08', plan, schema: await schemaOf(), drops });
  assert.deepEqual(checks.refusals, []);
  return importWrites({ plan, checks, manifestSha256: SHA, at: AT, by: BY, hostFiles });
}

function fileIn(writes: readonly TeamImportWrites[], team: string, path: string): string | undefined {
  const found = writes.find((written) => written.team === team)?.files.find((file) => file.path === path);
  return found === undefined ? undefined : Buffer.from(found.bytes).toString('utf8');
}

function recordIn(writes: readonly TeamImportWrites[], team: string): JsonRecord {
  const record = parseObject(Buffer.from(writes.find((written) => written.team === team)?.record.bytes ?? []).toString('utf8'));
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
      hostFiles: [],
      tasks: [],
    });
    assert.equal(writes[0]?.record.path, IMPORT_RECORD_PATH);
  });

  it('records the task ids each team imported, so the undo can name the tasks added since (T6524)', async () => {
    const plan = planOf([teamOf('app', undefined), teamOf('web', 'app')], [configOf('app', APP), eventsOf('app', 'T7', 'po'), configOf('web', WEB)]);
    const writes = await writesOf(plan);
    assert.deepEqual([recordIn(writes, 'app')['tasks'], recordIn(writes, 'web')['tasks']], [['T7'], []]);
  });

  it('reads each task id an events text names once, a line of a newer shape too, and skips what is no task id (T6524)', () => {
    const text = ['{"v":1,"id":"T3"}', '{"v":99,"id":"T5","type":"later"}', '{"id":"T3"}', '{"id":"X1"}', 'not json', '{"id":7}', ''].join('\n');
    assert.deepEqual(taskIdsIn(text), ['T3', 'T5']);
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

  it('writes a team hung under a new parent without the week keys --drop-keys dropped, keeping the rest (T6035)', async () => {
    const ops: JsonRecord = { team: { id: 'ops' }, sessions: ['run'], roles: { lead: 'run' }, budget: { weeklyLimitW: 2_000_000 } };
    const web: JsonRecord = { ...WEB, roles: { lead: 'ann' }, budget: { weeklyLimitW: 3_000_000, targetPct: 80 } };
    const plan = planOf([teamOf('ops', undefined), teamOf('web', 'ops', 'app')], [configOf('ops', ops), configOf('web', web)]);
    const kept = parseObject(fileIn(await writesOf(plan), 'web', 'config.json') ?? '');
    assert.deepEqual(kept?.['budget'], { weeklyLimitW: 3_000_000, targetPct: 80 }, 'a key is kept unless dropped');
    const dropped = parseObject(fileIn(await writesOf(plan, new Map([['web', ['budget.weeklyLimitW']]])), 'web', 'config.json') ?? '');
    assert.deepEqual(dropped?.['budget'], { targetPct: 80 });
    assert.deepEqual(dropped?.['team'], { id: 'web', parent: 'ops' });
  });

  it("writes a root team hung under a parent without its project's about block, and a team that stays a root with it (T8088)", async () => {
    const ops: JsonRecord = { team: { id: 'ops' }, sessions: ['run'], roles: { lead: 'run' }, about: { name: 'Operations' } };
    const shop: JsonRecord = { team: { id: 'shop' }, sessions: ['ann'], roles: { lead: 'ann' }, about: { name: 'Shop', accent: 'teal' } };
    const plan = planOf([teamOf('ops', undefined), { ...teamOf('shop', 'ops'), bundleParent: undefined }], [configOf('ops', ops), configOf('shop', shop)]);
    const writes = await writesOf(plan);
    const hung = parseObject(fileIn(writes, 'shop', 'config.json') ?? '') ?? {};
    assert.deepEqual(hung, { team: { id: 'shop', parent: 'ops' }, sessions: ['ann'], roles: { lead: 'ann' } });
    assert.deepEqual(parseConfig(hung).issues, [], 'the config reads in its new place');
    assert.equal(fileIn(writes, 'ops', 'config.json'), JSON.stringify(ops));
  });

  it('appends one imported event to each task that leaves an audit behind, and records the written sha256', async () => {
    const audit = (id: string, path: string): string =>
      toJsonlLine({ v: TASK_LINE_VERSION, type: 'update', id, at: '2030-01-07T10:00:00.000Z', by: 'ann', changes: {}, note: 'read it', audit: { path, sha256: 'b'.repeat(64) } });
    const bundled = `${eventsOf('web', 'T41', 'ann').text}${audit('T41', '/w/a.ps1')}${audit('T41', '/w/b.ps1')}`;
    const plan = planOf([teamOf('app', undefined), teamOf('web', 'app')], [configOf('app', APP), configOf('web', WEB), fileOf('web', EVENTS_PATH, bundled)]);
    const writes = await writesOf(plan);
    const text = fileIn(writes, 'web', EVENTS_PATH) ?? '';
    assert.ok(text.startsWith(bundled), 'the bundled lines stay as written');
    const added = text.slice(bundled.length).split('\n').filter((line) => line !== '');
    assert.equal(added.length, 1, 'one imported event per task, however many audits it held');
    const record = parseObject(added[0] ?? '');
    assert.ok(record !== undefined);
    const imported: RegisterEvent = { v: TASK_LINE_VERSION, type: 'imported', id: 'T41', at: AT, by: BY.id, manifestSha256: SHA };
    assert.deepEqual(parseEvent({ lineNumber: 1, raw: added[0] ?? '', record, version: TASK_LINE_VERSION }), { kind: 'event', event: imported });
    const recorded = recordIn(writes, 'web')['files'];
    assert.ok(Array.isArray(recorded));
    assert.deepEqual(
      recorded.find((entry) => isRecord(entry) && entry['path'] === EVENTS_PATH),
      { path: EVENTS_PATH, sha256: sha256Of(Buffer.from(text, 'utf8')) },
    );
  });

  it("names the team's owner marker in the imported event when the person runs the import (T6716)", async () => {
    const audited = toJsonlLine({ v: TASK_LINE_VERSION, type: 'update', id: 'T41', at: '2030-01-07T10:00:00.000Z', by: 'ann', changes: {}, note: 'read it', audit: { path: '/w/a.ps1', sha256: 'b'.repeat(64) } });
    const marked = (record: JsonRecord, owner: string): JsonRecord => ({ ...record, register: { ownerSource: owner } });
    const plan = planOf(
      [teamOf('app', undefined), teamOf('web', 'app')],
      [configOf('app', APP), configOf('web', marked(WEB, 'boss')), fileOf('web', EVENTS_PATH, `${eventsOf('web', 'T41', 'ann').text}${audited}`)],
    );
    const checks = await checkImport({ day: '2030-01-08', plan, schema: await schemaOf(), drops: new Map() });
    assert.deepEqual(checks.refusals, []);
    const writes = importWrites({ plan, checks, manifestSha256: SHA, at: AT, by: { kind: 'owner' }, hostFiles: [] });
    const added = (fileIn(writes, 'web', EVENTS_PATH) ?? '').split('\n').filter((line) => line.includes('"imported"'));
    assert.equal(added.length, 1);
    assert.equal(parseObject(added[0] ?? '')?.['by'], 'boss');
  });

  it('starts the appended event on a line of its own when the bundled events end without a newline', async () => {
    const line = toJsonlLine({ v: TASK_LINE_VERSION, type: 'update', id: 'T41', at: '2030-01-07T10:00:00.000Z', by: 'ann', changes: {}, note: 'n', audit: { path: '/w/a.ps1', sha256: 'b'.repeat(64) } });
    const bundled = `${eventsOf('web', 'T41', 'ann').text}${line.trimEnd()}`;
    const plan = planOf([teamOf('app', undefined), teamOf('web', 'app')], [configOf('app', APP), configOf('web', WEB), fileOf('web', EVENTS_PATH, bundled)]);
    const text = fileIn(await writesOf(plan), 'web', EVENTS_PATH) ?? '';
    assert.ok(text.startsWith(`${bundled}\n`), text);
  });

  it('keeps the events of a team with no audit, card or approval as bundled', async () => {
    const events = eventsOf('web', 'T41', 'ann');
    const plan = planOf([teamOf('app', undefined), teamOf('web', 'app')], [configOf('app', APP), configOf('web', WEB), events]);
    const written = (await writesOf(plan)).find((team) => team.team === 'web')?.files.find((file) => file.path === EVENTS_PATH);
    assert.deepEqual(written, { path: EVENTS_PATH, bytes: events.bytes, sha256: events.sha256 });
  });

  it('makes the snapshot mark the descriptions the import rewrote, so a compact of the imported register finds no difference (T7882)', async () => {
    const paths = layoutPaths(EVENTS_PATH);
    const task = { title: 'Task T7', description: 'read /w/old/notes.md', owner: 'po', source: 'po', ref: null, priority: 2, due: null, goals: [], week: null, after: [] };
    const bundled = new MemoryFiles({ [EVENTS_PATH]: toJsonlLine({ v: EVENT_VERSION, type: 'create', id: 'T7', at: '2030-01-02T09:00:00.000Z', by: 'po', task }) });
    await rotateRegister(bundled, EVENTS_PATH, { now: new Date('2030-01-07T09:00:00.000Z') });
    const register = [paths.tail, paths.snapshot, paths.segment(1)].map((path) => fileOf('app', path, (bundled.get(path) ?? '').replaceAll('/w/old/', '/w/newer/')));
    const writes = await writesOf(planOf([teamOf('app', undefined)], [configOf('app', APP), ...register]));
    const imported = new MemoryFiles(Object.fromEntries(register.map(({ path }) => [path, fileIn(writes, 'app', path) ?? ''])));
    const options = { now: new Date(AT), zone: TimeZone.UTC, retainDays: RETAIN_DAYS, keep: new Set<string>(), checkHistory: true, fromHistory: false };
    assert.deepEqual((await planRotation(imported, paths, options)).problems, []);
    const recorded = recordIn(writes, 'app')['files'];
    assert.ok(Array.isArray(recorded));
    assert.deepEqual(
      recorded.find((entry) => isRecord(entry) && entry['path'] === paths.snapshot),
      { path: paths.snapshot, sha256: sha256Of(Buffer.from(imported.get(paths.snapshot) ?? '', 'utf8')) },
    );
  });

  it("leaves out an import record the bundle carries, an earlier import's, and writes its own", async () => {
    const plan = planOf([teamOf('app', undefined)], [configOf('app', APP), fileOf('app', IMPORT_RECORD_PATH, '{"format":1}\n')]);
    const writes = await writesOf(plan);
    assert.deepEqual(writes[0]?.files.map((file) => file.path), ['config.json']);
    assert.equal(recordIn(writes, 'app')['manifestSha256'], SHA);
  });

  it('writes a binary file byte for byte, with the sha256 the bundle recorded', async () => {
    const bytes = Uint8Array.from([0x89, 0x50, 0x00, 0xff, 0xfe]);
    const logo: PlannedImportFile = { team: 'app', path: 'notes/logo.png', target: '/w/.teamrig/teams/app/notes/logo.png', text: undefined, bytes, size: bytes.length, sha256: sha256Of(bytes) };
    const writes = await writesOf(planOf([teamOf('app', undefined)], [configOf('app', APP), logo]));
    const written = writes[0]?.files.find((file) => file.path === 'notes/logo.png');
    assert.deepEqual(written && [[...written.bytes], written.sha256], [[...bytes], sha256Of(bytes)]);
  });

  it("lists the AI CLIs' own files in the first team's record alone, with what the undo needs to find them (T6608)", async () => {
    const text = 'the memory\n';
    const memory: PlannedHostImport = {
      host: 'claude-code',
      kind: 'project-memory',
      project: 'shop',
      projectFolder: '/w/code/shop',
      folder: '/w/.claude/projects/w-code-shop/memory',
      path: 'notes.md',
      target: '/w/.claude/projects/w-code-shop/memory/notes.md',
      text,
      size: text.length,
      sha256: sha256Of(Buffer.from(text, 'utf8')),
    };
    const skill: PlannedHostImport = { ...memory, kind: 'team-skill', project: undefined, projectFolder: undefined, folder: '/w/.claude/skills', path: 'lead-ship/SKILL.md' };
    const plan = planOf([teamOf('app', undefined), teamOf('web', 'app')], [configOf('app', APP), configOf('web', WEB)]);
    const writes = await writesOf(plan, new Map(), [memory, skill]);
    assert.deepEqual(recordIn(writes, 'app')['hostFiles'], [
      { host: 'claude-code', kind: 'project-memory', project: 'shop', projectFolder: '/w/code/shop', path: 'notes.md', sha256: memory.sha256 },
      { host: 'claude-code', kind: 'team-skill', path: 'lead-ship/SKILL.md', sha256: memory.sha256 },
    ]);
    assert.deepEqual(recordIn(writes, 'web')['hostFiles'], [], 'a second undo never removes them again');
    assert.equal(recordIn(writes, 'app')['format'], 2);
  });

  it('throws for AI CLI files with no team, which has no record to list them in', async () => {
    const plan = planOf([], []);
    const checks = await checkImport({ day: '2030-01-08', plan, schema: await schemaOf(), drops: new Map() });
    const file: PlannedHostImport = { host: 'h', kind: 'team-skill', project: undefined, projectFolder: undefined, folder: '/f', path: 'a', target: '/f/a', text: '', size: 0, sha256: SHA };
    assert.throws(() => importWrites({ plan, checks, manifestSha256: SHA, at: AT, by: BY, hostFiles: [file] }), /no import record to list them in/);
  });
});
