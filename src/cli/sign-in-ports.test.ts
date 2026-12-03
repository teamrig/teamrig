import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { CallbackListener } from '../core/loopback-callback.ts';
import type { PathKind, PathProbe } from '../core/path-probe.ts';
import type { ProgramRequest, ProgramRunner } from '../core/program-runner.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { signInPortsOf, type SignInMachine } from './sign-in-ports.ts';

const KIT = join('/home', 'kit');
const LOCK = join(KIT, 'locks', 'jira-oauth-acme.lock');
const URL_ = 'https://auth.atlassian.com/authorize?client_id=abc&state=s1';
const MINUTE = 60_000;

/** A listener that only says it was the one asked. */
const LISTEN: CallbackListener = { listen: async () => await Promise.reject(new Error('the machine listener')) };

/** Only macOS' opener is there. */
const MAC_OPEN: PathProbe = { kind: async (path): Promise<PathKind> => (path === '/usr/bin/open' ? 'file' : 'none') };

/** A machine where process 7 runs and 9 is gone, its programs recorded in `asked`. */
function machineOf(files: MemoryFiles, asked: ProgramRequest[]): SignInMachine {
  const clock = new FakeClock(10 * MINUTE);
  const sessionProcesses = new FakeSessionProcesses().add({ pid: 7, parentPid: 1, name: 'node', commandLine: 'node teamrig' });
  const run: ProgramRunner = async (request) => {
    asked.push(request);
    return { end: { kind: 'exited', code: 0 }, stdout: '', stderr: '' };
  };
  return {
    kitHome: KIT,
    lock: { files, clock, sleep: clock.sleep, pid: 4242, sessionProcesses, newId: () => 'take-1' },
    listen: LISTEN,
    opener: { platform: 'darwin', env: {}, probe: MAC_OPEN, run },
  };
}

describe('signInPortsOf', () => {
  it('holds each sign-in lock as a file in the kit locks folder, naming the run pid and a new id', async () => {
    const files = new MemoryFiles();
    const ports = signInPortsOf(machineOf(files, []));
    const held = await ports.lock.hold('jira-oauth-acme', async () => files.get(LOCK));
    assert.deepEqual(JSON.parse(held ?? ''), { pid: 4242, at: 10 * MINUTE, id: 'take-1' });
    assert.equal(files.get(LOCK), undefined, 'released once the task ends');
  });

  it('takes over at once a sign-in lock whose process the machine sees gone', async () => {
    const files = new MemoryFiles({ [LOCK]: JSON.stringify({ pid: 9, at: 10 * MINUTE, id: 'take-9' }) });
    assert.equal(await signInPortsOf(machineOf(files, [])).lock.hold('jira-oauth-acme', async () => 'ran'), 'ran');
  });

  it('hands on the machine listener and opens a URL with the opener its deps find', async () => {
    const asked: ProgramRequest[] = [];
    const ports = signInPortsOf(machineOf(new MemoryFiles(), asked));
    assert.equal(ports.listen, LISTEN);
    assert.deepEqual(await ports.open.open(URL_), { kind: 'opened' });
    assert.deepEqual(asked, [{ program: '/usr/bin/open', args: [URL_] }]);
  });
});
