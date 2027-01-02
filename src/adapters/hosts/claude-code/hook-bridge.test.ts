import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { recordField, stringField, type JsonRecord } from '../../../core/guards.ts';
import { HOOK_EVENTS, type HookEvent, type HookEventName, type ToolKind } from '../../../plugin-api/index.ts';
import { FolderNames } from '../../../testing/folder-names.ts';
import { inputsOf, loadRecording } from '../../../testing/recorded.ts';
import { hookBridge } from './hook-bridge.ts';
import { toolCallShape } from './tool-call.ts';

const SESSION = '0a1b2c3d-4e5f-4a6b-8c7d-0123456789ab';
const TAB_TITLE = '\u001b]0;T12 build\u0007';

const bridge = hookBridge(toolCallShape('linux'));

/** The event every field of which is unset: what a payload of `{}` parses to. */
const BARE: HookEvent = {
  name: 'other',
  hostName: undefined,
  session: undefined,
  cwd: undefined,
  transcript: undefined,
  title: undefined,
  helper: undefined,
  call: undefined,
  prompt: undefined,
  hostPrompt: false,
  lastReply: undefined,
  stopActive: false,
  start: undefined,
  reason: undefined,
  trigger: undefined,
  model: undefined,
  effort: undefined,
  permission: undefined,
  message: undefined,
  error: undefined,
};

function parse(payload: object): HookEvent | undefined {
  return bridge.parse(JSON.stringify(payload));
}

/** The answer a hook may replace, of a call of this tool that ended with this answer. */
function replaceableOf(tool_name: string, tool_response: unknown): unknown {
  return parse({ hook_event_name: 'PostToolUse', tool_name, tool_response })?.call?.replaceable;
}

