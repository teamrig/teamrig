import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord } from '../../../plugin-api/index.ts';
import { startHarness, type Harness } from './testing/bridge-harness.ts';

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
const TOOL_BEFORE = (tool: string, input: Record<string, unknown> = {}): Record<string, unknown> => ({ sessionID: 's1', tool, input, __teamrig_host: 'tool.execute.before' });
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
