import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FakeClock } from '../testing/fake-clock.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { MemoryFiles, normalisePath } from '../testing/memory-files.ts';
import { WatchedFiles } from '../testing/watched-files.ts';
import type { HostLockInfo, HostShare, LockWaiter } from './host-lock.ts';
import { LineState } from './line-state.ts';
import { stored } from './lock-records.ts';

const LOCK = join('state', 'host.lock');
const QUEUE = `${LOCK}.queue`;
const SHARED = `${LOCK}.shared`;
const AWAY = `${LOCK}.away`;
const LATER = '2030-01-08T12:00:00.000Z';
const NONE: ReadonlySet<string> = new Set();

const ticketName = (id: string): string => `${String(Date.parse('2030-01-08T09:00:00Z')).padStart(15, '0')}-${id}.json`;
const ticketPath = (id: string): string => join(QUEUE, ticketName(id));
const sharePath = (id: string): string => join(SHARED, `${id}.json`);
const awayPath = (id: string): string => join(AWAY, `${id}.json`);

function lock(id: string, over: Partial<HostLockInfo> = {}): HostLockInfo {
  return { id, pid: 1, session: 'po', purpose: 'merge', acquiredAt: '2030-01-08T09:30:00.000Z', expiresAt: LATER, ...over };
}

function share(id: string, over: Partial<HostShare> = {}): HostShare {
  return { ...lock(id), reserveMb: 100, ...over };
}

function ticket(id: string, over: Partial<LockWaiter> = {}): LockWaiter {
  return { id, pid: 1, session: 'po', purpose: 'test', arrivedAt: '2030-01-08T09:00:00.000Z', expiresAt: LATER, ...over };
}

function world() {
  const clock = new FakeClock('2030-01-08T10:00:00Z');
  const memory = new MemoryFiles({}, clock);
  const faulty = new FaultyFiles(memory);
  const files = new WatchedFiles(faulty);
  const gone = new Set<number>();
  const line = new LineState(LOCK, { files, clock, alive: (pid) => !gone.has(pid) });
  return { clock, memory, faulty, files, gone, line };
}