describe("Claude Code's hook input", () => {
  it('is no event when it is not a JSON object', () => {
    assert.equal(bridge.parse(''), undefined);
    assert.equal(bridge.parse('{"session_id":'), undefined);
    assert.equal(bridge.parse('[1, 2]'), undefined);
    assert.equal(bridge.parse('"text"'), undefined);
    assert.equal(bridge.parse('null'), undefined);
  });

  it('names each start word as teamrig does, and no start for a word it has no name for', () => {
    const words = ['startup', 'resume', 'clear', 'compact', 'fork', 'restart'];
    assert.deepEqual(
      words.map((source) => parse({ hook_event_name: 'SessionStart', source })?.start),
      ['new', 'resumed', 'cleared', 'compacted', 'forked', undefined],
    );
  });

  it('has every field unset for an empty object', () => {
    assert.deepEqual(parse({}), BARE);
  });

  it('names each of its events as the core does', () => {
    const names = ['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'StopFailure', 'SubagentStart', 'SubagentStop', 'PreCompact', 'PostCompact', 'Elicitation', 'ElicitationResult'];
    assert.deepEqual(
      names.map((hook_event_name) => parse({ hook_event_name })?.name),
      HOOK_EVENTS,
    );
  });

  it('keeps an event the core has no name for as other, under its own name', () => {
    assert.deepEqual(parse({ hook_event_name: 'Notification', message: 'idle' }), { ...BARE, hostName: 'Notification', message: 'idle' });
  });

  it('reads a tool call before it runs', () => {
    const tool_input = { command: 'git push', description: 'push' };
    const payload = { session_id: SESSION, transcript_path: '/logs/t.jsonl', cwd: '/repo', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input, tool_use_id: 'toolu_01' };
    assert.deepEqual(parse(payload), {
      ...BARE,
      name: 'tool-start',
      hostName: 'PreToolUse',
      session: SESSION,
      cwd: '/repo',
      transcript: '/logs/t.jsonl',
      call: { kind: 'shell', name: 'Bash', input: tool_input, dialect: 'bash', command: 'git push', readings: ['git push'], id: 'toolu_01' },
    });
  });

  it('reads a tool call after it ran, with what the tool answered', () => {
    const tool_response = { stdout: 'ok', stderr: '' };
    const event = parse({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: '/repo/a.ts' }, tool_response });
    assert.equal(event?.name, 'tool-end');
    assert.deepEqual(event?.call, { kind: 'read', name: 'Read', input: { file_path: '/repo/a.ts' }, path: '/repo/a.ts', response: tool_response });
  });

  it('names the answer a hook may replace: a Bash, PowerShell or Grep result object, and a Read of a text file', () => {
    const result = { stdout: 'ok', stderr: '', interrupted: false };
    for (const tool of ['Bash', 'PowerShell', 'Grep']) {
      assert.deepEqual(replaceableOf(tool, result), result, tool);
    }
    const text = { type: 'text', file: { filePath: 'a.txt', content: 'ok' } };
    assert.deepEqual(replaceableOf('Read', text), text);
  });

  it("names an MCP tool's answer as a hook may replace it: its list of content blocks, or its text (T6252)", () => {
    const blocks = [{ type: 'text', text: 'ok' }];
    assert.deepEqual(replaceableOf('mcp__notes__read', blocks), blocks);
    assert.equal(replaceableOf('mcp__notes__query', '{"rows":[]}'), '{"rows":[]}');
  });

  it("names none for an MCP tool's answer given as an object, a shape the probe never saw", () => {
    assert.equal(replaceableOf('mcp__notes__read', { content: [{ type: 'text', text: 'ok' }] }), undefined);
    assert.equal(replaceableOf('mcp__notes__read', undefined), undefined);
  });

  it('names none for a tool not probed, a Read of an image, a result that is no object and a call with no result', () => {
    assert.equal(replaceableOf('WebFetch', { result: 'ok' }), undefined);
    assert.equal(replaceableOf('Glob', { filenames: ['a.ts'] }), undefined);
    assert.equal(replaceableOf('Read', { type: 'image', file: { base64: 'ok' } }), undefined);
    assert.equal(replaceableOf('Bash', JSON.stringify({ stdout: 'ok' })), undefined);
    assert.equal(replaceableOf('Bash', undefined), undefined);
    const before = parse({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } });
    assert.equal(before?.call !== undefined && Object.hasOwn(before.call, 'replaceable'), false);
  });

  it('reads a tool call with no input as one with an empty input', () => {
    assert.deepEqual(parse({ tool_name: 'Bash' })?.call, { kind: 'shell', name: 'Bash', input: {}, dialect: 'bash', command: undefined, readings: [] });
    assert.deepEqual(parse({ tool_name: 'Bash', tool_input: 'git status' })?.call, { kind: 'shell', name: 'Bash', input: {}, dialect: 'bash', command: undefined, readings: [] });
  });

  it("gives a Bash command its Windows reading from the adapter's platform", () => {
    const windows = hookBridge(toolCallShape('win32'));
    const event = windows.parse(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls a\\\\\\; rm -f x' } }));
    assert.deepEqual(event?.call?.kind === 'shell' && event.call.readings, ['ls a\\\\\\; rm -f x', 'ls a\\\\; rm -f x']);
  });

  it('takes no session from an id that is not shaped as one', () => {
    assert.equal(parse({ session_id: SESSION })?.session, SESSION);
    assert.equal(parse({ session_id: '../../etc' })?.session, undefined);
    assert.equal(parse({ session_id: SESSION.toUpperCase() })?.session, undefined);
    assert.equal(parse({ session_id: 12 })?.session, undefined);
  });

  it('reads the helper a call came from, and a session that runs as an agent', () => {
    assert.deepEqual(parse({ hook_event_name: 'SubagentStop', agent_id: 'a1', agent_type: 'Explore', agent_transcript_path: '/logs/a1.jsonl' })?.helper, { id: 'a1', type: 'Explore', transcript: '/logs/a1.jsonl' });
    assert.deepEqual(parse({ agent_type: 'reviewer' })?.helper, { id: undefined, type: 'reviewer', transcript: undefined });
    assert.equal(parse({ agent_id: 7 })?.helper, undefined);
  });

  it('reads the title the human gave the session, and no blank one', () => {
    assert.equal(parse({ session_title: ' ranger ' })?.title, 'ranger');
    assert.equal(parse({ session_title: '  ' })?.title, undefined);
    assert.equal(parse({ session_title: 7 })?.title, undefined);
  });

  it('reads the effort level, and none from an effort that is no object', () => {
    assert.equal(parse({ hook_event_name: 'Stop', effort: { level: 'high' } })?.effort, 'high');
    assert.equal(parse({ effort: 'high' })?.effort, undefined);
    assert.equal(parse({ effort: { level: 3 } })?.effort, undefined);
  });

  it('reads a prompt, a start and a compaction', () => {
    assert.deepEqual(parse({ hook_event_name: 'UserPromptSubmit', prompt: 'go on' }), { ...BARE, name: 'prompt', hostName: 'UserPromptSubmit', prompt: 'go on' });
    assert.deepEqual(parse({ hook_event_name: 'SessionStart', source: 'clear', model: 'some-model' }), { ...BARE, name: 'session-start', hostName: 'SessionStart', start: 'cleared', model: 'some-model' });
    assert.deepEqual(parse({ hook_event_name: 'PreCompact', trigger: 'auto' }), { ...BARE, name: 'compact-start', hostName: 'PreCompact', trigger: 'auto' });
  });

  it("reads a session's end with its reason, and none where the host names none", () => {
    assert.deepEqual(parse({ hook_event_name: 'SessionEnd', reason: 'clear' }), { ...BARE, name: 'session-end', hostName: 'SessionEnd', reason: 'clear' });
    assert.equal(parse({ hook_event_name: 'SessionEnd' })?.reason, undefined);
    assert.equal(parse({ hook_event_name: 'SessionEnd', reason: 3 })?.reason, undefined);
  });

  it('reads a stop, one that follows a blocked stop, and one that failed', () => {
    assert.deepEqual(parse({ hook_event_name: 'Stop', last_assistant_message: 'done', stop_hook_active: true }), { ...BARE, name: 'stop', hostName: 'Stop', lastReply: 'done', stopActive: true });
    assert.equal(parse({ hook_event_name: 'Stop', stop_hook_active: 'true' })?.stopActive, false);
  });

  it('marks a prompt Claude Code submitted itself, by how it starts, and never a typed one that quotes it (T5388)', () => {
    const own = ['<task-notification>\n<task-id>b1</task-id>\n</task-notification>', '\n<cross-session-message from="x">hi</cross-session-message>'];
    for (const prompt of own) {
      assert.equal(parse({ hook_event_name: 'UserPromptSubmit', prompt })?.hostPrompt, true, prompt);
    }
    for (const prompt of ['go on', 'why did <task-notification> show?']) {
      assert.equal(parse({ hook_event_name: 'UserPromptSubmit', prompt })?.hostPrompt, false, prompt);
    }
    assert.equal(parse({ hook_event_name: 'Stop', prompt: own[0] })?.hostPrompt, false, 'only on a prompt');
    assert.deepEqual(parse({ hook_event_name: 'StopFailure', error: 'overloaded' }), { ...BARE, name: 'stop-failed', hostName: 'StopFailure', error: 'overloaded' });
  });

  it('names a form by its text, else by the server that asks', () => {
    assert.equal(parse({ hook_event_name: 'Elicitation', message: 'Pick one', mcp_server_name: 'forms' })?.message, 'Pick one');
    assert.equal(parse({ hook_event_name: 'Elicitation', mcp_server_name: 'forms' })?.message, 'forms');
    assert.equal(parse({ hook_event_name: 'Stop', mcp_server_name: 'forms' })?.message, undefined);
  });
});

