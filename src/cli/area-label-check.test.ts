import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import { formatAreaLabels } from '../sync/area-labels.ts';
import { CliHarness, TEAM, TEAM_HOME, type RunOptions } from '../testing/cli-harness.ts';
import { FakeGh, ghIssue } from '../testing/fake-gh.ts';
import { EXIT } from './runtime.ts';

const AS_LEAD: RunOptions = { env: { TEAMRIG_SESSION: 'lead' } };
const AREAS = join(TEAM_HOME, 'state', 'connectors', 'github', 'area-labels.json');

function team(areaOwners: Readonly<Record<string, string>>): JsonRecord {
  return { ...TEAM, github: { repos: ['acme/web'], areaOwners } };
}

function labelled(...issues: ReadonlyArray<readonly [number, readonly string[]]>): FakeGh {
  return new FakeGh().holds('acme/web', issues.map(([number, labels]) => ghIssue('acme/web', number, { labels: [...labels] })));
}

async function sync(kit: CliHarness, gh: FakeGh, ...flags: readonly string[]): Promise<void> {
  const result = await kit.run(['issue', 'sync', ...flags], { gh });
  assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
}

async function areaRows(kit: CliHarness): Promise<string[]> {
  const result = await kit.run(['check', '--all'], AS_LEAD);
  assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
  return result.stdout.filter((line) => line.includes('AREA-UNMAPPED'));
}

describe('check AREA-UNMAPPED (T5797)', () => {
  it('tells the lead once per area label on open issues that github.areaOwners does not map, after a writing sync', async () => {
    const kit = new CliHarness(team({ 'area:hooks': 'alpha' }));
    const gh = labelled([4, ['area:UI', 'bug']], [2, ['area:ui']], [6, ['area:hooks']], [8, ['area:db']]);
    await sync(kit, gh);
    assert.equal(kit.files.get(AREAS), undefined, 'a preview keeps nothing');
    assert.deepEqual(await areaRows(kit), []);

    await sync(kit, gh, '--yes');
    const rows = await areaRows(kit);
    assert.equal(rows.length, 2, rows.join('\n'));
    assert.match(rows[0] ?? '', /AREA-UNMAPPED area:db is on open issues \(first gh:acme\/web#8\) but github\.areaOwners maps it to no session/);
    assert.match(rows[1] ?? '', /AREA-UNMAPPED area:ui is on open issues \(first gh:acme\/web#2\)/);
  });

  it('drops a label once the map names it or no open issue carries it any more', async () => {
    const kit = new CliHarness(team({ 'area:ui': 'alpha' }));
    await kit.files.write(AREAS, formatAreaLabels(new Map([['acme/web', new Map([['area:ui', 'gh:acme/web#2']])]])));
    assert.deepEqual(await areaRows(kit), [], 'mapped since the sync: no warning, no GitHub read');

    const other = new CliHarness(team({}));
    await sync(other, labelled([3, ['area:docs']]), '--yes');
    assert.equal((await areaRows(other)).length, 1);
    await sync(other, labelled([3, ['bug']]), '--yes');
    assert.deepEqual(await areaRows(other), [], 'the label left every open issue');
  });
});
