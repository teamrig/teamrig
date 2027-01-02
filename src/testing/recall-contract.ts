import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { Clock } from '../core/lock.ts';
import { SecretShapes } from '../core/secret-shapes.ts';
import type { SourceRead } from '../recall/documents.ts';
import { RECALL_SOURCES, type RecallHit, type RecallIndex, type RecallOptions } from '../recall/recall-index.ts';
import { FakeClock } from './fake-clock.ts';
import { caseDocument, DOCUMENT_AT, readsOf, recallDocument, unrelatedDocuments } from './recall-documents.ts';

/** What an index under the contract is built from. */
export interface RecallWorld {
  readonly sources: () => Promise<readonly SourceRead[]>;
  readonly secrets: SecretShapes;
  readonly clock: Clock;
}

/** Questions that hold a store's own query syntax, or no word at all. */
const ODD_QUESTIONS: readonly string[] = [
  '', '   ', '"', '"relay', "it's", '*', 'relay*', '-relay', '^relay', 'NEAR(relay loopback)', 'relay NEAR/2 loopback', 'relay AND', 'OR', 'NOT relay', 'title:relay', 'a:b:c', '(relay', ')', '{title}: relay',
  'relay + loopback', 'relay;--', '\u0000', '\ud800', '\u{1f512}', '\u0301', '%_', '\\',
];

/**
 * What every recall index answers alike, so the in-memory one a caller's test uses behaves as the real one does. Call it
 * in a `describe`; `create` gives a new index with nothing built.
 */
