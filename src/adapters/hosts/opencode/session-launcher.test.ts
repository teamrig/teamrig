import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isUnsupported, type SessionStart } from '../../../plugin-api/index.ts';
import { CHILD_ENVIRONMENT } from './child-env.ts';
import { OpenCodeLaunchRefusedError, PROGRAM } from './launch-args.ts';
import { sessionLauncher } from './session-launcher.ts';

const NONE = { projectDir: undefined, startedAs: undefined, sessionKind: undefined, sessionId: undefined, forcedEffort: undefined };
const START: SessionStart = {
  name: 'lead',
  model: undefined,
  effort: 'high',
  resume: undefined,
  settingsFile: undefined,
  prompt: undefined,
  sandbox: undefined,
  approval: undefined,
  network: undefined,
  pinsInConfig: false,
  writeFolders: [],
};

describe("OpenCode's session launcher", () => {
  it("reads the session id from OPENCODE_SESSION_ID, trimmed, and tells none of the other identity parts", () => {
    assert.deepEqual(sessionLauncher({ OPENCODE_SESSION_ID: ' ses_1 ' }).identity(), { ...NONE, sessionId: 'ses_1' });
    assert.deepEqual(sessionLauncher({}).identity(), NONE);
    assert.deepEqual(sessionLauncher({ OPENCODE_SESSION_ID: ' ' }).identity(), NONE);
  });

  it("reads no other host's variables, nor OpenCode's shell-only marks as identity", () => {
    const env = { CLAUDE_CODE_SESSION_ID: 's-1', CODEX_THREAD_ID: 't-1', OPENCODE: '1', AI_AGENT: 'opencode', OPENCODE_TERMINAL: '1' };
    assert.deepEqual(sessionLauncher(env).identity(), NONE);
  });

  it("names OpenCode, its program and its session variables, and builds the wake unsupported", () => {
    const launcher = sessionLauncher({});
    assert.equal(launcher.programName, 'OpenCode');
    assert.equal(launcher.program, PROGRAM);
    assert.deepEqual(launcher.variables, { marks: ['AI_AGENT'], identity: ['OPENCODE_SESSION_ID'] });
    assert.equal(isUnsupported(launcher.wake), true);
  });

  it('starts OpenCode with no --auto, passes the prompt and resumes by --session', () => {
    const { launchArgs } = sessionLauncher({});
    assert.deepEqual(launchArgs(START), []);
    assert.deepEqual(launchArgs({ ...START, prompt: 'read the handover' }), ['--prompt', 'read the handover']);
    assert.deepEqual(launchArgs({ ...START, resume: 'ses_1' }), ['--session', 'ses_1']);
    for (const start of [START, { ...START, prompt: 'go', resume: 'ses_1' }, { ...START, model: 'opencode/model-one' }]) {
      assert.equal(launchArgs(start).includes('--auto'), false);
    }
  });

  it('starts the full TUI even when a model is set, passes no model flag, and refuses a session id that reads as a flag', () => {
    const { launchArgs } = sessionLauncher({});
    assert.deepEqual(launchArgs({ ...START, model: 'opencode/model-one' }), []);
    assert.deepEqual(launchArgs({ ...START, model: 'opencode/model-one', resume: 'ses_1', prompt: 'go' }), [
      '--session',
      'ses_1',
      '--prompt',
      'go',
    ]);
    for (const start of [START, { ...START, model: 'opencode/model-one', resume: 'ses_1', prompt: 'go' }]) {
      const args = launchArgs(start);
      assert.equal(args.includes('mini'), false);
      assert.equal(args.includes('--model'), false);
      assert.equal(args.includes('--auto'), false);
    }
    assert.throws(() => launchArgs({ ...START, resume: '--auto' }), OpenCodeLaunchRefusedError);
  });

  it('keeps every session variable from a child, parks the id and the mark, and holds no login variable', () => {
    assert.deepEqual(CHILD_ENVIRONMENT.session, ['OPENCODE', 'OPENCODE_SESSION_ID', 'OPENCODE_TERMINAL', 'AGENT', 'AI_AGENT']);
    assert.deepEqual(CHILD_ENVIRONMENT.parked, ['OPENCODE_SESSION_ID', 'AI_AGENT']);
    assert.deepEqual(CHILD_ENVIRONMENT.login, []);
    assert.equal(sessionLauncher({}).childEnv, CHILD_ENVIRONMENT);
  });

  it("tells OpenCode's own session process from its shared server, its shell helper and another program", () => {
    const { isSessionProcess } = sessionLauncher({});
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode.exe' }), true);
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode.exe run --standalone --session ses_1' }), true);
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode.exe --prompt go' }), true);
    assert.equal(isSessionProcess({ name: 'opencode', commandLine: 'opencode mini --session ses_1' }), true);
    assert.equal(isSessionProcess({ name: 'node', commandLine: 'node /usr/lib/node_modules/@opencode/cli/bin/opencode.js run' }), true);
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode.exe serve --service' }), false);
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: '"C:/Program Files/opencode/opencode.exe" serve --port 4096' }), false);
    assert.equal(isSessionProcess({ name: 'opencode', commandLine: 'opencode service start' }), false);
    assert.equal(isSessionProcess({ name: 'node', commandLine: 'node /usr/lib/node_modules/@opencode/cli/bin/opencode.js serve --service' }), false);
    assert.equal(isSessionProcess({ name: 'opencode-pty.exe', commandLine: 'opencode-pty.exe daemon' }), false);
    assert.equal(isSessionProcess({ name: 'explorer.exe', commandLine: 'explorer.exe' }), false);
    assert.equal(isSessionProcess({ name: 'node', commandLine: 'node server.js opencode.js' }), false);
  });

  it('reads a --fork of a named session from a command line, not a plain resume or a fork of another', () => {
    const { isForkOf, backgroundJobSession, sessionPlaceOf } = sessionLauncher({});
    assert.equal(isForkOf('opencode run --fork --session ses_1', 'ses_1'), true);
    assert.equal(isForkOf('opencode mini --fork -s=ses_1', 'ses_1'), true);
    assert.equal(isForkOf('opencode mini --fork --session ses_2', 'ses_1'), false);
    assert.equal(isForkOf('opencode --session ses_1', 'ses_1'), false);
    assert.equal(isForkOf('opencode run --fork "--session" "ses_x"', 'ses_x'), true);
    assert.equal(isForkOf('opencode run --fork "--session" "ses_x"', 'ses_1'), false);
    assert.equal(isForkOf('', 'ses_1'), false);
    assert.equal(backgroundJobSession([{ name: 'opencode.exe', commandLine: 'opencode run --session ses_1' }]), undefined);
    assert.equal(sessionPlaceOf({ startedAs: 'terminal', sessionKind: 'background' }), undefined);
  });
});
