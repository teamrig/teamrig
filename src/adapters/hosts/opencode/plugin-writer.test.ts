import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isRecord } from '../../../plugin-api/index.ts';
import { LOAD_STAMP_FORMAT } from './load-stamp.ts';
import { bridgePluginFile, bridgePluginSource, mergePluginList, PLUGIN_MARKER, type BridgeOptions } from './plugin-writer.ts';
import { claudeToolOf, commandsFor, type Routing } from './routing.ts';
import { openCodeToolNames } from './tool-call.ts';

const ROUTING: Routing = {
  sessionStart: [{ entry: 'dist/cli/main.js', args: ['hook', 'session-start'], timeoutMs: 1000 }],
  subagentStart: [],
  prompt: [],
  stop: [],
  permission: [],
  preTool: { matchers: [{ matcher: 'Bash|PowerShell', commands: [{ entry: 'dist/cli/guard-main.js', args: ['hook', 'guards', 'push-guard'], timeoutMs: 1000 }] }], always: [] },
  postTool: { matchers: [], always: [{ entry: 'dist/cli/main.js', args: ['hook', 'tool-end'], timeoutMs: 1000 }] },
  postToolFailure: { matchers: [], always: [] },
};

const OPTIONS: BridgeOptions = { node: '/usr/bin/node', root: '/opt/teamrig', dir: '/srv/ada/.config/opencode/plugins/teamrig', routing: ROUTING };

describe('the OpenCode bridge plugin', () => {
  it('starts the launcher by the node path setup wrote, with no shell and no console window', () => {
    const source = bridgePluginSource(OPTIONS);
    assert.ok(source.includes('const NODE = "/usr/bin/node"'));
    assert.ok(source.includes('windowsHide: true'));
    assert.ok(source.includes('shell: false'));
    assert.ok(source.includes('Get-Process'));
    assert.ok(!source.includes('process.execPath'));
  });

  it('holds no teamrig import and carries the routing data setup read from the hooks file', () => {
    const source = bridgePluginSource(OPTIONS);
    assert.ok(source.startsWith(PLUGIN_MARKER));
    assert.ok(!/from\s+["'][^"']*teamrig/u.test(source));
    assert.ok(!/import\s+.*\.\.\//u.test(source));
    assert.ok(source.includes('const ROUTING ='));
    assert.ok(source.includes('push-guard'));
    assert.ok(source.includes('tool-end'));
  });

  it('writes the load stamp format from load-stamp, so a format raise cannot leave the shim behind', () => {
    const source = bridgePluginSource(OPTIONS);
    assert.ok(source.includes(`const STAMP_FORMAT = ${LOAD_STAMP_FORMAT}`));
    assert.ok(source.includes('existing.v > STAMP_FORMAT'));
    assert.ok(source.includes('v: STAMP_FORMAT'));
  });

  it('keeps at most 256 judged calls a session unless the writer is given another bound', () => {
    assert.ok(bridgePluginSource(OPTIONS).includes('const MAX_JUDGED = 256\n'));
    assert.ok(bridgePluginSource({ ...OPTIONS, maxJudged: 4 }).includes('const MAX_JUDGED = 4\n'));
  });

  it('maps every OpenCode tool and an unknown one as routing.ts does', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'teamrig-opencode-mapping-'));
    try {
      const file = join(dir, 'index.ts');
      writeFileSync(file, `${bridgePluginSource(OPTIONS)}\nexport { claudeToolOf, commandsFor };\n`);
      const module: unknown = await import(`${pathToFileURL(file).href}?v=${Date.now()}`);
      const toolOf = isRecord(module) ? module['claudeToolOf'] : undefined;
      const commands = isRecord(module) ? module['commandsFor'] : undefined;
      if (typeof toolOf !== 'function' || typeof commands !== 'function') {
        assert.fail('the generated plugin did not export its tool mapping');
      }
      const names: readonly string[] = [
        ...openCodeToolNames(),
        'unknown_tool',
        'generate_image',
        'classify',
        'generate_video',
        'automation_create',
        'atlassian_search',
        'opencode_something',
        'opencode_list_mcp_events',
        'opencode_list_mcp_resources',
        'opencode_models',
        'opencode_read_mcp_resource',
        'opencode_session_interrupt',
        'opencode_session_move',
        'opencode_session_rename',
        'opencode_worktree_create',
        'opencode_worktree_list',
        'opencode_worktree_remove',
      ];
      for (const tool of names) {
        assert.equal(toolOf(tool), claudeToolOf(tool), tool);
        assert.deepEqual(commands(OPTIONS.routing.preTool, tool), commandsFor(OPTIONS.routing.preTool, tool), tool);
        assert.deepEqual(commands(OPTIONS.routing.postTool, tool), commandsFor(OPTIONS.routing.postTool, tool), tool);
      }
      assert.equal(commands(OPTIONS.routing.postTool, 'atlassian_search').length, 1);
      assert.equal(commands(OPTIONS.routing.postTool, 'unknown_tool').length, 1);
      assert.equal(commands(OPTIONS.routing.postTool, 'opencode_something').length, 1);
      assert.equal(toolOf('atlassian_search'), 'mcp__atlassian_search');
      assert.equal(toolOf('opencode_something'), 'mcp__opencode_something');
      assert.equal(toolOf('unknown_tool'), 'mcp__unknown_tool');
      assert.equal(toolOf('classify'), 'Classify');
      assert.equal(toolOf('generate_video'), 'GenerateVideo');
      assert.equal(toolOf('automation_create'), 'AutomationCreate');
      assert.equal(toolOf('opencode_session_rename'), 'OpenCode.session_rename');
      assert.equal(toolOf('opencode_worktree_list'), 'OpenCode.worktree_list');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('adds teamrig once to the plugins list, keeps every other entry in order', () => {
    const first = mergePluginList({ plugins: ['./plugins/other'] });
    assert.deepEqual(first.file?.['plugins'], ['./plugins/other', './plugins/teamrig']);
    assert.equal(first.inserted, 1);
    const second = mergePluginList({ plugins: ['./plugins/other', './plugins/teamrig'] });
    assert.equal(second.file, undefined);
    assert.equal(second.unchanged, 1);
    const kept = mergePluginList({ plugins: ['./plugins/teamrig', './plugins/other'] });
    assert.equal(kept.file, undefined);
    assert.equal(kept.unchanged, 1);
  });

  it('refuses a plugins setting that is not a list', () => {
    assert.throws(() => mergePluginList({ plugins: './plugins/teamrig' }), /plugins is not a list/u);
  });

  it('writes its own plugin file, leaves an unchanged one alone, and refuses another plugin in its folder', () => {
    const fresh = bridgePluginFile('', OPTIONS);
    assert.equal(fresh.ok, true);
    assert.ok(fresh.ok && fresh.text?.startsWith(PLUGIN_MARKER));
    const same = fresh.ok ? bridgePluginFile(fresh.text, OPTIONS) : undefined;
    assert.equal(same?.ok, true);
    assert.equal(same?.ok ? same.text : 'not undefined', undefined);
    const other = bridgePluginFile('// someone else wrote this', OPTIONS);
    assert.equal(other.ok, false);
  });
});
