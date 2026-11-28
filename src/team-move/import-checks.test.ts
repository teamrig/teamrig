import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { checkImport, type ImportChecks } from './import-checks.ts';
import type { ImportPlan, PlannedImportFile, PlannedTeam } from './import-plan.ts';

async function schemaOf(): Promise<JsonRecord> {
  const raw: unknown = JSON.parse(await readFile(new URL('../../plugins/teamrig/config.schema.json', import.meta.url), 'utf8'));
  assert.ok(isRecord(raw), 'the schema must be a JSON object');
  return raw;
}

function teamOf(name: string, parent: string | undefined, bundleParent: string | undefined = parent): PlannedTeam {
  return { name, parent, bundleParent, madeRoot: parent === undefined && bundleParent !== undefined, folder: `/w/.teamrig/teams/${name}` };
}

function fileOf(team: string, path: string, text: string): PlannedImportFile {
  return { team, path, target: `/w/.teamrig/teams/${team}/${path}`, text, size: Buffer.byteLength(text), sha256: '0'.repeat(64) };
}

function configOf(team: string, record: JsonRecord): PlannedImportFile {
  return fileOf(team, 'config.json', JSON.stringify(record));
}

const APP: JsonRecord = { team: { id: 'app' }, sessions: ['lead', 'po'], roles: { lead: 'lead', deliveryOwner: 'po' } };
const WEB: JsonRecord = { team: { id: 'web', parent: 'app' }, sessions: ['ann'], roles: { lead: 'ann', deliveryOwner: 'app/po' } };

function planOf(teams: readonly PlannedTeam[], files: readonly PlannedImportFile[]): ImportPlan {
  return { teams, files, tokens: [], refusals: [], highestId: 41 };
}

function reasons(checks: ImportChecks): string[] {
  return checks.refusals.map((refusal) => `${refusal.subject}: ${refusal.reason}`);
}

describe('checkImport configs', () => {
  it('reads each team config as this teamrig does and lists the owner-gated keys it sets', async () => {
    const plan = planOf([teamOf('app', undefined), teamOf('web', 'app')], [configOf('app', APP), configOf('web', WEB)]);
    const checks = checkImport({ plan, schema: await schemaOf() });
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
    const checks = checkImport({ plan: planOf([teamOf('app', undefined)], [configOf('app', record)]), schema: await schemaOf() });
    assert.deepEqual(checks.configs[0]?.gatedKeys, ['roles', 'ownerGates', 'delivery.repos', 'pushGuard']);
  });

  it('refuses a key the schema does not describe and a value this teamrig cannot read', async () => {
    const record = { ...APP, notAKey: 1, roles: { lead: 'nobody' } };
    const checks = checkImport({ plan: planOf([teamOf('app', undefined)], [configOf('app', record)]), schema: await schemaOf() });
    const found = reasons(checks);
    assert.ok(found.includes("teams/app/config.json: sets notAKey, a key this teamrig's config schema does not describe"), found.join('\n'));
    assert.ok(found.some((reason) => reason.startsWith('teams/app/config.json: roles.lead: ')), found.join('\n'));
  });

  it('refuses a team with no config, or one that is no JSON object', async () => {
    const schema = await schemaOf();
    assert.deepEqual(reasons(checkImport({ plan: planOf([teamOf('app', undefined)], []), schema })), ['team app: carries no config.json']);
    const broken = planOf([teamOf('app', undefined)], [fileOf('app', 'config.json', '[1]')]);
    assert.deepEqual(reasons(checkImport({ plan: broken, schema })), ['teams/app/config.json: is no JSON object']);
  });

  it('refuses a config whose team id or parent differs from the manifest tree', async () => {
    const schema = await schemaOf();
    const renamed = planOf([teamOf('app', undefined)], [configOf('app', { ...APP, team: { id: 'other' } })]);
    assert.deepEqual(reasons(checkImport({ plan: renamed, schema })), ['teams/app/config.json: names its team other, but the manifest holds it as app']);
    const orphan = planOf([teamOf('web', undefined, undefined)], [configOf('web', WEB)]);
    assert.deepEqual(reasons(checkImport({ plan: orphan, schema })), ["teams/web/config.json: names its parent app, but the manifest's tree has none"]);
  });

  it('reads a team under a bundled parent with the parent week keys, as it runs there', async () => {
    const app = { ...APP, budget: { weeklyLimitW: 2_000_000 } };
    const plan = planOf([teamOf('web', 'app'), teamOf('app', undefined)], [configOf('web', WEB), configOf('app', app)]);
    const checks = checkImport({ plan, schema: await schemaOf() });
    assert.deepEqual(checks.refusals, []);
    assert.deepEqual(
      checks.configs.map((config) => config.team),
      ['web', 'app'],
    );
    assert.equal(checks.configs[0]?.config.budget.weeklyLimitW, 2_000_000);
  });
});
