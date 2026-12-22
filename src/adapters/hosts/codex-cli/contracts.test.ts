import type { TranscriptFilesWorld } from '../../../conformance/index.ts';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  bind,
  CONTRACTS,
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
  type PermissionsWorld,
  type SandboxWriterWorld,
  type StepsWorld,
  type TranscriptWorld,
  type UsageWorld,
} from '../../../conformance/index.ts';
import { isStringArray, type HostDeclaration } from '../../../plugin-api/index.ts';
import { describeContracts, suiteOf, type ContractsOf } from '../../../testing/contracts.ts';
import { SUPPORTED } from '../../../testing/manifests.ts';
import { declaration } from './declaration.ts';
import { hookBridge } from './hook-bridge.ts';
import { hostModels } from './models.ts';
import { codexPermissions } from './permissions.ts';
import { sessionLauncher } from './session-launcher.ts';
import { AGENT_MARK } from './session-variables.ts';
import { hostSteps } from './steps.ts';
import { codexReads } from './testing/codex-reading.ts';
import { SOURCE_BUILT_HOOK_INPUTS } from './testing/hook-inputs.ts';
import { functionCallLine, messageLine, sessionMetaLine, shellOutputLine } from './testing/rollout-lines.ts';
import { toolCallShape } from './tool-call.ts';
import { transcriptReader } from './transcript.ts';
import { codexTranscriptFiles as transcriptFiles } from './transcript-files.ts';
import { usageMeter } from './usage.ts';

/**
 * The rollout lines Codex CLI writes for what a transcript case names, built from its source (T6245 records them).
 * Codex writes a reply's text and each call as lines of their own, so a reply that calls a tool is its call's line.
 */
const transcriptWorld: TranscriptWorld = {
  prompt: (text) => messageLine('user', [text]),
  reply: ({ call }) => functionCallLine(call.id, call.name, {}),
  result: (call, text, failed) => shellOutputLine(call, text, failed ? 1 : 0),
  title: (text) => messageLine('user', [text]),
  unknown: () => sessionMetaLine(SESSION),
  torn: () => messageLine('user', ['a prompt the write never finished']).slice(0, 40),
  planned: () => messageLine('user', ['go on']),
};

/** A Codex CLI conversation id, as `CODEX_THREAD_ID` and `codex resume` carry it. */
const SESSION = '019a2b3c-4d5e-7f60-8a9b-0c1d2e3f4a5b';

/**
 * Codex CLI hands no status input with rate windows (its week is read from the rollouts), so every window the case
 * names is left out of what it hands.
 */
const usageWorld: UsageWorld = { status: () => '{}' };

/**
 * Codex CLI's environment for a run: only the session's id, under its mark. It tells no start folder, start word,
 * kind or forced effort, so a case telling those gets nothing for them.
 */
const launcherWorld: LauncherWorld = {
  env: ({ sessionId }) => (sessionId === undefined ? {} : { [AGENT_MARK]: sessionId }),
  sessionProcess: { name: 'codex.exe', commandLine: `codex resume ${SESSION}` },
  forkOf: (session) => `codex fork ${session}`,
  backgroundJob: () => [{ name: 'codex.exe', commandLine: 'codex' }],
  places: { tab: {}, background: {}, elsewhere: {} },
};

/**
 * Codex CLI's hook inputs as its source builds them: every one carrying `permission_mode` was built in its default
 * mode, and its session end carries none.
 */
const permissionModeWorld: PermissionModeWorld = {
  recorded: Object.values(SOURCE_BUILT_HOOK_INPUTS)
    .filter(({ input }) => 'permission_mode' in input && typeof input.permission_mode === 'string')
    .map(({ input }) => ({ input: JSON.stringify(input), mode: 'ask' })),
  withWord: (word) => JSON.stringify({ ...SOURCE_BUILT_HOOK_INPUTS.preToolUseShell.input, permission_mode: word }),
  withoutMode: () => JSON.stringify(SOURCE_BUILT_HOOK_INPUTS.sessionEnd.input),
};

/** Codex CLI's shell call as its source builds one, and its reading of a reply: `updatedInput` on an allow runs, a deny refuses. */
const sandboxWriterWorld: SandboxWriterWorld = {
  shellStart: (command, id, session) => JSON.stringify({ ...SOURCE_BUILT_HOOK_INPUTS.preToolUseShell.input, tool_input: { command }, tool_use_id: id, session_id: session }),
  ranInput: (reply) => {
    const input = codexReads('PreToolUse', reply).rewrite;
    return typeof input === 'object' && input !== null && !Array.isArray(input) ? Object.fromEntries(Object.entries(input)) : undefined;
  },
  refused: (reply) => codexReads('PreToolUse', reply).refused !== undefined,
};

/**
 * teamrig's rules file on Codex CLI, as its document parses it: the allow and forbidden rules as lists. It holds no
 * bypass (that is config.toml) and no routes (Codex has no such setting).
 */
