import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AreaMap } from '../config/areas.ts';
import { haveOrder, overlapsOf, sharedText, sharingWork, type OverlapTask, type WorkFiles } from './overlap.ts';

const AREAS = new AreaMap({
  areaOwners: { 'area:guard': 'guards', 'area:docs': 'docs' },
  areaPaths: { 'area:guard': ['src/push-guard/**'], 'area:docs': ['docs/**'] },
});

function task(id: string, owner: string, extra: Partial<OverlapTask> = {}): OverlapTask {
  return { id, owner, status: 'in-progress', after: [], waits: [], ...extra };
}

function files(entries: Record<string, readonly string[]>, repo = 'Acme/Web'): ReadonlyMap<string, readonly WorkFiles[]> {
  return new Map(Object.entries(entries).map(([id, paths]) => [id, [{ repo, paths }]]));
}

describe('overlapsOf (T3190)', () => {
  it('names another task changing the same file, and one touching the same area through other files', () => {
    const started = task('T1', 'dev');
    const others = [task('T2', 'guards'), task('T3', 'docs'), task('T4', 'web')];
    const changed = files({ T1: ['src/push-guard/a.ts', 'README.md'], T2: ['src/push-guard/b.ts'], T3: ['README.md'], T4: ['src/web/c.ts'] });
    assert.deepEqual(
      overlapsOf(started, others, changed, AREAS).map(({ task: other, files: shared, areas }) => [other.id, shared, areas]),
      [
        ['T2', [], ['area:guard']],
        ['T3', ['acme/web:README.md'], []],
      ],
    );
  });

  it('names nothing for a task with no files, itself, or a task with an agreed order either way', () => {
    const changed = files({ T1: ['docs/a.md'], T2: ['docs/a.md'], T3: ['docs/a.md'], T4: ['docs/a.md'] });
    const waiting = task('T4', 'docs', { status: 'waiting', waits: [{ kind: 'task', id: 'T1' }] });
    assert.deepEqual(overlapsOf(task('T9', 'dev'), [task('T2', 'docs')], changed, AREAS), []);
    assert.deepEqual(overlapsOf(task('T1', 'dev', { after: ['T2'] }), [task('T1', 'dev'), task('T2', 'docs'), task('T3', 'docs', { after: ['T1'] }), waiting], changed, AREAS), []);
  });

  it('holds a file to its repository: the same path in two repositories is two files', () => {
    const changed = new Map([
      ['T1', [{ repo: 'acme/web', paths: ['src/a.ts'] }]],
      ['T2', [{ repo: 'acme/api', paths: ['src/a.ts'] }]],
    ]);
    assert.deepEqual(overlapsOf(task('T1', 'dev'), [task('T2', 'api')], changed, AREAS), []);
  });
});

describe('sharingWork (T3190)', () => {
  it("names each task sharing a file or an area with an outside pull request's paths, whatever their order, and none for no paths", () => {
    const changed = files({ T2: ['src/push-guard/b.ts'], T3: ['README.md'], T4: ['src/web/c.ts'] });
    const others = [task('T2', 'guards', { after: ['T3'] }), task('T3', 'docs'), task('T4', 'web')];
    assert.deepEqual(
      sharingWork([{ repo: 'acme/WEB', paths: ['src/push-guard/a.ts', 'README.md'] }], others, changed, AREAS).map(({ task: other, files: shared, areas }) => [other.id, shared, areas]),
      [
        ['T2', [], ['area:guard']],
        ['T3', ['acme/web:README.md'], []],
      ],
    );
    assert.deepEqual(sharingWork([], others, changed, AREAS), []);
  });
});

describe('sharedText', () => {
  it('names up to three shared files, counts the rest, then the shared areas', () => {
    assert.equal(sharedText({ files: ['r:a', 'r:b', 'r:c', 'r:d', 'r:e'], areas: ['area:guard'] }), 'files r:a, r:b, r:c and 2 more; areas area:guard');
    assert.equal(sharedText({ files: ['r:a'], areas: [] }), 'files r:a');
    assert.equal(sharedText({ files: [], areas: ['area:docs', 'area:guard'] }), 'areas area:docs, area:guard');
  });
});

describe('haveOrder', () => {
  it('reads a plan dependency or a task wait either way as an agreed order, and anything else as none', () => {
    assert.equal(haveOrder(task('T1', 'a', { after: ['T2'] }), task('T2', 'b')), true);
    assert.equal(haveOrder(task('T1', 'a'), task('T2', 'b', { waits: [{ kind: 'task', id: 'T1' }] })), true);
    assert.equal(haveOrder(task('T1', 'a', { waits: [{ kind: 'approval', who: 'lead' }] }), task('T2', 'b')), false);
  });
});
