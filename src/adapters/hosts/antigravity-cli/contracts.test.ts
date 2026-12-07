import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bind, CONTRACTS, MODELS_CONTRACT, STEPS_CONTRACT, type ModelsWorld, type StepsWorld } from '../../../conformance/index.ts';
import { suiteOf } from '../../../testing/contracts.ts';
import { declaration } from './declaration.ts';
import { hostModels } from './models.ts';
import { hostSteps } from './steps.ts';

/** Two Gemini models agy runs, and another provider's that it routes and teamrig cannot place. */
const modelsWorld: ModelsWorld = { model: 'gemini-4-hydrogen', otherModel: 'gemini-4-neon', unplaced: 'claude-sonnet-5-5-medium' };

/** An Antigravity CLI conversation id, as `ANTIGRAVITY_CONVERSATION_ID` and `agy --conversation` carry it, and teamrig's plugin. */
const stepsWorld: StepsWorld = { session: '6f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5', plugin: 'teamrig', marketplace: 'teamrig' };

const BOUND = [
  bind({ contract: MODELS_CONTRACT, make: () => ({ port: hostModels, world: modelsWorld }) }),
  bind({ contract: STEPS_CONTRACT, make: () => ({ port: hostSteps, world: stepsWorld }) }),
];

/**
 * Every case of agy's models and steps contracts runs here, whatever the OS a manifest's proofs name, so the ports
 * hold their contracts while sessions.open and sessions.resume are partial with no live run behind them (T6243).
 */
describe('Antigravity CLI models and steps, every case of their contracts', () => {
  for (const contract of BOUND) {
    describe(contract.port, () => {
      for (const one of contract.cases) {
        it(one.title, one.run);
      }
    });
  }

  it('picks both contracts as it ships, since sessions.open and sessions.resume are partial', () => {
    const suite = suiteOf({ side: 'host', declaration, bound: BOUND }, { os: 'windows', kit: CONTRACTS });
    assert.deepEqual(
      suite.groups.map((group) => group.port),
      [MODELS_CONTRACT.port, STEPS_CONTRACT.port],
    );
  });
});
