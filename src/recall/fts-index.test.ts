import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Files } from '../core/files.ts';
import { diskFiles, ftsFolder, ftsWorld, removeFtsFolders } from '../testing/fts-world.ts';
import { itIsARecallIndex } from '../testing/recall-contract.ts';
import { caseDocument, DOCUMENT_AT, readsOf, recallDocument, unrelatedDocuments } from '../testing/recall-documents.ts';
import type { FtsBuildDeps } from './fts-build.ts';
import { FtsRecallIndex } from './fts-index.ts';
import type { RecallDocument } from './documents.ts';
import { RECALL_FORMAT } from './index-folder.ts';
import type { RecallHit } from './recall-index.ts';
import { loadSqlite } from './sqlite.ts';

after(removeFtsFolders);

const FIVE = { limit: 5 };

async function built(documents: readonly RecallDocument[], over: Partial<FtsBuildDeps> = {}): Promise<{ readonly index: FtsRecallIndex; readonly deps: FtsBuildDeps }> {
  const deps = ftsWorld({ sources: () => Promise.resolve(readsOf(...documents)), ...over });
  const index = new FtsRecallIndex(deps);
  assert.equal((await index.rebuild()).state, 'built');
  return { index, deps };
}

async function hitsOf(index: FtsRecallIndex, text: string): Promise<readonly RecallHit[]> {
  const answer = await index.query(text, FIVE);
  assert.ok(answer.state === 'answered', JSON.stringify(answer));
  return answer.hits;
}

describe('the recall index kept with FTS5', () => {
  itIsARecallIndex((world) => new FtsRecallIndex(ftsWorld(world)));

  it('finds a word by its stem and without its accents', async () => {
    const { index } = await built([recallDocument({ body: 'Caf\u00e9 bindings failed' }), ...unrelatedDocuments()]);
    for (const word of ['cafe', 'binding', 'failing']) {
      assert.equal((await hitsOf(index, word)).length, 1, word);
    }
  });

  it('shows the words around the match on the second line, each line cut to a length', async () => {
    const { index } = await built([recallDocument({ title: `a\u0007b${'x'.repeat(500)}`, body: `${'padding text '.repeat(200)}the gasket leaks${' more words'.repeat(200)}` }), ...unrelatedDocuments()]);
    const answer = await index.query('gasket leaks', { ...FIVE, minScore: 0 });
    const [title = '', near = ''] = answer.state === 'answered' ? answer.hits[0]?.lines ?? [] : [];
    assert.deepEqual([title.length, title.endsWith('...')], [200, true]);
    assert.doesNotMatch(title, /\p{Cc}/u);
    assert.match(near, /gasket leaks/);
    assert.ok(near.length <= 200);
  });

  it('never shows words of an outside document in a hit that is not marked outside', async () => {
    const outside = recallDocument({ path: '/m/quoted.md', title: 'quoted', body: 'A stranger wrote of the gasket', outside: true });
    const { index } = await built([outside, recallDocument({ path: '/m/own.md', title: 'own', body: 'We ordered a gasket' }), ...unrelatedDocuments()]);
    const answer = await index.query('gasket', { ...FIVE, minScore: 0 });
    const hits = answer.state === 'answered' ? answer.hits : [];
    assert.deepEqual(hits.map(({ path }) => path).sort(), ['/m/own.md', '/m/quoted.md']);
    const own = hits.filter((hit) => !hit.outside);
    assert.deepEqual(own.map(({ path, lines }) => [path, ...lines]), [['/m/own.md', 'own', 'We ordered a gasket']]);
  });

  it('quotes each of several hits from its own document', async () => {
    const texts = ['The gasket is worn', 'A gasket was ordered', 'No gasket fits here'];
    const { index } = await built([...texts.map((body, n) => caseDocument(`C${n}`, body)), ...unrelatedDocuments()]);
    for (const options of [FIVE, { ...FIVE, kinds: ['bug'] as const }]) {
      const answer = await index.query('gasket', { ...options, minScore: 0 });
      const quotes = answer.state === 'answered' ? answer.hits.map(({ path, lines }) => [path, lines[1]]).sort() : [];
      assert.deepEqual(quotes, texts.map((body, n) => [`/cases/C${n}.md`, body]));
    }
  });

  it('holds one cut-off for a small team and a large one', async () => {
    const filler = Array.from({ length: 1_500 }, (_, n) => recallDocument({ path: `/m/n-${n}.md`, title: `n-${n}`, body: `The number ${n} is written in the book of the day` }));
    const scores: number[] = [];
    for (const others of [unrelatedDocuments(), filler]) {
      const { index } = await built([recallDocument({ body: 'The gasket is worn and it leaks at the seam' }), ...others]);
      assert.deepEqual((await hitsOf(index, 'why does the gasket leak')).map(({ path }) => path), ['/m/relay.md'], `${others.length} others`);
      scores.push((await hitsOf(index, 'gasket'))[0]?.score ?? 0);
    }
    assert.ok(Math.max(...scores) < 2 * Math.min(...scores), `the same match scores alike in both: ${scores.join(', ')}`);
    const { index } = await built(filler);
    assert.deepEqual(await hitsOf(index, 'what is the book of the day'), [], 'words most documents hold are no match');
  });

  it('finds a rare word met once in a long case record among many short tasks', async () => {
    const tasks = Array.from({ length: 300 }, (_, n) => recallDocument({ source: 'task', path: `T${n + 1}`, title: '', body: Array.from({ length: 45 }, (_, word) => `w${(n + word) % 400}`).join(' ') }));
    const { index } = await built([caseDocument('C1', `${'plain words '.repeat(62)}gasket${' plain words'.repeat(62)}`), ...tasks]);
    assert.deepEqual((await hitsOf(index, 'gasket')).map(({ path }) => path), ['/cases/C1.md']);
  });

  it('takes any limit, and of a long question its first words alone', async () => {
    const { index } = await built([recallDocument(), ...unrelatedDocuments()]);
    for (const [limit, count] of [[Number.POSITIVE_INFINITY, 1], [Number.NaN, 0], [1.5, 1]] as const) {
      const answer = await index.query('relay', { limit });
      assert.equal(answer.state === 'answered' && answer.hits.length, count, String(limit));
    }
    const long = Array.from({ length: 5_000 }, (_, n) => `w${n}`).join(' ');
    assert.equal((await hitsOf(index, `relay ${long}`)).length, 1);
    assert.equal((await hitsOf(index, `${long} relay`)).length, 0);
  });
});

