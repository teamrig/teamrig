import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeLocalListener } from '../serve/node-listener.ts';
import { askRunner } from './channel-client.ts';
import { nodeRunnerClientPorts } from './channel-client-node.ts';
import { runnerRecordText } from './channel-record.ts';
import { headlessRoute } from './channel-route.ts';
import type { HeadlessOrder } from './orders.ts';

const KEY = 'k'.repeat(43);

describe('askRunner through node:http', () => {
  it('gives its order to the runner its record names, and finds none once that one is gone', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'headless-client-'));
    const recordPath = join(folder, 'runner.key');
    const order: HeadlessOrder = { order: 'message', id: 'dev', message: { kind: 'message', from: 'owner', text: 'héllo', wake: false } };
    const ran: HeadlessOrder[] = [];
    const problems: string[] = [];
    const route = headlessRoute({
      key: KEY,
      run: (asked) => {
        ran.push(asked);
        return Promise.resolve({ kind: 'taken', seq: 4 });
      },
      report: (problem) => problems.push(problem),
    });
    try {
      assert.deepEqual(await askRunner(order, recordPath, nodeRunnerClientPorts()), { kind: 'not-sent', reason: 'no-runner' });
      const listening = await nodeLocalListener.listen(0, route);
      try {
        await writeFile(recordPath, runnerRecordText({ port: listening.port, pid: 4242, version: '1.0.0', key: KEY }));
        assert.deepEqual(await askRunner(order, recordPath, nodeRunnerClientPorts()), { kind: 'answered', answer: { kind: 'taken', seq: 4 } });
      } finally {
        await listening.close();
      }
      assert.deepEqual(await askRunner(order, recordPath, nodeRunnerClientPorts()), { kind: 'not-sent', reason: 'unreachable' });
      assert.deepEqual([ran, problems], [[order], []]);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
