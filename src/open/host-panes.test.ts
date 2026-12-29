import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { BusyMutex } from '../testing/busy-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import type { Mutex } from '../core/lock.ts';
import { HostPanes, NO_HOST_SESSION, type HostAttempt, type HostPane } from './host-panes.ts';

const PATH = '/kit/teams/app/state/host-panes.json';
const PANE: HostPane = { host: 'tiles', path: '/opt/tiles/host', pane: 'p-7', at: 1_000 };
const ATTEMPT: HostAttempt = { id: 'try-1', host: 'tiles', path: '/opt/tiles/host', at: 2_000 };

/** A lock that notes whether it is held, so a spec sees what ran under it. */
class NotedLock implements Mutex {
  held = false;

  async run<T>(task: () => Promise<T>): Promise<T> {
    this.held = true;
    try {
      return await task();
    } finally {
      this.held = false;
    }
  }
}

describe('HostPanes', () => {
  it('reads no session where no file is, and back what it wrote, a session keeping its pane beside a new attempt', async () => {
    const files = new MemoryFiles();
    const panes = new HostPanes(PATH, files, new NotedLock());
    assert.deepEqual(await panes.read(), { kind: 'read', sessions: new Map() });
    await panes.change('alpha', async () => ({ pane: PANE, attempt: undefined }));
    await panes.change('alpha', async (now) => ({ ...now, attempt: ATTEMPT }));
    await panes.change('constructor', async (now) => {
      assert.deepEqual(now, NO_HOST_SESSION);
      return { pane: undefined, attempt: ATTEMPT };
    });
    assert.deepEqual(await new HostPanes(PATH, files, new NotedLock()).read(), {
      kind: 'read',
      sessions: new Map([
        ['alpha', { pane: PANE, attempt: ATTEMPT }],
        ['constructor', { pane: undefined, attempt: ATTEMPT }],
      ]),
    });
  });

  it('looks and writes under one hold of the lock, and tells what the session had before', async () => {
    const lock = new NotedLock();
    const panes = new HostPanes(PATH, new MemoryFiles(), lock);
    await panes.change('alpha', async () => ({ pane: PANE, attempt: undefined }));
    const changed = await panes.change('alpha', async (now) => {
      assert.equal(lock.held, true);
      assert.deepEqual(now.pane, PANE);
      return { pane: { ...PANE, pane: 'p-8' }, attempt: undefined };
    });
    assert.deepEqual(changed, { kind: 'changed', before: { pane: PANE, attempt: undefined }, now: { pane: { ...PANE, pane: 'p-8' }, attempt: undefined } });
    assert.equal(lock.held, false);
  });

  it('drops a session left with neither, and writes nothing when the look changes nothing', async () => {
    const files = new MemoryFiles();
    const panes = new HostPanes(PATH, files, new NotedLock());
    await panes.change('alpha', async (now) => now);
    assert.equal(files.get(PATH), undefined);
    await panes.change('alpha', async () => ({ pane: PANE, attempt: undefined }));
    await panes.change('alpha', async () => NO_HOST_SESSION);
    assert.deepEqual(await panes.read(), { kind: 'read', sessions: new Map() });
  });

  it('writes no session and asks for no change over a file it cannot read as its own', async () => {
    const whole = { version: 1, sessions: { alpha: { pane: PANE } } };
    const texts = [
      '',
      '{"version":1,"sess',
      '[]',
      JSON.stringify({ ...whole, version: 2 }),
      JSON.stringify({ version: 1 }),
      JSON.stringify({ version: 1, sessions: { 'Not An Id': { pane: PANE } } }),
      JSON.stringify({ version: 1, sessions: { alpha: 'p-7' } }),
      JSON.stringify({ version: 1, sessions: { alpha: {} } }),
      JSON.stringify({ version: 1, sessions: { alpha: { pane: { ...PANE, pane: '' } } } }),
      JSON.stringify({ version: 1, sessions: { alpha: { pane: { ...PANE, at: 'noon' } } } }),
      JSON.stringify({ version: 1, sessions: { alpha: { attempt: { ...ATTEMPT, id: undefined } } } }),
      JSON.stringify({ version: 1, sessions: { alpha: { pane: PANE, attempt: 7 } } }),
    ];
    for (const text of texts) {
      const files = new MemoryFiles({ [PATH]: text });
      const panes = new HostPanes(PATH, files, new NotedLock());
      const unreadable = { kind: 'unreadable', why: `${PATH} is not a record of host panes teamrig can read` };
      assert.deepEqual(await panes.read(), unreadable, text);
      assert.deepEqual(await panes.change('bravo', () => assert.fail('asked for a change')), unreadable, text);
      assert.equal(files.get(PATH), text);
    }
  });

  it('says why when the disk refuses the read', async () => {
    const files = new FaultyFiles(new MemoryFiles()).fail('read', PATH, systemError('EACCES', 'permission denied'));
    const read = await new HostPanes(PATH, files, new NotedLock()).read();
    assert.equal(read.kind, 'unreadable');
    assert.match(read.kind === 'unreadable' ? read.why : '', /^\/kit\/teams\/app\/state\/host-panes\.json could not be read: /);
  });

  it('changes nothing while another process holds the lock', async () => {
    const files = new MemoryFiles();
    await assert.rejects(new HostPanes(PATH, files, new BusyMutex()).change('alpha', async () => ({ pane: PANE, attempt: undefined })), /is held by another process/);
    assert.equal(files.get(PATH), undefined);
  });
});
