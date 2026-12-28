import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { toJsonlLine } from '../core/jsonl.ts';
import { EVENT_VERSION } from '../register/events.ts';
import { TEST_CARD } from '../testing/card.ts';
import { checkImport, type ImportChecks } from './import-checks.ts';
import type { ImportPlan, PlannedAboveTeam, PlannedImportFile, PlannedTeam } from './import-plan.ts';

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
  return { team, path, target: `/w/.teamrig/teams/${team}/${path}`, text, bytes, size: bytes.length, sha256: '0'.repeat(64) };
}

function configOf(team: string, record: JsonRecord): PlannedImportFile {
  return fileOf(team, 'config.json', JSON.stringify(record));
}

const APP: JsonRecord = { team: { id: 'app' }, sessions: ['lead', 'po'], roles: { lead: 'lead', deliveryOwner: 'po' } };
const WEB: JsonRecord = { team: { id: 'web', parent: 'app' }, sessions: ['ann'], roles: { lead: 'ann', deliveryOwner: 'app/po' } };

const DAY = '2030-01-08';

function planOf(teams: readonly PlannedTeam[], files: readonly PlannedImportFile[], above: readonly PlannedAboveTeam[] = []): ImportPlan {
  return { teams, files, above, tokens: [], refusals: [], highestId: 41 };
}

function reasons(checks: ImportChecks): string[] {
  return checks.refusals.map((refusal) => `${refusal.subject}: ${refusal.reason}`);
}

describe('checkImport configs', () => {
  it('reads each team config as this teamrig does and lists the owner-gated keys it sets', async () => {
    const plan = planOf([teamOf('app', undefined), teamOf('web', 'app')], [configOf('app', APP), configOf('web', WEB)]);
    const checks = await checkImport({ day: DAY, plan, schema: await schemaOf() });
    assert.deepEqual(checks.refusals, []);
    assert.deepEqual(
      checks.configs.map((config) => [config.team, config.gatedKeys]),
      [
        ['app', ['roles']],
        ['web', ['roles']],
      ],
    );
    assert.equal(checks.configs[1]?.config.roles.deliveryOwner, 'app/po');
  });

  it('lists every owner-gated key a config sets, in the gate list order', async () => {
    const record = { ...APP, pushGuard: { protectedBranches: ['main'] }, delivery: { repos: {} }, ownerGates: ['budget'] };
    const checks = await checkImport({ day: DAY, plan: planOf([teamOf('app', undefined)], [configOf('app', record)]), schema: await schemaOf() });
    assert.deepEqual(checks.configs[0]?.gatedKeys, ['roles', 'ownerGates', 'delivery.repos', 'pushGuard']);
  });

  it('refuses a key the schema does not describe and a value this teamrig cannot read', async () => {
    const record = { ...APP, notAKey: 1, roles: { lead: 'nobody' } };
    const checks = await checkImport({ day: DAY, plan: planOf([teamOf('app', undefined)], [configOf('app', record)]), schema: await schemaOf() });
    const found = reasons(checks);
    assert.ok(found.includes("teams/app/config.json: sets notAKey, a key this teamrig's config schema does not describe"), found.join('\n'));
    assert.ok(found.some((reason) => reason.startsWith('teams/app/config.json: roles.lead: ')), found.join('\n'));
  });

  it('refuses a team with no config, or one that is no JSON object', async () => {
    const schema = await schemaOf();
    assert.deepEqual(reasons(await checkImport({ day: DAY, plan: planOf([teamOf('app', undefined)], []), schema })), ['team app: carries no config.json']);
    const broken = planOf([teamOf('app', undefined)], [fileOf('app', 'config.json', '[1]')]);
    assert.deepEqual(reasons(await checkImport({ day: DAY, plan: broken, schema })), ['teams/app/config.json: is no JSON object']);
  });

  it('refuses a config, rules or events file the bundle carries as binary, as teamrig reads each as text', async () => {
    const binary = (path: string): PlannedImportFile => ({ ...fileOf('app', path, ''), text: undefined, bytes: Uint8Array.from([0xff, 0x00]), size: 2 });
    const plan = planOf([teamOf('app', undefined)], [binary('config.json'), binary('rules.md'), binary('state/events.jsonl'), binary('notes/logo.png')]);
    assert.deepEqual(reasons(await checkImport({ day: DAY, plan, schema: await schemaOf() })), [
      'teams/app/config.json: is no text, but teamrig reads it as text',
      'teams/app/rules.md: is no text, but teamrig reads it as text',
      'teams/app/state/events.jsonl: is no text, but teamrig reads it as text',
    ]);
  });

  it('refuses a config whose team id or parent differs from the manifest tree', async () => {
    const schema = await schemaOf();
    const renamed = planOf([teamOf('app', undefined)], [configOf('app', { ...APP, team: { id: 'other' } })]);
    assert.deepEqual(reasons(await checkImport({ day: DAY, plan: renamed, schema })), ['teams/app/config.json: names its team other, but the manifest holds it as app']);
    const orphan = planOf([teamOf('web', undefined, undefined)], [configOf('web', WEB)]);
    assert.deepEqual(reasons(await checkImport({ day: DAY, plan: orphan, schema })), ["teams/web/config.json: names its parent app, but the manifest's tree has none"]);
  });

  it('reads a team under a bundled parent with the parent week keys, as it runs there', async () => {
    const app = { ...APP, budget: { weeklyLimitW: 2_000_000 } };
    const plan = planOf([teamOf('web', 'app'), teamOf('app', undefined)], [configOf('web', WEB), configOf('app', app)]);
    const checks = await checkImport({ day: DAY, plan, schema: await schemaOf() });
    assert.deepEqual(checks.refusals, []);
    assert.deepEqual(
      checks.configs.map((config) => config.team),
      ['web', 'app'],
    );
    assert.equal(checks.configs[0]?.config.budget.weeklyLimitW, 2_000_000);
  });
});

