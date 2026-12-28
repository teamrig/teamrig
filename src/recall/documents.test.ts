import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SecretShapes } from '../core/secret-shapes.ts';
import { caseDocument, readsOf, recallDocument } from '../testing/recall-documents.ts';
import { countProblem, screenReads, SECRET_SKIP, sourceCounts } from './documents.ts';

const join = (...parts: readonly string[]): string => parts.join('');
const TOKEN = join('gh', 'p_', 'a1'.repeat(18));
const TEAM_VALUE = join('internal', '-', '4711');
const SHAPES = new SecretShapes(['internal-\\d{4}']);

describe('screenReads', () => {
  it('leaves a document out whole for a secret in its body, title, path or model, and names it without the value', () => {
    const screened = screenReads(
      readsOf(
        caseDocument('C1', 'fine', { model: TOKEN }),
        recallDocument({ path: '/m/body.md', body: `one\n${TOKEN}\ntwo` }),
        recallDocument({ path: '/m/title.md', title: TOKEN }),
        recallDocument({ path: `/m/${TOKEN}.md` }),
        recallDocument({ path: '/m/fine.md' }),
      ),
      SHAPES,
    );
    assert.deepEqual(screened.documents.map(({ path }) => path), ['/m/fine.md']);
    assert.deepEqual(screened.reads.flatMap(({ skipped }) => skipped), [
      { path: '/cases/C1.md', why: SECRET_SKIP },
      { path: '/m/body.md', why: SECRET_SKIP },
      { path: '/m/title.md', why: SECRET_SKIP },
      { path: 'a memory whose path looks like it holds a secret', why: SECRET_SKIP },
    ]);
    assert.ok(!JSON.stringify(screened).includes(TOKEN));
  });

  it("holds a document to the team's own patterns too", () => {
    assert.deepEqual(screenReads(readsOf(recallDocument({ body: `the key ${TEAM_VALUE}` })), SHAPES).documents, []);
    assert.equal(screenReads(readsOf(recallDocument({ body: `the key ${TEAM_VALUE}` })), new SecretShapes()).documents.length, 1);
  });

  it('tells why a source left a document out, but never a secret in the reason', () => {
    const { reads } = screenReads([{ source: 'case', read: 2, documents: [], skipped: [{ path: '/cases/a.md', why: 'no id' }, { path: '/cases/b.md', why: `kind ${TOKEN}` }] }], SHAPES);
    assert.deepEqual(reads[0]?.skipped, [{ path: '/cases/a.md', why: 'no id' }, { path: '/cases/b.md', why: 'its problem names a value that looks like a secret' }]);
  });

  it('keeps the link of a record it leaves out, so the record it replaces is still known as replaced', () => {
    const left = { ...caseDocument('C2', TOKEN, { supersedes: ['C1'] }), path: `/cases/C2-${TOKEN}.md` };
    const { documents, records } = screenReads(readsOf(caseDocument('C1', 'fine'), left), SHAPES);
    assert.deepEqual(documents.map(({ path }) => path), ['/cases/C1.md']);
    assert.deepEqual(records, [{ id: 'C1', path: '/cases/C1.md', supersedes: [] }, { id: 'C2', path: 'C2', supersedes: ['C1'] }]);
  });
});

describe('the counts of a build', () => {
  const { reads } = screenReads([{ source: 'memory', read: 3, documents: [], skipped: [{ path: '/m/a.md', why: 'gone' }] }, { source: 'task', read: 1, documents: [], skipped: [] }], SHAPES);

  it('add up when each document read was indexed or skipped', () => {
    const counts = sourceCounts(reads, (source) => (source === 'memory' ? 2 : 1));
    assert.equal(countProblem(counts), undefined);
    assert.deepEqual(counts[0], { source: 'memory', read: 3, indexed: 2, skipped: [{ path: '/m/a.md', why: 'gone' }] });
  });

  it('name each source that lost one', () => {
    assert.equal(countProblem(sourceCounts(reads, () => 1)), 'the counts do not add up: memory read 3, indexed 1, skipped 1');
  });
});
