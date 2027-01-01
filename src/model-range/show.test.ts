import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HostModels } from '../ports/host/index.ts';
import { LADDER, UNPLACED, band } from '../testing/fake-model-ladder.ts';
import type { PolicyRule } from '../config/types.ts';
import { fallbackBandOf, newlyRefusedBand, policyLines, rangeRulesOf, UNKNOWN_MODEL, type PolicyShowInput } from './show.ts';

const LEAD = { model: 'large-alias', effort: 'xhigh' } as const;

/** A host on the fake ladder whose lead starts on large at xhigh; `ladder: false` drops the ladder. */
function modelsOf(leadDefault: { readonly model: string; readonly effort: string } = LEAD, ladder = true): HostModels {
  return {
    ...(ladder ? { ladder: LADDER } : {}),
    routingOverrides: [],
    defaultName: 'default',
    aliases: ['default'],
    problemOf: () => undefined,
    leadDefault,
    isOtherModel: (wanted, running) => wanted !== running,
    switchModelStep: (model) => `/model ${model}`,
    switchEffortStep: (effort) => `/effort ${effort}`,
    switchNoteOf: () => undefined,
  };
}

function linesOf(input: Partial<PolicyShowInput>): readonly string[] {
  return policyLines({ team: 'shop', sessions: ['alpha', 'beta'], teamRules: [], userRules: [], models: modelsOf(), ...input });
}

const HEAD = 'POLICY team shop: 0 team rule(s), 0 of your own';
const DEFAULT_BAND = "model large..large (usual large), effort medium..max (usual xhigh); every end from teamrig's default";

describe('rangeRulesOf', () => {
  it("reads a team rule with no area as the project's, one with an area as that area's, and the user's as general", () => {
    const teamRules: PolicyRule[] = [{ effort: { lowest: 'low' } }, { area: 'alpha', kind: 'lookup', model: { usual: 'small' } }];
    const userRules: PolicyRule[] = [{ model: { highest: 'top' } }];
    assert.deepEqual(rangeRulesOf('shop', teamRules, userRules), [
      { scope: 'project', target: 'shop', effort: { lowest: 'low' } },
      { scope: 'area', target: 'alpha', kind: 'lookup', model: { usual: 'small' } },
      { scope: 'user', model: { highest: 'top' } },
    ]);
  });
});

describe('fallbackBandOf', () => {
  it("holds every model end on the lead's family, so no rule means no change of model, and effort medium to max", () => {
    assert.deepEqual(fallbackBandOf(modelsOf()), { band: band(['large', 'large', 'large'], ['medium', 'xhigh', 'max']), checked: true });
  });

  it("raises a lead effort below medium to medium, as low effort is a rule's choice", () => {
    assert.deepEqual(fallbackBandOf(modelsOf({ model: 'large', effort: 'low' })).band.effort, { lowest: 'medium', usual: 'medium', highest: 'max' });
  });

  it("keeps the lead's model unchecked where the ladder cannot place it, or the host has no ladder", () => {
    assert.deepEqual(fallbackBandOf(modelsOf({ model: UNPLACED, effort: 'high' })), {
      band: band([UNPLACED, UNPLACED, UNPLACED], ['medium', 'high', 'max']),
      checked: false,
    });
    assert.equal(fallbackBandOf(modelsOf(LEAD, false)).checked, false);
  });

  it('bounds the effort only on a host teamrig knows no models of', () => {
    assert.deepEqual(fallbackBandOf(undefined), {
      band: band([UNKNOWN_MODEL, UNKNOWN_MODEL, UNKNOWN_MODEL], ['medium', 'medium', 'max']),
      checked: false,
    });
  });
});

