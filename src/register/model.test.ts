import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { IMPORT_SOURCE_IDS, IMPORT_SOURCES, isFeature, isImportSource, isTrackerRef, LOCAL_REF_PREFIX, taskIdsIn } from './model.ts';

describe('taskIdsIn', () => {
  it('finds each id once, in order, whatever stands around it', () => {
    const long = `T${12}`;
    assert.deepEqual(taskIdsIn(`${long}: as T3 said (${long}),\nsee web/T4, T5-fix and _T6_.`), [long, 'T3', 'T4', 'T5', 'T6']);
  });

  it('takes no word that only looks like an id', () => {
    assert.deepEqual(taskIdsIn(`T0 T0${1} t1 T T1a AT1 C1 1`), []);
    assert.deepEqual(taskIdsIn(''), []);
  });
});

describe('isFeature', () => {
  it('takes a task at the feature level, and no task without a level', () => {
    assert.equal(isFeature({ level: 'feature' }), true);
    assert.equal(isFeature({ level: null }), false);
  });
});

describe('import sources', () => {
  it('lists every key of the table, in its order', () => {
    assert.deepEqual([...IMPORT_SOURCE_IDS], Object.keys(IMPORT_SOURCES));
  });

  it('knows github and jira, and nothing else as a source', () => {
    assert.equal(isImportSource('github'), true);
    assert.equal(isImportSource('jira'), true);
    for (const other of ['local', 'session', '', 'GitHub', null, 7]) {
      assert.equal(isImportSource(other), false, String(other));
    }
  });
});

describe('isTrackerRef', () => {
  it("takes a ref of each import source's prefix", () => {
    assert.equal(isTrackerRef('gh:acme/web#7'), true);
    assert.equal(isTrackerRef('jira:ENG-12'), true);
  });

  it('refuses a free-text ref, a local reason, an unknown prefix and no ref', () => {
    for (const ref of ['https://example.com/x', `${LOCAL_REF_PREFIX}kept off`, 'linear:ENG-1', 'T12', 'owner call', '', null, undefined]) {
      assert.equal(isTrackerRef(ref), false, String(ref));
    }
  });
});
