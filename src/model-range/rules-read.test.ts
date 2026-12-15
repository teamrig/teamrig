import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ConfigReader, formatIssue } from '../config/reader.ts';
import { MAX_POLICY_RULES, readPolicyRules, type AreaRule } from './rules-read.ts';

const ANY_AREA: AreaRule = { allowed: true, check: () => undefined };

function readTeam(rules: unknown, areas: AreaRule = ANY_AREA) {
  const read = new ConfigReader();
  const parsed = readPolicyRules(read, { rules }, 'policy', areas);
  return { rules: parsed, issues: read.issues.map(formatIssue) };
}

describe('readPolicyRules', () => {
  it('reads no rules when the list is absent', () => {
    const read = new ConfigReader();
    assert.deepEqual(readPolicyRules(read, {}, 'policy', ANY_AREA), []);
    assert.deepEqual(read.issues, []);
  });

  it('refuses a rule whose area its check refuses, at its own index, never widening it to the project', () => {
    const areas: AreaRule = { allowed: true, check: (area) => (area === 'api' ? undefined : 'is not one of the team\'s sessions') };
    const { rules, issues } = readTeam(['bad', { area: 'web', effort: { usual: 'low' } }, { area: 'api', effort: { usual: 'low' } }], areas);
    assert.deepEqual(rules, [{ area: 'api', effort: { usual: 'low' } }]);
    assert.equal(issues.length, 2);
    assert.match(issues[1] ?? '', /^policy\.rules\[1\]\.area: is not one of the team's sessions/);
  });

  it('reads each rule with only the parts it sets', () => {
    const { rules, issues } = readTeam([
      { model: { lowest: 'mid', usual: 'large', highest: 'top', pin: 'large-2' }, effort: { lowest: 'low', usual: 'high', highest: 'max' } },
      { area: 'api', kind: 'research', effort: { highest: 'xhigh' } },
    ]);
    assert.deepEqual(issues, []);
    assert.deepEqual(rules, [
      { model: { lowest: 'mid', usual: 'large', highest: 'top', pin: 'large-2' }, effort: { lowest: 'low', usual: 'high', highest: 'max' } },
      { area: 'api', kind: 'research', effort: { highest: 'xhigh' } },
    ]);
  });

  it('refuses an area in the user store, where every rule holds for every project', () => {
    const { rules, issues } = readTeam([{ area: 'api', effort: { usual: 'high' } }], { allowed: false });
    assert.deepEqual(rules, [{ effort: { usual: 'high' } }]);
    assert.deepEqual(issues, ['policy.rules[0].area: is no key here; it holds only kind, model, effort']);
  });

  it('refuses a misspelt key at each level, so no end is left unbounded without a word', () => {
    const { issues } = readTeam([{ kinds: 'work', model: { highst: 'top', usual: 'mid' }, effort: { max: 'high', usual: 'low' } }]);
    assert.deepEqual(issues, [
      'policy.rules[0].kinds: is no key here; it holds only area, kind, model, effort',
      'policy.rules[0].model.highst: is no key here; it holds only lowest, usual, highest, pin',
      'policy.rules[0].effort.max: is no key here; it holds only lowest, usual, highest',
    ]);
  });

  it('refuses an effort or kind outside its scale', () => {
    const { rules, issues } = readTeam([{ kind: 'chat', effort: { usual: 'huge', lowest: 'low' } }]);
    assert.deepEqual(rules, [{ effort: { lowest: 'low' } }]);
    assert.deepEqual(issues, [
      'policy.rules[0].kind: expected one of work, research, checklist, lookup (got "chat")',
      'policy.rules[0].effort.usual: expected one of low, medium, high, xhigh, max (got "huge")',
    ]);
  });

  it('refuses a rule that sets no end, and a rule that is no object', () => {
    const { rules, issues } = readTeam([{ area: 'api' }, 'api']);
    assert.deepEqual(rules, []);
    assert.deepEqual(issues, ['policy.rules[0]: sets no end: give it a model or effort end', 'policy.rules[1]: expected an object, got "api"']);
  });

  it('refuses two rules for one place, whose winner would hang on their order', () => {
    const { rules, issues } = readTeam([
      { area: 'api', kind: 'lookup', effort: { usual: 'low' } },
      { area: 'api', effort: { usual: 'low' } },
      { area: 'api', kind: 'lookup', effort: { usual: 'high' } },
      { effort: { usual: 'low' } },
      { model: { usual: 'mid' } },
    ]);
    assert.equal(rules.length, 3);
    assert.deepEqual(issues, ['policy.rules: holds two rules for area api, lookup work; merge them into one', 'policy.rules: holds two rules for every area and kind; merge them into one']);
  });

  it(`refuses more than ${MAX_POLICY_RULES} rules`, () => {
    const many = Array.from({ length: MAX_POLICY_RULES + 1 }, (_, index) => ({ area: `s${index}`, effort: { usual: 'low' } }));
    const { rules, issues } = readTeam(many);
    assert.deepEqual(rules, []);
    assert.equal(issues.length, 1);
    assert.match(issues[0] ?? '', /^policy\.rules: expected a list of at most 100 items/);
  });
});
