import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hostModels } from './models.ts';

const HYDROGEN = 'gemini-4-hydrogen';
const NEON = 'gemini-4-neon';
const PROBLEM = 'expected default or an Antigravity CLI model name such as gemini-4-hydrogen, with no space';

describe('the Antigravity CLI models', () => {
  it('has only the default name as an alias, since agy takes model names', () => {
    assert.equal(hostModels.defaultName, 'default');
    assert.deepEqual(hostModels.aliases, ['default']);
    assert.equal(hostModels.problemOf('default'), undefined);
  });

  it('takes a base name, a name with its effort and another provider name agy lists', () => {
    for (const id of [HYDROGEN, 'gemini-4-hydrogen-xhigh', 'gemini-3.1-flash', 'claude-sonnet-5-5-medium', 'google/gemini-4-neon']) {
      assert.equal(hostModels.problemOf(id), undefined, id);
    }
  });

  it('refuses an empty name, one with a space or a shell character, and one past 100 characters', () => {
    for (const model of ['', 'gemini 4', 'gemini-4;rm', '-gemini', `g${'a'.repeat(100)}`]) {
      assert.equal(hostModels.problemOf(model), PROBLEM, model);
    }
  });

  it('starts the lead on Gemini 4 Hydrogen at xhigh, a model it takes', () => {
    assert.deepEqual(hostModels.leadDefault, { model: HYDROGEN, effort: 'xhigh' });
    assert.equal(hostModels.problemOf(hostModels.leadDefault.model), undefined);
  });

  it('tells two Gemini names apart, ignoring case, a provider prefix and an effort suffix', () => {
    assert.equal(hostModels.isOtherModel(HYDROGEN, NEON), true);
    assert.equal(hostModels.isOtherModel(HYDROGEN, 'gemini-4-neon-high'), true);
    assert.equal(hostModels.isOtherModel(HYDROGEN, HYDROGEN), false);
    assert.equal(hostModels.isOtherModel(HYDROGEN, 'Google/Gemini-4-Hydrogen'), false);
    assert.equal(hostModels.isOtherModel(HYDROGEN, 'gemini-4-hydrogen-xhigh'), false);
    assert.equal(hostModels.isOtherModel('gemini-4-hydrogen-low', 'gemini-4-hydrogen-extra-low'), false);
  });

  it("never calls another provider's model wrong, wanted or running, nor anything against the default", () => {
    assert.equal(hostModels.isOtherModel(HYDROGEN, 'claude-sonnet-5-5-medium'), false);
    assert.equal(hostModels.isOtherModel('claude-sonnet-5-5-medium', HYDROGEN), false);
    assert.equal(hostModels.isOtherModel('default', HYDROGEN), false);
  });

  it('names /model and /effort for the switches, and reads no override variable', () => {
    assert.equal(hostModels.switchModelStep(HYDROGEN), '/model gemini-4-hydrogen');
    assert.equal(hostModels.switchEffortStep('max'), '/effort max');
    assert.equal(hostModels.switchNoteOf(HYDROGEN), undefined);
    assert.deepEqual(hostModels.routingOverrides, []);
  });
});
