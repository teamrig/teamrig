import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { JsonRecord } from '../core/guards.ts';
import type { ImportPlan, PlannedTeam } from './import-plan.ts';
import { leftAbouts, withoutAbout } from './project-about.ts';

const SHOP: JsonRecord = { team: { id: 'shop' }, sessions: ['lead'], roles: { lead: 'lead' } };

function teamOf(name: string, parent: string | undefined, bundleParent: string | undefined): PlannedTeam {
  return { name, parent, bundleParent, madeRoot: parent === undefined && bundleParent !== undefined, folder: `/w/.teamrig/teams/${name}` };
}

function planOf(...teams: readonly PlannedTeam[]): ImportPlan {
  return { teams, files: [], above: [], tokens: [], refusals: [], highestId: 0 };
}

describe('leftAbouts', () => {
  it('lists the block of a team hung under a new parent, and none of a team that stays a root or has no block', () => {
    const records = new Map<string, JsonRecord>([
      ['app', { ...SHOP, about: { name: 'App' } }],
      ['shop', { ...SHOP, about: { name: 'Shop', accent: 'teal' } }],
      ['site', SHOP],
    ]);
    const plan = planOf(teamOf('app', undefined, undefined), teamOf('shop', 'hq', undefined), teamOf('site', 'hq', undefined));
    assert.deepEqual(leftAbouts(plan, records), [{ team: 'shop', parent: 'hq', about: { name: 'Shop', accent: 'teal' } }]);
  });
});

describe('withoutAbout', () => {
  it('drops the block alone, and returns a config without one as it is', () => {
    assert.deepEqual(withoutAbout({ ...SHOP, about: { name: 'Shop' } }), SHOP);
    assert.equal(withoutAbout(SHOP), SHOP);
  });
});
