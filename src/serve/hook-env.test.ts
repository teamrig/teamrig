import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hookEnvAllowlist, hookEnvAllows, hookEnvListOf, parseHookEnvList } from './hook-env.ts';

const NAMED = ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'WT_SESSION'];

describe('hookEnvAllowlist', () => {
  it('lets through teamrig\'s own, the system\'s and the named variables', () => {
    const allowed = hookEnvAllowlist(NAMED, 'linux');
    for (const name of ['TEAMRIG_TEAM', 'TEAMRIG_SESSION', 'PATH', 'CDPATH', 'HOME', 'XDG_RUNTIME_DIR', 'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'WT_SESSION']) {
      assert.equal(allowed(name), true, name);
    }
  });

  it('cuts what changes how code loads, a secret, and any name it does not know', () => {
    const allowed = hookEnvAllowlist(NAMED, 'linux');
    for (const name of ['NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'ANTHROPIC_API_KEY', 'GH_TOKEN', 'CLAUDE_CODE_MESSAGING_TOKEN', 'TEAMRIG_', 'teamrig_team', '__proto__', '']) {
      assert.equal(allowed(name), false, name);
    }
  });

  it('reads names in any case on Windows alone, as Windows does', () => {
    const windows = hookEnvAllowlist(NAMED, 'win32');
    const linux = hookEnvAllowlist(NAMED, 'linux');
    assert.deepEqual(['Path', 'SYSTEMROOT', 'teamrig_team', 'ClaudeCode'].map(windows), [true, true, true, true]);
    assert.deepEqual(['Path', 'SYSTEMROOT', 'teamrig_team', 'ClaudeCode'].map(linux), [false, false, false, false]);
    assert.equal(windows('node_options'), false);
  });

  it('cuts a teamrig variable named as a secret, in any case, unless the list declares it (T7732, S2)', () => {
    const secrets = ['TEAMRIG_TOKEN', 'TEAMRIG_GITHUB_TOKEN', 'TEAMRIG_PROOF_KEY', 'TEAMRIG_X_SECRET', 'TEAMRIG_X_PASSWORD', 'TEAMRIG_x_token', 'TEAMRIG_X_Key'];
    for (const platform of ['linux', 'win32'] as const) {
      const allowed = hookEnvAllowlist(NAMED, platform);
      const declared = hookEnvAllowlist([...NAMED, 'TEAMRIG_X_KEY'], platform);
      for (const name of secrets) {
        assert.equal(allowed(name), false, `${platform} ${name}`);
      }
      assert.equal(declared('TEAMRIG_X_KEY'), true, platform);
      assert.equal(declared('TEAMRIG_Y_KEY'), false, platform);
      assert.deepEqual(['TEAMRIG_KEYS', 'TEAMRIG_TOKEN_FILE', 'TEAMRIG_MONKEY'].map(allowed), [true, true, true], platform);
    }
    assert.equal(hookEnvAllowlist(NAMED, 'win32')('teamrig_x_password'), false);
  });
});

describe('the published allowlist (T7731, C1)', () => {
  it('allows on the client what the service allows, after a JSON round trip', () => {
    for (const platform of ['linux', 'win32'] as const) {
      const published = parseHookEnvList(JSON.parse(JSON.stringify(hookEnvListOf(NAMED, platform))));
      assert.ok(published !== undefined, platform);
      const client = hookEnvAllows(published);
      const service = hookEnvAllowlist(NAMED, platform);
      for (const name of ['TEAMRIG_TEAM', 'Path', 'CLAUDECODE', 'teamrig_team', 'GH_TOKEN', 'NODE_OPTIONS', 'TEAMRIG_', 'TEAMRIG_X_TOKEN', 'teamrig_x_key']) {
        assert.equal(client(name), service(name), `${platform} ${name}`);
      }
    }
  });

  it('takes no list with a missing, empty or mistyped part', () => {
    const list = hookEnvListOf(NAMED, 'linux');
    for (const value of [undefined, null, [], 'PATH', { ...list, names: 'PATH' }, { ...list, names: [''] }, { ...list, prefix: '' }, { ...list, foldCase: 1 }, { names: list.names, prefix: list.prefix }]) {
      assert.equal(parseHookEnvList(value), undefined, JSON.stringify(value));
    }
  });
});
