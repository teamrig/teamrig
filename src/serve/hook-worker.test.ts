import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MessageChannel, type MessagePort } from 'node:worker_threads';
import { isHookThreadMessage, isHookThreadRun, type HookThreadMessage, type HookThreadRun } from './hook-thread-messages.ts';
import { serveHookRuns, type HookMain } from './hook-worker.ts';

const RUN: HookThreadRun = { argv: ['hook', 'guards', '--host', 'codex'], stdin: '{"a":1}', cwd: '/work/one', env: { TEAMRIG_TEAM: 'one' }, callerPid: 11, parentPid: 10, script: '/kit/main.js' };

/** Posts `runs` on a channel served by `main`, and collects the thread's messages until it sent `count`. */
async function served(main: HookMain | Error, runs: readonly unknown[], count: number): Promise<HookThreadMessage[]> {
  const { port1, port2 } = new MessageChannel();
  const got: HookThreadMessage[] = [];
  const all = new Promise<void>((resolve) => {
    port1.on('message', (value: unknown) => {
      assert.ok(isHookThreadMessage(value));
      got.push(value);
      if (got.length === count) {
        resolve();
      }
    });
  });
  await serveHookRuns(port2, () => (main instanceof Error ? Promise.reject(main) : Promise.resolve(main)), 'linux');
  for (const run of runs) {
    port1.postMessage(run);
  }
  await all;
  closeBoth(port1, port2);
  return got;
}

function closeBoth(...ports: MessagePort[]): void {
  for (const port of ports) {
    port.close();
  }
}

describe('serveHookRuns', () => {
  it('says loaded, then answers a run with its lines, exit code, stdin and its caller\'s context', async () => {
    const main: HookMain = async (argv, entry, context) => {
      entry.out.stdout(`${argv.join(' ')} ${await entry.readStdin()}`);
      entry.out.stderr(`${context.cwd} ${context.env['TEAMRIG_TEAM'] ?? ''} ${context.callerPid} ${context.parentPid} ${entry.script}`);
      return 2;
    };
    assert.deepEqual(await served(main, [RUN], 2), [
      { kind: 'loaded' },
      { kind: 'answered', stdout: 'hook guards --host codex {"a":1}\n', stderr: '/work/one one 11 10 /kit/main.js\n', exitCode: 2 },
    ]);
  });

  it('keeps two interleaved runs apart: each reads its own folder and variables', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const main: HookMain = async (_argv, entry, context) => {
      if (context.cwd === '/work/one') {
        await held;
      }
      entry.out.stdout(`${context.cwd} ${context.env['TEAMRIG_TEAM'] ?? ''}`);
      return 0;
    };
    const second: HookThreadRun = { ...RUN, cwd: '/work/two', env: { TEAMRIG_TEAM: 'two' } };
    const pending = served(main, [RUN, second], 3);
    setImmediate(release);
    const answers = (await pending).filter((message) => message.kind === 'answered');
    assert.deepEqual(answers.map((message) => message.kind === 'answered' && message.stdout).sort(), ['/work/one one\n', '/work/two two\n']);
  });

  it('answers crashed when the run throws, and when a run cannot be read', async () => {
    const main: HookMain = () => Promise.reject(new Error('it broke'));
    assert.deepEqual(await served(main, [RUN, { argv: 'no' }], 3), [
      { kind: 'loaded' },
      { kind: 'crashed', message: 'it broke' },
      { kind: 'crashed', message: 'the hook thread got a run it cannot read' },
    ]);
  });

  const endings: readonly { readonly name: string; readonly end: () => Promise<number> }[] = [
    { name: 'an answer', end: () => Promise.resolve(0) },
    { name: 'a refusal', end: () => Promise.resolve(2) },
    { name: 'a throw', end: () => Promise.reject(new Error('it broke')) },
  ];
  for (const { name, end } of endings) {
    it(`hands a run back over ${name} once it asked to act, its output dropped, and answers the next run as usual`, async () => {
      const asked: boolean[] = [];
      const main: HookMain = (_argv, entry, context) => {
        entry.out.stdout(context.cwd);
        entry.out.stderr('a note');
        if (context.cwd === '/work/two') {
          return Promise.resolve(0);
        }
        asked.push(context.mayActOnce());
        return end();
      };
      assert.deepEqual(await served(main, [RUN, { ...RUN, cwd: '/work/two' }], 3), [
        { kind: 'loaded' },
        { kind: 'handed-back' },
        { kind: 'answered', stdout: '/work/two\n', stderr: 'a note\n', exitCode: 0 },
      ]);
      assert.deepEqual(asked, [false]);
    });
  }

  it('says load-failed when the CLI does not load', async () => {
    assert.deepEqual(await served(new Error('no module'), [], 1), [{ kind: 'load-failed', message: 'no module' }]);
  });
});

describe('hook thread messages', () => {
  it('reads each message kind and refuses a malformed one', () => {
    assert.equal(isHookThreadMessage({ kind: 'answered', stdout: '', stderr: '', exitCode: 0 }), true);
    assert.equal(isHookThreadMessage({ kind: 'answered', stdout: '', stderr: '' }), false);
    assert.equal(isHookThreadMessage({ kind: 'handed-back' }), true);
    assert.equal(isHookThreadMessage({ kind: 'crashed' }), false);
    assert.equal(isHookThreadMessage({ kind: 'other' }), false);
    assert.equal(isHookThreadMessage(null), false);
  });

  it('reads a run and refuses one with a field of another type', () => {
    assert.equal(isHookThreadRun(RUN), true);
    assert.equal(isHookThreadRun({ ...RUN, env: { A: 1 } }), false);
    assert.equal(isHookThreadRun({ ...RUN, argv: [1] }), false);
    assert.equal(isHookThreadRun([]), false);
  });
});
