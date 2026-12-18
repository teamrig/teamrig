import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  bind,
  CONTRACTS,
  LAUNCHER_CONTRACT,
  MODELS_CONTRACT,
  STEPS_CONTRACT,
  type LauncherWorld,
  type ModelsWorld,
  type StepsWorld,
} from '../../../conformance/index.ts';
import { suiteOf } from '../../../testing/contracts.ts';
import { AGENT_MARK } from './child-env.ts';
import { declaration } from './declaration.ts';
import { hostModels } from './models.ts';
import { antigravitySessionLauncher } from './session-launcher.ts';
import { hostSteps } from './steps.ts';

/** Two Gemini models agy runs, and another provider's that it routes and teamrig cannot place. */
const modelsWorld: ModelsWorld = { model: 'gemini-4-hydrogen', otherModel: 'gemini-4-neon', unplaced: 'claude-sonnet-5-5-medium' };

/** An Antigravity CLI conversation id, as `ANTIGRAVITY_CONVERSATION_ID` and `agy --conversation` carry it, and teamrig's plugin. */
const stepsWorld: StepsWorld = { session: '6f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5', plugin: 'teamrig', marketplace: 'teamrig' };

/** What Antigravity CLI tells of a run: its conversation id under `ANTIGRAVITY_CONVERSATION_ID`, and nothing else. */
const ONLY_THE_ID = 'Antigravity CLI tells only sessionId via ANTIGRAVITY_CONVERSATION_ID: no projectDir, startedAs, sessionKind, or forcedEffort';

const launcherWorld: LauncherWorld = {
  env: (identity) => (identity.sessionId === undefined ? {} : { [AGENT_MARK]: identity.sessionId }),
  sessionProcess: { name: 'agy.exe', commandLine: 'agy.exe --conversation 6f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5' },
  forkOf: (session) => `agy --fork ${session}`,
  backgroundJob: (session) => [{ name: 'agy', commandLine: `agy --job ${session}` }],
  places: { tab: {}, background: {}, elsewhere: {} },
};

const BOUND = [
  bind({
    contract: LAUNCHER_CONTRACT,
    make: () => ({ port: antigravitySessionLauncher, world: launcherWorld }),
    without: {
      'launcher.launch-args': "teamrig's launch settings file holds Claude Code keys (attribution, skillOverrides), not agy settings keys, so launchArgs passes nothing for settingsFile (sessions.open is partial)",
      'launcher.tells-identity': ONLY_THE_ID,
      'launcher.blank-tells-nothing': ONLY_THE_ID,
      'launcher.reads-fork': 'Antigravity CLI has no CLI fork subcommand',
      'launcher.reads-background-job': 'Antigravity CLI runs no background job host with a session id on its command line',
      'launcher.session-place': 'Antigravity CLI tells no start word or session kind in the environment',
    },
  }),
  bind({ contract: MODELS_CONTRACT, make: () => ({ port: hostModels, world: modelsWorld }) }),
  bind({ contract: STEPS_CONTRACT, make: () => ({ port: hostSteps, world: stepsWorld }) }),
];

/**
 * Every bound case of agy's launcher, models, and steps contracts runs here, whatever the OS a manifest's proofs name.
 */
describe('Antigravity CLI launcher, models, and steps contracts', () => {
  const suite = suiteOf({ side: 'host', declaration, bound: BOUND }, { os: 'windows', kit: CONTRACTS });

  for (const group of suite.groups) {
    describe(group.port, () => {
      for (const one of group.cases) {
        it(one.title, one.run);
      }
    });
  }

  it('picks launcher, models, and steps contracts as it ships with no launcher binding problems', () => {
    assert.deepEqual(
      suite.problems.filter((problem) => problem.includes('launcher')),
      [],
    );
    assert.deepEqual(
      suite.groups.map((group) => group.port),
      [LAUNCHER_CONTRACT.port, MODELS_CONTRACT.port, STEPS_CONTRACT.port],
    );
  });
});