describe("a reply to Claude Code's hook", () => {
  it('is nothing when it has no part, or none the event takes', () => {
    assert.equal(bridge.reply('stop', {}), '');
    assert.equal(bridge.reply('stop', { context: 'for the model' }), '');
    assert.equal(bridge.reply('session-end', { verdict: { kind: 'deny', reason: 'no' }, sessionTitle: 'T12', toolOutput: { stdout: '' } }), '');
    assert.equal(bridge.reply('tool-start', { verdict: undefined, context: undefined, notice: undefined }), '');
  });

  it('refuses or allows a tool call before it runs', () => {
    assert.equal(bridge.reply('tool-start', { verdict: { kind: 'deny', reason: 'no push to main' } }), '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"no push to main"}}');
    assert.equal(bridge.reply('tool-start', { verdict: { kind: 'block', reason: 'no push to main' } }), '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"no push to main"}}');
    assert.equal(bridge.reply('tool-start', { verdict: { kind: 'allow', reason: 'read-only' } }), '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","permissionDecisionReason":"read-only"}}');
    assert.equal(bridge.reply('tool-start', { verdict: { kind: 'allow' } }), '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}');
  });

  it('runs a rewritten tool call with its new input, before the call and on the permission prompt (T6012)', () => {
    const input = { command: 'teamrig result 7' };
    assert.deepEqual(JSON.parse(bridge.reply('tool-start', { verdict: { kind: 'rewrite', input, reason: 'run outside the sandbox' } })), {
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'run outside the sandbox', updatedInput: input },
    });
    assert.deepEqual(JSON.parse(bridge.reply('permission-prompt', { verdict: { kind: 'rewrite', input } })), {
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow', updatedInput: input } },
    });
    assert.equal(bridge.inputRewrite, true);
  });

  it('blocks nothing at the top for a rewrite, as it is no refusal', () => {
    assert.equal(bridge.reply('stop', { verdict: { kind: 'rewrite', input: {} } }), '');
  });

  it('gives the model context before a tool call, and the human a notice alone', () => {
    assert.equal(bridge.reply('tool-start', { context: 'the route is api' }), '{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"the route is api"}}');
    assert.equal(bridge.reply('tool-start', { notice: 'teamrig is not installed' }), '{"systemMessage":"teamrig is not installed"}');
  });

  it('answers a permission prompt', () => {
    assert.equal(bridge.reply('permission-prompt', { verdict: { kind: 'deny', reason: 'not this role' } }), '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"not this role"}}}');
    assert.equal(bridge.reply('permission-prompt', { verdict: { kind: 'allow', reason: 'unused' } }), '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}');
  });

  it("writes a prompt's context alone as plain text, which Claude Code adds as it is", () => {
    assert.equal(bridge.reply('prompt', { context: 'line one\nline two' }), 'line one\nline two');
    assert.equal(bridge.reply('prompt', { context: '' }), '');
  });

  it('sets the session title on a prompt, with or without context', () => {
    assert.equal(bridge.reply('prompt', { context: 'line one\nline two', sessionTitle: 'T12 build' }), '{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"line one\\nline two","sessionTitle":"T12 build"}}');
    assert.equal(bridge.reply('prompt', { sessionTitle: 'T12 build' }), '{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","sessionTitle":"T12 build"}}');
  });

  it('blocks a prompt, and hides it when asked', () => {
    assert.equal(bridge.reply('prompt', { verdict: { kind: 'block', reason: 'it holds a secret', hidePrompt: true } }), '{"decision":"block","reason":"it holds a secret","hookSpecificOutput":{"hookEventName":"UserPromptSubmit","suppressOriginalPrompt":true}}');
    assert.equal(bridge.reply('prompt', { verdict: { kind: 'block', reason: 'not now' } }), '{"decision":"block","reason":"not now"}');
  });

  it('stands a notice in for a result in the shape of its tool, with nothing copied from it (T7943)', () => {
    const standIn = (tool_name: string, tool_response: unknown, tool_input: object = {}): unknown => {
      const call = parse({ hook_event_name: 'PostToolUse', tool_name, tool_input, tool_response })?.call;
      assert.ok(call !== undefined, tool_name);
      return bridge.withheldAnswer?.(call, 'withheld');
    };
    const shell = { stdout: 'withheld', stderr: '', interrupted: false, isImage: false };
    for (const tool of ['Bash', 'PowerShell']) {
      assert.deepEqual(standIn(tool, { stdout: 'raw', stderr: 'raw', interrupted: true }), shell, tool);
    }
    assert.deepEqual(standIn('Read', { type: 'text', file: { filePath: 'a.txt', content: 'raw' } }, { file_path: '/repo/a.txt' }), {
      type: 'text',
      file: { filePath: '/repo/a.txt', content: 'withheld', numLines: 1, startLine: 1, totalLines: 1 },
    });
    assert.deepEqual(standIn('Grep', { mode: 'content', content: 'raw' }), { mode: 'content', numFiles: 0, filenames: [], content: 'withheld', numLines: 1 });
    assert.deepEqual(standIn('mcp__notes__read', [{ type: 'text', text: 'raw' }]), [{ type: 'text', text: 'withheld' }]);
    assert.equal(standIn('mcp__notes__query', 'raw'), 'withheld');
  });

  it("gives context after a tool call, replaces the tool's answer and sets the tab's title", () => {
    assert.equal(bridge.reply('tool-end', { context: 'inbox: 1 new' }), '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"inbox: 1 new"}}');
    assert.equal(bridge.reply('tool-end', { toolOutput: { stdout: '[redacted]' }, context: 'a secret was hidden' }), '{"hookSpecificOutput":{"hookEventName":"PostToolUse","updatedToolOutput":{"stdout":"[redacted]"},"additionalContext":"a secret was hidden"}}');
    assert.equal(bridge.reply('tool-end', { tabTitle: 'T12 build', context: 'inbox: 1 new' }), JSON.stringify({ terminalSequence: TAB_TITLE, hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'inbox: 1 new' } }));
    assert.equal(bridge.reply('tool-failed', { context: 'the send failed' }), '{"hookSpecificOutput":{"hookEventName":"PostToolUseFailure","additionalContext":"the send failed"}}');
    assert.equal(bridge.reply('tool-failed', { toolOutput: { stdout: '' } }), '');
  });

  it("replaces an MCP tool's answer in its own shape, a list or text", () => {
    assert.equal(bridge.reply('tool-end', { toolOutput: [{ type: 'text', text: '[redacted]' }] }), '{"hookSpecificOutput":{"hookEventName":"PostToolUse","updatedToolOutput":[{"type":"text","text":"[redacted]"}]}}');
    assert.equal(bridge.reply('tool-end', { toolOutput: '{"token":"[redacted]"}' }), '{"hookSpecificOutput":{"hookEventName":"PostToolUse","updatedToolOutput":"{\\"token\\":\\"[redacted]\\"}"}}');
  });

  it('gives a starting session and a starting helper their context', () => {
    assert.equal(bridge.reply('session-start', { notice: 'teamrig 1.2.3', context: 'the rules' }), '{"systemMessage":"teamrig 1.2.3","hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"the rules"}}');
    assert.equal(bridge.reply('session-start', { context: 'the rules' }), '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"the rules"}}');
    assert.equal(bridge.reply('helper-start', { context: 'the rules' }), '{"hookSpecificOutput":{"hookEventName":"SubagentStart","additionalContext":"the rules"}}');
  });

  it('blocks a stop, a helper stop and a compaction at the top level', () => {
    for (const on of ['stop', 'helper-stop', 'compact-start'] as const) {
      assert.equal(bridge.reply(on, { verdict: { kind: 'block', reason: 'read your inbox' }, notice: 'held' }), '{"decision":"block","reason":"read your inbox","systemMessage":"held"}', on);
      assert.equal(bridge.reply(on, { verdict: { kind: 'block', reason: 'read your inbox' } }), '{"decision":"block","reason":"read your inbox"}', on);
      assert.equal(bridge.reply(on, { verdict: { kind: 'allow' } }), '', on);
    }
  });

  it("tells the human at a stop, and sets the tab's title", () => {
    assert.equal(bridge.reply('stop', { notice: 'refresh due', tabTitle: 'T12 build' }), JSON.stringify({ systemMessage: 'refresh due', terminalSequence: TAB_TITLE }));
    assert.equal(bridge.reply('stop', { tabTitle: 'T12 build' }), JSON.stringify({ terminalSequence: TAB_TITLE }));
    assert.equal(bridge.reply('stop', { notice: 'refresh due' }), '{"systemMessage":"refresh due"}');
  });
});