const permissionsWorld: PermissionsWorld = {
  settings: ({ allow, deny }) => ({ allow: [...(allow ?? [])], deny: [...(deny ?? [])] }),
  allowOf: (settings) => {
    const allow = settings['allow'];
    return isStringArray(allow) ? allow : undefined;
  },
  routes: () => ({ allow: [], deny: [] }),
  routesOf: () => undefined,
  /** The person's own approvals sit in `default.rules`, which teamrig never rewrites. */
  allowRules: undefined,
  /** A forbidden rule on the command, as teamrig's own file would hold it (T6903). */
  blocking: (command) => ({ allow: [], deny: [command] }),
};

/** Two models Codex CLI lists, and one of another provider's that it cannot place. */
const modelsWorld: ModelsWorld = { model: 'gpt-6-luna', otherModel: 'gpt-5.6-terra', unplaced: 'llama3.2:3b' };

/** A Codex CLI session and teamrig's plugin from its own marketplace. */
const stepsWorld: StepsWorld = { session: SESSION, plugin: 'teamrig', marketplace: 'teamrig' };

/** Why a route case is left out: `permissions.auto-mode-routes` is unsupported on Codex CLI. */
const NO_ROUTES = 'Codex CLI has no setting of routes its automatic approval reads';

/** What Codex CLI tells of a run: its session's id under its mark, and nothing else (`sessions.identity` is partial). */
const ONLY_THE_ID = "Codex CLI tells only the session's id, by its mark: no start folder, start word, kind or forced effort";

const filesWorld: TranscriptFilesWorld = {
  places: { entries: async () => [], changedAt: async () => undefined, read: async () => new Uint8Array() },
  userHome: '/u',
  session: 'session-one',
  write: () => undefined,
};

/**
 * The ports Codex CLI has built, each bound to its contract, so a manifest row turned on runs its cases. A launcher
 * case for what Codex does not tell is left out, its row partial and naming what is missing.
 */
const BOUND = [
  bind({ contract: USAGE_CONTRACT, make: () => ({ port: usageMeter, world: usageWorld }) }),
  bind({
    contract: TRANSCRIPT_FILES_CONTRACT,
    make: () => ({ port: transcriptFiles({}, 'linux'), world: filesWorld }),
  }),
  bind({
    contract: TRANSCRIPT_CONTRACT,
    make: () => ({ port: transcriptReader, world: transcriptWorld }),
    without: {
      'transcript.helper-prompt': "a Codex CLI helper writes a rollout of its own, and no line marks its thread: the rollout's session_meta tells it",
      'transcript.reply-with-call': "Codex CLI writes a reply's text and each call it makes as lines of their own; the reader's spec reads each",
      'transcript.person-title': 'Codex CLI writes no title line into a rollout',
      'transcript.last-plan-slug': 'Codex CLI files no plan under a name: its plan tool keeps the plan in the conversation',
    },
  }),
  bind({
    contract: LAUNCHER_CONTRACT,
    make: () => ({ port: (env) => sessionLauncher(env, 'linux'), world: launcherWorld }),
    without: {
      'launcher.tells-identity': ONLY_THE_ID,
      'launcher.blank-tells-nothing': ONLY_THE_ID,
      'launcher.names-variables': 'the mark CODEX_THREAD_ID is the only variable Codex CLI tells a run by; it names no identity variable',
      'launcher.session-place': 'Codex CLI tells nothing of where a run started, so no place is read',
      'launcher.reads-background-job': 'Codex CLI starts a background job with no session on its command line',
      'launcher.launch-args': "Codex CLI has no flag for a settings file over the person's own, so a start passes none (sessions.open is partial)",
    },
  }),
  bind({ contract: MODELS_CONTRACT, make: () => ({ port: hostModels, world: modelsWorld }) }),
  bind({ contract: STEPS_CONTRACT, make: () => ({ port: hostSteps, world: stepsWorld }) }),
  bind({ contract: PERMISSION_MODE_CONTRACT, make: () => ({ port: hookBridge(toolCallShape('win32')), world: permissionModeWorld }) }),
  bind({ contract: SANDBOX_WRITER_CONTRACT, make: () => ({ port: hookBridge(toolCallShape('win32')), world: sandboxWriterWorld }) }),
  bind({
    contract: PERMISSIONS_CONTRACT,
    make: () => ({ port: codexPermissions({}, 'linux'), world: permissionsWorld }),
    without: {
      'permissions.names-bypass': "Codex CLI's bypass is approval_policy in config.toml, which teamrig's rules file never holds; the port's bypassFiles reads it instead (T6163)",
      'permissions.installs-routes': NO_ROUTES,
      'permissions.keeps-other-routes': NO_ROUTES,
      'permissions.uninstall-leaves-none': NO_ROUTES,
    },
  }),
];

describeContracts({ side: 'host', declaration, bound: BOUND });

