import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { HookThreadRun } from './hook-thread-messages.ts';
import { hookWorkerUrl, nodeHookThread } from './hook-thread.ts';

const folder = mkdtempSync(join(tmpdir(), 'teamrig-hook-thread-'));
after(() => rmSync(folder, { recursive: true, force: true }));

/** A stand-in hook thread: `body` runs with `port` and `post`. */
function threadScript(name: string, body: string): URL {
  const path = join(folder, `${name}.mjs`);
  writeFileSync(path, ["import { parentPort as port } from 'node:worker_threads';", 'const post = (message) => port.postMessage(message);', body].join('\n'));
  return pathToFileURL(path);
}

const RUN: HookThreadRun = { argv: ['hook', 'guards'], stdin: '{"a":1}', cwd: '/work', env: {}, callerPid: 11, parentPid: 10, script: '/kit/main.js' };

const ANSWERING = `
post({ kind: 'loaded' });
port.on('message', (run) => post({ kind: 'answered', stdout: run.argv.join(' ') + ' ' + run.stdin + '\\n', stderr: 'from ' + run.script + '\\n', exitCode: 2 }));
`;

/** Hands its first run back and answers the later ones. */
const HANDING_BACK_ONCE = `
let runs = 0;
post({ kind: 'loaded' });
port.on('message', () => {
  runs += 1;
  post(runs === 1 ? { kind: 'handed-back' } : { kind: 'answered', stdout: 'second', stderr: '', exitCode: 0 });
});
`;

describe('hookWorkerUrl', () => {
  it('names hook-worker in the serve folder beside the entry script, with the entry\'s extension', () => {
    const script = join(folder, 'kit', 'dist', 'cli', 'main.js');
    assert.equal(fileURLToPath(hookWorkerUrl(script)), join(folder, 'kit', 'dist', 'serve', 'hook-worker.js'));
  });

  it('names the source worker for the source entry, which exists', () => {
    const url = hookWorkerUrl(fileURLToPath(new URL('../cli/main.ts', import.meta.url)));
    assert.equal(fileURLToPath(url), fileURLToPath(new URL('./hook-worker.ts', import.meta.url)));
    assert.ok(existsSync(url));
  });
});

describe('nodeHookThread', () => {
  it('waits for the loaded thread, then answers each run in turn with its output and exit code', async () => {
    const thread = nodeHookThread(threadScript('answering', ANSWERING));
    try {
      assert.deepEqual(await thread.run(RUN), { kind: 'ran', stdout: 'hook guards {"a":1}\n', stderr: 'from /kit/main.js\n', exitCode: 2 });
      assert.deepEqual(await thread.run({ ...RUN, argv: ['hook', 'status'] }), { kind: 'ran', stdout: 'hook status {"a":1}\n', stderr: 'from /kit/main.js\n', exitCode: 2 });
    } finally {
      thread.terminate();
    }
  });

  it('answers a run its thread hands back, and the thread serves the next run', async () => {
    const thread = nodeHookThread(threadScript('handing-back', HANDING_BACK_ONCE));
    try {
      assert.deepEqual(await thread.run(RUN), { kind: 'handed-back' });
      assert.deepEqual(await thread.run(RUN), { kind: 'ran', stdout: 'second', stderr: '', exitCode: 0 });
    } finally {
      thread.terminate();
    }
  });

  it('rejects the run when the thread fails to load, cannot start or ends before it loads', async () => {
    const cases: readonly [URL, RegExp | ErrorConstructor][] = [
      [threadScript('load-failed', "post({ kind: 'load-failed', message: 'broken on load' });"), /^Error: broken on load$/],
      [threadScript('syntax', 'export const = ;'), SyntaxError],
      [pathToFileURL(join(folder, 'gone.mjs')), /Cannot find module/],
      [threadScript('silent', ''), /the hook thread ended with exit 0/],
    ];
    for (const [script, why] of cases) {
      const thread = nodeHookThread(script);
      await assert.rejects(thread.run(RUN), why, script.pathname);
      thread.terminate();
    }
  });

  it('rejects the run on a crash, a throw, an exit or a message it cannot read', async () => {
    const cases: readonly [string, string, RegExp][] = [
      ['crashed', "post({ kind: 'crashed', message: 'main is not a function' });", /^Error: main is not a function$/],
      ['throws', "throw new Error('late throw');", /late throw/],
      ['exits', 'process.exit(3);', /the hook thread ended with exit 3/],
      ['garbled', "post({ kind: 'answered', exitCode: 'zero' });", /the hook thread sent a message the server cannot read/],
    ];
    for (const [name, onRun, why] of cases) {
      const thread = nodeHookThread(threadScript(name, `post({ kind: 'loaded' });\nport.once('message', () => { ${onRun} });`));
      await assert.rejects(thread.run(RUN), why, name);
      thread.terminate();
    }
  });

  it('rejects every run asked after the thread is spent', async () => {
    const thread = nodeHookThread(threadScript('ended', "post({ kind: 'loaded' });\nport.once('message', () => process.exit(4));"));
    await assert.rejects(thread.run(RUN), /exit 4/);
    await assert.rejects(thread.run(RUN), /exit 4/);
    thread.terminate();
  });
});
