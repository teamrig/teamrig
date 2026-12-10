import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FOCUS_LOST_NOTE } from '../../open/open-tab.ts';
import { resultLineOf } from './restart.ts';

describe('resultLineOf', () => {
  it('says where the session restarted', () => {
    assert.equal(resultLineOf({ kind: 'restarted', where: 'new tab', endCommand: undefined }, 'alpha'), 'RESTARTED alpha in a new tab');
    assert.equal(resultLineOf({ kind: 'restarted', where: 'same tab', endCommand: undefined }, 'alpha'), 'RESTARTED alpha in the same tab');
  });

  it('says when the new tab kept the focus, so the restart log counts each failed hand-back (T6723)', () => {
    assert.equal(resultLineOf({ kind: 'restarted', where: 'new tab', endCommand: undefined, focusLost: true }, 'alpha'), `RESTARTED alpha in a new tab${FOCUS_LOST_NOTE}`);
  });
});
