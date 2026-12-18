import {
  bind,
  LAUNCHER_CONTRACT,
  MODELS_CONTRACT,
  PERMISSION_MODE_CONTRACT,
  SANDBOX_WRITER_CONTRACT,
  STEPS_CONTRACT,
  TRANSCRIPT_CONTRACT,
  type LauncherWorld,
  type ModelsWorld,
  type PermissionModeWorld,
  type SandboxWriterWorld,
  type StepsWorld,
  type TranscriptWorld,
} from '../../../conformance/index.ts';
import { describeContracts } from '../../../testing/contracts.ts';
import { declaration } from './declaration.ts';
import { hookBridge } from './hook-bridge.ts';
import { hostModels } from './models.ts';
import { sessionLauncher } from './session-launcher.ts';
import { hostSteps } from './steps.ts';
import { toolCallShape } from './tool-call.ts';
import { opencodeTranscriptReader } from './transcript.ts';

/**
 * The sandbox writer needs a rewritten tool input, which OpenCode's bridge does not claim until slice 3 proves it. Every
 * case is left out with that reason, as `hooks.sandbox-writer` stays partial.
 */
const world: SandboxWriterWorld = {
  shellStart: () => '{}',
  ranInput: () => undefined,
  refused: () => true,
};

const NOT_YET = 'the OpenCode bridge does not claim a rewritten tool input until slice 3 proves the host runs one';

/** OpenCode tells a run only its session id, by `OPENCODE_SESSION_ID`, and nothing else of its identity. */
const launcherWorld: LauncherWorld = {
  env: ({ sessionId }) => (sessionId === undefined ? {} : { OPENCODE_SESSION_ID: sessionId }),
  sessionProcess: { name: 'opencode.exe', commandLine: 'opencode' },
  forkOf: (session) => `opencode run --fork --session ${session}`,
  backgroundJob: (session) => [{ name: 'opencode.exe', commandLine: `opencode run --session ${session}` }],
  places: { tab: {}, background: {}, elsewhere: {} },
};

const ONLY_THE_ID = "OpenCode tells only the session's id, by OPENCODE_SESSION_ID: no start folder, start word, kind or forced effort";

/** One model line OpenCode lists, a second, and a name with no provider it cannot place. */
const modelsWorld: ModelsWorld = { model: 'opencode/model-one', otherModel: 'opencode/model-two', unplaced: 'model-unknown' };

/** An OpenCode session id and teamrig's plugin as its own package. */
const stepsWorld: StepsWorld = { session: 'ses_probe', plugin: 'teamrig', marketplace: 'teamrig' };

/** OpenCode's export messages and run-json event lines, as `opencodeTranscriptReader` reads them. */
const transcriptWorld: TranscriptWorld = {
  prompt: (text) =>
    JSON.stringify({ type: 'user', id: 'msg_u1', time: { created: 1 }, text, files: [] }),
  reply: ({ text, call }) =>
    JSON.stringify({
      type: 'assistant',
      id: 'msg_a1',
      time: { created: 2 },
      content: [
        { type: 'text', text },
        { type: 'tool', id: call.id, name: call.name, state: { status: 'pending', input: {} } },
      ],
      tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
    }),
  result: (call, text, failed) =>
    JSON.stringify({
      type: 'tool_use',
      sessionID: 'ses_probe',
      timestamp: 3,
      part: {
        type: 'tool',
        id: call,
        tool: 'read',
        state: failed
          ? { status: 'error', input: {}, error: { type: 'tool.execution', message: text } }
          : { status: 'completed', input: {}, content: [{ type: 'text', text }] },
      },
    }),
  title: (text) => JSON.stringify({ type: 'title', text }),
  unknown: () => JSON.stringify({ type: 'mystery' }),
  torn: () => '{"type":"assistant","id":"msg_a1"',
  planned: (slug) => JSON.stringify({ type: 'plan', slug }),
};

const NO_MODE = 'OpenCode hook inputs carry no permission mode: its permissions are evaluated separately';

const permissionModeWorld: PermissionModeWorld = {
  recorded: [{ input: JSON.stringify({ sessionID: 'ses_probe', tool: 'read', input: {} }), mode: 'ask' }],
  withWord: (word) => JSON.stringify({ sessionID: 'ses_probe', tool: 'read', input: {}, mode: word }),
  withoutMode: () => JSON.stringify({ sessionID: 'ses_probe', tool: 'read', input: {} }),
};

const BOUND = [
  bind({
    contract: PERMISSION_MODE_CONTRACT,
    make: () => ({ port: hookBridge(toolCallShape('linux')), world: permissionModeWorld }),
    without: {
      'permission-mode.reads-recorded': NO_MODE,
      'permission-mode.exact-words': NO_MODE,
      'permission-mode.untold': NO_MODE,
    },
  }),
  bind({
    contract: SANDBOX_WRITER_CONTRACT,
    make: () => ({ port: hookBridge(toolCallShape('linux')), world }),
    without: {
      'sandbox-writer.declares-rewrite': NOT_YET,
      'sandbox-writer.call-id': NOT_YET,
      'sandbox-writer.session': NOT_YET,
      'sandbox-writer.runs-rewrite': NOT_YET,
      'sandbox-writer.refuses': NOT_YET,
    },
  }),
  bind({
    contract: LAUNCHER_CONTRACT,
    make: () => ({ port: (env) => sessionLauncher(env), world: launcherWorld }),
    without: {
      'launcher.tells-identity': ONLY_THE_ID,
      'launcher.blank-tells-nothing': ONLY_THE_ID,
      'launcher.launch-args': 'OpenCode has no effort, settings-file or title flag on its launch line (sessions.open is partial)',
      'launcher.reads-background-job': 'OpenCode has one shared server and no background job host of its own (sessions.process is partial)',
      'launcher.session-place': 'OpenCode tells no start word or session kind, so no place is read',
    },
  }),
  bind({
    contract: MODELS_CONTRACT,
    make: () => ({ port: hostModels, world: modelsWorld }),
    without: {
      'models.lead-default': 'OpenCode has no single model family across providers: the adapter pins no lead model (sessions.open is partial)',
    },
  }),
  bind({ contract: STEPS_CONTRACT, make: () => ({ port: hostSteps('linux'), world: stepsWorld }) }),
  bind({
    contract: TRANSCRIPT_CONTRACT,
    make: () => ({ port: opencodeTranscriptReader, world: transcriptWorld }),
    without: {
      'transcript.helper-prompt': 'an OpenCode child session is a separate export with parentID on its info, not a helper mark on a message line',
      'transcript.person-title': 'OpenCode export carries only info.title, not whether the person named the session',
      'transcript.last-plan-slug': 'OpenCode files no plan under a name: its plan stays in the conversation',
    },
  }),
];

describeContracts({ side: 'host', declaration, bound: BOUND });
