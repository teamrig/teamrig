import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hookEnvAllowlist } from './hook-env.ts';

const NAMED = ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'WT_SESSION'];

describe('hookEnvAllowlist', () => {
  it('lets through teamrig\'s own, the system\'s and the named variables', () => {
    const allowed = hookEnvAllowlist(NAMED, 'linux');
    for (const name of ['TEAMRIG_TEAM', 'TEAMRIG_SESSION', 'PATH', 'HOME', 'XDG_RUNTIME_DIR', 'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'WT_SESSION']) {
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
});
