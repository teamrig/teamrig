import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hostDeps } from '../../../testing/adapter-deps.ts';
import { LOAD_STAMP_FORMAT } from './load-stamp.ts';
import { hostPaths } from './paths.ts';
import { opencodeUserHooks } from './user-hooks.ts';

const HOME = '/srv/ada';
const NODE = '/usr/bin/node';
const ROOT = '/opt/teamrig';

function command(entry: string, ...args: string[]): Record<string, unknown> {
  return { type: 'command', command: 'node', args: [`\${CLAUDE_PLUGIN_ROOT}/dist/cli/${entry}`, ...args, '--host', 'claude-code'], timeout: 15 };
}

const SOURCE = {
  hooks: {
    SessionStart: [{ hooks: [command('main.js', 'hook', 'session-start')] }],
    PreToolUse: [{ matcher: 'Bash|PowerShell', hooks: [command('guard-main.js', 'hook', 'guards', 'push-guard')] }],
  },
};

describe("the person's OpenCode setup", () => {
  const port = opencodeUserHooks(hostDeps({ platform: 'linux' }), hostPaths({}, 'linux'));

  it('adds teamrig to opencode.json once, keeping the person\'s plugin order', () => {
    assert.equal(port.file(HOME), '/srv/ada/.config/opencode/opencode.json');
    const first = port.merge({ plugins: ['./plugins/other'] }, SOURCE, ROOT, undefined, NODE);
    assert.equal(first.ok, true);
    assert.deepEqual(first.ok ? first.value.file?.['plugins'] : undefined, ['./plugins/other', './plugins/teamrig']);
    assert.equal(first.ok ? first.value.counts.inserted : undefined, 1);
    const second = port.merge(first.ok ? (first.value.file ?? {}) : {}, SOURCE, ROOT, undefined, NODE);
    assert.equal(second.ok ? second.value.file : 'not undefined', undefined);
    assert.equal(second.ok ? second.value.counts.unchanged : undefined, 1);
    const kept = port.merge({ plugins: ['./plugins/teamrig', './plugins/other'] }, SOURCE, ROOT, undefined, NODE);
    assert.equal(kept.ok, true);
    assert.equal(kept.ok ? kept.value.file : 'not undefined', undefined);
    assert.equal('latePluginWarnings' in port, false);
  });

  it('refuses a merge that does not say which node runs teamrig, and a hooks file with no route', () => {
    assert.equal(port.merge({}, SOURCE, ROOT).ok, false);
    assert.equal(port.merge({}, {}, ROOT, undefined, NODE).ok, false);
  });

  it('tells the person to restart OpenCode, what install writes and why Code Mode execute is denied', () => {
    assert.ok(port.afterWrite.some((line) => /restart OpenCode/u.test(line)));
    const notice = port.afterWrite.find((line) => /Code Mode/u.test(line));
    assert.ok(notice !== undefined);
    assert.match(notice, /"execute": "deny"/u);
    assert.match(notice, /removes Code Mode/u);
    assert.match(notice, /teamrig install --yes/u);
    assert.match(notice, /kit uninstall/u);
    assert.match(notice, /setup hooks.*writes no deny line/u);
  });

  it('writes the bridge plugin with the routing table and the load stamp beside the plugins folder', () => {
    const [plugin, stamp] = port.configLines;
    port.merge({}, SOURCE, ROOT, undefined, NODE);
    assert.equal(plugin?.file(HOME), '/srv/ada/.config/opencode/plugins/teamrig/index.ts');
    assert.equal(stamp?.file(HOME), '/srv/ada/.config/opencode/plugins/teamrig/load-stamp.json');
    const source = plugin?.merge('');
    assert.equal(source?.ok, true);
    assert.ok(source?.ok && source.text?.includes('const NODE = "/usr/bin/node"'));
    assert.ok(source?.ok && source.text?.includes('push-guard'));
    const written = stamp?.merge('');
    assert.equal(written?.ok, true);
    const parsed = written?.ok && written.text !== undefined ? JSON.parse(written.text) : undefined;
    assert.equal(parsed?.node, NODE);
    assert.equal(parsed?.serverVersion, '');
  });

  it('resets an existing loaded stamp when setup runs again', () => {
    const fresh = opencodeUserHooks(hostDeps({ platform: 'linux' }), hostPaths({}, 'linux'));
    const [, stamp] = fresh.configLines;
    fresh.merge({}, SOURCE, ROOT, undefined, NODE);
    const loaded = JSON.stringify({ v: LOAD_STAMP_FORMAT, at: '2026-12-14T10:00:00.000Z', node: NODE, serverVersion: '2.5.1' });
    const written = stamp?.merge(loaded);
    assert.equal(written?.ok, true);
    const parsed = written?.ok && written.text !== undefined ? JSON.parse(written.text) : undefined;
    assert.equal(parsed?.serverVersion, '');
    assert.equal(parsed?.node, NODE);
  });

  it('refuses to take another plugin\'s folder', () => {
    const [plugin] = port.configLines;
    port.merge({}, SOURCE, ROOT, undefined, NODE);
    plugin?.file(HOME);
    const refused = plugin?.merge('// someone else wrote this plugin');
    assert.equal(refused?.ok, false);
  });

  it('requires the setup plan and the config line\'s file before merging, and clears a stale plan on a failed setup', () => {
    const fresh = opencodeUserHooks(hostDeps({ platform: 'linux' }), hostPaths({}, 'linux'));
    const [plugin, stamp] = fresh.configLines;
    assert.equal(plugin?.merge('')?.ok, false);
    assert.equal(stamp?.merge('')?.ok, false);
    fresh.merge({}, SOURCE, ROOT, undefined, NODE);
    assert.equal(plugin?.merge('')?.ok, false);
    plugin?.file(HOME);
    assert.equal(stamp?.merge('')?.ok, true);
    const bad = fresh.merge({ plugins: './plugins/teamrig' }, SOURCE, ROOT, undefined, NODE);
    assert.equal(bad.ok, false);
    plugin?.file(HOME);
    assert.equal(plugin?.merge('')?.ok, false);
    assert.equal(stamp?.merge('')?.ok, false);
  });

  it('writes a bridge that reads no OpenCode config file and carries no MCP server names', () => {
    const fresh = opencodeUserHooks(hostDeps({ platform: 'linux' }), hostPaths({}, 'linux'));
    const [plugin] = fresh.configLines;
    const answer = fresh.merge({ mcp: { atlassian: { type: 'remote' } }, mcpBad: 1 }, SOURCE, ROOT, undefined, NODE);
    assert.equal(answer.ok, true);
    plugin?.file(HOME);
    const source = plugin?.merge('');
    assert.ok(source?.ok && source.text !== undefined);
    assert.equal(source.text.includes('readMcpServers'), false);
    assert.equal(source.text.includes('parseConfig'), false);
    assert.equal(source.text.includes('mcpServers'), false);
    assert.equal(source.text.includes('CONFIG_ROOT'), false);
  });
});