/** Codex CLI's declaration with these rows claimed, every other row as it ships. */
function claiming(...features: readonly (keyof HostDeclaration['manifest'])[]): ContractsOf {
  const manifest = { ...declaration.manifest, ...Object.fromEntries(features.map((feature) => [feature, SUPPORTED])) };
  return { side: 'host', declaration: { ...declaration, manifest }, bound: BOUND };
}

describe('Codex CLI as it ships', () => {
  const suite = suiteOf({ side: 'host', declaration, bound: BOUND }, { os: 'windows', kit: CONTRACTS });

  it('runs the usage cases, the transcript cases its claimed rows name, the launcher cases of what it tells, the models, steps, permission-mode, sandbox-writer and permissions cases but routes, with nothing its bindings break (T5559, T5082, T6144, T6195)', () => {
    assert.deepEqual(suite.problems, []);
    const [usage, , transcript, launcher, models, steps] = suite.groups;
    assert.deepEqual(
      suite.groups.map((group) => group.port),
      ['usage', 'transcript-files', 'transcript', 'launcher', 'models', 'steps', 'permission-mode', 'sandbox-writer', 'permissions'],
    );
    assert.ok(usage !== undefined && usage.cases.length > 0);
    assert.deepEqual(
      transcript?.cases.map((one) => one.id),
      ['transcript.typed-prompt', 'transcript.only-named-kinds', 'transcript.torn-line-unread', 'transcript.blank-line-none', 'transcript.unknown-line-other'],
    );
    assert.deepEqual(
      launcher?.cases.map((one) => one.id),
      ['launcher.names-program', 'launcher.restrictions', 'launcher.session-process', 'launcher.reads-fork'],
    );
    assert.deepEqual(
      models?.cases.map((one) => one.id),
      ['models.names', 'models.lead-default', 'models.other-model', 'models.switch-steps', 'models.ladder', 'models.routing-overrides'],
    );
    assert.deepEqual(
      steps?.cases.map((one) => one.id),
      ['steps.terminal'],
    );
  });

  it('may not leave the launch-args case out once sessions.open is claimed supported', () => {
    const problems = suiteOf(claiming('sessions.open'), { os: 'windows', kit: CONTRACTS }).problems;
    assert.ok(problems.includes('launcher.launch-args cannot be left out: the manifest says sessions.open is supported'), JSON.stringify(problems));
  });

  it('may not leave a launcher case out once its row is claimed supported', () => {
    const problems = suiteOf(claiming('sessions.identity', 'sessions.process'), { os: 'windows', kit: CONTRACTS }).problems;
    assert.deepEqual(
      problems.filter((problem) => problem.includes('cannot be left out')),
      [
        'launcher.tells-identity cannot be left out: the manifest says sessions.identity is supported',
        'launcher.blank-tells-nothing cannot be left out: the manifest says sessions.identity is supported',
        'launcher.names-variables cannot be left out: the manifest says sessions.identity is supported',
        'launcher.session-place cannot be left out: the manifest says sessions.identity is supported',
        'launcher.reads-background-job cannot be left out: the manifest says sessions.process is supported',
      ],
    );
  });
});

describe('Codex CLI with the transcript rows claimed (T6195)', () => {
  const claimed = suiteOf(claiming('sessions.turn-end', 'sessions.carry', 'tabs.title-status', 'budget.helper-weight'), { os: 'windows', kit: CONTRACTS });
  const transcript = claimed.groups.find((group) => group.port === 'transcript');

  it('passes every transcript case it runs', async () => {
    assert.deepEqual(
      transcript?.cases.map((one) => one.id),
      ['transcript.typed-prompt', 'transcript.call-result', 'transcript.failed-result', 'transcript.only-named-kinds', 'transcript.torn-line-unread', 'transcript.blank-line-none', 'transcript.unknown-line-other'],
    );
    for (const one of transcript?.cases ?? []) {
      await one.run();
    }
  });

  it('may not claim those rows while it leaves a case of theirs out', () => {
    assert.deepEqual(
      claimed.problems.filter((problem) => problem.startsWith('transcript.')),
      [
        'transcript.helper-prompt cannot be left out: the manifest says budget.helper-weight is supported',
        'transcript.helper-prompt cannot be left out: the manifest says tabs.title-status is supported',
        'transcript.reply-with-call cannot be left out: the manifest says sessions.turn-end is supported',
        'transcript.reply-with-call cannot be left out: the manifest says sessions.carry is supported',
        'transcript.person-title cannot be left out: the manifest says tabs.title-status is supported',
        'transcript.last-plan-slug cannot be left out: the manifest says sessions.carry is supported',
      ],
    );
  });
});

describe('Codex CLI with a row claimed that no bound port holds', () => {
  it('fails the claim, so turning a row on needs its port bound first', () => {
    const suite = suiteOf({ ...claiming('budget.usage'), bound: [] }, { os: 'windows', kit: CONTRACTS });
    assert.notDeepEqual(suite.problems, []);
  });
});