export function itIsARecallIndex(create: (world: RecallWorld) => RecallIndex): void {
  async function indexOf(sources: readonly SourceRead[]): Promise<RecallIndex> {
    const index = create({ sources: () => Promise.resolve(sources), secrets: new SecretShapes(), clock: new FakeClock(DOCUMENT_AT) });
    assert.equal((await index.rebuild()).state, 'built');
    return index;
  }
  async function hitsOf(index: RecallIndex, text: string, options: Partial<RecallOptions> = {}): Promise<readonly RecallHit[]> {
    const answer = await index.query(text, { limit: 5, ...options });
    assert.equal(answer.state, 'answered');
    return answer.state === 'answered' ? answer.hits : [];
  }
  const relay = recallDocument();
  const others = unrelatedDocuments();

  it('answers that it is missing until something is built', async () => {
    const index = create({ sources: () => Promise.resolve([]), secrets: new SecretShapes(), clock: new FakeClock() });
    assert.deepEqual(await index.query('relay', { limit: 5 }), { state: 'missing' });
  });

  it('counts what each source gave, and tells when it was built', async () => {
    const index = create({ sources: () => Promise.resolve(readsOf(relay, ...others)), secrets: new SecretShapes(), clock: new FakeClock(DOCUMENT_AT) });
    const report = await index.rebuild();
    assert.deepEqual(report, {
      state: 'built',
      left: 0,
      sources: [
        { source: 'case', read: 0, indexed: 0, skipped: [] }, { source: 'memory', read: 7, indexed: 7, skipped: [] },
        { source: 'skill', read: 0, indexed: 0, skipped: [] }, { source: 'task', read: 0, indexed: 0, skipped: [] },
      ],
    });
    assert.deepEqual(await index.query('nothing holds this', { limit: 5 }), { state: 'answered', hits: [], builtAt: DOCUMENT_AT });
  });

  it('keeps the index in use when a document was lost on the way', async () => {
    let sources = readsOf(relay, ...others);
    const index = create({ sources: () => Promise.resolve(sources), secrets: new SecretShapes(), clock: new FakeClock() });
    await index.rebuild();
    sources = readsOf(...others).map((read) => ({ ...read, read: read.read + 1 }));
    const report = await index.rebuild();
    assert.match(report.state === 'kept' ? report.why : '', /memory read 7, indexed 6, skipped 0/);
    assert.equal((await hitsOf(index, 'relay loopback')).length, 1);
  });

  it('gives the document that holds the words of the question, with its two lines, date and mark', async () => {
    const outside = recallDocument({ path: 'toaster', source: 'task', title: '', body: 'Toaster fuse\nreplaced \u001b[31mtwice', outside: true });
    const index = await indexOf(readsOf(relay, outside, ...others));
    const [hit, ...more] = await hitsOf(index, 'which address does the relay loopback use?', { minScore: 0.1 });
    assert.deepEqual(more, []);
    assert.deepEqual({ ...hit, score: 0 }, { path: '/m/relay.md', source: 'memory', outside: false, score: 0, lines: ['relay', 'The relay binds the loopback address.'], context: { at: DOCUMENT_AT }, indexed: { size: relay.size, changedAt: relay.changedAt } });
    const [task] = await hitsOf(index, 'toaster fuse');
    assert.equal(task?.outside, true);
    assert.equal(task?.lines[0], 'Toaster fuse');
    assert.ok(task?.lines.every((line) => !/\p{Cc}/u.test(line)));
  });

  it("gives each hit its document's own size and time of change, whatever its source", async () => {
    const states = RECALL_SOURCES.map((source, place) => ({ source, size: 40 + place, changedAt: DOCUMENT_AT + place + 0.5 }));
    const documents = states.map(({ source, ...state }) => {
      const document = source === 'case' ? caseDocument('C1', 'relay loopback') : recallDocument({ source, path: `/${source}/relay`, body: 'relay loopback' });
      return { ...document, ...state };
    });
    const hits = await hitsOf(await indexOf(readsOf(...documents, ...others)), 'relay loopback', { minScore: 0 });
    const held = new Map(hits.map(({ source, indexed }) => [source, indexed]));
    assert.equal(hits.length, states.length);
    for (const { source, ...state } of states) {
      assert.deepEqual(held.get(source), state, source);
    }
  });

  it('puts the better match first, holds to the limit and to the lowest score asked for', async () => {
    const half = recallDocument({ path: '/m/half.md', title: 'half', body: 'The relay is painted blue and stands beside the door of the house.' });
    const index = await indexOf(readsOf(half, relay, ...others));
    const hits = await hitsOf(index, 'relay loopback', { minScore: 0 });
    assert.deepEqual(hits.map(({ path }) => path), ['/m/relay.md', '/m/half.md']);
    const [best = 0, next = 0] = hits.map(({ score }) => score);
    assert.ok(best > next && next > 0);
    assert.equal((await hitsOf(index, 'relay loopback', { minScore: (best + next) / 2 })).length, 1);
    assert.equal((await hitsOf(index, 'relay loopback', { minScore: 0, limit: 1 })).length, 1);
    assert.equal((await hitsOf(index, 'relay loopback', { minScore: 0, limit: -1 })).length, 0);
  });

  it('gives nothing for a question no document answers', async () => {
    assert.deepEqual(await hitsOf(await indexOf(readsOf(relay, ...others)), 'quarterly submarine budget'), []);
  });

  it('takes every question as plain words, whatever it holds', async () => {
    const index = await indexOf(readsOf(relay, ...others));
    for (const question of ODD_QUESTIONS) {
      assert.equal((await index.query(question, { limit: 5 })).state, 'answered', JSON.stringify(question));
    }
    assert.deepEqual(await hitsOf(index, ' "* '), []);
    assert.equal((await hitsOf(index, '"relay* -loopback:'))[0]?.path, '/m/relay.md');
  });

  it('gives only case records of the kinds asked for', async () => {
    const index = await indexOf(readsOf(caseDocument('C1', 'relay loopback', { kind: 'decision' }), caseDocument('C2', 'relay loopback'), relay, ...others));
    const paths = async (kinds: RecallOptions['kinds']): Promise<string[]> => (await hitsOf(index, 'relay loopback', { minScore: 0, ...(kinds === undefined ? {} : { kinds }) })).map(({ path }) => path).sort();
    assert.deepEqual(await paths(undefined), ['/cases/C1.md', '/cases/C2.md', '/m/relay.md']);
    assert.deepEqual(await paths(['decision']), ['/cases/C1.md']);
    assert.deepEqual(await paths([]), []);
  });

  it('names the newest record on each hit of a replaced one, through a chain and round a ring', async () => {
    const chain = [caseDocument('C1', 'turbine'), caseDocument('C2', 'gearbox', { supersedes: ['C1'] }), caseDocument('C3', 'flywheel', { supersedes: ['C2'] })];
    const ring = [caseDocument('C4', 'camshaft', { supersedes: ['C5'] }), caseDocument('C5', 'sprocket', { supersedes: ['C4'] })];
    const index = await indexOf(readsOf(...chain, ...ring, ...others));
    const newest = async (word: string): Promise<string | undefined> => (await hitsOf(index, word))[0]?.supersededBy;
    assert.deepEqual(await Promise.all(['turbine', 'gearbox', 'flywheel', 'camshaft', 'sprocket'].map(newest)), ['/cases/C3.md', '/cases/C3.md', undefined, '/cases/C5.md', '/cases/C4.md']);
    assert.equal((await hitsOf(index, 'flywheel'))[0]?.context.model, 'some-model');
  });
}
