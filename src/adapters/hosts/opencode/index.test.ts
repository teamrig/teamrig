import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { API_VERSION, apiVersionNotice, hostAdapterProblems, hostDeclarationProblems, installRouteProblems, isUnsupported } from '../../../plugin-api/index.ts';
import { hostDeps } from '../../../testing/adapter-deps.ts';
import { declaration } from './declaration.ts';
import { hostModels } from './models.ts';
import adapter from './index.ts';

describe('the OpenCode adapter', () => {
  it('declares a valid host for the plugin API of this teamrig', () => {
    assert.deepEqual(hostDeclarationProblems(declaration), []);
    assert.deepEqual(hostAdapterProblems(adapter), []);
    assert.equal(declaration.id, 'opencode');
    assert.equal(declaration.name, 'OpenCode');
    assert.equal(apiVersionNotice(declaration.apiVersion, API_VERSION), undefined);
  });

  it('answers every host feature of the registry, honestly', () => {
    // 62 rows at the registry this slice was built against; hostDeclarationProblems refuses a missing or stray id.
    assert.equal(Object.keys(declaration.manifest).length, 62);
    for (const row of Object.values(declaration.manifest)) {
      assert.ok(row.kind === 'partial' || row.kind === 'unsupported' || row.kind === 'supported');
    }
  });

  it('names OPENCODE_CONFIG_CONTENT as a known gap on the deny-lines row', () => {
    const row = declaration.manifest['permissions.deny-lines'];
    assert.ok(row.kind === 'partial' && row.notice.includes('OPENCODE_CONFIG_CONTENT'));
  });

  it('declares the shell mark and the session id the live 2.5.1 run proved', () => {
    assert.deepEqual(declaration.sessionVariables, { marks: ['OPENCODE'], identity: ['OPENCODE_SESSION_ID'] });
    assert.ok(declaration.repoGlobs.includes('**/.opencode/**'));
    assert.ok(declaration.repoGlobs.includes('opencode.jsonc'));
  });

  it('names every port, builds the bridge, its calls, paths, secrets, permissions, writer, launcher, models, steps and transcript reader, and unsupports the rest', () => {
    const ports = adapter.create(hostDeps());
    assert.deepEqual(Object.keys(ports), ['hooks', 'toolCall', 'transcripts', 'transcriptFiles', 'usage', 'statusLine', 'paths', 'secrets', 'permissions', 'plugin', 'launcher', 'models', 'steps', 'userHooks', 'pluginSkills', 'moveFiles', 'account']);
    for (const name of ['hooks', 'toolCall', 'transcripts', 'paths', 'secrets', 'permissions', 'launcher', 'models', 'steps', 'userHooks'] as const) {
      assert.equal(isUnsupported(ports[name]), false, name);
    }
    for (const name of ['transcriptFiles', 'usage', 'statusLine', 'plugin', 'pluginSkills', 'moveFiles', 'account'] as const) {
      assert.equal(isUnsupported(ports[name]), true, name);
    }
    const secrets = ports.secrets;
    assert.equal(isUnsupported(secrets), false);
    assert.deepEqual(isUnsupported(secrets) ? undefined : secrets.secretFiles(), []);
    assert.equal(ports.models, hostModels);
    assert.equal(!isUnsupported(ports.steps) && ports.steps.version?.minimum, '2.5.1');
    assert.deepEqual(installRouteProblems(ports), []);
  });
});
