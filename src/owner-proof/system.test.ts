import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ProgramRequest, ProgramRunner } from '../core/program-runner.ts';
import { OWNER_PROOF_ADAPTERS } from './port.ts';
import { systemRootOfLoadedModules } from './system-root.ts';
import { loadedModulesOfReport, nodeLoadedModules, systemOwnerProof } from './system.ts';
import { WINDOWS_HELLO_MAX_BYTES, WINDOWS_HELLO_TIMEOUT_MS } from './windows-hello.ts';

/** A runner factory that records the limits each runner was built with and the requests it ran. */
function recordingRunners(): {
  readonly runner: (timeoutMs: number, maxBytes: number) => ProgramRunner;
  readonly limits: Array<readonly [number, number]>;
  readonly requests: ProgramRequest[];
} {
  const limits: Array<readonly [number, number]> = [];
  const requests: ProgramRequest[] = [];
  return {
    limits,
    requests,
    runner: (timeoutMs, maxBytes) => {
      limits.push([timeoutMs, maxBytes]);
      return (request) => {
        requests.push(request);
        return Promise.resolve({ end: { kind: 'exited', code: 0 }, stdout: '{"kind":"ready"}\n', stderr: '' });
      };
    },
  };
}

describe('systemOwnerProof', () => {
  it('runs Windows Hello on Windows under its own time and output limits, from the Windows folder of the loaded modules', async () => {
    const runners = recordingRunners();
    const adapter = systemOwnerProof({
      platform: 'win32',
      runner: runners.runner,
      loadedModules: () => ['C:\\Program Files\\nodejs\\node.exe', 'D:\\WIN\\SYSTEM32\\ntdll.dll'],
    })('windows-hello');
    assert.equal(adapter.id, 'windows-hello');
    assert.equal((await adapter.readiness()).kind, 'ready');
    assert.deepEqual(runners.limits, [[WINDOWS_HELLO_TIMEOUT_MS, WINDOWS_HELLO_MAX_BYTES]]);
    assert.equal(runners.requests[0]?.program, 'D:\\WIN\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    assert.equal(runners.requests[0]?.env?.['SystemRoot'], 'D:\\WIN');
  });

  it('never runs Windows Hello when the loaded modules name no drive-letter Windows folder', async () => {
    for (const modules of [[], ['\\\\srv\\share\\System32\\ntdll.dll'], ['C:\\Windows\\System32\\ntdll.dll', 'D:\\Windows\\System32\\ntdll.dll']]) {
      const runners = recordingRunners();
      const adapter = systemOwnerProof({ platform: 'win32', runner: runners.runner, loadedModules: () => modules })('windows-hello');
      assert.equal((await adapter.readiness()).kind, 'unavailable', JSON.stringify(modules));
      assert.equal(runners.requests.length, 0);
    }
  });

  it('keeps every other adapter, and Windows Hello off Windows, unproved without reading the modules', async () => {
    const runners = recordingRunners();
    let reads = 0;
    const loadedModules = (): readonly string[] => {
      reads += 1;
      return ['C:\\Windows\\System32\\ntdll.dll'];
    };
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      const adapters = systemOwnerProof({ platform, runner: runners.runner, loadedModules });
      for (const id of OWNER_PROOF_ADAPTERS) {
        if (id === 'windows-hello' && platform === 'win32') continue;
        const adapter = adapters(id);
        assert.equal(adapter.id, id);
        assert.equal((await adapter.readiness()).kind, 'unavailable', `${id} on ${platform}`);
      }
    }
    assert.equal(reads, 0);
    assert.equal(runners.limits.length, 0);
  });
});

describe('loadedModulesOfReport', () => {
  it('reads the string paths under sharedObjects and nothing from any other shape', () => {
    assert.deepEqual(loadedModulesOfReport({ sharedObjects: ['C:\\a.dll', 3, 'C:\\b.dll'] }), ['C:\\a.dll', 'C:\\b.dll']);
    for (const report of [undefined, null, 'x', [], {}, { sharedObjects: 'C:\\a.dll' }]) assert.deepEqual(loadedModulesOfReport(report), []);
  });
});

describe('nodeLoadedModules', () => {
  it('lists this process\'s modules, and on Windows names the drive-letter Windows folder', () => {
    const modules = nodeLoadedModules();
    assert.ok(modules.length > 0);
    if (process.platform === 'win32') assert.notEqual(systemRootOfLoadedModules(modules), undefined);
  });
});