describe('policyLines', () => {
  it("shows every session on teamrig's default when no rule is stored", () => {
    assert.deepEqual(linesOf({}), [HEAD, `alpha: ${DEFAULT_BAND}`, `beta: ${DEFAULT_BAND}`]);
  });

  it('names the rule each end came from, the project rule for every session and the area rule for its own', () => {
    const teamRules: PolicyRule[] = [{ model: { lowest: 'mid' } }, { area: 'alpha', effort: { highest: 'xhigh' } }];
    assert.deepEqual(linesOf({ teamRules }), [
      'POLICY team shop: 2 team rule(s), 0 of your own',
      "alpha: model mid..large (usual large), effort medium..xhigh (usual xhigh); from project shop (model lowest); area alpha (effort highest); teamrig's default (the rest)",
      "beta: model mid..large (usual large), effort medium..max (usual xhigh); from project shop (model lowest); teamrig's default (the rest)",
    ]);
  });

  it('adds a line for a kind of work whose band differs from the work band, and none for the kinds that match', () => {
    const teamRules: PolicyRule[] = [{ area: 'alpha', kind: 'lookup', model: { lowest: 'small', usual: 'small' } }];
    assert.deepEqual(linesOf({ teamRules, sessions: ['alpha'] }), [
      'POLICY team shop: 1 team rule(s), 0 of your own',
      `alpha: ${DEFAULT_BAND}`,
      "  lookup work: model small..large (usual small), effort medium..max (usual xhigh); from area alpha, lookup work (model lowest, model usual); teamrig's default (the rest)",
    ]);
  });

  it('shows a band the rules leave empty as refused, naming the clash', () => {
    const userRules: PolicyRule[] = [{ effort: { lowest: 'max' } }];
    assert.deepEqual(linesOf({ userRules, sessions: ['alpha'] }), [
      'POLICY team shop: 0 team rule(s), 1 of your own',
      "alpha: REFUSED the effort range is empty: its lowest max (from your general rule) is above its usual xhigh (from teamrig's default)",
    ]);
  });

  it('shows a pinned model beside the usual one, with the rule that pinned it', () => {
    const teamRules: PolicyRule[] = [{ area: 'alpha', model: { pin: 'large-alias' } }];
    const [, alpha] = linesOf({ teamRules, sessions: ['alpha'] });
    assert.equal(
      alpha,
      "alpha: model large..large (usual large, pinned large-alias), effort medium..max (usual xhigh); from area alpha (model pin); teamrig's default (the rest)",
    );
  });

  it('shows the effort only, and says why, on a host teamrig knows no models of', () => {
    assert.deepEqual(linesOf({ models: undefined, sessions: ['alpha'] }), [
      `${HEAD}; this AI CLI has no models teamrig knows, so only effort is bounded`,
      "alpha: effort medium..max (usual medium); every end from teamrig's default",
    ]);
  });
});

describe('newlyRefusedBand', () => {
  const input = (teamRules: readonly PolicyRule[], userRules: readonly PolicyRule[] = [], models: HostModels | undefined = modelsOf()): PolicyShowInput => ({
    team: 'shop',
    sessions: ['alpha', 'beta'],
    teamRules,
    userRules,
    models,
  });
  const CROSSED: PolicyRule = { area: 'beta', kind: 'lookup', effort: { highest: 'low' } };

  it('passes a change that leaves every band whole', () => {
    assert.equal(newlyRefusedBand(input([]), input([{ effort: { highest: 'xhigh' } }])), undefined);
  });

  it('names the session, the kind of work and the clash of a band the change leaves empty', () => {
    assert.match(newlyRefusedBand(input([]), input([CROSSED])) ?? '', /^beta, lookup work: the effort range is empty: /);
  });

  it("sees a clash of a person's own rule with a narrower one of the team", () => {
    const team: readonly PolicyRule[] = [{ area: 'alpha', effort: { usual: 'high' } }];
    assert.match(newlyRefusedBand(input(team), input(team, [{ effort: { highest: 'medium' } }])) ?? '', /^alpha, work work: the effort range is empty: /);
  });

  it('lets an edit through past a band that was refused already, and still names one it breaks', () => {
    assert.equal(newlyRefusedBand(input([CROSSED]), input([CROSSED, { area: 'alpha', effort: { usual: 'high' } }])), undefined);
    assert.match(newlyRefusedBand(input([CROSSED]), input([CROSSED, { area: 'alpha', effort: { highest: 'low' } }])) ?? '', /^alpha, /);
  });

  it('checks the model ends only on an AI CLI whose ladder places its lead', () => {
    const rules: readonly PolicyRule[] = [{ model: { lowest: 'top' } }];
    assert.match(newlyRefusedBand(input([]), input(rules)) ?? '', /the model range is empty/);
    assert.equal(newlyRefusedBand(input([], [], modelsOf(LEAD, false)), input(rules, [], modelsOf(LEAD, false))), undefined);
  });
});
