import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { installGuardReply, type InstallGuardEnv } from './install-guard.ts';
import { hookBridge } from '../adapters/hosts/opencode/hook-bridge.ts';
import { toolCallShape } from '../adapters/hosts/opencode/tool-call.ts';

describe('an OpenCode shell redirection write', () => {
  const bridge = hookBridge(toolCallShape('linux'));
  const env: InstallGuardEnv = {
    fileRoutes: toolCallShape('linux').fileRoutes,
    cwd: '/srv/w',
    home: '/srv/u',
    platform: 'linux',
    variables: { HOME: '/srv/u', PATH: '/usr/bin:/bin' },
    places: [
      {
        folder: '/srv/u/.teamrig',
        entries: ['versions', 'bin', 'current', 'current.json', 'installs.json'],
        what: 'the teamrig install',
        writer: '`teamrig setup hooks`',
      },
    ],
    canonical: () => Promise.resolve(undefined),
  };

  it('reaches the core shell-command guard as a shell call and is refused for a guarded file', async () => {
    const event = bridge.parse(
      JSON.stringify({
        tool: 'bash',
        sessionID: 's1',
        id: 'c1',
        input: { command: 'echo x > ~/.teamrig/current' },
        __teamrig_host: 'tool.execute.before',
        __teamrig_cwd: '/srv/w',
      }),
      'tool-start',
    );
    assert.equal(event?.name, 'tool-start');
    assert.equal(event?.call?.kind, 'shell');
    const reply = await installGuardReply(event, env);
    assert.equal(reply?.verdict?.kind, 'deny');
  });
});
