import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import type { HookProcessContext } from '../serve/hook-client-node.ts';
import { nodeGuardHost, type GuardHookClient, type GuardHostDeps, type GuardProcess } from './guard-host.ts';

/** A stand-in for Node.js's process and globals that records what the host asks of them. */
class FakeNode {
  readonly listeners: { readonly event: string; readonly listener: (cause: unknown) => void }[] = [];
  readonly exits: number[] = [];
  readonly writes: { readonly fd: number; readonly text: string }[] = [];
  readonly timers: { readonly ms: number; readonly fire: () => void; unrefs: number }[] = [];
  readonly process: GuardProcess;

  constructor(input: string) {
    const { listeners, exits } = this;
    this.process = {
      on(event, listener) {
        listeners.push({ event, listener });
      },
      exit(code) {
        exits.push(code);
      },
      exitCode: undefined,
      stdin: Readable.from([input]),
      env: { TEAMRIG_TEAM: 'a' },
      cwd: () => '/work',
      pid: 11,
      ppid: 10,
    };
  }

  nowMs = 0;
  loads = 0;
  readonly asks: { readonly argv: readonly string[]; readonly stdin: string; readonly context: HookProcessContext }[] = [];
  /** The client module as the dynamic import gives it, or the import's failure. */
  client: () => Promise<GuardHookClient> = () =>
    Promise.resolve({
      nodeAskServe: (argv, stdin, context) => {
        this.asks.push({ argv, stdin, context });
        return Promise.resolve({ kind: 'fallback', reason: 'no-record' });
      },
    });

  /** The most bytes one write takes. */
  takes = 1024;

  deps(): GuardHostDeps {
    return {
      homedir: () => '/users-folder/u',
      blockReply: (argv, event, reason) => [...argv, event, reason].join(' '),
      loadClient: () => {
        this.loads += 1;
        return this.client();
      },
      process: this.process,
      setTimeout: (fire, ms) => {
        const timer = { ms, fire, unrefs: 0 };
        this.timers.push(timer);
        return {
          unref: () => {
            timer.unrefs += 1;
          },
        };
      },
      clock: { now: () => this.nowMs },
      writeSync: (fd, bytes, offset) => {
        const taken = bytes.subarray(offset, offset + this.takes);
        this.writes.push({ fd, text: Buffer.from(taken).toString('utf8') });
        return taken.length;
      },
      text,
    };
  }
}

describe('nodeGuardHost', () => {
  it('hands both an uncaught exception and an unhandled rejection to the fatal listener', () => {
    const node = new FakeNode('');
    const seen: unknown[] = [];
    nodeGuardHost(node.deps()).onFatal((cause) => seen.push(cause));
    assert.deepEqual(
      node.listeners.map((entry) => entry.event),
      ['uncaughtException', 'unhandledRejection'],
    );
    for (const [index, entry] of node.listeners.entries()) {
      entry.listener(`cause ${String(index)}`);
    }
    assert.deepEqual(seen, ['cause 0', 'cause 1']);
  });

  it('answers a block with the reply it is built with', () => {
    assert.equal(nodeGuardHost(new FakeNode('').deps()).blockReply(['hook', 'x'], 'PreToolUse', 'why'), 'hook x PreToolUse why');
  });

  it('starts the limit as a timer that fires the call, and releases it by unref, never by clearing it', () => {
    const node = new FakeNode('');
    let fired = 0;
    const limit = nodeGuardHost(node.deps()).startLimit(12_000, () => {
      fired += 1;
    });
    const [timer] = node.timers;
    assert.ok(timer !== undefined);
    assert.equal(timer.ms, 12_000);
    limit.release();
    assert.equal(timer.unrefs, 1);
    timer.fire();
    assert.equal(fired, 1);
  });

  it('reads the clock at each call', () => {
    const node = new FakeNode('');
    const host = nodeGuardHost(node.deps());
    node.nowMs = 1_250.5;
    assert.equal(host.now(), 1_250.5);
    node.nowMs = 3_000;
    assert.equal(host.now(), 3_000);
  });

  it('writes the answer to stdout and the reason to stderr, synchronously', () => {
    const node = new FakeNode('');
    const host = nodeGuardHost(node.deps());
    host.write('{"ok":true}\n');
    host.writeError('teamrig blocked this call\n');
    assert.deepEqual(node.writes, [
      { fd: 1, text: '{"ok":true}\n' },
      { fd: 2, text: 'teamrig blocked this call\n' },
    ]);
  });

  it('goes on after a short write until the whole answer is out, and throws when the output takes no more', () => {
    const node = new FakeNode('');
    node.takes = 5;
    nodeGuardHost(node.deps()).write('{"ok":true}\n');
    assert.deepEqual(node.writes.map((each) => each.text), ['{"ok"', ':true', '}\n']);
    node.takes = 0;
    assert.throws(() => nodeGuardHost(node.deps()).write('x'), /takes no more/u);
  });

  it('gives no block reply once any of an answer is out, but does after an error line or a write that took nothing', () => {
    const node = new FakeNode('');
    const host = nodeGuardHost(node.deps());
    host.writeError('why\n');
    node.takes = 0;
    assert.throws(() => host.write('x'));
    assert.equal(host.blockReply(['hook', 'x'], 'PreToolUse', 'why'), 'hook x PreToolUse why');
    node.takes = 1024;
    host.write('{');
    assert.equal(host.blockReply(['hook', 'x'], 'PreToolUse', 'why'), undefined);
  });

  it('ends the process now on exit, and sets the code it ends with once its work drains', () => {
    const node = new FakeNode('');
    const host = nodeGuardHost(node.deps());
    host.setExitCode(2);
    assert.equal(node.process.exitCode, 2);
    assert.deepEqual(node.exits, []);
    host.exit(2);
    assert.deepEqual(node.exits, [2]);
  });

  it("reads the hook's input as the whole of stdin", async () => {
    const node = new FakeNode('{"tool_name":"Bash"}');
    assert.equal(await nodeGuardHost(node.deps()).readStdin(), '{"tool_name":"Bash"}');
  });

  it("loads the hook client only when asked, and asks with the process's own facts", async () => {
    const node = new FakeNode('');
    const host = nodeGuardHost(node.deps());
    assert.equal(node.loads, 0);
    const argv = ['hook', 'push-guard', '--host', 'claude-code'];
    assert.deepEqual(await host.askServe(argv, '{}'), { kind: 'fallback', reason: 'no-record' });
    assert.equal(node.loads, 1);
    assert.deepEqual(node.asks, [{ argv, stdin: '{}', context: { env: { TEAMRIG_TEAM: 'a' }, cwd: '/work', callerPid: 11, parentPid: 10, userHome: '/users-folder/u' } }]);
  });

  it('rejects the ask when the client cannot load, leaving the run to the runner', async () => {
    const node = new FakeNode('');
    node.client = () => Promise.reject(new Error("Cannot find module './hook-client-node.js'"));
    await assert.rejects(nodeGuardHost(node.deps()).askServe(['hook', 'push-guard', '--host', 'codex'], '{}'), /Cannot find module/);
  });
});
