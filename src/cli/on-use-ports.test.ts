import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BROWSER_OPEN_TIMEOUT_MS } from '../core/browser-opener.ts';
import { FOLDER_PRIVACY_TIMEOUT_MS } from '../core/folder-privacy.ts';
import type { ProgramRequest, ProgramResult, ProgramRunner } from '../core/program-runner.ts';
import { hiddenStartsDir } from '../open/hidden-starts.ts';
import type { HiddenRequest, StartOutcome } from '../open/processes.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeProcesses } from '../testing/fake-processes.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { folderPrivacyOnUse, hiddenStartRecordsOnUse, servePortsOnUse } from './on-use-ports.ts';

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

describe('hiddenStartRecordsOnUse (T7981)', () => {
  const request: HiddenRequest = { command: 'node', args: ['/kit/main.js', 'restart', 'alpha'], cwd: '/', env: {} };

  it('records each hidden start while it is under way, the first and those after', async () => {
    const files = new MemoryFiles();
    const during: number[] = [];
    class WatchedProcesses extends FakeProcesses {
      override async startHidden(hidden: HiddenRequest): Promise<StartOutcome> {
        during.push((await files.list(hiddenStartsDir('/kit'))).length);
        return super.startHidden(hidden);
      }
    }
    const inner = new WatchedProcesses();
    const processes = hiddenStartRecordsOnUse(inner, { files, kitHome: '/kit', clock: new FakeClock('2030-01-08T10:00:00.000Z'), script: '/kit/main.js', newId: () => 'one' });
    for (let round = 0; round < 2; round += 1) {
      assert.deepEqual(await processes.startHidden(request), { kind: 'started', end: 'spawned' });
    }
    assert.deepEqual(during, [1, 1]);
    assert.deepEqual(inner.hidden, [request, request]);
    assert.deepEqual(files.paths(), []);
  });

  it('hands every other start and run on as it is, and records none', async () => {
    const files = new MemoryFiles();
    const inner = new FakeProcesses();
    const processes = hiddenStartRecordsOnUse(inner, { files, kitHome: '/kit', clock: new FakeClock('2030-01-08T10:00:00.000Z'), script: '/kit/main.js', newId: () => 'one' });
    await processes.start({ ...request, mode: 'exit' });
    await processes.run(request);
    await processes.runHidden(request);
    assert.deepEqual([inner.started.length, inner.ran, inner.ranHidden, inner.hidden], [1, [request], [request], []]);
    assert.deepEqual(files.paths(), []);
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
