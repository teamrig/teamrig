import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SecretShapes } from '../core/secret-shapes.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { BUILD_PID, diskFiles, ftsFolder, ftsWorld, removeFtsFolders } from '../testing/fts-world.ts';
import { caseDocument, readsOf, recallDocument } from '../testing/recall-documents.ts';
import { buildFtsIndex, type FtsBuildDeps } from './fts-build.ts';
import { buildLockPath, IndexFolder, RECALL_FORMAT } from './index-folder.ts';
import { loadSqlite } from './sqlite.ts';

const joined = (...parts: readonly string[]): string => parts.join('');
const TOKEN = joined('gh', 'p_', 'a1'.repeat(18));
const TEAM_VALUE = joined('internal', '-', '4711');

after(removeFtsFolders);

function indexFiles(folder: string): string[] {
  return readdirSync(folder).filter((name) => name.startsWith('index-')).sort();
}

async function currentFile({ files, folder }: FtsBuildDeps): Promise<string | undefined> {
  const read = await new IndexFolder(files, folder).current();
  return read.state === 'read' ? read.file : undefined;
}

describe('a build of the index', () => {
  it('writes a new file, points to it and removes the one before', async () => {
    const deps = ftsWorld({ sources: () => Promise.resolve(readsOf(recallDocument())) });
    assert.equal((await buildFtsIndex(deps)).state, 'built');
    assert.deepEqual([await currentFile(deps), indexFiles(deps.folder)], ['index-b1.sqlite', ['index-b1.sqlite']]);
    const report = await buildFtsIndex(deps);
    assert.deepEqual([report.state, report.state === 'built' && report.left], ['built', 0]);
    assert.deepEqual([await currentFile(deps), indexFiles(deps.folder)], ['index-b2.sqlite', ['index-b2.sqlite']]);
    assert.ok(!readdirSync(deps.folder).includes('build.lock'));
  });

  it('keeps the file to the user, as memory notes may be private', async () => {
    const deps = ftsWorld();
    await buildFtsIndex(deps);
    // Windows has no such bits: there the file takes its folder's ACL, and Node reports every file as open to all.
    assert.equal(statSync(join(deps.folder, 'index-b1.sqlite')).mode & 0o777, process.platform === 'win32' ? 0o666 : 0o600);
  });

  it('stores each document with its format, path, size and time of change, for a later update', async () => {
    const deps = ftsWorld({ sources: () => Promise.resolve(readsOf(recallDocument({ size: 36, changedAt: 1_234.5, at: 99 }))) });
    await buildFtsIndex(deps);
    const { DatabaseSync } = loadSqlite();
    const database = new DatabaseSync(join(deps.folder, 'index-b1.sqlite'), { readOnly: true });
    try {
      assert.deepEqual({ ...database.prepare('PRAGMA user_version').get() }, { user_version: RECALL_FORMAT });
      assert.deepEqual({ ...database.prepare('SELECT source, path, size, changed_at, at FROM documents').get() }, { source: 'memory', path: '/m/relay.md', size: 36, changed_at: 1_234.5, at: 99 });
    } finally {
      database.close();
    }
  });

  it('writes no byte of a document that holds a secret, by the shapes or by the team, and names its path', async () => {
    const deps = ftsWorld({
      secrets: new SecretShapes(['internal-\\d{4}']),
      sources: () => Promise.resolve(readsOf(recallDocument({ path: '/m/token.md', body: `quartz ${TOKEN}` }), recallDocument({ path: '/m/team.md', body: `granite ${TEAM_VALUE}` }), caseDocument('C1', `marble ${TOKEN}`), recallDocument({ body: 'basalt' }))),
    });
    const report = await buildFtsIndex(deps);
    assert.ok(report.state === 'built');
    assert.deepEqual(report.sources.map(({ read, indexed, skipped }) => [read, indexed, skipped.map(({ path }) => path)]), [[1, 0, ['/cases/C1.md']], [3, 1, ['/m/token.md', '/m/team.md']], [0, 0, []], [0, 0, []]]);
    const bytes = readFileSync(join(deps.folder, 'index-b1.sqlite')).toString('latin1');
    assert.ok(bytes.includes('basalt'), 'the control: what is indexed is found in the raw bytes');
    for (const absent of [TOKEN, TEAM_VALUE, 'quartz', 'granite', 'marble']) {
      assert.ok(!bytes.includes(absent), 'text of a skipped document is in the file');
      assert.ok(!JSON.stringify(report).includes(absent));
    }
  });
});