/**
 * The hook inputs a real session sent, read through the bridge: the cases above are payloads this spec wrote, and
 * these are the ones the host wrote, so a field the host names otherwise than the bridge reads it shows here.
 */
describe('the recorded session read as hook events', () => {
  const recording = loadRecording('claude-code', new FolderNames({ cwd: resolve('/', 'work', 'app'), temp: resolve('/', 'tmp'), home: resolve('/', 'u') }));
  /** The bridge on the platform the session was recorded on: a shell call's readings follow the platform. */
  const recorded = hookBridge(toolCallShape('win32'));

  /** The name teamrig gives each event the session recorded. */
  const NAMES: Readonly<Record<string, HookEventName>> = {
    SessionStart: 'session-start',
    UserPromptSubmit: 'prompt',
    PreToolUse: 'tool-start',
    PostToolUse: 'tool-end',
    PostToolUseFailure: 'tool-failed',
    Stop: 'stop',
    SubagentStart: 'helper-start',
    SubagentStop: 'helper-stop',
    PreCompact: 'compact-start',
    PostCompact: 'compact-end',
    SessionEnd: 'session-end',
  };

  /** The kind of each tool the session called. */
  const KINDS: Readonly<Record<string, ToolKind>> = {
    Agent: 'helper',
    Bash: 'shell',
    Edit: 'edit',
    Glob: 'search',
    Grep: 'search',
    PowerShell: 'shell',
    Read: 'read',
    Write: 'edit',
  };

  /** The fields every event carries whatever happened: the rest are what one event tells. */
  const ALWAYS: ReadonlySet<string> = new Set(['name', 'hostName', 'session', 'cwd', 'transcript', 'stopActive', 'hostPrompt']);

  /** One recorded input beside the event the bridge reads out of it. */
  interface Read {
    readonly input: JsonRecord;
    readonly event: HookEvent;
  }

  /** The recorded inputs of the host's event `fired`, or of every event, as the bridge reads them, in firing order. */
  function read(fired?: string): readonly Read[] {
    const inputs = fired === undefined ? recording.inputs : inputsOf(recording, fired);
    return inputs.map(({ event: hostName, index, input }) => {
      const event = recorded.parse(JSON.stringify(input));
      if (event === undefined) {
        throw new Error(`the bridge read no event out of ${hostName} ${index}`);
      }
      return { input, event };
    });
  }

  /** The fields an event sets beyond those every event carries, sorted and joined. */
  function toldBy(event: HookEvent): string {
    return Object.entries(event)
      .filter(([field, value]) => !ALWAYS.has(field) && value !== undefined)
      .map(([field]) => field)
      .sort()
      .join(' ');
  }

  it('reads every recorded input as an event teamrig names, with its session, folder and transcript', () => {
    assert.equal(recording.platform, 'win32');
    const all = read();
    for (const { input, event } of all) {
      const fired = stringField(input, 'hook_event_name');
      assert.equal(event.hostName, fired);
      assert.notEqual(event.session, undefined, fired);
      assert.equal(event.session, stringField(input, 'session_id'), fired);
      assert.equal(event.cwd, stringField(input, 'cwd'), fired);
      assert.equal(event.transcript, stringField(input, 'transcript_path'), fired);
    }
    assert.deepEqual(Object.fromEntries(all.map(({ event }) => [event.hostName ?? '', event.name])), NAMES);
    assert.deepEqual(Object.keys(recording.recorded).sort(), Object.keys(NAMES).sort());
  });

  it('reads every recorded tool call by its kind, with its name, its id, its input and its answer as the host sent them', () => {
    const calls = read().filter(({ input }) => stringField(input, 'tool_name') !== undefined);
    assert.deepEqual([...new Set(calls.map(({ input }) => stringField(input, 'tool_name')))].sort(), Object.keys(KINDS).sort());
    for (const { input, event } of calls) {
      const { call } = event;
      const tool = stringField(input, 'tool_name') ?? '';
      assert.equal(call?.name, tool);
      assert.equal(call?.kind, KINDS[tool], tool);
      assert.equal(call?.id, stringField(input, 'tool_use_id'), tool);
      assert.deepEqual(call?.input, recordField(input, 'tool_input'), tool);
      assert.deepEqual(call?.response, input['tool_response'], tool);
    }
  });

  it("reads each kind's own fields off the recorded calls", () => {
    for (const { call } of read('PreToolUse').map(({ event }) => event)) {
      switch (call?.kind) {
        case 'shell':
          assert.equal(call.dialect, call.name === 'Bash' ? 'bash' : 'powershell');
          assert.equal(call.command, stringField(call.input, 'command'));
          assert.equal(call.readings.includes(call.command ?? ''), true, call.name);
          break;
        case 'read':
          assert.equal(call.path, stringField(call.input, 'file_path'));
          break;
        case 'edit':
          assert.equal(call.files[0]?.path, stringField(call.input, 'file_path'));
          assert.equal(call.files[0]?.change?.kind, call.name === 'Write' ? 'whole' : 'replacements');
          break;
        case 'search':
          assert.equal(call.path, stringField(call.input, 'path'));
          break;
        case 'helper':
          assert.equal(call.type, stringField(call.input, 'subagent_type') ?? 'general-purpose', 'a call that names no type runs the default agent');
          break;
        default:
          assert.fail(`the recorded call of ${call?.name ?? 'no tool'} reads as no kind this spec checks`);
      }
    }
  });

  it('reads out of each event what that event tells, and nothing it does not', () => {
    const told = Object.fromEntries(Object.keys(NAMES).map((fired) => [fired, [...new Set(read(fired).map(({ event }) => toldBy(event)))]]));
    assert.deepEqual(told, {
      SessionStart: ['start', 'model start'],
      UserPromptSubmit: ['permission prompt'],
      PreToolUse: ['call effort permission'],
      PostToolUse: ['call effort permission'],
      PostToolUseFailure: ['call effort error permission'],
      Stop: ['effort lastReply permission'],
      SubagentStart: ['helper'],
      SubagentStop: ['effort helper lastReply permission'],
      PreCompact: ['trigger'],
      PostCompact: ['trigger'],
      SessionEnd: ['reason'],
    });
  });

  it('reads the values the session recorded', () => {
    const of = <T>(fired: string, pick: (event: HookEvent) => T): readonly T[] => read(fired).map(({ event }) => pick(event));
    assert.deepEqual(of('SessionStart', ({ start }) => start), ['new', 'resumed', 'resumed', 'compacted']);
    assert.deepEqual(of('SessionStart', ({ model }) => model), [undefined, undefined, undefined, 'claude-haiku-5-5']);
    assert.deepEqual(of('SessionEnd', ({ reason }) => reason), ['other', 'other', 'other']);
    assert.deepEqual(of('PreCompact', ({ trigger }) => trigger), ['manual']);
    assert.deepEqual(of('PostCompact', ({ trigger }) => trigger), ['manual']);
    assert.deepEqual(of('Stop', ({ effort }) => effort), ['medium', 'medium']);
    assert.deepEqual(of('Stop', ({ stopActive }) => stopActive), [false, false]);
    assert.equal(of('PostToolUseFailure', ({ error }) => error)[0], 'Exit code 3');
    for (const { input, event } of [...read('Stop'), ...read('SubagentStop')]) {
      assert.equal(event.lastReply, stringField(input, 'last_assistant_message'));
    }
    for (const { input, event } of read('UserPromptSubmit')) {
      assert.equal(event.prompt, stringField(input, 'prompt'));
    }
    for (const { input, event } of [...read('SubagentStart'), ...read('SubagentStop')]) {
      assert.equal(event.helper?.id, stringField(input, 'agent_id'));
      assert.equal(event.helper?.type, stringField(input, 'agent_type'));
      assert.equal(event.helper?.transcript, stringField(input, 'agent_transcript_path'));
    }
  });
});

describe("the permission mode in Claude Code's hook input", () => {
  it('reads the recorded word default as ask, and keeps the word', () => {
    assert.deepEqual(parse({ hook_event_name: 'PreToolUse', permission_mode: 'default' })?.permission, { mode: 'ask', hostWord: 'default' });
  });

  it('keeps a word no recording holds as unmapped, until one shows the hook input carries it', () => {
    for (const word of ['auto', 'manual', 'Default', 'defaultish']) {
      assert.deepEqual(parse({ hook_event_name: 'PreToolUse', permission_mode: word })?.permission, { mode: 'unmapped', hostWord: word }, word);
    }
  });

  it('reports none for an input with no mode, or with one that is not text', () => {
    assert.equal(parse({ hook_event_name: 'SessionStart', source: 'startup' })?.permission, undefined);
    assert.equal(parse({ hook_event_name: 'PreToolUse', permission_mode: 3 })?.permission, undefined);
  });
});
