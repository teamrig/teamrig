import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { NewerDataError } from '../core/jsonl.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import type { ParkedRestart, RestartRequest } from './state.ts';
import { RefreshStore } from './store.ts';

const PATHS = { refresh: join('/', 'team', 'state', 'refresh'), handover: join('/', 'team', 'handover') };
const AT = '2030-01-08T10:00:00.000Z';

/** The host session of a tab that reported its window. */
const TAB = 'a-tab';

describe('RefreshStore', () => {
  it("keeps each session's state, and has none before the first write", async () => {
    const files = new MemoryFiles();
    const store = new RefreshStore(files, PATHS);
    assert.equal(await store.state('alpha'), undefined);
    await store.setState('alpha', { phase: 'boundary', task: 'T3', at: AT, finished: 1, ask: null });
    assert.deepEqual(await store.state('alpha'), { phase: 'boundary', task: 'T3', at: AT, finished: 1, ask: null });
    assert.equal(await store.state('bravo'), undefined);
    assert.equal(files.paths().length, 1);
    assert.match(files.get(join(PATHS.refresh, 'alpha.json')) ?? '', /"phase":"boundary"/);
  });

  it('refuses to overwrite a state file a newer teamrig wrote', async () => {
    const files = new MemoryFiles();
    const store = new RefreshStore(files, PATHS);
    const path = join(PATHS.refresh, 'alpha.json');
    await files.write(path, '{"v":4,"phase":"boundary","task":"T3","at":"x","finished":1,"ask":null,"later":true}\n');
    await assert.rejects(store.setState('alpha', { phase: 'boundary', task: 'T3', at: AT, finished: 2, ask: null }), NewerDataError);
    assert.match(files.get(path) ?? '', /"later":true/);
    await files.write(path, '{"v":1,"phase":"boundary","task":"T3","at":"x","finished":1,"ask":null}\n');
    await store.setState('alpha', { phase: 'boundary', task: 'T3', at: AT, finished: 2, ask: null });
    assert.match(files.get(path) ?? '', /^\{"v":3,/);
  });

  it('keeps the context window the mod reported across state writes, and the state across window writes (#1543)', async () => {
    const files = new MemoryFiles();
    const store = new RefreshStore(files, PATHS);
    const boundary = { phase: 'boundary', task: 'T3', at: AT, finished: 1, ask: null } as const;
    assert.deepEqual(await store.window('alpha', TAB), {}, 'none before any write');
    await store.setWindow('alpha', { window: 1_000_000, windowHostSession: TAB });
    assert.equal(await store.state('alpha'), undefined, 'a window alone is no state');
    assert.deepEqual(await store.window('alpha', TAB), { window: 1_000_000, windowHostSession: TAB });
    await store.setState('alpha', boundary);
    assert.deepEqual([await store.state('alpha'), await store.window('alpha', TAB)], [boundary, { window: 1_000_000, windowHostSession: TAB }]);
    await store.setWindow('alpha', { windowWarned: 200_000 });
    assert.deepEqual([await store.state('alpha'), await store.window('alpha', TAB)], [boundary, { window: 1_000_000, windowHostSession: TAB, windowWarned: 200_000 }]);
    await store.setWindow('alpha', { window: 200_000, windowHostSession: TAB });
    assert.deepEqual(await store.window('alpha', TAB), { window: 200_000, windowHostSession: TAB, windowWarned: 200_000 });
    assert.deepEqual(await store.window('bravo', TAB), {});
    assert.equal(files.paths().length, 1);
  });

  it('holds a window in the tab it was reported for alone, and the one last warned on in every tab (#1543)', async () => {
    const files = new MemoryFiles();
    const store = new RefreshStore(files, PATHS);
    await store.setWindow('alpha', { window: 1_000_000, windowHostSession: TAB, windowWarned: 200_000 });
    for (const other of ['another-tab', undefined]) {
      assert.deepEqual(await store.window('alpha', other), { windowWarned: 200_000 }, String(other));
    }
    await files.write(join(PATHS.refresh, 'bravo.json'), '{"v":3,"window":1000000}\n');
    assert.deepEqual(await store.window('bravo', TAB), {}, 'a window with no tab named holds in none');
    assert.deepEqual(await store.window('bravo', undefined), {});
  });

  it('refuses to write a window over a state file a newer teamrig wrote', async () => {
    const files = new MemoryFiles();
    const store = new RefreshStore(files, PATHS);
    const path = join(PATHS.refresh, 'alpha.json');
    await files.write(path, '{"v":4,"phase":"boundary","task":"T3","at":"x","finished":1,"ask":null,"later":true}\n');
    await assert.rejects(store.setWindow('alpha', { window: 1_000_000 }), NewerDataError);
    assert.match(files.get(path) ?? '', /"later":true/);
    assert.deepEqual(await store.window('alpha', TAB), {});
  });

  it("keeps the lead's request in a file of its own, so neither write overwrites the other", async () => {
    const files = new MemoryFiles();
    const store = new RefreshStore(files, PATHS);
    await store.setState('alpha', { phase: 'boundary', task: 'T3', at: AT, finished: 1, ask: null });
    assert.equal(await store.request('alpha'), undefined);
    await store.setRequest('alpha', { by: 'lead', at: AT });
    assert.deepEqual(await store.request('alpha'), { by: 'lead', at: AT });
    assert.deepEqual(await store.state('alpha'), { phase: 'boundary', task: 'T3', at: AT, finished: 1, ask: null });
    await store.clearRequest('alpha');
    await store.clearRequest('alpha');
    assert.equal(await store.request('alpha'), undefined);
  });

  it('keeps the automatic restart in a file of its own, and reads a damaged one as none', async () => {
    const files = new MemoryFiles();
    const store = new RefreshStore(files, PATHS);
    const restart: RestartRequest = { phase: 'pending', at: AT, pid: 4242, hostSession: 'c-1', transcript: '/t/c-1.jsonl', cwd: null, supervised: false, effort: null };
    await files.write(join(PATHS.refresh, 'alpha.restart.json'), JSON.stringify({ v: 1, ...restart }));
    assert.deepEqual(await store.restart('alpha'), restart, 'the hand-written good file reads, so the damaged ones below fail for their field');
    await store.clearRestart('alpha');
    assert.equal(await store.restart('alpha'), undefined);
    await store.setRestart('alpha', restart);
    assert.deepEqual(await store.restart('alpha'), restart);
    await store.setRestart('alpha', { ...restart, phase: 'ending', supervised: true });
    assert.deepEqual(await store.restart('alpha'), { ...restart, phase: 'ending', supervised: true });
    await store.setRestart('alpha', { ...restart, effort: 'xhigh' });
    assert.deepEqual(await store.restart('alpha'), { ...restart, effort: 'xhigh' }, 'the level the turn ran at (T2444)');
    // JSON leaves an undefined field out, as a file written before the level has it.
    await files.write(join(PATHS.refresh, 'alpha.restart.json'), JSON.stringify({ v: 1, ...restart, effort: undefined }));
    assert.deepEqual(await store.restart('alpha'), restart, 'a file from before the level reads as none');
    assert.equal(await store.state('alpha'), undefined, 'the state is another file');
    for (const bad of [{ phase: 'later' }, { pid: 0 }, { pid: 'x' }, { transcript: 3 }, { supervised: 'no' }, { effort: 'turbo' }, { effort: 3 }]) {
      await files.write(join(PATHS.refresh, 'alpha.restart.json'), JSON.stringify({ v: 1, ...restart, ...bad }));
      assert.equal(await store.restart('alpha'), undefined, JSON.stringify(bad));
    }
    await store.clearRestart('alpha');
    await store.clearRestart('alpha');
    assert.equal(await store.restart('alpha'), undefined);
  });

  it('keeps the restart held back until work comes in a file of its own, and reads a damaged one as none (T1383)', async () => {
    const files = new MemoryFiles();
    const store = new RefreshStore(files, PATHS);
    const parked: ParkedRestart = { at: AT, hostSession: 'c-1', transcript: '/t/c-1.jsonl', cwd: null, supervised: false, effort: null };
    assert.equal(await store.parked('alpha'), undefined);
    await store.setParked('alpha', parked);
    assert.deepEqual(await store.parked('alpha'), parked);
    await store.setParked('alpha', { ...parked, heldAt: AT });
    assert.deepEqual(await store.parked('alpha'), { ...parked, heldAt: AT }, 'held by the rest (T8399)');
    assert.deepEqual([files.paths().length, await store.restart('alpha')], [1, undefined], 'the pending restart is another file');
    assert.match(files.get(join(PATHS.refresh, 'alpha.parked.json')) ?? '', /"claudeSession":"c-1"/);
    for (const bad of [{ at: 3 }, { hostSession: null }, { transcript: 3 }, { cwd: false }, { supervised: 'no' }, { v: 3 }, { v: 0 }]) {
      await files.write(join(PATHS.refresh, 'alpha.parked.json'), JSON.stringify({ v: 1, ...parked, ...bad }));
      assert.equal(await store.parked('alpha'), undefined, JSON.stringify(bad));
    }
    await store.clearParked('alpha');
    await store.clearParked('alpha');
    assert.equal(await store.parked('alpha'), undefined);
  });

  it('writes the restart files as the very lines every installed teamrig reads (T4762)', async () => {
    const files = new MemoryFiles();
    const store = new RefreshStore(files, PATHS);
    const tab = { hostSession: 'c-1', transcript: '/t/c-1.jsonl', cwd: null, supervised: false, effort: null };
    await store.setRestart('alpha', { phase: 'pending', at: AT, pid: 4242, ...tab });
    await store.setParked('alpha', { at: AT, ...tab });
    // Each record's own keys are spread into its line, so a renamed property renames the key on disk: these lines
    // may change only in the commit that raises the written format.
    const tabText = '"claudeSession":"c-1","transcript":"/t/c-1.jsonl","cwd":null,"supervised":false,"effort":null';
    assert.equal(files.get(join(PATHS.refresh, 'alpha.restart.json')), `{"v":1,"phase":"pending","at":"${AT}","pid":4242,${tabText}}\n`);
    assert.equal(files.get(join(PATHS.refresh, 'alpha.parked.json')), `{"v":1,"at":"${AT}",${tabText}}\n`);
  });

  it('reads the restart files a later teamrig wrote, naming the tab hostSession, and one newer still as none (T4762)', async () => {
    const files = new MemoryFiles();
    const store = new RefreshStore(files, PATHS);
    const tab = { transcript: '/t/c-1.jsonl', cwd: null, supervised: false, effort: null };
    const restart: RestartRequest = { phase: 'pending', at: AT, pid: 4242, hostSession: 'c-1', ...tab };
    const parked: ParkedRestart = { at: AT, hostSession: 'c-1', ...tab };
    const restartPath = join(PATHS.refresh, 'alpha.restart.json');
    const parkedPath = join(PATHS.refresh, 'alpha.parked.json');
    await files.write(restartPath, `${JSON.stringify({ v: 2, phase: 'pending', at: AT, pid: 4242, hostSession: 'c-1', ...tab })}\n`);
    await files.write(parkedPath, `${JSON.stringify({ v: 2, at: AT, hostSession: 'c-1', ...tab })}\n`);
    assert.deepEqual([await store.restart('alpha'), await store.parked('alpha')], [restart, parked]);
    await files.write(restartPath, JSON.stringify({ v: 3, phase: 'pending', at: AT, pid: 4242, hostSession: 'c-1', ...tab }));
    await files.write(parkedPath, JSON.stringify({ v: 3, at: AT, hostSession: 'c-1', ...tab }));
    assert.deepEqual([await store.restart('alpha'), await store.parked('alpha')], [undefined, undefined]);
    // The lead's request names no tab, so its format does not move.
    await files.write(join(PATHS.refresh, 'alpha.request.json'), JSON.stringify({ v: 2, by: 'lead', at: AT }));
    assert.equal(await store.request('alpha'), undefined);
  });

  it('keeps what cancelled a pending restart in a file of its own, spent as it is read, and reads a damaged one as none (#706)', async () => {
    const files = new MemoryFiles();
    const store = new RefreshStore(files, PATHS);
    const path = join(PATHS.refresh, 'alpha.cancel.json');
    assert.equal(await store.takeCancel('alpha', AT), undefined);
    for (const origin of [{ kind: 'person' }, { kind: 'wake' }, { kind: 'peer', from: 'lead' }, { kind: 'peer', from: null }, { kind: 'unknown' }] as const) {
      await store.setCancel('alpha', { at: AT, origin });
      assert.match(files.get(path) ?? '', /^\{"v":1,/);
      assert.deepEqual(await store.takeCancel('alpha', AT), { at: AT, origin });
      assert.equal(files.get(path), undefined, 'spent');
    }
    for (const bad of [{ at: 3 }, { origin: null }, { origin: { kind: 'robot' } }, { origin: { kind: 'peer' } }, { origin: { kind: 'peer', from: 3 } }, { v: 2 }]) {
      await files.write(path, JSON.stringify({ v: 1, at: AT, origin: { kind: 'person' }, ...bad }));
      assert.equal(await store.takeCancel('alpha', AT), undefined, JSON.stringify(bad));
      assert.equal(files.get(path), undefined, 'a damaged one is removed too');
    }
  });

  it("leaves a cancel record of another restart request for that request's runner: two requests in a row (#706)", async () => {
    const files = new MemoryFiles();
    const store = new RefreshStore(files, PATHS);
    const path = join(PATHS.refresh, 'alpha.cancel.json');
    const later = '2030-01-08T10:05:00.000Z';
    await store.setCancel('alpha', { at: later, origin: { kind: 'wake' } });
    assert.equal(await store.takeCancel('alpha', AT), undefined, "the replaced request's runner gets nothing");
    assert.notEqual(files.get(path), undefined, 'and leaves the record');
    assert.deepEqual(await store.takeCancel('alpha', later), { at: later, origin: { kind: 'wake' } });
    assert.equal(files.get(path), undefined, 'spent by its own runner');
  });

  it('keeps the jobs a /clear left live in a file of its own, reads a damaged one as none, and clears it', async () => {
    const files = new MemoryFiles();
    const store = new RefreshStore(files, PATHS);
    const jobs = { transcript: join('/', 'projects', 'app', 'second.jsonl'), crons: [{ id: 'c1', cron: '3 13 * * *', prompt: 'budget check', recurring: true, createdAt: Date.parse(AT) }] };
    assert.equal(await store.carried('alpha'), undefined);
    await store.setCarried('alpha', jobs);
    assert.deepEqual(await store.carried('alpha'), jobs);
    assert.equal(files.paths().length, 1);
    assert.match(files.get(join(PATHS.refresh, 'alpha.carried.json')) ?? '', /"c1"/);
    await files.write(join(PATHS.refresh, 'bravo.carried.json'), '{not json');
    assert.equal(await store.carried('bravo'), undefined);
    await store.clearCarried('alpha');
    await store.clearCarried('alpha');
    assert.equal(await store.carried('alpha'), undefined);
  });

  it("reads the handover from the session's own folder, which holds no other session's file nor its .owner.md (T6412)", async () => {
    const files = new MemoryFiles();
    const store = new RefreshStore(files, PATHS);
    assert.equal(store.handoverFolder('alpha'), join(PATHS.handover, 'alpha'));
    assert.equal(store.handoverPath('alpha'), join(PATHS.handover, 'alpha', 'alpha.md'));
    assert.equal(dirname(store.ownerTurnsPath('alpha')), PATHS.handover, 'teamrig writes the .owner.md: no granted folder holds it');
    assert.equal(await store.handover('alpha'), undefined);
    await files.write(store.handoverPath('alpha'), '# In progress\n');
    assert.equal(await store.handover('alpha'), '# In progress\n');
    assert.equal(await store.handover('alphabet'), undefined);
  });

  it('moves a handover an older teamrig wrote straight in the handover folder into the session folder (T6412)', async () => {
    const files = new MemoryFiles();
    const store = new RefreshStore(files, PATHS);
    const older = join(PATHS.handover, 'alpha.md');
    await files.write(older, '# Older\n');
    assert.equal(await store.handover('alpha'), '# Older\n');
    assert.deepEqual([files.get(older), files.get(store.handoverPath('alpha'))], [undefined, '# Older\n']);
    await store.adoptOlderHandover('alpha');
    assert.equal(files.get(store.handoverPath('alpha')), '# Older\n', 'a second adopt finds nothing to move');
  });

  it("keeps the session folder's handover over an older one, which is from before it (T6412)", async () => {
    const files = new MemoryFiles();
    const store = new RefreshStore(files, PATHS);
    const older = join(PATHS.handover, 'alpha.md');
    await files.write(older, '# Older\n');
    await files.write(store.handoverPath('alpha'), '# Newer\n');
    assert.equal(await store.handover('alpha'), '# Newer\n');
    assert.equal(files.get(older), '# Older\n', 'never moved over the newer one');
  });

  it('peeks at a handover where it lies, the session folder first, and moves nothing (T6425)', async () => {
    const files = new MemoryFiles();
    const store = new RefreshStore(files, PATHS);
    const older = join(PATHS.handover, 'alpha.md');
    assert.equal(await store.peekHandover('alpha'), undefined);
    await files.write(older, '# Older\n');
    assert.deepEqual(await store.peekHandover('alpha'), { path: older, text: '# Older\n' });
    assert.deepEqual([files.get(older), files.get(store.handoverPath('alpha'))], ['# Older\n', undefined]);
    await files.write(store.handoverPath('alpha'), '# Newer\n');
    assert.deepEqual(await store.peekHandover('alpha'), { path: store.handoverPath('alpha'), text: '# Newer\n' });
  });

  it('gives the handover of a session whose refresh is ready where it is now, moved from the older place (T6412)', async () => {
    const files = new MemoryFiles();
    const store = new RefreshStore(files, PATHS);
    await files.write(join(PATHS.handover, 'alpha.md'), '# Older\n');
    assert.equal(await store.readyHandover('alpha'), undefined, 'not ready: nothing moves');
    assert.equal(files.get(join(PATHS.handover, 'alpha.md')), '# Older\n');
    await store.setState('alpha', { phase: 'ready', task: 'T3', at: AT, tokens: null, noticed: false, transcript: null, claudePid: null });
    assert.equal(await store.readyHandover('alpha'), store.handoverPath('alpha'));
    assert.equal(files.get(store.handoverPath('alpha')), '# Older\n');
  });

  it("names a retire record's older handover path where the handover is now, and any other path as recorded (T6412)", async () => {
    const files = new MemoryFiles();
    const store = new RefreshStore(files, PATHS);
    const older = join(PATHS.handover, 'alpha.md');
    await files.write(older, '# Retired\n');
    assert.equal(await store.handoverNow('alpha', store.handoverPath('alpha')), store.handoverPath('alpha'));
    assert.equal(files.get(older), '# Retired\n', 'a record of the new path moves nothing');
    const elsewhere = join('/', 'other', 'alpha.md');
    assert.equal(await store.handoverNow('alpha', elsewhere), elsewhere);
    assert.equal(await store.handoverNow('alpha', older), store.handoverPath('alpha'));
    assert.deepEqual([files.get(older), files.get(store.handoverPath('alpha'))], [undefined, '# Retired\n']);
  });

  it("makes the session's handover folder for a start that grants it, with an older handover moved in (T6412)", async () => {
    const files = new MemoryFiles();
    const store = new RefreshStore(files, PATHS);
    assert.equal(await store.writableHandoverFolder('alpha'), join(PATHS.handover, 'alpha'));
    assert.ok(files.madeFolder(join(PATHS.handover, 'alpha')), 'there before the session writes in it');
    await files.write(join(PATHS.handover, 'bravo.md'), '# Older\n');
    assert.equal(await store.writableHandoverFolder('bravo'), store.handoverFolder('bravo'));
    assert.equal(files.get(store.handoverPath('bravo')), '# Older\n');
    assert.equal(files.get(join(PATHS.handover, 'bravo.md')), undefined);
  });
});
