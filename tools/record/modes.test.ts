import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assembleModes, LAUNCH_MODES, modeTurn, type RawModes } from './modes.ts';
import { Scrubber } from './scrub.ts';

const SESSION = '3f3c2a1b-9d4e-4c7a-8b21-5e6f7a8b9c0d';
const SCRUBBED_ID = '00000000-0000-4000-8000-000000000001';

function scrubber(): Scrubber {
  return new Scrubber({ cwd: '/tmp/rec/cwd', temp: '/tmp', home: '/u/ada', user: 'ada', host: 'lovelace' });
}

function raw(inputs: RawModes['inputs']): RawModes {
  return { version: '9.8.7 (Claude Code)\n', platform: 'linux', model: 'haiku', sessions: [{ mode: 'auto', sessionId: SESSION }], inputs };
}

describe('modeTurn', () => {
  it('launches a sealed session in the mode, with no tool but Read', () => {
    for (const mode of LAUNCH_MODES) {
      const { name, args } = modeTurn({ mode, sessionId: SESSION, pluginDir: '/rec/plugin', model: 'haiku' });
      assert.equal(name, mode);
      assert.deepEqual(args.slice(2), [
        ...['--session-id', SESSION, '--permission-mode', mode, '--tools', 'Read'],
        ...['--plugin-dir', '/rec/plugin', '--setting-sources', 'project', '--strict-mcp-config', '--model', 'haiku'],
      ]);
    }
  });
});

describe('assembleModes', () => {
  const call = { session_id: SESSION, hook_event_name: 'PreToolUse', cwd: '/tmp/rec/cwd', permission_mode: 'default' };

  it("keeps the session's first tool-call input under its launch word, scrubbed, with the word it reports as it is", () => {
    const others = [
      { ...call, hook_event_name: 'Stop' },
      { ...call, session_id: 'another' },
    ];
    const files = assembleModes(raw([...others, call, { ...call, permission_mode: 'plan' }]), scrubber());
    assert.deepEqual(Object.keys(files), ['modes.json']);
    assert.deepEqual(JSON.parse(files['modes.json'] ?? ''), {
      host: 'claude-code',
      version: '9.8.7',
      platform: 'linux',
      model: 'haiku',
      inputs: { auto: { session_id: SCRUBBED_ID, hook_event_name: 'PreToolUse', cwd: '{{cwd}}', permission_mode: 'default' } },
    });
  });

  it('refuses a session that made no tool call, or whose input names no mode', () => {
    for (const inputs of [[], [{ ...call, permission_mode: undefined }]]) {
      assert.throws(() => assembleModes(raw(inputs), scrubber()), { message: 'the auto session sent no PreToolUse input that names a permission mode' });
    }
  });
});
