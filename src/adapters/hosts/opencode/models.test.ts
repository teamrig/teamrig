import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hostModels } from './models.ts';

const ONE = 'opencode/model-one';
const TWO = 'opencode/model-two';

describe('the OpenCode models', () => {
  it('has only the default name as an alias and takes provider/model without a variant', () => {
    assert.equal(hostModels.defaultName, 'default');
    assert.deepEqual(hostModels.aliases, ['default']);
    for (const id of ['default', ONE, TWO, 'opencode-go/gpt-6-luna']) {
      assert.equal(hostModels.problemOf(id), undefined, id);
    }
    assert.equal(hostModels.problemOf('provider/model#high'), 'expected default or an OpenCode model as provider/model, with no space');
  });

  it('refuses an empty name, one with a space or a shell character, and one past 100 characters', () => {
    for (const model of ['', 'provider model', 'model;rm', '-model', `p${'a'.repeat(100)}`]) {
      assert.equal(hostModels.problemOf(model), 'expected default or an OpenCode model as provider/model, with no space', model);
    }
  });

  it('pins no lead model: the default leaves it to OpenCode at high effort', () => {
    assert.deepEqual(hostModels.leadDefault, { model: 'default', effort: 'high' });
    assert.equal(hostModels.problemOf(hostModels.leadDefault.model), undefined);
  });

  it('tells two provider/model names apart, ignores the variant, and never calls an unplaced name wrong', () => {
    assert.equal(hostModels.isOtherModel(ONE, TWO), true);
    assert.equal(hostModels.isOtherModel(ONE, `${ONE}#high`), false);
    assert.equal(hostModels.isOtherModel('OpenCode/Model-One', ONE), false);
    assert.equal(hostModels.isOtherModel(ONE, 'model-unknown'), false);
    assert.equal(hostModels.isOtherModel('default', ONE), false);
  });

  it('names the model switch and the variant pick, and reads no override variable', () => {
    assert.equal(hostModels.switchModelStep(ONE), `/model ${ONE}`);
    assert.equal(hostModels.switchEffortStep('max'), '/model, then pick the max variant');
    assert.equal(hostModels.switchNoteOf(ONE), undefined);
    assert.deepEqual(hostModels.routingOverrides, []);
  });
});