describe('a build that fails', () => {
  async function builtOnce(over: Partial<FtsBuildDeps> = {}): Promise<FtsBuildDeps> {
    const deps = ftsWorld({ sources: () => Promise.resolve(readsOf(recallDocument())), ...over });
    assert.equal((await buildFtsIndex(deps)).state, 'built');
    return deps;
  }
  async function keeps(deps: FtsBuildDeps, why: RegExp): Promise<void> {
    const report = await buildFtsIndex(deps);
    assert.match(report.state === 'kept' ? report.why : report.state, why);
    assert.deepEqual([await currentFile(deps), indexFiles(deps.folder)], ['index-b1.sqlite', ['index-b1.sqlite']]);
  }

  it('on counts that do not add up keeps the index in use, removes its own file and says so', async () => {
    const twice = await builtOnce();
    await keeps({ ...twice, sources: () => Promise.resolve(readsOf(recallDocument(), recallDocument())) }, /the counts do not add up: memory read 2, indexed 1, skipped 0/);
  });

  it('on a source that throws keeps the index in use, and tells no secret the error quotes', async () => {
    const deps = await builtOnce();
    await keeps({ ...deps, sources: () => Promise.reject(new Error('no segment 3')) }, /^no segment 3$/);
    await keeps({ ...deps, sources: () => Promise.reject(new Error(`bad line ${TOKEN}`)) }, /^an error that names a value that looks like a secret$/);
  });

  it('on a pointer that cannot be moved keeps the index in use and removes its own file', async () => {
    const files = new FaultyFiles(diskFiles());
    const deps = await builtOnce({ files });
    files.fail('write', join(deps.folder, 'current.json'), systemError('ENOSPC'));
    await keeps(deps, /ENOSPC/);
  });

  it('on a lock that cannot be taken reports it, and one that cannot be released spoils nothing', async () => {
    const deps = ftsWorld();
    assert.deepEqual(await buildFtsIndex({ ...deps, lock: { hold: () => Promise.reject(systemError('EACCES')) } }), { state: 'kept', why: 'EACCES: simulated', sources: [] });
    const lock = { hold: () => Promise.resolve({ refresh: () => Promise.resolve(true), release: () => Promise.reject(systemError('EBUSY')) }) };
    assert.equal((await buildFtsIndex({ ...deps, lock })).state, 'built');
  });
});

describe('two builds', () => {
  const OTHER_PID = BUILD_PID + 1;
  /** A folder where a build of the process OTHER_PID got half way: its file and its lock, no pointer to it. */
  function halfBuilt(): string {
    const folder = ftsFolder();
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'index-half.sqlite'), 'half written');
    writeFileSync(buildLockPath(folder), JSON.stringify({ pid: OTHER_PID, at: ftsWorld({ folder }).clock.now(), id: 'other' }));
    return folder;
  }

  it('never run at once: the second one does nothing, and leaves the file of the one that runs', async () => {
    const folder = halfBuilt();
    assert.deepEqual(await buildFtsIndex(ftsWorld({ folder }, 'b', (pid) => pid === OTHER_PID)), { state: 'busy' });
    assert.deepEqual(readdirSync(folder).sort(), ['build.lock', 'index-half.sqlite']);
  });

  it('of which the first died: the next one removes its file and builds', async () => {
    const folder = halfBuilt();
    assert.equal((await buildFtsIndex(ftsWorld({ folder }))).state, 'built');
    assert.deepEqual(readdirSync(folder).sort(), ['current.json', 'index-b1.sqlite']);
  });

  it('of which the first died: its file goes even when the next one fails, so none pile up', async () => {
    const folder = halfBuilt();
    assert.equal((await buildFtsIndex(ftsWorld({ folder, sources: () => Promise.reject(new Error('no source')) }))).state, 'kept');
    assert.deepEqual(readdirSync(folder), []);
  });

  it('of which the second took the first over: the first gives up, and points to nothing', async () => {
    for (const refreshes of [[false], [true, false]]) {
      const deps = ftsWorld();
      const lock = { hold: () => Promise.resolve({ refresh: () => Promise.resolve(refreshes.shift() ?? false), release: () => Promise.resolve() }) };
      const report = await buildFtsIndex({ ...deps, lock });
      assert.equal(report.state === 'kept' && report.why, 'another build took this one over');
      assert.equal(await currentFile(deps), undefined);
      assert.deepEqual((await deps.files.list(deps.folder)).filter((name) => name.startsWith('index-')), []);
    }
  });
});

describe('an old index file the system will not remove', () => {
  it('stays, is counted, and is removed by the next build', async () => {
    const files = new FaultyFiles(diskFiles());
    const deps = ftsWorld({ files });
    await buildFtsIndex(deps);
    files.fail('remove', join(deps.folder, 'index-b1.sqlite'), systemError('EBUSY'));
    const second = await buildFtsIndex(deps);
    assert.equal(second.state === 'built' && second.left, 1);
    assert.deepEqual(indexFiles(deps.folder), ['index-b1.sqlite', 'index-b2.sqlite']);
    files.mend('remove', join(deps.folder, 'index-b1.sqlite'));
    const third = await buildFtsIndex(deps);
    assert.equal(third.state === 'built' && third.left, 0);
    assert.deepEqual(indexFiles(deps.folder), ['index-b3.sqlite']);
  });

  it('as a reader holds it open: the reader goes on, and the file goes once it is closed', async () => {
    const deps = ftsWorld({ sources: () => Promise.resolve(readsOf(recallDocument())) });
    await buildFtsIndex(deps);
    const { DatabaseSync } = loadSqlite();
    const reader = new DatabaseSync(join(deps.folder, 'index-b1.sqlite'), { readOnly: true });
    try {
      const report = await buildFtsIndex(deps);
      // Windows refuses the remove; every other system takes the name away and leaves the reader its open file.
      assert.equal(report.state === 'built' && report.left, indexFiles(deps.folder).length - 1);
      assert.equal(await currentFile(deps), 'index-b2.sqlite');
      assert.deepEqual({ ...reader.prepare('SELECT count(*) AS held FROM documents').get() }, { held: 1 });
    } finally {
      reader.close();
    }
    await buildFtsIndex(deps);
    assert.deepEqual(indexFiles(deps.folder), ['index-b3.sqlite']);
  });
});
