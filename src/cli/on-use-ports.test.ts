import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { BROWSER_OPEN_TIMEOUT_MS } from '../core/browser-opener.ts';
import { FOLDER_PRIVACY_TIMEOUT_MS } from '../core/folder-privacy.ts';
import type { ProgramRequest, ProgramResult, ProgramRunner } from '../core/program-runner.ts';
import { OPENER_MAX_BYTES, OPENER_TIMEOUT_MS } from '../core/sign-in.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { folderPrivacyOnUse, servePortsOnUse, signInOnUse } from './on-use-ports.ts';

describe('signInOnUse', () => {
  it('builds nothing before the first use, then the real lock, listener and opener from one load', async () => {
    const asks: (readonly [number, number | undefined])[] = [];
    const requests: ProgramRequest[] = [];
    const clock = new FakeClock(0);
    const files = new MemoryFiles();
    const ports = signInOnUse({
      kitHome: '/kit',
      lock: { files, clock, sleep: clock.sleep, pid: 4242, sessionProcesses: new FakeSessionProcesses(), newId: () => 'take-1' },
      platform: 'darwin',
      env: {},
      probe: { kind: async () => 'file' },
      runnerFor: (timeoutMs, maxBytes) => {
        asks.push([timeoutMs, maxBytes]);
        return async (request) => {
          requests.push(request);
          return { end: { kind: 'exited', code: 0 }, stdout: '', stderr: '' };
        };
      },
    });
    assert.deepEqual(asks, []);

    const lockPath = join('/kit', 'locks', 'jira-oauth-acme.lock');
    assert.match((await ports.lock.hold('jira-oauth-acme', async () => files.get(lockPath))) ?? '', /"id":"take-1"/);
    const pending = await ports.listen.listen(0, 'state-1', 60_000);
    assert.notEqual(pending.port, 0, 'the node listener bound a port of its own');
    await pending.close();
    assert.deepEqual(await pending.result, { kind: 'timeout' });
    assert.deepEqual(await ports.open.open('https://site.example/authorize'), { kind: 'opened' });
    assert.deepEqual(requests, [{ program: '/usr/bin/open', args: ['https://site.example/authorize'] }]);
    assert.deepEqual(asks, [[OPENER_TIMEOUT_MS, OPENER_MAX_BYTES]], 'one load, its opener capped in time and output');
  });
});

/** A runner factory that writes down each time limit it was asked for and each request, every program exiting `code`. */
function runners(code: number): { readonly limits: number[]; readonly requests: ProgramRequest[]; readonly runnerFor: (timeoutMs: number) => ProgramRunner } {
  const limits: number[] = [];
  const requests: ProgramRequest[] = [];
  const result: ProgramResult = { end: { kind: 'exited', code }, stdout: '', stderr: 'access denied' };
  return {
    limits,
    requests,
    runnerFor: (timeoutMs) => {
      limits.push(timeoutMs);
      return async (request) => {
        requests.push(request);
        return result;
      };
    },
  };
}

describe('folderPrivacyOnUse', () => {
  it('builds nothing before the first judge, then judges a missing folder as unknown on every platform', async () => {
    for (const platform of ['win32', 'linux'] as const) {
      const made = runners(0);
      const privacy = folderPrivacyOnUse({ platform, files: new MemoryFiles(), runnerFor: made.runnerFor, systemRoot: undefined });
      assert.deepEqual(made.limits, []);
      for (let round = 0; round < 2; round += 1) {
        assert.deepEqual(await privacy.judge('/srv/kit'), { kind: 'unknown', path: '/srv/kit', why: 'it does not exist' });
      }
      assert.deepEqual(made.requests, []);
    }
  });

  it('runs the Windows access list read under the privacy time limit, its runner built once', async () => {
    const made = runners(1);
    const files = new MemoryFiles({ 'D:\\kits\\home\\config.json': '{}' });
    const privacy = folderPrivacyOnUse({ platform: 'win32', files, runnerFor: made.runnerFor, systemRoot: 'D:\\Windows' });
    for (let round = 0; round < 2; round += 1) {
      const verdict = await privacy.judge('D:\\kits\\home');
      assert.equal(verdict.kind, 'unknown');
    }
    assert.deepEqual(made.limits, [FOLDER_PRIVACY_TIMEOUT_MS]);
    assert.equal(made.requests.length, 2);
    assert.match(made.requests[0]?.program ?? '', /^D:\\Windows\\System32\\WindowsPowerShell/);
  });
});

describe('servePortsOnUse', () => {
  it('builds the ports at the first call and gives the same ports at every call after', async () => {
    const made = runners(0);
    const load = servePortsOnUse({ files: new MemoryFiles(), sleep: async () => undefined, runnerFor: made.runnerFor, platform: 'linux' });
    assert.deepEqual(made.limits, []);
    const first = await load();
    assert.equal(await load(), first);
    assert.deepEqual(made.limits, [BROWSER_OPEN_TIMEOUT_MS]);
    assert.equal(typeof first.mint(), 'string');
    assert.equal(await first.openBrowser('http://127.0.0.1:4100/open'), true);
    assert.equal(made.requests.length, 1);
  });
});
