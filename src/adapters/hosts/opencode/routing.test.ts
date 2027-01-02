import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildRouting, claudeToolOf, commandsFor } from './routing.ts';

const ROOT = '/opt/teamrig';

function command(entry: string, ...args: string[]): Record<string, unknown> {
  return { type: 'command', command: 'node', args: [`\${CLAUDE_PLUGIN_ROOT}/dist/cli/${entry}`, ...args, '--host', 'claude-code'], timeout: 15 };
}

const SAMPLE = {
  hooks: {
    SessionStart: [{ hooks: [command('main.js', 'hook', 'session-start'), command('main.js', 'hook', 'restore-track')] }],
    SubagentStart: [{ hooks: [command('main.js', 'hook', 'subagent-start')] }],
    PreToolUse: [{ matcher: 'Bash|PowerShell', hooks: [command('guard-main.js', 'hook', 'guards', 'push-guard')] }],
    PostToolUse: [{ matcher: 'Bash|PowerShell', hooks: [command('main.js', 'hook', 'after', 'secret-redact')] }, { hooks: [command('main.js', 'hook', 'tool-end')] }],
  },
};

describe('the hooks-file routing table', () => {
  it('reads the command lines, drops --host, and keeps the entry below the plugin root', () => {
    const routing = buildRouting(SAMPLE, ROOT);
    assert.ok(routing);
    assert.deepEqual(routing.sessionStart.map((one) => one.entry), ['dist/cli/main.js', 'dist/cli/main.js']);
    assert.deepEqual(routing.sessionStart[0]?.args, ['hook', 'session-start']);
    assert.equal(routing.sessionStart[0]?.timeoutMs, 15_000);
    assert.deepEqual(routing.subagentStart.map((one) => one.args), [['hook', 'subagent-start']]);
    assert.deepEqual(routing.postTool.always.map((one) => one.args), [['hook', 'tool-end']]);
    assert.equal(buildRouting({}, ROOT), undefined);
  });

  it('maps a known OpenCode tool to the Claude tool name its matcher uses', () => {
    assert.equal(claudeToolOf('bash'), 'Bash');
    assert.equal(claudeToolOf('read'), 'Read');
    assert.equal(claudeToolOf('write'), 'Write');
    assert.equal(claudeToolOf('task'), 'Task');
    assert.equal(claudeToolOf('question'), 'AskUserQuestion');
    assert.equal(claudeToolOf('skill'), 'Skill');
    assert.equal(claudeToolOf('generate_image'), 'GenerateImage');
  });

  it('maps only the known opencode_* built-ins by exact name, and any other name to mcp__ for output redaction', () => {
    const known: Readonly<Record<string, string>> = {
      opencode_list_mcp_events: 'OpenCode.list_mcp_events',
      opencode_list_mcp_resources: 'OpenCode.list_mcp_resources',
      opencode_models: 'OpenCode.models',
      opencode_read_mcp_resource: 'OpenCode.read_mcp_resource',
      opencode_session_interrupt: 'OpenCode.session_interrupt',
      opencode_session_move: 'OpenCode.session_move',
      opencode_session_rename: 'OpenCode.session_rename',
      opencode_worktree_create: 'OpenCode.worktree_create',
      opencode_worktree_list: 'OpenCode.worktree_list',
      opencode_worktree_remove: 'OpenCode.worktree_remove',
    };
    for (const [tool, name] of Object.entries(known)) {
      assert.equal(claudeToolOf(tool), name, tool);
    }
    assert.equal(claudeToolOf('opencode_something'), 'mcp__opencode_something');
    assert.equal(claudeToolOf('atlassian_search'), 'mcp__atlassian_search');
    assert.equal(claudeToolOf('unknown_tool'), 'mcp__unknown_tool');
    assert.equal(claudeToolOf('generate_image'), 'GenerateImage');
    assert.equal(claudeToolOf('classify'), 'Classify');
    assert.equal(claudeToolOf('generate_video'), 'GenerateVideo');
    assert.equal(claudeToolOf('automation_create'), 'AutomationCreate');
    const mcpMatcher = { matchers: [{ matcher: 'mcp__.*', commands: [{ entry: 'dist/cli/main.js', args: ['mcp'], timeoutMs: 1 }] }], always: [] };
    assert.deepEqual(commandsFor(mcpMatcher, 'atlassian_search').map((one) => one.args), [['mcp']]);
    assert.deepEqual(commandsFor(mcpMatcher, 'opencode_something').map((one) => one.args), [['mcp']]);
    assert.deepEqual(commandsFor(mcpMatcher, 'generate_image'), []);
    assert.deepEqual(commandsFor(mcpMatcher, 'unknown_tool').map((one) => one.args), [['mcp']]);
    assert.deepEqual(commandsFor(mcpMatcher, 'classify'), []);
    assert.deepEqual(commandsFor(mcpMatcher, 'opencode_session_rename'), []);
  });

  it('gives each tool only the commands its matcher names, and always the no-matcher ones', () => {
    const routing = buildRouting(SAMPLE, ROOT);
    assert.ok(routing);
    assert.deepEqual(commandsFor(routing.preTool, 'bash').map((one) => one.args.join(' ')), ['hook guards push-guard']);
    assert.deepEqual(commandsFor(routing.preTool, 'read'), []);
    assert.deepEqual(commandsFor(routing.postTool, 'bash').map((one) => one.args.join(' ')), ['hook after secret-redact', 'hook tool-end']);
  });

  it('reads the shipped hooks file, so every routed moment mirrors the file', () => {
    const source: unknown = JSON.parse(readFileSync(new URL('../../../../plugins/teamrig/hooks/hooks.json', import.meta.url), 'utf8'));
    const routing = buildRouting(source, ROOT);
    assert.ok(routing);
    assert.ok(routing.sessionStart.some((one) => one.args.includes('session-start')));
    assert.ok(routing.sessionStart.some((one) => one.args.includes('tab-status')));
    assert.ok(routing.subagentStart.some((one) => one.args.includes('subagent-start')));
    assert.ok(routing.prompt.some((one) => one.args.includes('inbox-reminder')));
    assert.ok(routing.stop.some((one) => one.args.includes('stop')));
    assert.ok(routing.permission.some((one) => one.args.includes('prompt-refuse')));
    assert.ok(routing.preTool.matchers.some((one) => one.matcher === 'Bash|PowerShell'));
    assert.ok(routing.preTool.matchers.some((one) => one.matcher === 'Read|Grep'));
    assert.ok(routing.preTool.matchers.some((one) => one.matcher === 'Agent|Task'));
    assert.ok(routing.postTool.always.some((one) => one.args.includes('tool-end')));
    assert.ok(routing.postToolFailure.matchers.some((one) => one.matcher === 'Bash|PowerShell'));
    assert.equal(routing.postToolFailure.always.some((one) => one.args.includes('tool-end')), true);
    assert.ok(commandsFor(routing.preTool, 'read').every((one) => !one.args.includes('push-guard')));
    assert.ok(commandsFor(routing.preTool, 'bash').some((one) => one.args.includes('push-guard')));
    assert.ok(commandsFor(routing.preTool, 'monitor').every((one) => !one.args.includes('push-guard')), "a tool of OpenCode's own by that name is not Claude Code's");
    assert.ok(commandsFor(routing.preTool, 'task').some((one) => one.args.includes('helper-gate')));
    assert.ok(commandsFor(routing.postTool, 'some_search').some((one) => one.args.includes('secret-redact')));
    assert.ok(commandsFor(routing.postTool, 'unknown_tool').some((one) => one.args.includes('secret-redact')));
    assert.ok(!commandsFor(routing.postTool, 'classify').some((one) => one.args.includes('secret-redact')));
    assert.ok(!commandsFor(routing.postTool, 'skill').some((one) => one.args.includes('secret-redact')));
  });

  it('skips a handler, group or event it cannot read, and keeps the commands it can', () => {
    const source = {
      hooks: {
        SessionStart: [
          { matcher: 'clear', hooks: [command('main.js', 'hook', 'clear-only')] },
          { hooks: [command('main.js', 'hook', 'session-start'), { type: 'command', command: 'sh', args: [] }, { type: 'command', command: 'node', args: [] }, { type: 'command', command: 'node', args: ['/other/script.js'] }, { type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/'] }] },
          'not a group',
          { hooks: 'not a list' },
        ],
        SubagentStart: 'not a list',
        PreToolUse: [
          'not a group',
          { matcher: 'Bash', hooks: 'not a list' },
          { matcher: 'Bash', hooks: [command('guard-main.js', 'hook', 'push-guard')] },
        ],
        PostToolUse: 'not a list',
      },
    };
    const routing = buildRouting(source, ROOT);
    assert.ok(routing);
    assert.deepEqual(routing.sessionStart.map((one) => one.args), [['hook', 'session-start']]);
    assert.equal(routing.subagentStart.length, 0);
    assert.deepEqual(routing.preTool.matchers.map((one) => one.matcher), ['Bash']);
    assert.equal(routing.postTool.matchers.length, 0);
  });

  it('reads a root-prefixed entry and drops both host flags, and defaults an invalid timeout', () => {
    const source = {
      hooks: {
        SessionStart: [{
          hooks: [{ type: 'command', command: 'node', args: [`${ROOT}/dist/cli/main.js`, 'hook', 'session-start', '--host', 'claude-code', '--host-event', 'SessionStart', '--session', 's'], timeout: 0 }],
        }],
      },
    };
    const routing = buildRouting(source, ROOT);
    assert.ok(routing);
    assert.deepEqual(routing.sessionStart[0]?.args, ['hook', 'session-start', '--session', 's']);
    assert.equal(routing.sessionStart[0]?.timeoutMs, 15_000);
  });

  it('names every tool kind and matches no malformed matcher', () => {
    for (const [tool, name] of [
      ['shell', 'Bash'], ['grep', 'Grep'], ['glob', 'Glob'], ['patch', 'Write'], ['webfetch', 'WebFetch'], ['websearch', 'WebSearch'],
      ['subagent', 'Task'], ['message', 'SendMessage'], ['todowrite', 'TodoWrite'], ['todoread', 'TodoRead'], ['execute', 'Execute'],
      ['skill', 'Skill'], ['generate_image', 'GenerateImage'], ['classify', 'Classify'], ['generate_video', 'GenerateVideo'],
      ['automation_create', 'AutomationCreate'], ['search', 'Search'], ['opencode_session_rename', 'OpenCode.session_rename'],
    ] as const) {
      assert.equal(claudeToolOf(tool), name);
    }
    const route = { matchers: [{ matcher: '[', commands: [{ entry: 'dist/cli/main.js', args: ['bad'], timeoutMs: 1 }] }], always: [{ entry: 'dist/cli/main.js', args: ['always'], timeoutMs: 1 }] };
    assert.deepEqual(commandsFor(route, 'bash').map((one) => one.args.join(' ')), ['always']);
  });
});
