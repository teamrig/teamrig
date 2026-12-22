import {
  bind,
  LAUNCHER_CONTRACT,
  MODELS_CONTRACT,
  PERMISSION_MODE_CONTRACT,
  PERMISSIONS_CONTRACT,
  SANDBOX_WRITER_CONTRACT,
  STEPS_CONTRACT,
  TRANSCRIPT_CONTRACT,
  TRANSCRIPT_FILES_CONTRACT,
  USAGE_CONTRACT,
  type LauncherWorld,
  type ModelsWorld,
  type PermissionModeWorld,
  type SandboxWriterWorld,
  type StepsWorld,
  type TranscriptFilesSubject,
  type TranscriptFilesWorld,
  type TranscriptWorld,
  type UsageWorld,
} from '../../../conformance/index.ts';
import { describeContracts } from '../../../testing/contracts.ts';
import { declaration } from './declaration.ts';
import { hookBridge } from './hook-bridge.ts';
import { hostModels } from './models.ts';
import { hostPaths } from './paths.ts';
import { opencodePermissions } from './permissions.ts';
import { opencodePermissionsWorld } from '../../../testing/opencode-permissions-world.ts';
import { sessionLauncher } from './session-launcher.ts';
import { hostSteps } from './steps.ts';
import { toolCallShape } from './tool-call.ts';
import { opencodeTranscriptReader } from './transcript.ts';
import { opencodeTranscriptFiles } from './transcript-files.ts';
import { opencodeUsageMeter } from './usage.ts';
import type { ProgramRequest, ProgramRunner, ProgramResult, TranscriptPlaces } from '../../../plugin-api/index.ts';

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

const NO_BYPASS = "OpenCode 2.5.1 has no config setting that turns every prompt off; --auto is a CLI flag teamrig's launcher never passes";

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

/** OpenCode's event lines (`text`, `tool_use`, `step_finish`), the lines `opencodeTranscriptReader.entry()` reads. */
const transcriptWorld: TranscriptWorld = {
  // An event line has no prompt input; the person's prompt is read from the export's user message by parseExport.
  prompt: (text) => JSON.stringify({ type: 'text', sessionID: 'ses_probe', timestamp: 1, part: { id: 'p1', type: 'text', text } }),
  // One event line carries either a text or a call, never both in one reply; parseExport reads both from an assistant message.
  reply: ({ text }) => JSON.stringify({ type: 'text', sessionID: 'ses_probe', timestamp: 2, part: { id: 'p2', type: 'text', text } }),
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
  torn: () => '{"type":"text","sessionID":"ses_probe"',
  planned: (slug) => JSON.stringify({ type: 'plan', slug }),
};

const NO_MODE = 'OpenCode hook inputs carry no permission mode: its permissions are evaluated separately';

/** OpenCode's status input tells no plan window: it has no status-line command. */
const usageWorld: UsageWorld = { status: () => JSON.stringify({ rate_limits: { seven_day: { used_percentage: 50, resets_at: 1 } } }) };

const BLANK_PLACES: TranscriptPlaces = {
  entries: async () => [],
  changedAt: async () => undefined,
  read: async () => new Uint8Array(),
};

/** A session whose export grows when the world writes more messages; the port runs a fake OpenCode CLI over it. */
function transcriptFilesSubject(): TranscriptFilesSubject {
  let messages: readonly string[] = [];
  let updated = 100;
  const program = 'opencode';
  const run: ProgramRunner = async (request: ProgramRequest): Promise<ProgramResult> => {
    expectProgram(program, request.program);
    const result = (stdout: string): ProgramResult => ({ end: { kind: 'exited', code: 0 }, stdout, stderr: '' });
    if (request.args[0] === 'session' && request.args[1] === 'list') {
      return result(JSON.stringify([{ id: 'ses_probe', updated, created: 1, projectId: 'project', directory: '/project/app' }]));
    }
    if (request.args[0] === 'session' && request.args[1] === 'export') {
      return result(
        JSON.stringify({
          info: { id: 'ses_probe', time: { created: 1, updated }, location: { directory: '/project/app' } },
          messages: messages.map((text, index) => ({ id: `m${index}`, time: { created: index + 1 }, type: 'user', text, files: [] })),
        }),
      );
    }
    throw new Error(`unexpected OpenCode arguments ${request.args.join(' ')}`);
  };
  const world: TranscriptFilesWorld = {
    places: BLANK_PLACES,
    userHome: '/u',
    session: 'ses_probe',
    write: (next) => {
      messages = next;
      updated += 100;
    },
  };
  return { port: opencodeTranscriptFiles({ run, platform: 'linux' }), world };
}

function expectProgram(expected: string, actual: string): void {
  if (expected !== actual) {
    throw new Error(`expected program ${expected}, got ${actual}`);
  }
}

/** A hook input the shim sees for `tool.execute.before`; OpenCode does not put a permission mode in its payload. */
const modeInput = (extra: Readonly<Record<string, unknown>> = {}) =>
  JSON.stringify({ __teamrig_host: 'tool.execute.before', sessionID: 'ses_probe', tool: 'read', input: {}, ...extra });

const permissionModeWorld: PermissionModeWorld = {
  // The mode is a placeholder for the two left-out cases: OpenCode's input itself carries none, so untold runs below.
  recorded: [{ input: modeInput(), mode: 'ask' }],
  withWord: (word) => modeInput({ mode: word }),
  withoutMode: () => modeInput(),
};

const BOUND = [
  bind({
    contract: PERMISSION_MODE_CONTRACT,
    make: () => ({ port: hookBridge(toolCallShape('linux')), world: permissionModeWorld }),
    without: {
      'permission-mode.reads-recorded': NO_MODE,
      'permission-mode.exact-words': NO_MODE,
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
    contract: PERMISSIONS_CONTRACT,
    make: () => ({ port: opencodePermissions({ env: {}, platform: 'linux' }, hostPaths({}, 'linux')), world: opencodePermissionsWorld }),
    without: { 'permissions.names-bypass': NO_BYPASS },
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
    contract: TRANSCRIPT_FILES_CONTRACT,
    make: () => transcriptFilesSubject(),
  }),
  bind({
    contract: USAGE_CONTRACT,
    make: () => ({ port: opencodeUsageMeter, world: usageWorld }),
    without: {
      'usage.week-read': 'OpenCode has no status-line command or plan reading, so a status input never tells a week window',
      'usage.five-hour-read': 'OpenCode has no status-line command or plan reading, so a status input never tells a five-hour window',
    },
  }),
  bind({
    contract: TRANSCRIPT_CONTRACT,
    make: () => ({ port: opencodeTranscriptReader, world: transcriptWorld }),
    without: {
      'transcript.typed-prompt': "an OpenCode event line carries no prompt input: the person's prompt is read from the export's user message by parseExport",
      'transcript.helper-prompt': 'an OpenCode event line has no helper thread: a child session is a separate export with parentID on its info',
      'transcript.reply-with-call': 'an OpenCode event line is one text or one call result, never a reply holding both: the export assistant message holds both and parseExport reads it',
      'transcript.person-title': 'OpenCode export carries only info.title, not whether the person named the session',
      'transcript.only-named-kinds': 'an OpenCode event line carries no prompt input to filter as an input; the export reader covers prompts',
      'transcript.last-plan-slug': 'OpenCode files no plan under a name: its plan stays in the conversation',
    },
  }),
];

describeContracts({ side: 'host', declaration, bound: BOUND });

