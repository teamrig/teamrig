import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { API_VERSION, apiVersionNotice, featuresOf, hostAdapterProblems, hostDeclarationProblems, isUnsupported } from '../../../plugin-api/index.ts';
import { hostDeps } from '../../../testing/adapter-deps.ts';
import { hostAccount } from './account.ts';
import { declaration } from './declaration.ts';
import { hostModels } from './models.ts';
import { hostSteps } from './steps.ts';
import adapter from './index.ts';
import { hostPlugin } from './plugin.ts';
import { statusLine } from './status-line.ts';
import { transcriptReader } from './transcript.ts';
import { usageMeter } from './usage.ts';

describe('the Claude Code adapter', () => {
  it('declares a host built for the plugin API of this teamrig', () => {
    assert.deepEqual(hostDeclarationProblems(declaration), []);
    assert.equal(declaration.id, 'claude-code');
    assert.equal(declaration.name, 'Claude Code');
    assert.equal(apiVersionNotice(declaration.apiVersion, API_VERSION), undefined);
  });

  it("Claude Code starts a hook itself, so the hook's parent is the session's process (T6195)", () => {
    const { hooks } = adapter.create(hostDeps());
    assert.ok(!isUnsupported(hooks));
    assert.equal(hooks.hookParent, 'session');
  });

  it("declares a repository's instruction files at any depth, its own folder and a plugin's manifest folder anywhere as the paths that change a session (T3448)", () => {
    assert.deepEqual(declaration.repoGlobs, ['CLAUDE.md', 'CLAUDE.local.md', '**/.claude/**', '**/.claude-plugin/**']);
  });

  it('declares the one link it ends a pull request with as its own (T7901)', () => {
    assert.deepEqual(declaration.ownLinks, ['https://claude.com/claude-code']);
  });

  it("declares the mark of an agent's run, and the variables that say which session it is and where it started", () => {
    assert.deepEqual(declaration.sessionVariables, { marks: ['CLAUDECODE'], identity: ['CLAUDE_CODE_SESSION_ID', 'CLAUDE_PROJECT_DIR'] });
  });

  it('supports every host feature but the three it says it lacks', () => {
    const lacking = featuresOf('host')
      .filter((row) => declaration.manifest[row.id].kind !== 'supported')
      .map((row) => row.id);
    assert.deepEqual(lacking, ['hooks.sandbox-writer', 'budget.tuning', 'errors.kinds']);
  });

  it('says tuning is not built, and which kinds of error have no rule of their own yet', () => {
    assert.deepEqual(declaration.manifest['budget.tuning'], { kind: 'unsupported', notice: "tuning from a user's own results is not built yet" });
    const errors = declaration.manifest['errors.kinds'];
    assert.equal(errors.kind, 'partial');
    const missing = errors.kind === 'partial' ? errors.missing : '';
    assert.match(missing, /context too long/);
    assert.doesNotMatch(missing, /rate-limit/, 'a usage-limit stop has its rule (T6892)');
  });

  it('enters through defineHost with that declaration, and fills every host port', () => {
    assert.equal(adapter.declaration, declaration);
    assert.deepEqual(hostAdapterProblems(adapter), []);
    const ports = adapter.create(hostDeps());
    assert.deepEqual(Object.keys(ports), ['hooks', 'toolCall', 'transcripts', 'transcriptFiles', 'usage', 'statusLine', 'paths', 'secrets', 'permissions', 'plugin', 'launcher', 'models', 'steps', 'userHooks', 'pluginSkills', 'moveFiles', 'account']);
    assert.equal(ports.account, hostAccount);
    assert.equal(isUnsupported(ports.hooks), false);
    assert.equal(isUnsupported(ports.moveFiles), false, 'it names the files a team move carries');
    assert.equal(isUnsupported(ports.toolCall), false);
    assert.equal(ports.transcripts, transcriptReader);
    assert.equal(ports.usage, usageMeter);
    assert.equal(ports.statusLine, statusLine);
    assert.equal(isUnsupported(ports.paths), false);
    assert.equal(isUnsupported(ports.secrets), false);
    assert.equal(isUnsupported(ports.permissions), false);
    assert.equal(ports.plugin, hostPlugin);
    assert.equal(isUnsupported(ports.launcher), false);
    assert.equal(ports.models, hostModels);
    assert.equal(ports.steps, hostSteps);
  });

  it('keeps permission rules in the settings file its paths name, backed up under the old name', () => {
    const { permissions, paths } = adapter.create(hostDeps({ env: { CLAUDE_CONFIG_DIR: join('/', 'cfg') } }));
    const home = join('/', 'people', 'sam');
    assert.equal(!isUnsupported(permissions) && permissions.document.path(home), !isUnsupported(paths) && paths.userSettings(home));
    assert.equal(!isUnsupported(permissions) && permissions.document.backupName, 'claude-settings');
  });

  it('tells who a run is from the environment it was built with', () => {
    const { launcher } = adapter.create(hostDeps({ env: { CLAUDE_PROJECT_DIR: join('/', 'work', 'app') } }));
    assert.equal(!isUnsupported(launcher) && launcher.identity().projectDir, join('/', 'work', 'app'));
  });

  it('finds its own folder in the environment it was built with', () => {
    const moved = adapter.create(hostDeps({ env: { CLAUDE_CONFIG_DIR: join('/', 'cfg') } })).paths;
    assert.equal(!isUnsupported(moved) && moved.home(join('/', 'people', 'sam')), join('/', 'cfg'));
  });

  it('reads a hook call for the platform it was built on', () => {
    const payload = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'echo a\\\\b' } });
    const readings = (platform: NodeJS.Platform): readonly string[] | undefined => {
      const call = adapter.create(hostDeps({ platform })).hooks.parse(payload)?.call;
      return call?.kind === 'shell' ? call.readings : undefined;
    };
    assert.deepEqual(readings('linux'), ['echo a\\\\b']);
    assert.deepEqual(readings('win32'), ['echo a\\\\b', 'echo a\\b']);
  });
});