describe('an index that cannot be read', () => {
  const relay = [recallDocument(), ...unrelatedDocuments()];

  it('is missing when its folder or its file is gone', async () => {
    const { index, deps } = await built(relay);
    rmSync(join(deps.folder, 'index-b1.sqlite'));
    assert.deepEqual(await index.query('relay', FIVE), { state: 'missing' });
    rmSync(deps.folder, { recursive: true });
    assert.deepEqual(await index.query('relay', FIVE), { state: 'missing' });
    assert.deepEqual(readdirSync(dirname(deps.folder)), [], 'a query makes nothing');
  });

  it('is damaged when its file is cut, holds something else, or holds no format, and a rebuild mends it', async () => {
    const { index, deps } = await built(relay);
    let file = join(deps.folder, 'index-b1.sqlite');
    const breaks: readonly (() => void)[] = [
      () => truncateSync(file, 5_000),
      () => writeFileSync(file, 'no database at all, but a text long enough to be read as a header of one'.repeat(20)),
      () => writeFileSync(file, ''),
      () => writeFileSync(join(deps.folder, 'current.json'), '{'),
    ];
    for (const [count, damage] of breaks.entries()) {
      damage();
      const answer = await index.query('relay', FIVE);
      assert.equal(answer.state, 'damaged', `damage ${count}`);
      assert.notEqual(answer.state === 'damaged' && answer.why, '');
      assert.equal((await index.rebuild()).state, 'built');
      file = join(deps.folder, `index-b${count + 2}.sqlite`);
      assert.equal((await hitsOf(index, 'relay')).length, 1);
    }
  });

  it('needs a rebuild when the pointer or the file is of another format', async () => {
    const { index, deps } = await built(relay);
    const { DatabaseSync } = loadSqlite();
    const database = new DatabaseSync(join(deps.folder, 'index-b1.sqlite'));
    database.exec(`PRAGMA user_version = ${RECALL_FORMAT + 1}`);
    database.close();
    assert.deepEqual(await index.query('relay', FIVE), { state: 'other-format', format: RECALL_FORMAT + 1 });
    writeFileSync(join(deps.folder, 'current.json'), JSON.stringify({ v: RECALL_FORMAT + 2 }));
    assert.deepEqual(await index.query('relay', FIVE), { state: 'other-format', format: RECALL_FORMAT + 2 });
    assert.equal((await index.rebuild()).state, 'built');
    assert.equal((await hitsOf(index, 'relay')).length, 1);
  });

  it('is read once more when a build removed the file after the pointer was read', async () => {
    const { deps } = await built(relay);
    const pointer = join(deps.folder, 'current.json');
    const before = readFileSync(pointer, 'utf8');
    assert.equal((await new FtsRecallIndex(deps).rebuild()).state, 'built');
    const disk = diskFiles();
    let reads = 0;
    const late: Files = { ...disk, read: (path) => (path === pointer && (reads += 1) === 1 ? Promise.resolve(before) : disk.read(path)) };
    assert.equal((await hitsOf(new FtsRecallIndex({ ...deps, files: late }), 'relay')).length, 1);
    assert.equal(reads, 2);
  });
});

describe('what recall leaves alone', () => {
  /** Every file below `folder` with its bytes. */
  function bytesOf(folder: string): readonly (readonly [string, string])[] {
    return readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .map((path) => [path, readFileSync(path).toString('base64')] as const);
  }

  it('is the register and every other file of the team, by a rebuild and by a damaged index alike', async () => {
    const folder = ftsFolder();
    const state = dirname(folder);
    mkdirSync(join(state, 'archive'), { recursive: true });
    for (const name of ['events.jsonl', 'events.snapshot.json', join('archive', 'events-1.jsonl')]) {
      writeFileSync(join(state, name), `${name}\n`);
    }
    const others = (): readonly (readonly [string, string])[] => bytesOf(state).filter(([path]) => !path.startsWith(folder));
    const before = others();
    assert.equal(before.length, 3);
    const { index } = await built([recallDocument()], { folder });
    await index.query('relay', FIVE);
    writeFileSync(join(folder, 'index-b1.sqlite'), 'damaged');
    assert.equal((await index.query('relay', FIVE)).state, 'damaged');
    assert.equal((await index.rebuild()).state, 'built');
    assert.deepEqual(others(), before);
  });

  it('is its own folder too, when it only answers', async () => {
    const { index, deps } = await built([recallDocument()]);
    const before = bytesOf(deps.folder);
    assert.equal((await index.query('relay', FIVE)).state, 'answered');
    assert.deepEqual(bytesOf(deps.folder), before);
    assert.equal(deps.clock.now(), DOCUMENT_AT);
  });
});
