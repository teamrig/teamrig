import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { HookAsk } from '../serve/hook-client.ts';
import { loadClosure } from '../testing/load-closure.ts';
import { routeEntry, type EntryParts } from './entry-route.ts';

const SERVED = ['hook', 'tab-status', '--host', 'claude-code'];
const INPUT = '{"session_id":"s"}';

/** The entry's parts, recording what the route asked of each; `ask` is what the service does. */
interface Seen {
  reads: number;
  readonly asks: string[];
  readonly runs: string[];
  readonly out: string[];
  readonly err: string[];
}

function partsOf(ask: () => Promise<HookAsk>): { readonly parts: EntryParts; readonly seen: Seen } {
  const seen: Seen = { reads: 0, asks: [], runs: [], out: [], err: [] };
  const parts: EntryParts = {
    isServed: (argv) => argv[0] === 'hook',
    readStdin: () => {
      seen.reads += 1;
      return Promise.resolve(INPUT);
    },
    ask: (_argv, stdin) => {
      seen.asks.push(stdin);
      return ask();
    },
    runCli: async (argv, readStdin) => {
      seen.runs.push(`${argv.join(' ')} <- ${await readStdin()}`);
      return 0;
    },
    write: (text) => seen.out.push(text),
    writeError: (text) => seen.err.push(text),
  };
  return { parts, seen };
}

describe('routeEntry', () => {
  it("writes the service's answer as it is and ends with its code, never loading the CLI", async () => {
    const { parts, seen } = partsOf(() => Promise.resolve({ kind: 'answered', stdout: 'line one\nline two\n', stderr: 'a note\n', exitCode: 3 }));
    assert.equal(await routeEntry(SERVED, parts), 3);
    assert.deepEqual(seen, { reads: 1, asks: [INPUT], runs: [], out: ['line one\nline two\n'], err: ['a note\n'] });
  });

  it('writes nothing for an empty answer', async () => {
    const { parts, seen } = partsOf(() => Promise.resolve({ kind: 'answered', stdout: '', stderr: '', exitCode: 0 }));
    assert.equal(await routeEntry(SERVED, parts), 0);
    assert.deepEqual([seen.out, seen.err], [[], []]);
  });

  it('runs the CLI here on a fallback or a throwing ask, with the one stdin read', async () => {
    for (const ask of [(): Promise<HookAsk> => Promise.resolve({ kind: 'fallback', reason: 'no-record' }), (): Promise<HookAsk> => Promise.reject(new Error('client failed'))]) {
      const { parts, seen } = partsOf(ask);
      assert.equal(await routeEntry(SERVED, parts), 0);
      assert.deepEqual([seen.reads, seen.runs, seen.out], [1, [`${SERVED.join(' ')} <- ${INPUT}`], []]);
    }
  });

  it('runs any other line through the CLI without reading stdin or asking', async () => {
    const { parts, seen } = partsOf(() => Promise.reject(new Error('asked')));
    let read = false;
    const lazy: EntryParts = {
      ...parts,
      runCli: (argv) => {
        seen.runs.push(argv.join(' '));
        return Promise.resolve(4);
      },
      readStdin: () => {
        read = true;
        return Promise.resolve('');
      },
    };
    assert.equal(await routeEntry(['list', '--session', 'a'], lazy), 4);
    assert.deepEqual([read, seen.asks, seen.runs], [false, [], ['list --session a']]);
  });
});

describe("main.ts's start", () => {
  it('loads the hook client and never the CLI, which it imports only to run a line here (T7567)', () => {
    const src = fileURLToPath(new URL('..', import.meta.url));
    const loads = loadClosure(fileURLToPath(new URL('./main.ts', import.meta.url)), src, (file) => readFileSync(file, 'utf8'));
    assert.ok(loads.includes('serve/hook-client-node.ts'));
    assert.ok(!loads.includes('cli/node-main.ts'));
    assert.ok(!loads.includes('cli/run.ts'));
  });
});
