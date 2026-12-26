import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hookBridge } from './hook-bridge.ts';
import { toolCallShape } from './tool-call.ts';

describe('an OpenCode hook input', () => {
  const bridge = hookBridge(toolCallShape('linux'));

  it('reads a tool call its shim names as tool-start, with the session, directory and call', () => {
    const event = bridge.parse(
      JSON.stringify({ tool: 'bash', sessionID: 's1', id: 'c1', input: { command: 'git push' }, __teamrig_host: 'tool.execute.before', __teamrig_cwd: '/work/app' }),
      'tool-start',
    );
    assert.equal(event?.name, 'tool-start');
    assert.equal(event?.session, 's1');
    assert.equal(event?.cwd, '/work/app');
    assert.equal(event?.call?.kind, 'shell');
    assert.equal(event?.call?.id, 'c1');
  });

  it('reads a tool end as tool-end and keeps the result for redaction', () => {
    const event = bridge.parse(
      JSON.stringify({ tool: 'read', sessionID: 's1', status: 'completed', result: 'a secret', __teamrig_host: 'tool.execute.after' }),
      'tool-end',
    );
    assert.equal(event?.name, 'tool-end');
    assert.equal(event?.call?.replaceable, 'a secret');
    assert.ok(event?.call !== undefined);
    // The shim puts only a text toolOutput in the result, so the stand-in is the notice alone (T7943).
    assert.equal(bridge.withheldAnswer?.(event.call, 'withheld'), 'withheld');
  });

  it('reads a prompt and a session context with the model', () => {
    const prompt = bridge.parse(JSON.stringify({ sessionID: 's1', prompt: { text: 'hello' }, __teamrig_host: 'session.prompt' }), 'prompt');
    assert.equal(prompt?.prompt, 'hello');
    const context = bridge.parse(JSON.stringify({ sessionID: 's1', model: { providerID: 'opencode', modelID: 'm' }, __teamrig_host: 'session.context' }), 'session-start');
    assert.equal(context?.model, 'opencode/m');
  });

  it('reads a child session as a helper start from the parent the shim adds', () => {
    const event = bridge.parse(JSON.stringify({ sessionID: 'child', agent: 'probe-helper', __teamrig_parent: 'parent', __teamrig_host: 'session.context' }));
    assert.equal(event?.name, 'helper-start');
    assert.equal(event?.helper?.id, 'parent');
    assert.equal(event?.helper?.type, 'probe-helper');
  });

  it('writes a refusal as one JSON reply the shim maps back', () => {
    const reply = bridge.reply('tool-start', { verdict: { kind: 'deny', reason: 'no push' } });
    assert.deepEqual(JSON.parse(reply), { verdict: { kind: 'deny', reason: 'no push' } });
  });

  it('names why an input is unreadable, so a guard refuses rather than pass it', () => {
    assert.equal(bridge.unreadable?.('[]', 'tool-start'), 'the tool-start hook input is no JSON object');
    assert.equal(bridge.unreadable?.('{}', 'not-an-event'), 'not-an-event is no event this bridge knows');
    assert.equal(bridge.parse('[]', 'tool-start'), undefined);
  });

  it('refuses at the pre-tool step a patch whose text the reader cannot read', () => {
    const payload = (patchText: string): string =>
      JSON.stringify({ tool: 'patch', sessionID: 's1', id: 'c1', input: { patchText }, __teamrig_host: 'tool.execute.before' });
    const readable = bridge.unreadable?.(
      payload('*** Begin Patch\n*** Add File: notes.md\n+hello\n*** End Patch'),
      'tool-start',
    );
    assert.equal(readable, undefined);
    const unreadable = bridge.unreadable?.(payload('not a patch'), 'tool-start');
    assert.ok(typeof unreadable === 'string' && unreadable.includes('patch'), String(unreadable));
    const unwrapped = bridge.unreadable?.(payload('*** Update File: .env\n@@\n-A=1\n+A=2'), 'tool-start');
    assert.ok(typeof unwrapped === 'string' && unwrapped.includes('Begin Patch'), String(unwrapped));
  });

  it('reads a websearch permission resource into query, not url', () => {
    const event = bridge.parse(
      JSON.stringify({ sessionID: 's1', action: 'websearch', resources: ['teamrig docs'], __teamrig_host: 'permission.evaluate' }),
      'permission-prompt',
    );
    assert.equal(event?.call?.kind, 'web');
    assert.equal(event?.call?.kind === 'web' ? event.call.url : undefined, undefined);
    assert.equal(event?.call?.kind === 'web' ? event.call.input['query'] : undefined, 'teamrig docs');
  });

  it('reads every named event, the fields a tool end and a stop carry, and the host delivery', () => {
    const permission = bridge.parse(JSON.stringify({ sessionID: 's', action: 'edit', resources: ['/a'] }), 'permission-prompt');
    assert.equal(permission?.name, 'permission-prompt');
    assert.equal(permission?.call?.kind, 'edit');
    assert.equal(permission?.call?.kind === 'edit' ? permission.call.files[0]?.path : undefined, '/a');
    assert.equal(bridge.parse(JSON.stringify({ sessionID: 's' }), 'stop')?.name, 'stop');
    const failed = bridge.parse(JSON.stringify({ sessionID: 's', tool: 'read', error: { message: 'nope' } }), 'tool-failed');
    assert.equal(failed?.error, 'nope');
    assert.equal(bridge.parse(JSON.stringify({ sessionID: 's', error: 'plain' }), 'tool-failed')?.error, 'plain');
    assert.equal(bridge.parse(JSON.stringify({ sessionID: 's', model: 'opencode/m' }), 'session-start')?.model, 'opencode/m');
    assert.equal(bridge.parse(JSON.stringify({ sessionID: 's', model: { providerID: 'opencode' } }), 'session-start')?.model, undefined);
    assert.equal(bridge.parse(JSON.stringify({ sessionID: 's', delivery: 'host' }), 'prompt')?.hostPrompt, true);
    assert.equal(bridge.parse(JSON.stringify({ sessionID: 's' })), undefined);
    assert.equal(bridge.parse(JSON.stringify({ sessionID: 's', __teamrig_host: 'nope' })), undefined);
    assert.equal(bridge.unreadable?.(JSON.stringify({ sessionID: 's' }), 'tool-start'), undefined);
    assert.equal(bridge.unreadable?.(JSON.stringify({ sessionID: 's', __teamrig_host: 'session.prompt' }), 'prompt'), undefined);
    assert.equal(bridge.reply('prompt', { context: 'x' }), JSON.stringify({ context: 'x' }));
    assert.equal(bridge.reply('stop', {}), '{}');
  });

  it('builds the normalized call of a permission evaluation from its action, resources and source id', () => {
    const shell = bridge.parse(
      JSON.stringify({
        sessionID: 's1',
        action: 'bash',
        resources: ['git push origin main'],
        source: { type: 'tool', messageID: 'm1', id: 'c1' },
        effect: 'ask',
        __teamrig_host: 'permission.evaluate',
      }),
      'permission-prompt',
    );
    assert.equal(shell?.name, 'permission-prompt');
    assert.equal(shell?.hostName, 'permission.evaluate');
    assert.equal(shell?.call?.kind, 'shell');
    assert.equal(shell?.call?.kind === 'shell' ? shell.call.command : undefined, 'git push origin main');
    assert.equal(shell?.call?.id, 'c1');
    const read = bridge.parse(JSON.stringify({ sessionID: 's1', action: 'read', resources: ['/srv/work/.ssh/id_rsa'] }), 'permission-prompt');
    assert.equal(read?.call?.kind, 'read');
    assert.equal(read?.call?.kind === 'read' ? read.call.path : undefined, '/srv/work/.ssh/id_rsa');
    const patched = bridge.parse(JSON.stringify({ sessionID: 's1', action: 'edit', metadata: { filePath: 'app/.env' }, resources: [] }), 'permission-prompt');
    assert.equal(patched?.call?.kind, 'edit');
    assert.equal(patched?.call?.kind === 'edit' ? patched.call.files[0]?.path : undefined, 'app/.env');
  });
});
