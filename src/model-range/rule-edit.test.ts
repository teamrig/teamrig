import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ModelPart, PolicyRule } from '../config/types.ts';
import { LADDER, SPLIT, UNPLACED } from '../testing/fake-model-ladder.ts';
import { editRules, endsProblem, placeText, ruleText, type EditedRules, type RuleEdit, type RulePlace } from './rule-edit.ts';

const GENERAL: PolicyRule = { model: { lowest: 'mid', highest: 'large' }, effort: { usual: 'high' } };
const LOOKUP: PolicyRule = { kind: 'lookup', effort: { highest: 'medium' } };
const API: PolicyRule = { area: 'api', model: { pin: SPLIT } };
const RULES: readonly PolicyRule[] = [GENERAL, LOOKUP, API];

function edited(place: RulePlace, edit: RuleEdit, rules: readonly PolicyRule[] = RULES): EditedRules {
  const answer = editRules(rules, place, edit);
  assert.ok(answer.ok, answer.ok ? '' : answer.problem);
  return answer.value;
}

function problemOf(place: RulePlace, edit: RuleEdit): string {
  const answer = editRules(RULES, place, edit);
  assert.ok(!answer.ok, 'the edit was not refused');
  return answer.problem;
}

describe('editRules', () => {
  it('changes only the ends given, in place, and keeps the others', () => {
    const after: PolicyRule = { model: { lowest: 'mid', highest: 'top' }, effort: { usual: 'high', lowest: 'low' } };
    assert.deepEqual(edited({}, { kind: 'set', ends: { model: { highest: 'top' }, effort: { lowest: 'low' } } }), { rules: [after, LOOKUP, API], before: GENERAL, after });
  });

  it('keeps the part an edit gives no end of', () => {
    const after: PolicyRule = { ...GENERAL, effort: { usual: 'max' } };
    assert.deepEqual(edited({}, { kind: 'set', ends: { model: {}, effort: { usual: 'max' } } }).after, after);
  });

  it('puts the rule of a new place last, a kind in an area being a place of its own', () => {
    const after: PolicyRule = { area: 'api', kind: 'lookup', effort: { usual: 'low' } };
    assert.deepEqual(edited({ area: 'api', kind: 'lookup' }, { kind: 'set', ends: { effort: { usual: 'low' } } }), { rules: [...RULES, after], after });
  });

  it("clears the place's rule and no other", () => {
    assert.deepEqual(edited({ kind: 'lookup' }, { kind: 'clear' }), { rules: [GENERAL, API], before: LOOKUP });
  });

  it('leaves the rules it was given as they were', () => {
    const given = structuredClone(RULES);
    edited({}, { kind: 'set', ends: { effort: { usual: 'max' } } }, given);
    edited({}, { kind: 'clear' }, given);
    assert.deepEqual(given, RULES);
  });

  it('refuses an edit that changes nothing, whatever order its ends come in', () => {
    assert.equal(problemOf({}, { kind: 'set', ends: { model: { highest: 'large', lowest: 'mid' } } }), 'the rule for every area and kind holds these ends already');
    assert.equal(problemOf({ area: 'web' }, { kind: 'clear' }), 'no rule is stored for area web, so there is none to clear');
  });

  it('refuses a new rule with no end', () => {
    assert.equal(problemOf({ area: 'web' }, { kind: 'set', ends: {} }), 'it sets no end: give it a model or effort end');
    assert.equal(problemOf({ area: 'web' }, { kind: 'set', ends: { model: {}, effort: {} } }), 'it sets no end: give it a model or effort end');
  });
});

describe('placeText', () => {
  it('names the area, the kind, both or neither', () => {
    const places: readonly RulePlace[] = [{}, { area: 'api' }, { kind: 'lookup' }, { area: 'api', kind: 'lookup' }];
    assert.deepEqual(places.map(placeText), ['every area and kind', 'area api', 'lookup work', 'area api, lookup work']);
  });
});

describe('endsProblem', () => {
  it('passes families and a pin the ladder knows, and an edit of the effort alone', () => {
    assert.equal(endsProblem({ model: { lowest: 'small', usual: 'mid', highest: 'top', pin: SPLIT } }, LADDER), undefined);
    assert.equal(endsProblem({ effort: { usual: 'low' } }, LADDER), undefined);
  });

  it('names the end that is no family, and the families there are', () => {
    const wrong: readonly (readonly [string, ModelPart])[] = [
      ['lowest', { lowest: 'larg' }],
      ['usual', { usual: 'larg' }],
      ['highest', { highest: 'larg' }],
    ];
    for (const [end, model] of wrong) {
      assert.equal(endsProblem({ model }, LADDER), `the ${end} model larg is no model family teamrig knows: small, mid, large, top`);
    }
  });

  it('refuses a pin of no family, and a launch name where a family goes', () => {
    assert.equal(endsProblem({ model: { pin: UNPLACED } }, LADDER), `the pinned model ${UNPLACED} is of no model family teamrig knows`);
    assert.match(endsProblem({ model: { usual: 'mid-alias' } }, LADDER) ?? '', /^the usual model mid-alias is no model family/);
  });
});

describe('ruleText', () => {
  it('names each end a rule sets, the model part first, and nothing of a part it leaves out', () => {
    assert.equal(ruleText({ model: { lowest: 'mid', highest: 'large', usual: 'large', pin: SPLIT }, effort: { highest: 'high' } }), `model mid..large, usual large, pinned ${SPLIT}; effort ..high`);
    assert.equal(ruleText({ effort: { usual: 'high' } }), 'effort usual high');
  });
});
