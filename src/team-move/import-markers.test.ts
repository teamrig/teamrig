import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { TEAM_POINTER } from '../core/team.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { applyMarkers, markerLines, planMarkers } from './import-markers.ts';
import type { TokenValue } from './import-plan.ts';
import type { NamedProject } from './project-names.ts';

const SHOP = resolve('/code/shop');
const POINTER = join(SHOP, TEAM_POINTER);
const MAPPED: TokenValue = { name: 'project:shop', path: SHOP, from: 'map' };
const PROJECTS: ReadonlyMap<string, NamedProject> = new Map([['shop', { folder: SHOP, team: 'shop' }]]);

describe('planMarkers', () => {
  it("plans the pointer of a mapped project with no pointer, naming the team whose config names it, and writes nothing", async () => {
    const files = new MemoryFiles();
    const steps = await planMarkers(files, [MAPPED], PROJECTS);
    assert.deepEqual(steps, [{ kind: 'write', project: 'shop', team: 'shop', path: POINTER, text: '{\n  "team": "shop"\n}\n' }]);
    assert.equal(await files.read(POINTER), undefined);
  });

  it('plans none for a token that is no mapped project, or a project no imported config names', async () => {
    const tokens: TokenValue[] = [
      { name: 'userHome', path: resolve('/u'), from: 'machine' },
      { name: 'team:shop', path: resolve('/kit/teams/shop'), from: 'team' },
      { name: 'project:gone', path: resolve('/code/gone'), from: 'map' },
    ];
    assert.deepEqual(await planMarkers(new MemoryFiles(), tokens, PROJECTS), []);
  });

  it('keeps a pointer at or above the folder that names the same team', async () => {
    const above = join(resolve('/code'), TEAM_POINTER);
    const steps = await planMarkers(new MemoryFiles({ [above]: '{"team": "shop"}' }), [MAPPED], PROJECTS);
    assert.deepEqual(steps, [{ kind: 'keep', project: 'shop', team: 'shop', path: above }]);
  });

  it("warns of another team's pointer and of a broken one, naming each, and plans no write over it", async () => {
    const other = await planMarkers(new MemoryFiles({ [POINTER]: '{"team": "other"}' }), [MAPPED], PROJECTS);
    assert.equal(other[0]?.kind, 'warn');
    assert.match(markerLines(other)[0] ?? '', /^WARN .+ ties .+ to team other, not shop; the import never writes over it/);
    const broken = await planMarkers(new MemoryFiles({ [POINTER]: 'not json' }), [MAPPED], PROJECTS);
    assert.equal(broken[0]?.kind, 'warn');
    assert.match(markerLines(broken)[0] ?? '', /is not JSON; expected \{"team": "<id>"\}; the import leaves it: fix or remove it/);
  });
});

describe('applyMarkers', () => {
  it('writes each planned pointer, and turns one that appeared since the plan into a warning, kept as it is', async () => {
    const files = new MemoryFiles();
    const steps = await planMarkers(files, [MAPPED], PROJECTS);
    assert.deepEqual(markerLines(await applyMarkers(files, steps), true), [`WROTE ${POINTER}: ties project shop to team shop`]);
    assert.equal(await files.read(POINTER), '{\n  "team": "shop"\n}\n');
    await files.write(POINTER, '{"team": "other"}');
    const again = await applyMarkers(files, steps);
    assert.deepEqual(markerLines(again, true), [`WARN ${POINTER} appeared while the import ran; the import never writes over it`]);
    assert.equal(await files.read(POINTER), '{"team": "other"}');
  });

  it('writes nothing for a kept or warned pointer', async () => {
    const files = new MemoryFiles({ [POINTER]: '{"team": "shop"}' });
    const steps = await planMarkers(files, [MAPPED], PROJECTS);
    assert.deepEqual(await applyMarkers(files, steps), []);
  });
});