function createLine(id: string, owner: string, after: readonly string[] = []): string {
  const task = { title: `Task ${id}`, owner, source: owner, ref: null, priority: 2, due: null, goals: [], week: null, after };
  return toJsonlLine({ v: EVENT_VERSION, type: 'create', id, at: '2030-01-07T09:00:00.000Z', by: owner, task });
}

function eventsOf(team: string, ...lines: string[]): PlannedImportFile {
  return fileOf(team, 'state/events.jsonl', lines.join(''));
}

describe('checkImport uncarried marks', () => {
  const at = (hour: number): string => `2030-01-07T${String(hour).padStart(2, '0')}:00:00.000Z`;
  const waiting = (id: string, waits: readonly JsonRecord[], card?: JsonRecord): string =>
    toJsonlLine({ v: EVENT_VERSION, type: 'status', id, at: at(10), by: 'lead', status: 'waiting', note: 'n', evidence: null, skill: null, waits, ...(card === undefined ? {} : { card }) });

  it('lists every audit, open owner card and approval, which the import leaves behind', async () => {
    const lines = [
      createLine('T1', 'lead'),
      waiting('T1', [{ kind: 'approval', who: 'lead' }]),
      toJsonlLine({ v: EVENT_VERSION, type: 'update', id: 'T1', at: at(11), by: 'lead', changes: {}, note: 'checked', verdict: 'approved' }),
      createLine('T3', 'lead'),
      waiting('T3', [{ kind: 'decision', who: 'owner' }], { ...TEST_CARD }),
      createLine('T4', 'lead'),
      toJsonlLine({ v: EVENT_VERSION, type: 'update', id: 'T4', at: at(12), by: 'po', changes: {}, note: 'read it', audit: { path: '/w/step.ps1', sha256: 'a'.repeat(64) } }),
    ];
    const checks = await checkImport({ day: DAY, plan: planOf([teamOf('app', undefined)], [configOf('app', APP), eventsOf('app', ...lines)]), schema: await schemaOf() });
    assert.deepEqual(checks.refusals, []);
    assert.deepEqual(checks.uncarried, [
      { team: 'app', task: 'T1', kind: 'approval', detail: `approved by lead at ${at(11)}` },
      { team: 'app', task: 'T3', kind: 'owner card', detail: TEST_CARD.question },
      { team: 'app', task: 'T4', kind: 'audit', detail: '/w/step.ps1 at aaaaaaaa' },
    ]);
  });

  it('lists a security verdict and an owner decision on a task whose card is gone (T6023 C4)', async () => {
    const read = { question: TEST_CARD.question, options: [...TEST_CARD.options], recommend: TEST_CARD.recommend };
    const status = (id: string, hour: number): string =>
      toJsonlLine({ v: EVENT_VERSION, type: 'status', id, at: at(hour), by: 'lead', status: 'in-progress', note: 'n', evidence: null, skill: null });
    const lines = [
      createLine('T5', 'lead'),
      waiting('T5', [{ kind: 'decision', who: 'owner' }], { ...TEST_CARD }),
      toJsonlLine({ v: EVENT_VERSION, type: 'update', id: 'T5', at: at(11), by: 'security', changes: {}, note: 'read it', securityVerdict: { text: 'safe', read } }),
      status('T5', 12),
      createLine('T6', 'lead'),
      waiting('T6', [{ kind: 'decision', who: 'owner' }], { ...TEST_CARD }),
      toJsonlLine({ v: EVENT_VERSION, type: 'update', id: 'T6', at: at(13), by: 'lead', changes: {}, note: 'go', decided: true, waits: [] }),
      createLine('T7', 'po'),
      waiting('T7', [{ kind: 'decision', who: 'lead' }]),
      toJsonlLine({ v: EVENT_VERSION, type: 'update', id: 'T7', at: at(14), by: 'lead', changes: {}, note: 'lead decided: go', decided: true, decidedOf: 'lead', waits: [] }),
    ];
    const checks = await checkImport({ day: DAY, plan: planOf([teamOf('app', undefined)], [configOf('app', APP), eventsOf('app', ...lines)]), schema: await schemaOf() });
    assert.deepEqual(checks.refusals, []);
    assert.deepEqual(
      checks.uncarried.filter((mark) => mark.kind !== 'owner card'),
      [
        { team: 'app', task: 'T5', kind: 'security verdict', detail: `by security at ${at(11)}` },
        { team: 'app', task: 'T6', kind: 'owner decision', detail: `recorded by lead at ${at(13)}` },
        { team: 'app', task: 'T7', kind: 'leader decision', detail: `lead's, recorded by lead at ${at(14)}` },
      ],
    );
    assert.equal(
      checks.uncarried.some((mark) => mark.task === 'T5' && mark.kind === 'owner card'),
      false,
      'the status change dropped T5 card',
    );
  });

  it('lists none for a register without them', async () => {
    const checks = await checkImport({ day: DAY, plan: planOf([teamOf('app', undefined)], [configOf('app', APP), eventsOf('app', createLine('T1', 'lead'))]), schema: await schemaOf() });
    assert.deepEqual(checks.uncarried, []);
  });
});

