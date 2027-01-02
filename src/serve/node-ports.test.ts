import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import type { ProgramRequest, ProgramResult } from '../core/program-runner.ts';
import { KIT_VERSION } from '../core/version.ts';
import { stayingCaller } from '../testing/serve-request.ts';
import { nodeServePorts } from './node-ports.ts';

describe('nodeServePorts', () => {
  it('reads and removes the record through the files given, and opens the browser with the platform\'s opener', async () => {
    const asked: string[] = [];
    const runs: ProgramRequest[] = [];
    const ports = nodeServePorts({
      files: {
        read: (path) => {
          asked.push(`read ${path}`);
          return Promise.resolve('{"port":1}\n');
        },
        remove: (path) => {
          asked.push(`remove ${path}`);
          return Promise.resolve(true);
        },
      },
      sleep: () => Promise.resolve(),
      programs: (request): Promise<ProgramResult> => {
        runs.push(request);
        return Promise.resolve({ end: { kind: 'exited', code: 0 }, stdout: '', stderr: '' });
      },
      platform: 'linux',
    });
    const store = ports.recordAt('/kit/serve.json');
    assert.equal(await store.read(), '{"port":1}\n');
    assert.equal(await store.remove(), true);
    assert.deepEqual(asked, ['read /kit/serve.json', 'remove /kit/serve.json']);
    assert.equal(await ports.openBrowser('http://127.0.0.1:1/open?c=x'), true);
    assert.deepEqual(runs, [{ program: 'xdg-open', args: ['http://127.0.0.1:1/open?c=x'] }]);
    assert.notEqual(ports.mint(), ports.mint(), 'each mint is fresh');
  });

  it('runs a hook call on a real hook thread, and its close fails every call after it', async () => {
    const ports = nodeServePorts({
      files: { read: () => Promise.resolve(undefined), remove: () => Promise.resolve(false) },
      sleep: () => Promise.resolve(),
      programs: () => Promise.resolve({ end: { kind: 'exited', code: 0 }, stdout: '', stderr: '' }),
      platform: process.platform,
    });
    const pool = ports.hookPool(fileURLToPath(new URL('../cli/main.ts', import.meta.url)));
    const call = { argv: ['--version'], stdin: '', cwd: process.cwd(), env: {}, callerPid: process.pid, parentPid: process.ppid, waitsUntil: Date.now() + 600_000 };
    try {
      // A first call may pass its cap while the thread still loads the CLI on a loaded host: the load outlives it, so
      // a later call runs on the loaded thread.
      let outcome = await pool.run(call, stayingCaller());
      for (let tries = 1; outcome.kind === 'timed-out' && tries < 6; tries += 1) {
        outcome = await pool.run(call, stayingCaller());
      }
      assert.equal(outcome.kind, 'ran');
      if (outcome.kind === 'ran') {
        assert.equal(outcome.exitCode, 0);
        assert.match(outcome.stdout, new RegExp(KIT_VERSION.replaceAll('.', '\\.')));
      }
    } finally {
      pool.close();
    }
    assert.deepEqual(await pool.run(call, stayingCaller()), { kind: 'failed' });
  });
});
