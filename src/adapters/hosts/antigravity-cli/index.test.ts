import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { API_VERSION, apiVersionNotice, hostAdapterProblems, hostDeclarationProblems, isUnsupported } from '../../../plugin-api/index.ts';
import { hostDeps } from '../../../testing/adapter-deps.ts';
import { declaration } from './declaration.ts';
import adapter from './index.ts';
import { hostModels } from './models.ts';
import { statusLine } from './status-line.ts';
import { hostSteps } from './steps.ts';

describe('the Antigravity CLI adapter', () => {
  it('declares a valid host for the plugin API of this teamrig', () => {
    assert.deepEqual(hostDeclarationProblems(declaration), []);
    assert.equal(declaration.id, 'antigravity-cli');
    assert.equal(declaration.name, 'Antigravity CLI');
    assert.equal(apiVersionNotice(declaration.apiVersion, API_VERSION), undefined);
  });

  it("Antigravity runs a hook's line under a shell, so the session's process is the host program above that shell (T6195)", () => {
    const { hooks } = adapter.create(hostDeps());
    assert.ok(!isUnsupported(hooks));
    assert.equal(hooks.hookParent, 'shell');
  });

  it('declares its own instruction file at any depth and its project folder anywhere as the repository paths that change a session (T3448)', () => {
    assert.deepEqual(declaration.repoGlobs, ['GEMINI.md', '**/.agents/**']);
  });

  it('enters through defineHost with filled hooks, toolCall, and paths ports', () => {
    assert.equal(adapter.declaration, declaration);
    assert.deepEqual(hostAdapterProblems(adapter), []);
    const ports = adapter.create(hostDeps());
    assert.deepEqual(Object.keys(ports), ['hooks', 'toolCall', 'transcripts', 'transcriptFiles', 'usage', 'statusLine', 'paths', 'secrets', 'permissions', 'plugin', 'launcher', 'models', 'steps', 'userHooks', 'pluginSkills', 'moveFiles', 'account']);
    assert.equal(isUnsupported(ports.account), true, 'agy has no command that reports its sign-in');
    assert.equal(isUnsupported(ports.hooks), false);
    assert.equal(isUnsupported(ports.toolCall), false);
    assert.equal(isUnsupported(ports.paths), false);
    assert.deepEqual(!isUnsupported(ports.secrets) && ports.secrets.secretFiles(), []);
    assert.equal(ports.statusLine, statusLine);
    assert.equal(isUnsupported(ports.transcripts), false);
    assert.equal(isUnsupported(ports.transcriptFiles), false);
    assert.equal(isUnsupported(ports.usage), false);
    assert.equal(!isUnsupported(ports.pluginSkills) && ports.pluginSkills.host, 'antigravity-cli');
    assert.equal(isUnsupported(ports.moveFiles), false);
    assert.equal(!isUnsupported(ports.moveFiles) && ports.moveFiles.folderName, undefined);
    assert.deepEqual(
      !isUnsupported(ports.moveFiles) && ports.moveFiles.folders({ userHome: '/people/sam', projects: new Map(), skillPrefixes: ['team-'] }),
      [{ kind: 'team-skill', project: undefined, folder: '/people/sam/.gemini/config/skills', namePrefixes: ['team-'] }],
    );
  });

  it('wires its models, steps, and session launcher ports', () => {
    const ports = adapter.create(hostDeps());
    assert.equal(ports.models, hostModels);
    assert.equal(ports.steps, hostSteps);
    assert.equal(isUnsupported(ports.launcher), false);
    assert.equal(!isUnsupported(ports.launcher) && ports.launcher.program, 'agy');
  });

  it('declares sessions.open, sessions.resume, sessions.identity, and sessions.process as partial, all with proofs', () => {
    for (const row of ['sessions.open', 'sessions.resume', 'sessions.identity', 'sessions.process'] as const) {
      const support = declaration.manifest[row];
      assert.equal(support.kind, 'partial', row);
      assert.ok(support.proofs.length > 0, row);
    }
  });

  it('sets every declared session mark in both recorded agy 1.5.8 hook and run_command environments', () => {
    // Names-only env vars added by standalone agy 1.5.8 in clean-env live runs (values omitted).
    const sessionStartHookVars = [
      'ANTIGRAVITY_CONVERSATION_ID',
      'PROMPT',
    ];
    const runCommandToolVars = [
      'ANTIGRAVITY_AGENT',
      'ANTIGRAVITY_AGENTAPI_EXE',
      'ANTIGRAVITY_APP_DATA_DIR',
      'ANTIGRAVITY_CONVERSATION_ID',
      'ANTIGRAVITY_CSRF_TOKEN',
      'ANTIGRAVITY_LS_ADDRESS',
      'ANTIGRAVITY_LS_VERSION',
      'ANTIGRAVITY_PROJECT_ID',
      'ANTIGRAVITY_SOURCE_METADATA',
      'ANTIGRAVITY_TRAJECTORY_ID',
    ];
    const marks = declaration.sessionVariables?.marks ?? [];
    assert.ok(marks.length > 0);
    for (const mark of marks) {
      assert.equal(sessionStartHookVars.includes(mark), true, `${mark} missing from recorded SessionStart hook env`);
      assert.equal(runCommandToolVars.includes(mark), true, `${mark} missing from recorded run_command tool env`);
    }
  });
});
