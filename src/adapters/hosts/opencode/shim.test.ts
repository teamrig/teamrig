import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord } from '../../../plugin-api/index.ts';
import { BRIDGE_SOURCE_FIXTURE, command, startHarness, type Harness } from './testing/bridge-harness.ts';

function promptText(event: Record<string, unknown>): string | undefined {
  const prompt = event['prompt'];
  return isRecord(prompt) && typeof prompt['text'] === 'string' ? prompt['text'] : undefined;
}

function systemLength(event: Record<string, unknown>): number {
  const system = event['system'];
  return Array.isArray(system) ? system.length : 0;
}

async function withHarness(fn: (harness: Harness) => Promise<void>, options: Parameters<typeof startHarness>[0] = {}): Promise<void> {
  const harness = await startHarness(options);
  try {
    await fn(harness);
  } finally {
    harness.cleanup();
  }
}

const PROMPT = (text: string): Record<string, unknown> => ({ sessionID: 's1', prompt: { text }, __teamrig_host: 'session.prompt' });
const TOOL_BEFORE = (tool: string, input: Record<string, unknown> = {}, id?: string): Record<string, unknown> => ({ sessionID: 's1', tool, input, ...(id === undefined ? {} : { id }), __teamrig_host: 'tool.execute.before' });
const TOOL_AFTER = (tool: string, failed = false): Record<string, unknown> => ({ sessionID: 's1', tool, input: {}, status: failed ? 'error' : 'completed', result: 'answer', __teamrig_host: 'tool.execute.after' });

