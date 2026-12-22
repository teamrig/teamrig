import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import type { HookProcessContext } from '../serve/hook-client-node.ts';
import { nodeEntryParts, type EntryCli, type EntryHostDeps, type EntryProcess } from './entry-host.ts';
import type { NodeEntry } from './node-main.ts';
import type { Output } from './runtime.ts';

const OUT: Output = { stdout: () => undefined, stderr: () => undefined };

/** A stand-in for Node.js's process, the hook client and the CLI that records what the parts ask of them. */
class FakeNode {
  readonly stdout: string[] = [];
  readonly stderr: string[] = [];
  readonly asks: { readonly argv: readonly string[]; readonly stdin: string; readonly context: HookProcessContext }[] = [];
  readonly runs: { readonly argv: readonly string[]; readonly entry: NodeEntry }[] = [];
  loads = 0;
  readonly process: EntryProcess;

  constructor(input: string) {
    const { stdout, stderr } = this;
    this.process = {
      stdin: Readable.from([input]),
      stdout: { write: (chunk) => stdout.push(chunk) },
      stderr: { write: (chunk) => stderr.push(chunk) },
      env: { TEAMRIG_TEAM: 'a' },
      cwd: () => '/work',
      pid: 11,
      ppid: 10,
    };
  }

  deps(): EntryHostDeps {
    const cli: EntryCli = {
      runWithNode: (argv, entry) => {
        this.runs.push({ argv, entry });
        return Promise.resolve(3);
      },
    };
    return {
      process: this.process,
      text,
      homedir: () => '/users-folder/u',
      isServed: (argv) => argv[0] === 'hook',
      askServe: (argv, stdin, context) => {
        this.asks.push({ argv, stdin, context });
        return Promise.resolve({ kind: 'fallback', reason: 'no-record' });
      },
      loadCli: () => {
        this.loads += 1;
        return Promise.resolve(cli);
      },
      out: OUT,
      script: '/kit/cli/main.js',
    };
  }
}

describe('nodeEntryParts: the CLI entry parts over Node.js (T7567)', () => {
  it('takes the served lines the deps name', () => {
    const parts = nodeEntryParts(new FakeNode('').deps());
    assert.equal(parts.isServed(['hook', 'tab-status']), true);
    assert.equal(parts.isServed(['list']), false);
  });

  it("reads the process's whole stdin", async () => {
    const parts = nodeEntryParts(new FakeNode('{"session_id":"s"}').deps());
    assert.equal(await parts.readStdin(), '{"session_id":"s"}');
  });

  it("asks the service with the hook's own process as the caller", async () => {
    const node = new FakeNode('');
    const asked = await nodeEntryParts(node.deps()).ask(['hook', 'tab-status'], '{}');
    assert.deepEqual(asked, { kind: 'fallback', reason: 'no-record' });
    assert.deepEqual(node.asks, [
      { argv: ['hook', 'tab-status'], stdin: '{}', context: { env: { TEAMRIG_TEAM: 'a' }, cwd: '/work', callerPid: 11, parentPid: 10, userHome: '/users-folder/u' } },
    ]);
  });

  it('loads the CLI only when a run goes to it, and runs it with the entry script, output and the given input', async () => {
    const node = new FakeNode('');
    const parts = nodeEntryParts(node.deps());
    assert.equal(node.loads, 0);
    const readStdin = (): Promise<string> => Promise.resolve('in');
    assert.equal(await parts.runCli(['list'], readStdin), 3);
    assert.equal(node.loads, 1);
    assert.deepEqual(node.runs, [{ argv: ['list'], entry: { out: OUT, script: '/kit/cli/main.js', readStdin } }]);
  });

  it("writes the service's answer to the process's stdout and stderr as it is", () => {
    const node = new FakeNode('');
    const parts = nodeEntryParts(node.deps());
    parts.write('{"ok":true}\n');
    parts.writeError('warned\n');
    assert.deepEqual(node.stdout, ['{"ok":true}\n']);
    assert.deepEqual(node.stderr, ['warned\n']);
  });
});