describe('checkImport detaches', () => {
  it('plans the detach of a team made root: the role a team above held goes to its lead, ids go on past the tree', async () => {
    const plan = planOf([teamOf('app', undefined), teamOf('web', undefined, 'app')], [configOf('app', APP), configOf('web', WEB), eventsOf('web', createLine('T2', 'ann'))]);
    const checks = await checkImport({ day: DAY, plan, schema: await schemaOf() });
    assert.deepEqual(checks.refusals, []);
    const [detach] = checks.detaches;
    assert.equal(checks.detaches.length, 1);
    assert.equal(detach?.team, 'web');
    assert.deepEqual(detach?.rolesMoved, [{ role: 'deliveryOwner', from: 'app/po', to: 'ann' }]);
    assert.deepEqual(detach?.detached, { from: 'app', firstId: 42, away: [] });
  });

  it('plans no detach when every team keeps its parent', async () => {
    const plan = planOf([teamOf('app', undefined), teamOf('web', 'app')], [configOf('app', APP), configOf('web', WEB)]);
    assert.deepEqual((await checkImport({ day: DAY, plan, schema: await schemaOf() })).detaches, []);
  });

  it('refuses a team made root whose task waits on an approval of a session it leaves behind', async () => {
    const waiting = toJsonlLine({ v: EVENT_VERSION, type: 'status', id: 'T2', at: '2030-01-07T10:00:00.000Z', by: 'ann', status: 'waiting', note: 'n', waits: [{ kind: 'approval', who: 'app/po' }] });
    const plan = planOf([teamOf('app', undefined), teamOf('web', undefined, 'app')], [configOf('app', APP), configOf('web', WEB), eventsOf('web', createLine('T2', 'ann'), waiting)]);
    const checks = await checkImport({ day: DAY, plan, schema: await schemaOf() });
    assert.deepEqual(checks.detaches, []);
    assert.deepEqual(reasons(checks), ["team web: team web's tasks wait on sessions it leaves behind; resolve them first: T2 waits on approval:app/po"]);
  });

  it('names an approval the session left behind already gave, which the import would clear, and how to keep the task moving (T6781)', async () => {
    const waiting = toJsonlLine({ v: EVENT_VERSION, type: 'status', id: 'T2', at: '2030-01-07T10:00:00.000Z', by: 'ann', status: 'waiting', note: 'n', waits: [{ kind: 'approval', who: 'app/po' }] });
    const approved = toJsonlLine({ v: EVENT_VERSION, type: 'update', id: 'T2', at: '2030-01-07T11:00:00.000Z', by: 'app/po', changes: {}, note: null, verdict: 'approved' });
    const plan = planOf([teamOf('app', undefined), teamOf('web', undefined, 'app')], [configOf('app', APP), configOf('web', WEB), eventsOf('web', createLine('T2', 'ann'), waiting, approved)]);
    const checks = await checkImport({ day: DAY, plan, schema: await schemaOf() });
    assert.deepEqual(reasons(checks), [
      "team web: team web's tasks wait on sessions it leaves behind; resolve them first: T2 waits on approval:app/po, approved there, but no approval crosses: use it first, or set T2 waiting on a session of team web",
    ]);
  });

  it('appends the rules of the bundled teams above and lists the tasks there that name its own', async () => {
    const files = [
      configOf('app', APP),
      configOf('web', WEB),
      fileOf('app', 'rules.md', '- Ship on Fridays only.\n'),
      eventsOf('app', createLine('T1', 'lead', ['T2'])),
      eventsOf('web', createLine('T2', 'ann')),
    ];
    const checks = await checkImport({ day: DAY, plan: planOf([teamOf('app', undefined), teamOf('web', undefined, 'app')], files), schema: await schemaOf() });
    assert.deepEqual(checks.refusals, []);
    const [detach] = checks.detaches;
    assert.equal(detach?.rulesAppend, `## Rules kept from team app at detach, ${DAY}\n\n- Ship on Fridays only.\n`);
    assert.deepEqual(detach?.leftBehind, [{ team: 'app', task: 'T1', kind: 'after', on: 'T2' }]);
  });
});

