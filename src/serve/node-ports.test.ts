import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ProgramRequest, ProgramResult } from '../core/program-runner.ts';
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
});
