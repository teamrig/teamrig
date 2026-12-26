import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_BUDGET } from '../config/defaults.ts';
import type { AccountBudget } from '../config/types.ts';
import type { JsonRecord } from '../core/guards.ts';
import type { ImportPlan, PlannedTeam } from './import-plan.ts';
import { checkParentSupplies, isReparented, withoutBudgetKeys, type ParentSupply, type ParentSupplyInput } from './parent-supply.ts';

/** A planned team; `bundleParent` is its parent in the bundle, given every time, as undefined names a bundle root. */
function teamOf(name: string, parent: string | undefined, bundleParent: string | undefined): PlannedTeam {
  return { name, parent, bundleParent, madeRoot: parent === undefined && bundleParent !== undefined, folder: `/w/.teamrig/teams/${name}` };
}

function configOf(name: string, budget?: JsonRecord): JsonRecord {
  return { team: { id: name }, sessions: ['lead'], roles: { lead: 'lead' }, ...(budget === undefined ? {} : { budget }) };
}

function planOf(teams: readonly PlannedTeam[]): ImportPlan {
  return { teams, files: [], above: [], tokens: [], refusals: [], highestId: 0 };
}

const HQ: AccountBudget = { ...DEFAULT_BUDGET, weeklyLimitW: 9_000_000 };

function run(input: Partial<ParentSupplyInput> & Pick<ParentSupplyInput, 'plan' | 'records'>): { supplies: ParentSupply[]; refusals: string[] } {
  const refusals: string[] = [];
  const supplies = checkParentSupplies(
    { detaches: [], budgetsBefore: new Map(), budgetsHere: new Map([['hq', HQ]]), drops: new Map(), ...input },
    (subject, reason) => refusals.push(`${subject}: ${reason}`),
  );
  return { supplies, refusals };
}