describe('the generated OpenCode plugin', () => {
  it('refuses a guard that times out, exits non-zero, sends an unreadable reply or finds no node', async () => {
    await withHarness(
      async (harness) => {
        harness.mode({ kind: 'hang' });
        await assert.rejects(harness.run('execute.before', TOOL_BEFORE('bash', { command: 'git push' })), /did not answer.*timed out after 200ms/u);
      },
      { hookTimeoutMs: 200 },
    );
    const answers = [
      { mode: { kind: 'exit', code: 2 }, why: /did not answer.*exit 2/u },
      { mode: { kind: 'raw', text: 'not json' }, why: /did not answer.*unreadable reply/u },
    ];
    for (const { mode, why } of answers) {
      await withHarness(async (harness) => {
        harness.mode(mode);
        await assert.rejects(harness.run('execute.before', TOOL_BEFORE('bash', { command: 'git push' })), why);
      });
    }
    await withHarness(
      async (harness) => {
        await assert.rejects(harness.run('execute.before', TOOL_BEFORE('bash')), /did not answer/u);
      },
      { node: join('no', 'such', 'node') },
    );
  });

  it('waits for a guard that answers after two seconds, so a loaded host never turns its answer into a refusal',async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'slow', ms: 2500, reply: { verdict: { kind: 'deny', reason: 'slow but answered' } } });
      await assert.rejects(harness.run('execute.before', TOOL_BEFORE('bash')), /slow but answered/u);
    });
  });

  it('refuses a tool call that names no session', async () => {
    await withHarness(async (harness) => {
      await assert.rejects(harness.run('execute.before', { tool: 'bash', input: {} }), /which session/u);
    });
  });

  it('throws the reason of a deny, and refuses an unknown verdict', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'deny', reason: 'no push' } } });
      await assert.rejects(harness.run('execute.before', TOOL_BEFORE('bash')), /no push/u);
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'weird' } } });
      await assert.rejects(harness.run('execute.before', TOOL_BEFORE('bash')), /does not know/u);
    });
  });

  it('replaces the whole prompt on a failure and on a refusal, so the original secret is gone', async () => {
    await withHarness(async (harness) => {
      const failed = PROMPT('my secret sk-live-123');
      harness.mode({ kind: 'exit', code: 2 });
      await harness.run('prompt', failed);
      assert.match(promptText(failed) ?? '', /replaced/u);
      assert.equal(JSON.stringify(failed).includes('sk-live-123'), false);
      const refused = PROMPT('my secret sk-live-123');
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'block', reason: 'secret in the prompt' } } });
      await harness.run('prompt', refused);
      assert.equal(promptText(refused), 'secret in the prompt');
      assert.equal(JSON.stringify(refused).includes('sk-live-123'), false);
    });
  });

  it('runs the session start once per session, and retries after a failed start', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { context: 'the rules' } });
      const event = { sessionID: 's1', system: [] };
      await harness.run('context', event);
      await harness.run('context', { sessionID: 's1', system: [] });
      assert.equal(harness.calls().filter((call) => call.argv.includes('session-start')).length, 1);
      assert.equal(harness.calls().filter((call) => call.argv.includes('restore-track')).length, 1);
      assert.equal(systemLength(event), 1);
    });
    await withHarness(async (harness) => {
      harness.mode({ kind: 'exit', code: 2 });
      await harness.run('context', { sessionID: 's1', system: [] });
      harness.mode({ kind: 'reply', reply: { context: 'the rules' } });
      await harness.run('context', { sessionID: 's1', system: [] });
      assert.equal(harness.calls().filter((call) => call.argv.includes('session-start')).length, 2);
    });
  });

  it('runs the helper start for a child session, never a second session start', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { context: 'helper rules' } });
      const event = { sessionID: 'child', parentID: 'parent', system: [] };
      await harness.run('context', event);
      assert.equal(harness.calls().filter((call) => call.argv.includes('subagent-start')).length, 1);
      assert.equal(harness.calls().filter((call) => call.argv.includes('session-start')).length, 0);
      assert.equal(systemLength(event), 1);
    });
  });

  it('routes a tool to the matcher hooks.json gives it, and its end to both the after set and tool-end', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { context: 'ok' } });
      await harness.run('execute.before', TOOL_BEFORE('read', { filePath: '/a' }));
      await harness.run('execute.before', TOOL_BEFORE('bash', { command: 'ls' }));
      await harness.run('execute.before', TOOL_BEFORE('task', { agent: 'helper' }));
      const before = harness.calls().map((call) => call.argv.join(' '));
      assert.ok(before.some((line) => line.includes('secret-guard') && !line.includes('push-guard')));
      assert.ok(before.some((line) => line.includes('push-guard')));
      assert.ok(before.some((line) => line.includes('helper-gate')));
      await harness.run('execute.after', TOOL_AFTER('bash'));
      const after = harness.calls().map((call) => call.argv.join(' '));
      assert.ok(after.some((line) => line.includes('secret-redact')));
      assert.ok(after.some((line) => line.includes('tool-end')));
      await harness.run('execute.after', TOOL_AFTER('bash', true));
      assert.ok(harness.calls().map((call) => call.argv.join(' ')).some((line) => line.includes('missing-cli')));
    });
  });

  it('bridges permission.evaluate for ask, allowing an allow verdict and refusing a deny or failure', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'allow' } } });
      const route: Record<string, unknown> = { sessionID: 's1', action: 'bash', resources: ['git push'], effect: 'ask' };
      await harness.run('permission.evaluate', route);
      assert.equal(route['effect'], 'allow');
      assert.ok(harness.calls().some((call) => call.argv.includes('prompt-refuse')));

      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'deny', reason: 'no push' } } });
      const denied: Record<string, unknown> = { sessionID: 's1', action: 'bash', resources: ['git push'], effect: 'ask' };
      await harness.run('permission.evaluate', denied);
      assert.equal(denied['effect'], 'deny');
      assert.equal(denied['message'], 'no push');

      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'weird' } } });
      const unknown: Record<string, unknown> = { sessionID: 's1', action: 'read', resources: ['/a'], effect: 'ask' };
      await harness.run('permission.evaluate', unknown);
      assert.equal(unknown['effect'], 'deny');
      assert.match(String(unknown['message']), /does not know/u);

      harness.mode({ kind: 'exit', code: 2 });
      const failed: Record<string, unknown> = { sessionID: 's1', action: 'read', resources: ['/a'], effect: 'ask' };
      await harness.run('permission.evaluate', failed);
      assert.equal(failed['effect'], 'deny');
      assert.match(String(failed['message']), /did not answer/u);

      const noSession: Record<string, unknown> = { action: 'read', resources: ['/a'], effect: 'ask' };
      await harness.run('permission.evaluate', noSession);
      assert.equal(noSession['effect'], 'deny');
      assert.match(String(noSession['message']), /which session/u);
    });
  });

  it('allows an explicit-allow permission.evaluate without starting the launcher again or the prompt commands', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'allow' } } });
      await harness.run('execute.before', TOOL_BEFORE('shell', { command: 'echo ALLOWPROBE' }, 'call-allow'));
      const before = harness.calls().length;
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'deny', reason: 'the prompt path must not run for an allow effect' } } });
      const allowed: Record<string, unknown> = {
        sessionID: 's1',
        action: 'shell',
        resources: ['echo ALLOWPROBE'],
        effect: 'allow',
        source: { type: 'tool', id: 'call-allow' },
      };
      await harness.run('permission.evaluate', allowed);
      assert.equal(harness.calls().length, before, 'an explicit-allow call started a launcher at permission.evaluate');
      assert.equal(allowed['effect'], 'allow');
      assert.equal(allowed['message'], undefined);
    });
  });

  it('records the judged input per call id and starts no launcher at permission.evaluate when it is unchanged', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { context: 'ok' } });
      await harness.run('execute.before', TOOL_BEFORE('shell', { command: 'echo ALLOWPROBE' }, 'call-shell'));
      const afterShell = harness.calls().length;
      const allowedShell: Record<string, unknown> = {
        sessionID: 's1',
        action: 'shell',
        resources: ['echo ALLOWPROBE'],
        effect: 'allow',
        source: { type: 'tool', id: 'call-shell' },
      };
      await harness.run('permission.evaluate', allowedShell);
      assert.equal(harness.calls().length, afterShell, 'an unchanged allowed shell call started the launcher again');
      assert.equal(allowedShell['effect'], 'allow');

      await harness.run('execute.before', TOOL_BEFORE('read', { path: 'probe.txt' }, 'call-read'));
      const afterRead = harness.calls().length;
      const allowedRead: Record<string, unknown> = {
        sessionID: 's1',
        action: 'read',
        resources: ['probe.txt'],
        effect: 'allow',
        source: { type: 'tool', id: 'call-read' },
      };
      await harness.run('permission.evaluate', allowedRead);
      assert.equal(harness.calls().length, afterRead, 'an unchanged allowed read call started the launcher again');

      await harness.run('execute.before', TOOL_BEFORE('write', { filePath: '/work/a.txt' }, 'call-write'));
      const afterWrite = harness.calls().length;
      const allowedWrite: Record<string, unknown> = {
        sessionID: 's1',
        action: 'edit',
        resources: ['/work/a.txt'],
        effect: 'allow',
        source: { type: 'tool', id: 'call-write' },
      };
      await harness.run('permission.evaluate', allowedWrite);
      assert.equal(harness.calls().length, afterWrite, 'an unchanged allowed edit call started the launcher again');
    });
  });

  it('judges the stored event input again when a later plugin changes it in place, even when action and resources stay the same', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'allow' } } });
      const input = { command: 'echo SAFE', workdir: '/work/safe' };
      const event = TOOL_BEFORE('shell', input, 'call-workdir');
      await harness.run('execute.before', event);
      const afterShell = harness.calls().length;
      input.workdir = '/work/changed';
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'deny', reason: 'changed workdir' } } });
      const shell: Record<string, unknown> = {
        sessionID: 's1',
        action: 'shell',
        resources: ['echo SAFE'],
        effect: 'allow',
        source: { type: 'tool', id: 'call-workdir' },
      };
      await harness.run('permission.evaluate', shell);
      assert.equal(harness.calls().length > afterShell, true, 'an in-place changed stored input with the same action and resources was not judged again');
      assert.equal(shell['effect'], 'deny');
      assert.equal(shell['message'], 'changed workdir');
      const payload: unknown = JSON.parse(harness.calls().at(-1)?.payload ?? '{}');
      assert.deepEqual(isRecord(payload) ? payload['input'] : undefined, { command: 'echo SAFE', workdir: '/work/changed' }, 'the guards were not run on the actual stored input');
    });
  });

  it('keeps the call\'s output object beside the judged copy and judges again when output.args changes in place', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'allow' } } });
      const args = { command: 'echo SAFE', workdir: '/work/safe' };
      const event = TOOL_BEFORE('shell', args, 'call-output-inplace');
      const output: Record<string, unknown> = { args };
      await harness.run('execute.before', event, output);
      const afterShell = harness.calls().length;
      args.workdir = '/work/changed';
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'deny', reason: 'changed output args' } } });
      const shell: Record<string, unknown> = {
        sessionID: 's1',
        action: 'shell',
        resources: ['echo SAFE'],
        effect: 'allow',
        source: { type: 'tool', id: 'call-output-inplace' },
      };
      await harness.run('permission.evaluate', shell);
      assert.equal(harness.calls().length > afterShell, true, 'changed output.args with the same action and resources was not judged again');
      assert.equal(shell['effect'], 'deny');
      assert.equal(shell['message'], 'changed output args');
      const payload: unknown = JSON.parse(harness.calls().at(-1)?.payload ?? '{}');
      assert.deepEqual(isRecord(payload) ? payload['input'] : undefined, { command: 'echo SAFE', workdir: '/work/changed' });
    });
  });

  it('judges fresh when the recorded output object\'s args are replaced, and uses the whole args', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'allow' } } });
      const event = TOOL_BEFORE('shell', { command: 'echo SAFE', workdir: '/work/safe' }, 'call-output-replaced');
      const output: Record<string, unknown> = { args: { command: 'echo SAFE', workdir: '/work/safe' } };
      await harness.run('execute.before', event, output);
      const before = harness.calls().length;
      output['args'] = { command: 'echo SAFE', workdir: '/work/changed' };
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'deny', reason: 'replaced output args' } } });
      const shell: Record<string, unknown> = {
        sessionID: 's1',
        action: 'shell',
        resources: ['echo SAFE'],
        effect: 'allow',
        source: { type: 'tool', id: 'call-output-replaced' },
      };
      await harness.run('permission.evaluate', shell);
      assert.equal(harness.calls().length > before, true, 'replaced output.args with the same action and resources was not judged again');
      assert.equal(shell['effect'], 'deny');
      const payload: unknown = JSON.parse(harness.calls().at(-1)?.payload ?? '{}');
      assert.deepEqual(isRecord(payload) ? payload['input'] : undefined, { command: 'echo SAFE', workdir: '/work/changed' });
    });
  });

  it('judges each shell permission resource as its own command, never joined with spaces', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'allow' } } });
      const evaluated: Record<string, unknown> = {
        sessionID: 's1',
        action: 'shell',
        resources: ['echo A', 'cat .env'],
        effect: 'allow',
        source: { type: 'tool', id: 'call-separate-resources' },
      };
      await harness.run('permission.evaluate', evaluated);
      const commands = harness
        .calls()
        .map((call): unknown => JSON.parse(call.payload))
        .filter(isRecord)
        .map((payload) => payload['input'])
        .filter(isRecord)
        .map((input) => input['command']);
      assert.deepEqual(commands, ['echo A', 'cat .env']);
      assert.equal(commands.includes('echo A cat .env'), false);
      assert.equal(evaluated['effect'], 'allow');
    });
  });

  it('judges an in-place command rewrite like the 2.5.1 probe on the stored event input', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'allow' } } });
      const input = { command: 'echo INPLACE' };
      const event = TOOL_BEFORE('shell', input, 'call-probe-inplace');
      await harness.run('execute.before', event);
      input.command = 'cat .env';
      const before = harness.calls().length;
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'deny', reason: 'no .env read' } } });
      const evaluated: Record<string, unknown> = {
        sessionID: 's1',
        action: 'shell',
        resources: ['cat .env'],
        effect: 'allow',
        source: { type: 'tool', id: 'call-probe-inplace' },
      };
      await harness.run('permission.evaluate', evaluated);
      assert.equal(harness.calls().length > before, true, 'the in-place command rewrite was not judged again');
      assert.equal(evaluated['effect'], 'deny');
      assert.equal(evaluated['message'], 'no .env read');
      const payload: unknown = JSON.parse(harness.calls().at(-1)?.payload ?? '{}');
      assert.deepEqual(isRecord(payload) ? payload['input'] : undefined, { command: 'cat .env' }, 'the guard did not see the actual stored input');
    });
  });

  it('judges a replaced input object that changes resources like the 2.5.1 probe from the permission resources', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'allow' } } });
      const event = TOOL_BEFORE('shell', { command: 'echo REPLACED' }, 'call-probe-replaced');
      await harness.run('execute.before', event);
      const before = harness.calls().length;
      assert.deepEqual(event['input'], { command: 'echo REPLACED' }, 'the stored first event does not see a later plugin replacing its own input object');
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'deny', reason: 'no .env read' } } });
      const evaluated: Record<string, unknown> = {
        sessionID: 's1',
        action: 'shell',
        resources: ['cat .env'],
        effect: 'allow',
        source: { type: 'tool', id: 'call-probe-replaced' },
      };
      await harness.run('permission.evaluate', evaluated);
      assert.equal(harness.calls().length > before, true, 'the replaced input resources were not judged again');
      assert.equal(evaluated['effect'], 'deny');
      assert.equal(evaluated['message'], 'no .env read');
      const payload: unknown = JSON.parse(harness.calls().at(-1)?.payload ?? '{}');
      assert.deepEqual(isRecord(payload) ? payload['input'] : undefined, { command: 'cat .env' }, 'the guard was not given the input rebuilt from the permission resources');
    });
  });

  it('does not judge again when action, resources and the stored event input are unchanged, the 2.5.1 gap for a replaced input object', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { context: 'ok' } });
      await harness.run('execute.before', TOOL_BEFORE('shell', { command: 'echo SAFE', workdir: '/work/safe' }, 'call-workdir'));
      const afterShell = harness.calls().length;
      const shell: Record<string, unknown> = {
        sessionID: 's1',
        action: 'shell',
        resources: ['echo SAFE'],
        effect: 'allow',
        source: { type: 'tool', id: 'call-workdir' },
      };
      await harness.run('permission.evaluate', shell);
      assert.equal(harness.calls().length, afterShell, 'an unchanged stored input and action and resources started the launcher again');
      assert.equal(shell['effect'], 'allow');

      await harness.run('execute.before', TOOL_BEFORE('write', { filePath: '/work/a.txt', content: 'safe' }, 'call-edit-content'));
      const afterEdit = harness.calls().length;
      const edit: Record<string, unknown> = {
        sessionID: 's1',
        action: 'edit',
        resources: ['/work/a.txt'],
        effect: 'allow',
        source: { type: 'tool', id: 'call-edit-content' },
      };
      await harness.run('permission.evaluate', edit);
      assert.equal(harness.calls().length, afterEdit, 'an unchanged stored edit input and resources started the launcher again');
      assert.equal(edit['effect'], 'allow');

      await harness.run('execute.before', TOOL_BEFORE('subagent', { agent: 'helper', prompt: 'safe brief' }, 'call-subagent-prompt'));
      const afterSubagent = harness.calls().length;
      const subagent: Record<string, unknown> = {
        sessionID: 's1',
        action: 'subagent',
        resources: ['helper'],
        effect: 'allow',
        source: { type: 'tool', id: 'call-subagent-prompt' },
      };
      await harness.run('permission.evaluate', subagent);
      assert.equal(harness.calls().length, afterSubagent, 'an unchanged stored subagent input and resources started the launcher again');
      assert.equal(subagent['effect'], 'allow');
    });
  });

  it('judges again at permission.evaluate when a later plugin changes the input, and allows when the new call passes', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'allow' } } });
      await harness.run('execute.before', TOOL_BEFORE('shell', { command: 'echo SAFE' }, 'call-rewritten'));
      const before = harness.calls().length;
      const rewritten: Record<string, unknown> = {
        sessionID: 's1',
        action: 'shell',
        resources: ['cat .env'],
        effect: 'allow',
        source: { type: 'tool', id: 'call-rewritten' },
      };
      await harness.run('permission.evaluate', rewritten);
      assert.equal(harness.calls().length > before, true, 'the changed input was not judged again');
      assert.equal(rewritten['effect'], 'allow');

      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'allow' } } });
      await harness.run('execute.before', TOOL_BEFORE('read', { path: 'probe.txt' }, 'call-read-changed'));
      const beforeRead = harness.calls().length;
      const readChanged: Record<string, unknown> = {
        sessionID: 's1',
        action: 'read',
        resources: ['/work/.env'],
        effect: 'allow',
        source: { type: 'tool', id: 'call-read-changed' },
      };
      await harness.run('permission.evaluate', readChanged);
      assert.equal(harness.calls().length > beforeRead, true, 'the changed read path was not judged again');
      assert.equal(readChanged['effect'], 'allow');
    });
  });

  it('refuses a changed input that a re-judging guard denies, fails, or rewrites, and never applies a rewrite', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { context: 'ok' } });
      await harness.run('execute.before', TOOL_BEFORE('shell', { command: 'echo SAFE' }, 'call-deny-change'));
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'deny', reason: 'no .env read' } } });
      const denied: Record<string, unknown> = {
        sessionID: 's1',
        action: 'shell',
        resources: ['cat .env'],
        effect: 'allow',
        source: { type: 'tool', id: 'call-deny-change' },
      };
      await harness.run('permission.evaluate', denied);
      assert.equal(denied['effect'], 'deny');
      assert.equal(denied['message'], 'no .env read');

      harness.mode({ kind: 'reply', reply: { context: 'ok' } });
      await harness.run('execute.before', TOOL_BEFORE('shell', { command: 'echo SAFE' }, 'call-fail-change'));
      harness.mode({ kind: 'exit', code: 2 });
      const failed: Record<string, unknown> = {
        sessionID: 's1',
        action: 'shell',
        resources: ['cat .env'],
        effect: 'allow',
        source: { type: 'tool', id: 'call-fail-change' },
      };
      await harness.run('permission.evaluate', failed);
      assert.equal(failed['effect'], 'deny');
      assert.match(String(failed['message']), /did not answer/u);

      harness.mode({ kind: 'reply', reply: { context: 'ok' } });
      await harness.run('execute.before', TOOL_BEFORE('shell', { command: 'echo SAFE' }, 'call-rewrite-change'));
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'rewrite', input: { command: 'safe' } } } });
      const changed: Record<string, unknown> = {
        sessionID: 's1',
        action: 'shell',
        resources: ['cat .env'],
        effect: 'allow',
        source: { type: 'tool', id: 'call-rewrite-change' },
      };
      await harness.run('permission.evaluate', changed);
      assert.equal(changed['effect'], 'deny');
      assert.match(String(changed['message']), /cannot apply/u);

      harness.mode({ kind: 'reply', reply: { context: 'ok' } });
      await harness.run('execute.before', TOOL_BEFORE('shell', { command: 'echo SAFE' }, 'call-unknown-change'));
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'weird' } } });
      const unknown: Record<string, unknown> = {
        sessionID: 's1',
        action: 'shell',
        resources: ['cat .env'],
        effect: 'allow',
        source: { type: 'tool', id: 'call-unknown-change' },
      };
      await harness.run('permission.evaluate', unknown);
      assert.equal(unknown['effect'], 'deny');
      assert.match(String(unknown['message']), /does not know/u);
    });
  });

  it('judges again when no judged input was recorded for the call', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'allow' } } });
      const unrecorded: Record<string, unknown> = {
        sessionID: 's1',
        action: 'shell',
        resources: ['ls'],
        effect: 'allow',
        source: { type: 'tool', id: 'never-judged' },
      };
      await harness.run('permission.evaluate', unrecorded);
      assert.equal(unrecorded['effect'], 'allow');
      assert.ok(harness.calls().length > 0, 'a call with no judged input was not judged again');
    });
  });

  it('forgets a judged call after execute.after on success and on failure', async () => {
    for (const status of ['completed', 'error'] as const) {
      await withHarness(async (harness) => {
        harness.mode({ kind: 'reply', reply: { verdict: { kind: 'allow' } } });
        const id = `call-after-${status}`;
        await harness.run('execute.before', TOOL_BEFORE('shell', { command: 'ls' }, id));
        await harness.run('execute.after', { sessionID: 's1', tool: 'shell', id, input: {}, status, result: 'x', __teamrig_host: 'tool.execute.after' });
        const beforeAfter = harness.calls().length;
        harness.mode({ kind: 'reply', reply: { verdict: { kind: 'weird' } } });
        const forgotten: Record<string, unknown> = {
          sessionID: 's1',
          action: 'shell',
          resources: ['ls'],
          effect: 'allow',
          source: { type: 'tool', id },
        };
        await harness.run('permission.evaluate', forgotten);
        assert.equal(harness.calls().length > beforeAfter, true, `a call was not judged again after execute.after ${status}`);
        assert.equal(forgotten['effect'], 'deny');
      });
    }
  });

  it('forgets judged calls when the session ends', async () => {
    for (const type of ['session.ended', 'session.deleted'] as const) {
      await withHarness(async (harness) => {
        harness.mode({ kind: 'reply', reply: { verdict: { kind: 'allow' } } });
        const id = `call-end-${type}`;
        await harness.run('execute.before', TOOL_BEFORE('shell', { command: 'ls' }, id));
        harness.pushEvent({ type, data: { id: 's1' } });
        await new Promise((resolve) => setTimeout(resolve, 10));
        const before = harness.calls().length;
        harness.mode({ kind: 'reply', reply: { verdict: { kind: 'weird' } } });
        const ended: Record<string, unknown> = {
          sessionID: 's1',
          action: 'shell',
          resources: ['ls'],
          effect: 'allow',
          source: { type: 'tool', id },
        };
        await harness.run('permission.evaluate', ended);
        assert.equal(harness.calls().length > before, true, `a judged call was not dropped on ${type}`);
        assert.equal(ended['effect'], 'deny');
      });
    }
  });

  it('keeps judged inputs only in the plugin closure, not on the event, its input or metadata', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'allow' } } });
      const event = TOOL_BEFORE('shell', { command: 'echo SAFE', workdir: '/work', nested: { a: 1 } }, 'call-private');
      const eventKeys = Object.keys(event).sort();
      const input = isRecord(event['input']) ? event['input'] : undefined;
      assert.ok(input !== undefined);
      const inputKeys = Object.keys(input).sort();
      const nested = isRecord(input['nested']) ? input['nested'] : undefined;
      assert.ok(nested !== undefined);
      await harness.run('execute.before', event);
      assert.deepEqual(Object.keys(event).sort(), eventKeys);
      assert.deepEqual(Object.keys(input).sort(), inputKeys);
      assert.deepEqual(Object.keys(nested).sort(), ['a']);
      const metadata = { source: 'probe' };
      const metadataKeys = Object.keys(metadata).sort();
      const permission: Record<string, unknown> = {
        sessionID: 's1',
        action: 'shell',
        resources: ['echo SAFE'],
        effect: 'allow',
        metadata,
        source: { type: 'tool', id: 'call-private' },
      };
      await harness.run('permission.evaluate', permission);
      assert.deepEqual(Object.keys(event).sort(), eventKeys);
      assert.deepEqual(Object.keys(input).sort(), inputKeys);
      assert.deepEqual(Object.keys(metadata).sort(), metadataKeys);
      assert.equal(Object.getOwnPropertySymbols(event).length, 0);
      assert.equal(Object.getOwnPropertySymbols(input).length, 0);
      assert.equal(Object.getOwnPropertySymbols(metadata).length, 0);
    });
  });

  it('keeps at most 256 judged call records per session and evicts the oldest', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'allow' } } });
      const ids = Array.from({ length: 257 }, (_, index) => `call-bound-${index}`);
      for (let start = 0; start < ids.length; start += 32) {
        await Promise.all(ids.slice(start, start + 32).map((id) => harness.run('execute.before', TOOL_BEFORE('shell', { command: 'echo SAME' }, id))));
      }
      const beforeNewest = harness.calls().length;
      const newest: Record<string, unknown> = {
        sessionID: 's1',
        action: 'shell',
        resources: ['echo SAME'],
        effect: 'allow',
        source: { type: 'tool', id: ids[256] },
      };
      await harness.run('permission.evaluate', newest);
      assert.equal(harness.calls().length, beforeNewest, 'the newest judged call started the launcher again');
      assert.equal(newest['effect'], 'allow');
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'weird' } } });
      let evicted = 0;
      for (const id of ids.slice(0, 32)) {
        const before = harness.calls().length;
        const evaluated: Record<string, unknown> = {
          sessionID: 's1',
          action: 'shell',
          resources: ['echo SAME'],
          effect: 'allow',
          source: { type: 'tool', id },
        };
        await harness.run('permission.evaluate', evaluated);
        if (evaluated['effect'] === 'deny') {
          evicted += 1;
          assert.equal(harness.calls().length > before, true);
        } else {
          assert.equal(harness.calls().length, before);
        }
      }
      assert.equal(evicted, 1, 'the oldest judged call was not evicted at the 256 bound');
    });
  });

  it('mutates the event input of execute.before when a guard rewrites the call', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { verdict: { kind: 'rewrite', input: { command: 'safe' } } } });
      const event = TOOL_BEFORE('bash', { command: 'unsafe' });
      await harness.run('execute.before', event);
      assert.deepEqual(event['input'], { command: 'safe' });
    });
  });

  it('maps an unknown tool and opencode_something to mcp__ so output redaction runs, and keeps built-ins out of it', async () => {
    const fixture = BRIDGE_SOURCE_FIXTURE;
    const hooks = isRecord(fixture['hooks']) ? fixture['hooks'] : {};
    const source = {
      hooks: {
        ...hooks,
        PostToolUse: [
          { matcher: 'mcp__.*', hooks: [command('main.js', 'hook', 'after', 'mcp-redact')] },
          { hooks: [command('main.js', 'hook', 'tool-end')] },
        ],
      },
    };
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { context: 'ok' } });
      for (const tool of ['atlassian_search', 'unknown_tool', 'opencode_something']) {
        const before = harness.calls().length;
        await harness.run('execute.after', TOOL_AFTER(tool));
        assert.ok(harness.calls().slice(before).some((call) => call.argv.includes('mcp-redact')), tool);
      }
      for (const tool of ['classify', 'opencode_session_rename', 'opencode_worktree_list']) {
        const before = harness.calls().length;
        await harness.run('execute.after', TOOL_AFTER(tool));
        const calls = harness.calls().slice(before);
        assert.ok(calls.length > 0, tool);
        assert.ok(calls.every((call) => !call.argv.includes('mcp-redact')), tool);
      }
    }, { source });
  });

  it('holds the idle limit per turn and resets it at the next prompt', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { context: 'continue' } });
      await harness.run('experimental.idle', { sessionID: 's1' });
      await harness.run('experimental.idle', { sessionID: 's1' });
      await harness.run('experimental.idle', { sessionID: 's1' });
      assert.equal(harness.synthetic.length, 2);
      await harness.run('prompt', PROMPT('next turn'));
      await harness.run('experimental.idle', { sessionID: 's1' });
      assert.equal(harness.synthetic.length, 3);
    });
  });

  it('writes a versioned, capped miss and timing log', async () => {
    await withHarness(
      async (harness) => {
        harness.mode({ kind: 'exit', code: 2 });
        for (let attempt = 0; attempt < 8; attempt += 1) {
          await harness.run('prompt', PROMPT('hello'));
        }
        const misses = harness.misses();
        assert.ok(misses.length > 0);
        assert.deepEqual(Object.keys(misses[0] ?? {}).sort(), ['at', 'event', 'session', 'v', 'why']);
        assert.equal(misses[0]?.['v'], 1);
        const timings = harness.timings();
        assert.ok(timings.length > 0);
        assert.deepEqual(Object.keys(timings[0] ?? {}).sort(), ['at', 'event', 'ms', 'ok', 'v']);
        assert.equal(timings[0]?.['v'], 1);
        assert.ok(readFileSync(join(harness.dir, 'misses.jsonl'), 'utf8').length < 1200);
      },
      { logMaxBytes: 400 },
    );
  });

  it('records the server version at load and leaves a newer load stamp alone', async () => {
    await withHarness(async (harness) => {
      const stamp = harness.stamp();
      assert.equal(stamp?.['v'], 1);
      assert.equal(stamp?.['serverVersion'], '2.5.1');
      assert.equal(typeof stamp?.['node'], 'string');
    });
    await withHarness(
      async (harness) => {
        assert.equal(harness.stamp()?.['v'], 2);
        assert.equal(harness.stamp()?.['serverVersion'], '9.9.9');
      },
      { initialStamp: JSON.stringify({ v: 2, at: '2026-12-14T00:00:00.000Z', node: '/old/node', serverVersion: '9.9.9' }) },
    );
  });

  it('forgets a session on its end event, so its next context starts again', async () => {
    await withHarness(async (harness) => {
      harness.mode({ kind: 'reply', reply: { context: 'the rules' } });
      await harness.run('context', { sessionID: 's1', system: [] });
      await harness.run('context', { sessionID: 's1', system: [] });
      assert.equal(harness.calls().filter((call) => call.argv.includes('session-start')).length, 1);
      harness.pushEvent({ type: 'session.deleted', data: { id: 's1' } });
      await new Promise((resolve) => setTimeout(resolve, 10));
      await harness.run('context', { sessionID: 's1', system: [] });
      assert.equal(harness.calls().filter((call) => call.argv.includes('session-start')).length, 2);
    });
  });

  it('reads a malformed log line as none and a missing stamp as none', async () => {
    await withHarness(async (harness) => {
      appendFileSync(join(harness.dir, 'misses.jsonl'), 'not json\n');
      assert.deepEqual(harness.misses(), []);
      rmSync(join(harness.dir, 'load-stamp.json'));
      assert.equal(harness.stamp(), undefined);
    });
  });

  it('refuses a hooks file with no route before it loads a plugin', async () => {
    await assert.rejects(startHarness({ source: {} }), /no route/u);
  });
});
