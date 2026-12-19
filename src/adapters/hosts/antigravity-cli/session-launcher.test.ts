import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isUnsupported } from '../../../plugin-api/index.ts';
import { AGENT_MARK, CHILD_ENVIRONMENT } from './child-env.ts';
import { declaration } from './declaration.ts';
import { launchArgs, PROGRAM, RESTRICTIONS } from './launch-args.ts';
import { antigravitySessionLauncher } from './session-launcher.ts';
import { backgroundJobSession, isAntigravitySessionProcess, isForkOf, sessionPlaceOf } from './session-process.ts';

const NONE = { projectDir: undefined, startedAs: undefined, sessionKind: undefined, sessionId: undefined, forcedEffort: undefined };

describe("Antigravity CLI's session launcher", () => {
  it("reads the conversation id, trimmed, from ANTIGRAVITY_CONVERSATION_ID and nothing else", () => {
    assert.deepEqual(antigravitySessionLauncher({ [AGENT_MARK]: ' conv-1 ' }).identity(), { ...NONE, sessionId: 'conv-1' });
  });

  it('tells nothing of a run no Antigravity session started, and reads a blank id as none', () => {
    assert.deepEqual(antigravitySessionLauncher({}).identity(), NONE);
    assert.deepEqual(antigravitySessionLauncher({ [AGENT_MARK]: '  \t ' }).identity(), NONE);
  });

  it("reads no other host's variables", () => {
    const env = { CLAUDE_PROJECT_DIR: '/work/app', CLAUDE_CODE_SESSION_ID: 's-1', CODEX_THREAD_ID: 't-1', PWD: '/tmp' };
    assert.deepEqual(antigravitySessionLauncher(env).identity(), NONE);
  });

  it("names the program, launchArgs, session variables, and childEnv from its declaration", () => {
    const launcher = antigravitySessionLauncher({});
    assert.equal(launcher.programName, 'Antigravity CLI');
    assert.equal(launcher.program, PROGRAM);
    assert.equal(launcher.launchArgs, launchArgs);
    assert.equal(launcher.restrictions, RESTRICTIONS);
    assert.equal(launcher.variables, declaration.sessionVariables);
    assert.equal(launcher.childEnv, CHILD_ENVIRONMENT);
    assert.equal(launcher.isSessionProcess, isAntigravitySessionProcess);
    assert.equal(launcher.isForkOf, isForkOf);
    assert.equal(launcher.backgroundJobSession, backgroundJobSession);
    assert.equal(launcher.sessionPlaceOf, sessionPlaceOf);
    assert.equal(isUnsupported(launcher.wake), true);
  });

  it('strips Antigravity session env vars from children and parks only the conversation id', () => {
    const { childEnv } = antigravitySessionLauncher({});
    assert.ok(childEnv.session.includes('ANTIGRAVITY_CONVERSATION_ID'));
    assert.ok(childEnv.session.includes('ANTIGRAVITY_CSRF_TOKEN'));
    assert.deepEqual(childEnv.parked, ['ANTIGRAVITY_CONVERSATION_ID']);
    assert.ok(childEnv.parked.every((name) => childEnv.session.includes(name)));
    assert.deepEqual(childEnv.login, []);
  });

  it('matches plain and flagged interactive agy starts and rejects non-session subcommands, daemons, and other programs', () => {
    const { isSessionProcess } = antigravitySessionLauncher({});
    assert.equal(isSessionProcess({ name: 'agy', commandLine: 'agy' }), true);
    assert.equal(isSessionProcess({ name: 'agy', commandLine: 'agy --model gemini-4-neon --conversation conv-1' }), true);
    assert.equal(isSessionProcess({ name: 'agy.exe', commandLine: '"C:\\Program Files\\agy\\agy.exe" --effort low' }), true);
    assert.equal(isSessionProcess({ name: 'agy.exe', commandLine: "'/opt/agy/agy' --prompt-interactive hi" }), true);
    assert.equal(isSessionProcess({ name: 'agy.exe', commandLine: '' }), true);
    assert.equal(isSessionProcess({ name: 'AGY.EXE', commandLine: 'AGY.EXE' }), true);
    assert.equal(isSessionProcess({ name: 'agy.exe', commandLine: 'agy.exe remote-control start' }), false);
    assert.equal(isSessionProcess({ name: 'agy', commandLine: 'agy remote-control' }), false);
    assert.equal(isSessionProcess({ name: 'agy.exe', commandLine: '"C:\\Program Files\\agy\\agy.exe" mic-serve' }), false);
    assert.equal(isSessionProcess({ name: 'agy', commandLine: 'agy acp' }), false);
    assert.equal(isSessionProcess({ name: 'agy', commandLine: 'agy update' }), false);
    assert.equal(isSessionProcess({ name: 'agy', commandLine: 'agy models' }), false);
    assert.equal(isSessionProcess({ name: 'claude.exe', commandLine: '' }), false);
    assert.equal(isSessionProcess({ name: 'node', commandLine: 'node agy.js' }), false);
    assert.equal(isSessionProcess({ name: 'myagy.exe', commandLine: '' }), false);
  });

  it('reports no fork, no background-job session, and no session place', () => {
    const launcher = antigravitySessionLauncher({});
    assert.equal(launcher.isForkOf('agy --conversation conv-1', 'conv-1'), false);
    assert.equal(launcher.backgroundJobSession([{ name: 'agy', commandLine: 'agy --conversation conv-1' }]), undefined);
    assert.equal(launcher.sessionPlaceOf({ startedAs: undefined, sessionKind: undefined }), undefined);
  });
});
