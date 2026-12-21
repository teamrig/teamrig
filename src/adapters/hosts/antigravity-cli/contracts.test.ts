import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  bind,
  CONTRACTS,
  LAUNCHER_CONTRACT,
  MODELS_CONTRACT,
  STEPS_CONTRACT,
  TRANSCRIPT_CONTRACT,
  type LauncherWorld,
  type ModelsWorld,
  type StepsWorld,
  type TranscriptWorld,
} from '../../../conformance/index.ts';
import { suiteOf } from '../../../testing/contracts.ts';
import { AGENT_MARK } from './child-env.ts';
import { declaration } from './declaration.ts';
import { hostModels } from './models.ts';
import { antigravitySessionLauncher } from './session-launcher.ts';
import { hostSteps } from './steps.ts';
import { antigravityTranscriptReader } from './transcript.ts';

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

const transcriptWorld: TranscriptWorld = {
  prompt: (text) => JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-19T10:00:00Z', content: text }),
  reply: ({ text, call }) =>
    JSON.stringify({
      step_index: 1,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-19T10:00:01Z',
      content: text,
      tool_calls: [{ name: call.name, args: {} }],
    }),
  result: (_call, text) => JSON.stringify({ step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-19T10:00:02Z', content: text }),
  title: (text) => JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: text }),
  unknown: () => JSON.stringify({ step_index: 3, type: 'SYSTEM_EVENT' }),
  torn: () => '{"step_index":0,"type":"USER_INPUT"',
  planned: (slug) => JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: slug }),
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
  bind({
    contract: TRANSCRIPT_CONTRACT,
    make: () => ({ port: antigravityTranscriptReader, world: transcriptWorld }),
    without: {
      'transcript.helper-prompt': 'Antigravity CLI transcript_full.jsonl has no helper thread marker yet (budget.helper-weight is unsupported)',
      'transcript.reply-with-call': 'Antigravity CLI tool_calls carry no call id field, so calls are numbered by step_index:index (sessions.turn-end is partial)',
      'transcript.call-result': 'Antigravity CLI GENERIC tool result lines carry no tool call id (sessions.carry is unsupported)',
      'transcript.failed-result': 'Antigravity CLI GENERIC tool result lines carry no tool call id or failure flag (sessions.carry is unsupported)',
      'transcript.person-title': 'Antigravity CLI writes no title line into transcript_full.jsonl (tabs.title-status is unsupported)',
      'transcript.last-plan-slug': 'Antigravity CLI files no plan slug in transcript_full.jsonl (sessions.carry is unsupported)',
    },
  }),
];

/**
 * Every bound case of agy's launcher, models, steps, and transcript contracts runs here, whatever the OS a manifest's proofs name.
 */
describe('Antigravity CLI launcher, models, steps, and transcript contracts', () => {
  const suite = suiteOf({ side: 'host', declaration, bound: BOUND }, { os: 'windows', kit: CONTRACTS });

  for (const group of suite.groups) {
    describe(group.port, () => {
      for (const one of group.cases) {
        it(one.title, one.run);
      }
    });
  }

  it('picks launcher, models, steps, and transcript contracts as it ships with no binding problems for them', () => {
    assert.deepEqual(
      suite.problems.filter((problem) => problem.includes('launcher') || problem.includes('transcript.')),
      [],
    );
    assert.deepEqual(
      suite.groups.map((group) => group.port),
      [LAUNCHER_CONTRACT.port, MODELS_CONTRACT.port, STEPS_CONTRACT.port, TRANSCRIPT_CONTRACT.port],
    );
  });
});
