import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AreaMap } from '../config/areas.ts';
import { testTask } from '../testing/task.ts';
import { overlapFlags } from './overlap-flags.ts';
import type { WorkFiles } from './overlap.ts';

const AREAS = new AreaMap({ areaOwners: { 'area:guard': 'guards' }, areaPaths: { 'area:guard': ['src/guard/**'] } });

function files(entries: Record<string, readonly string[]>): ReadonlyMap<string, readonly WorkFiles[]> {
  return new Map(Object.entries(entries).map(([id, paths]) => [id, [{ repo: 'acme/app', paths }]]));
}

describe('overlapFlags (T3190)', () => {
  it('flags each task of an in-progress pair sharing a file or an area, naming the other', () => {
    const tasks = [
      testTask({ id: 'T1', owner: 'alpha', status: 'in-progress' }),
      testTask({ id: 'T2', owner: 'bravo', status: 'in-progress' }),
      testTask({ id: 'T3', owner: 'guards', status: 'in-progress' }),
      testTask({ id: 'T4', owner: 'web', status: 'in-progress' }),
    ];
    const flags = overlapFlags(tasks, files({ T1: ['src/a.ts'], T2: ['src/a.ts'], T3: ['src/guard/x.ts'], T4: ['src/guard/y.ts'] }), AREAS);
    const tail = 'no order agreed: one sets --after on the other, or waits on it';
    assert.deepEqual(
      flags.map((flag) => [flag.kind, flag.task.id, flag.detail]),
      [
        ['OVERLAP', 'T1', `shares files acme/app:src/a.ts with T2 (owner bravo), ${tail}`],
        ['OVERLAP', 'T2', `shares files acme/app:src/a.ts with T1 (owner alpha), ${tail}`],
        ['OVERLAP', 'T3', `shares areas area:guard with T4 (owner web), ${tail}`],
        ['OVERLAP', 'T4', `shares areas area:guard with T3 (owner guards), ${tail}`],
      ],
    );
  });

  it('flags nothing for a pair with an agreed order, or one not in progress', () => {
    const changed = files({ T1: ['src/a.ts'], T2: ['src/a.ts'], T3: ['src/a.ts'] });
    const tasks = [
      testTask({ id: 'T1', status: 'in-progress' }),
      testTask({ id: 'T2', status: 'in-progress', after: ['T1'] }),
      testTask({ id: 'T3', status: 'waiting', waits: [{ kind: 'time', at: '2030-01-09T10:00:00.000Z' }] }),
    ];
    assert.deepEqual(overlapFlags(tasks, changed, AREAS), []);
  });
});
