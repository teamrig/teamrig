import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hostModels } from './models.ts';

const LUNA = 'gpt-6-luna';
const TERRA = 'gpt-5.6-terra';

describe('the Codex CLI models', () => {
  it('has only the default name as an alias, since Codex takes model slugs', () => {
    assert.equal(hostModels.defaultName, 'default');
    assert.deepEqual(hostModels.aliases, ['default']);
    assert.equal(hostModels.problemOf('default'), undefined);
  });

  it("takes OpenAI's slugs and another provider's that config.toml names", () => {
    for (const id of [LUNA, TERRA, 'o3', 'codex-mini-latest', 'llama3.2:3b', 'openai/gpt-oss-120b', 'Qwen/Qwen3-Coder']) {
      assert.equal(hostModels.problemOf(id), undefined, id);
    }
  });

  it('refuses an empty name, one with a space or a shell character, and one past 100 characters', () => {
    for (const model of ['', 'gpt 6', 'gpt-6;rm', '-gpt', `g${'a'.repeat(100)}`]) {
      assert.equal(hostModels.problemOf(model), 'expected default or a Codex model slug such as gpt-6-luna, with no space', model);
    }
  });

  it('starts the lead on GPT-6-Luna at xhigh, a model it takes', () => {
    assert.deepEqual(hostModels.leadDefault, { model: LUNA, effort: 'xhigh' });
    assert.equal(hostModels.problemOf(hostModels.leadDefault.model), undefined);
  });

  it('tells two OpenAI slugs apart, ignoring case, a provider prefix and a release date', () => {
    assert.equal(hostModels.isOtherModel(LUNA, TERRA), true);
    assert.equal(hostModels.isOtherModel(LUNA, LUNA), false);
    assert.equal(hostModels.isOtherModel(LUNA, 'openai/GPT-6-Luna'), false);
    assert.equal(hostModels.isOtherModel(`${LUNA}-2026-10-01`, LUNA), false);
  });

  it("never calls another provider's model wrong, wanted or running, nor anything against the default", () => {
    assert.equal(hostModels.isOtherModel(LUNA, 'llama3.2:3b'), false);
    assert.equal(hostModels.isOtherModel('llama3.2:3b', LUNA), false);
    assert.equal(hostModels.isOtherModel('default', LUNA), false);
  });

  it('names /model for both switches, the effort picked inside it, and reads no override variable', () => {
    assert.equal(hostModels.switchModelStep(LUNA), '/model gpt-6-luna');
    assert.equal(hostModels.switchEffortStep('max'), '/model, then pick the max reasoning effort');
    assert.equal(hostModels.switchNoteOf(LUNA), undefined);
    assert.deepEqual(hostModels.routingOverrides, []);
  });
});