describe('LineState (T8438)', () => {
  it('holds the tickets in arrival order, the shares oldest first, the lock, and each process they name once', async () => {
    const { memory, line } = world();
    await memory.write(LOCK, stored(lock('whole', { pid: 2 })));
    await memory.write(ticketPath('b'), stored(ticket('b', { pid: 3 })));
    await memory.write(ticketPath('a'), stored(ticket('a', { pid: 3 })));
    await memory.write(sharePath('a-new'), stored(share('a-new', { pid: 4, acquiredAt: '2030-01-08T09:50:00.000Z' })));
    await memory.write(sharePath('b-old'), stored(share('b-old', { pid: 4 })));
    await memory.write(awayPath('left'), stored(share('left', { pid: 5 })));
    assert.deepEqual(await line.refresh('stamps', NONE), { changed: true, failed: [], holdsStarts: false });
    assert.deepEqual(line.waiting().map(({ waiter }) => waiter.id), ['a', 'b']);
    assert.deepEqual(line.sharing().map(({ id }) => id), ['b-old', 'a-new']);
    assert.deepEqual(line.lock, { kind: 'held', info: lock('whole', { pid: 2 }) });
    assert.deepEqual([...line.pids()].sort(), [2, 3, 4, 5]);
  });

  it('opens nothing but the lock when nothing changed', async () => {
    const { clock, memory, files, line } = world();
    await memory.write(ticketPath('a'), stored(ticket('a')));
    await memory.write(sharePath('b'), stored(share('b')));
    clock.advance(2_000);
    await line.refresh('stamps', NONE);
    const before = files.opened().length;
    assert.deepEqual(await line.refresh('stamps', NONE), { changed: false, failed: [], holdsStarts: false });
    assert.deepEqual(files.opened().slice(before), [normalisePath(LOCK)]);
  });

  it('compares only the names a signal told, and every stamp of a folder whose signal has no name', async () => {
    const { clock, memory, line } = world();
    await memory.write(ticketPath('a'), stored(ticket('a')));
    await memory.write(ticketPath('b'), stored(ticket('b')));
    clock.advance(2_000);
    await line.refresh('stamps', NONE);
    await memory.write(ticketPath('a'), stored(ticket('a', { purpose: 'renewed' })));
    assert.equal((await line.refresh([{ folder: QUEUE, name: ticketName('b') }], NONE)).changed, false);
    assert.equal((await line.refresh([{ folder: SHARED, name: undefined }], NONE)).changed, false);
    assert.equal((await line.refresh([{ folder: QUEUE, name: ticketName('b') }, { folder: QUEUE, name: undefined }], NONE)).changed, true);
    assert.equal(line.waiting()[0]?.waiter.purpose, 'renewed');
  });

  it('never joins a name a signal told into a path', async () => {
    const { memory, files, line } = world();
    await memory.write(join('state', 'secret.json'), 'text');
    const names = [join('..', 'secret.json'), '../secret.json', 'unknown.json', 'a\nb.json'];
    await line.refresh(names.flatMap((name) => [QUEUE, SHARED, AWAY, 'state'].map((folder) => ({ folder, name }))), NONE);
    assert.deepEqual([...new Set(files.touched())].sort(), [LOCK, QUEUE, SHARED, AWAY].map(normalisePath).sort());
  });

  it('removes what is over: ended processes, run out waits and damaged files, but never an own ticket', async () => {
    const { memory, gone, line } = world();
    const past = '2030-01-08T09:59:00.000Z';
    gone.add(9);
    await memory.write(ticketPath('dead'), stored(ticket('dead', { pid: 9 })));
    await memory.write(ticketPath('late'), stored(ticket('late', { expiresAt: past })));
    await memory.write(ticketPath('mine'), stored(ticket('mine', { expiresAt: past })));
    await memory.write(sharePath('dead'), stored(share('dead', { pid: 9 })));
    await memory.write(sharePath('damaged'), '{');
    await memory.write(sharePath('runs'), stored(share('runs')));
    assert.equal((await line.refresh('stamps', new Set([ticketName('mine')]))).changed, true);
    assert.deepEqual(line.waiting().map(({ waiter }) => waiter.id), ['mine']);
    assert.deepEqual(line.sharing().map(({ id }) => id), ['runs']);
    for (const path of [ticketPath('dead'), ticketPath('late'), sharePath('dead'), sharePath('damaged')]) {
      assert.equal(memory.get(path), undefined);
    }
    assert.notEqual(memory.get(ticketPath('mine')), undefined);
  });

  it('finds the line changed when a process it names ended, with no file changed', async () => {
    const { clock, memory, gone, line } = world();
    await memory.write(ticketPath('a'), stored(ticket('a', { pid: 9 })));
    clock.advance(2_000);
    await line.refresh('stamps', NONE);
    gone.add(9);
    assert.equal((await line.refresh([], NONE)).changed, true);
    assert.deepEqual(line.waiting(), []);
  });

  it('keeps a share set aside past its expiry while its process runs, and removes it after', async () => {
    const { memory, gone, line } = world();
    await memory.write(awayPath('merge'), stored(share('merge', { pid: 9, expiresAt: '2030-01-08T09:00:00.000Z' })));
    await line.refresh('stamps', NONE);
    assert.notEqual(memory.get(awayPath('merge')), undefined);
    gone.add(9);
    await line.refresh('stamps', NONE);
    assert.equal(memory.get(awayPath('merge')), undefined);
  });

  it('reads the lock, the shares and the shares set aside whole to take a turn, the tickets by stamp', async () => {
    const { clock, memory, files, line } = world();
    await memory.write(ticketPath('a'), stored(ticket('a')));
    await memory.write(sharePath('b'), stored(share('b')));
    await memory.write(awayPath('c'), stored(share('c')));
    clock.advance(2_000);
    await line.refresh('stamps', NONE);
    const before = files.opened().length;
    await line.refreshToTake(NONE);
    assert.deepEqual(files.opened().slice(before), [LOCK, sharePath('b'), awayPath('c')].map(normalisePath));
  });

  it('holds every start while a ticket, a share or the lock cannot be read, and tells a change once it can', async () => {
    for (const [folder, name] of [[QUEUE, ticketName('a')], [SHARED, 'a.json'], ['state', 'host.lock']] as const) {
      const { clock, memory, faulty, line } = world();
      await memory.write(ticketPath('a'), stored(ticket('a')));
      await memory.write(sharePath('a'), stored(share('a')));
      await memory.write(LOCK, stored(lock('whole')));
      await line.refresh('stamps', NONE);
      const path = join(folder, name);
      faulty.fail('read', path, systemError('EBUSY', 'a message with the content'));
      const failed = [{ folder, name, code: 'EBUSY' }];
      assert.deepEqual(await line.refreshToTake(NONE), { changed: true, failed, holdsStarts: true });
      assert.deepEqual(await line.refreshToTake(NONE), { changed: false, failed, holdsStarts: true });
      assert.equal(line.lock.kind, 'held');
      faulty.mend('read', path);
      clock.advance(2_000);
      assert.deepEqual(await line.refreshToTake(NONE), { changed: true, failed: [], holdsStarts: false });
    }
  });

  it('tells a share set aside that cannot be read, and holds no start for it', async () => {
    const { memory, faulty, line } = world();
    await memory.write(awayPath('a'), stored(share('a')));
    faulty.fail('read', awayPath('a'), systemError('EACCES'));
    const look = await line.refresh('stamps', NONE);
    assert.deepEqual(look.failed, [{ folder: AWAY, name: 'a.json', code: 'EACCES' }]);
    assert.equal(look.holdsStarts, false);
  });

  it('holds every start while a share that is over cannot be removed, and tells it once a look', async () => {
    const { memory, faulty, gone, line } = world();
    gone.add(9);
    await memory.write(sharePath('dead'), stored(share('dead', { pid: 9 })));
    faulty.fail('remove', sharePath('dead'), systemError('EPERM'));
    const look = await line.refresh('stamps', NONE);
    assert.deepEqual(look.failed, [{ folder: SHARED, name: 'dead.json', code: 'EPERM' }]);
    assert.equal(look.holdsStarts, true);
  });

  it('names the lock holder while its process runs and its time lasts', async () => {
    const { clock, memory, gone, line } = world();
    assert.equal(line.holder(), undefined);
    await memory.write(LOCK, stored(lock('whole', { pid: 2 })));
    await line.refresh('stamps', NONE);
    assert.equal(line.holder()?.id, 'whole');
    gone.add(2);
    assert.equal(line.holder(), undefined);
    gone.delete(2);
    clock.advance(Date.parse(LATER) - clock.now());
    assert.equal(line.holder(), undefined);
  });

  it('finds no change in the lock this process wrote itself, and one in the next text of it', async () => {
    const { memory, line } = world();
    await line.refresh('stamps', NONE);
    assert.deepEqual(line.lock, { kind: 'missing' });
    const text = stored(lock('mine'));
    await memory.write(LOCK, text);
    line.tookLock(text);
    assert.equal((await line.refresh([{ folder: 'state', name: 'host.lock' }], NONE)).changed, false);
    assert.equal(line.lock.kind, 'held');
    await memory.write(LOCK, '{');
    assert.equal((await line.refresh([], NONE)).changed, true);
    assert.deepEqual(line.lock, { kind: 'unknown', text: '{' });
  });
});