describe('checkParentSupplies', () => {
  it('lists each week key a team hung under a parent here sets, with both values, kept by default', () => {
    const { supplies, refusals } = run({ plan: planOf([teamOf('shop', 'hq', undefined)]), records: new Map([['shop', configOf('shop', { weeklyLimitW: 2_000_000, subagentWeight: 3, targetPct: 80 })]]) });
    assert.deepEqual(refusals, []);
    assert.deepEqual(supplies, [
      {
        team: 'shop',
        parent: 'hq',
        keys: [
          { key: 'weeklyLimitW', own: 2_000_000, parentValue: 9_000_000, dropped: false },
          { key: 'subagentWeight', own: 3, parentValue: DEFAULT_BUDGET.subagentWeight, dropped: false },
        ],
      },
    ]);
  });

  it('lists nothing for a team that keeps its bundled parent, or names another account than its new parent', () => {
    const records = new Map([
      ['app', configOf('app', { weeklyLimitW: 2_000_000 })],
      ['web', { ...configOf('web', { weeklyLimitW: 3_000_000 }), team: { id: 'web', parent: 'app' } }],
      ['shop', configOf('shop', { account: 'other', weeklyLimitW: 2_000_000 })],
    ]);
    const { supplies, refusals } = run({ plan: planOf([teamOf('app', undefined, undefined), teamOf('web', 'app', 'app'), teamOf('shop', 'hq', undefined)]), records });
    assert.deepEqual(refusals, []);
    assert.deepEqual(supplies, []);
  });

  it('marks a dropped key, and reads a team under a bundled parent over that parent as placed, its drops gone', () => {
    const records = new Map([
      ['app', configOf('app', { weeklyLimitW: 2_000_000 })],
      ['shop', configOf('shop', { weeklyLimitW: 4_000_000 })],
    ]);
    const drops = new Map([['app', ['budget.weeklyLimitW']]]);
    const { supplies, refusals } = run({ plan: planOf([teamOf('app', 'hq', undefined), teamOf('shop', 'app', undefined)]), records, drops });
    assert.deepEqual(refusals, []);
    assert.deepEqual(supplies, [
      { team: 'app', parent: 'hq', keys: [{ key: 'weeklyLimitW', own: 2_000_000, parentValue: 9_000_000, dropped: true }] },
      { team: 'shop', parent: 'app', keys: [{ key: 'weeklyLimitW', own: 4_000_000, parentValue: 9_000_000, dropped: false }] },
    ]);
  });

  it('refuses a drop of a team the bundle lacks, one not hung under a new parent, no week key, or one not supplied', () => {
    const records = new Map([
      ['app', configOf('app')],
      ['shop', configOf('shop', { weeklyLimitW: 2_000_000 })],
    ]);
    const drops = new Map<string, readonly string[]>([
      ['gone', ['budget.weeklyLimitW']],
      ['app', ['budget.weeklyLimitW']],
      ['shop', ['budget.targetPct', 'budget.reset']],
    ]);
    const { refusals } = run({ plan: planOf([teamOf('app', undefined, undefined), teamOf('shop', 'hq', undefined)]), records, drops });
    assert.equal(refusals.length, 4, refusals.join('\n'));
    assert.equal(refusals[0], '--drop-keys gone: names a team the bundle does not hold');
    assert.match(refusals[1] ?? '', /^--drop-keys app: names a team the import does not hang under a new parent/);
    assert.match(refusals[2] ?? '', /^--drop-keys shop=budget\.targetPct: is no key of the account's week: budget\.enabled, /);
    assert.equal(refusals[3], '--drop-keys shop=budget.reset: is no key shop sets that hq would supply');
  });

  it('refuses a drop that leaves the config unreadable under its new parent', () => {
    const records = new Map([['shop', configOf('shop', { weeklyLimitW: 2_000_000, pinRateToLimit: true, homePartPct: 50 })]]);
    const drops = new Map([['shop', ['budget.pinRateToLimit']]]);
    const { refusals } = run({ plan: planOf([teamOf('shop', 'hq', undefined)]), records, drops });
    assert.deepEqual(refusals, ['team shop: under hq its config would not read at budget.homePartPct: needs budget.pinRateToLimit, since the status line counts every home of the account']);
  });
});

describe('checkParentSupplies of a team that read keys from the team it leaves', () => {
  it('refuses a config that read only over the week keys of its old parent (T5979)', () => {
    const { refusals } = run({
      plan: planOf([teamOf('shop', 'hq', 'old')]),
      records: new Map([['shop', configOf('shop', { pinRateToLimit: true })]]),
      budgetsBefore: new Map([['shop', HQ]]),
      budgetsHere: new Map([['hq', DEFAULT_BUDGET]]),
    });
    assert.deepEqual(refusals, ['team shop: under hq its config would not read at budget.pinRateToLimit: needs budget.weeklyLimitW, the rate it pins the week to']);
  });
});

describe('isReparented', () => {
  it('holds for a team under a parent other than its bundled one only', () => {
    assert.equal(isReparented(teamOf('shop', 'hq', undefined)), true);
    assert.equal(isReparented(teamOf('shop', 'hq', 'app')), true);
    assert.equal(isReparented(teamOf('shop', 'app', 'app')), false);
    assert.equal(isReparented(teamOf('shop', undefined, 'app')), false);
  });
});

describe('withoutBudgetKeys', () => {
  it('drops the named keys, and the budget block once it is empty', () => {
    const record = configOf('shop', { weeklyLimitW: 2_000_000, targetPct: 80 });
    assert.deepEqual(withoutBudgetKeys(record, ['weeklyLimitW']), configOf('shop', { targetPct: 80 }));
    assert.deepEqual(withoutBudgetKeys(configOf('shop', { weeklyLimitW: 2_000_000 }), ['weeklyLimitW']), configOf('shop'));
    assert.equal(withoutBudgetKeys(record, []), record);
  });
});