const KEPT: JsonRecord = { file: '~/notes.md', text: 'Push on green.', rule: 'push', wins: 'local' };

/** Team `app` left behind above an imported team, with the texts given. */
function leftApp(texts: { readonly rules?: string; readonly context?: string }, parent?: string): PlannedAboveTeam {
  return { name: 'app', parent, rules: texts.rules, context: texts.context };
}

describe('checkImport of a team whose parent stayed behind (T5979)', () => {
  const files = [configOf('web', WEB), eventsOf('web', createLine('T2', 'ann'))];
  const teams = [teamOf('web', undefined, 'app')];

  it('keeps the rules, kept rules and week keys of the team left behind in the detach', async () => {
    const context = JSON.stringify({ ruleConflicts: [KEPT], budget: { weeklyLimitW: 2_000_000 } });
    const plan = planOf(teams, files, [leftApp({ rules: '- Ship on Fridays only.\n', context })]);
    const checks = await checkImport({ day: DAY, plan, schema: await schemaOf() });
    assert.deepEqual(checks.refusals, []);
    assert.equal(checks.configs[0]?.config.budget.weeklyLimitW, 2_000_000);
    const [detach] = checks.detaches;
    assert.ok(detach?.rulesAppend?.includes('- Ship on Fridays only.'), detach?.rulesAppend);
    assert.ok(JSON.stringify(detach).includes('Push on green.'), JSON.stringify(detach));
    assert.ok(detach?.budgetWritten.includes('weeklyLimitW'), detach?.budgetWritten.join(', '));
  });

  it('walks on through a team left behind to an imported one above it, the root first', async () => {
    const ops: JsonRecord = { team: { id: 'ops' }, sessions: ['lead'], roles: { lead: 'lead' } };
    const plan = planOf(
      [teamOf('ops', undefined), ...teams],
      [...files, configOf('ops', ops), fileOf('ops', 'rules.md', '- Rule of ops.\n')],
      [leftApp({ rules: '- Rule of app.\n' }, 'ops')],
    );
    const checks = await checkImport({ day: DAY, plan, schema: await schemaOf() });
    assert.deepEqual(checks.refusals, []);
    const appended = checks.detaches[0]?.rulesAppend ?? '';
    assert.ok(appended.includes('- Rule of ops.') && appended.includes('- Rule of app.'), appended);
    assert.ok(appended.indexOf('- Rule of ops.') < appended.indexOf('- Rule of app.'), appended);
  });

  it('refuses a context that is no JSON object, holds an unknown key or a value it cannot read', async () => {
    const schema = await schemaOf();
    const broken = await checkImport({ day: DAY, plan: planOf(teams, files, [leftApp({ context: '[1]' })]), schema });
    assert.deepEqual(reasons(broken), ['above/app/context.json: is no JSON object']);
    const context = JSON.stringify({ notAKey: 1, budget: { weeklyLimitW: 'many' } });
    const found = reasons(await checkImport({ day: DAY, plan: planOf(teams, files, [leftApp({ context })]), schema }));
    assert.equal(found[0], "above/app/context.json: sets notAKey, a key this teamrig's config schema does not describe");
    assert.ok(found[1]?.startsWith('above/app/context.json: budget.weeklyLimitW'), found.join('\n'));
    assert.equal(found.length, 2, found.join('\n'));
  });
});
