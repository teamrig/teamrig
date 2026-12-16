import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sharedTaskIds } from './shared-ids.ts';

describe('sharedTaskIds', () => {
  it('names nothing when every register holds its own ids', () => {
    assert.deepEqual(
      sharedTaskIds([
        { team: 'app', ids: ['T1', 'T2'] },
        { team: 'web', ids: ['T3'] },
      ]),
      [],
    );
  });

  it('names each id two registers hold, lowest first, its teams in walk order', () => {
    assert.deepEqual(
      sharedTaskIds([
        { team: 'app', ids: ['T10', 'T2', 'T1'] },
        { team: 'web', ids: ['T2', 'T10'] },
        { team: 'ui', ids: ['T10', 'T4'] },
      ]),
      [
        { id: 'T2', teams: ['app', 'web'] },
        { id: 'T10', teams: ['app', 'web', 'ui'] },
      ],
    );
  });

  it('counts a register read twice for one team once', () => {
    assert.deepEqual(
      sharedTaskIds([
        { team: 'app', ids: ['T1'] },
        { team: 'app', ids: ['T1'] },
      ]),
      [],
    );
  });
});
