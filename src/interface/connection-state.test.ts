import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CONNECTION_STATES, isConnectionState, stateMessage } from './connection-state.ts';
import { INTERFACE_VERSION } from './version.ts';

describe('the state message', () => {
  it('knows the six states a screen shows and no other word', () => {
    assert.deepEqual(CONNECTION_STATES, ['connecting', 'live', 'offline', 'too-old', 'locked', 'failing']);
    assert.deepEqual(['live', 'too-old', 'too old', 'Live', ''].map(isConnectionState), [true, true, false, false, false]);
  });

  it('carries the state, since when, and the reason or null', () => {
    const since = '2027-01-01T14:05:00.000Z';
    assert.deepEqual(stateMessage('offline', since, null), { interface: INTERFACE_VERSION, message: 'state', state: 'offline', since, reason: null });
    assert.equal(stateMessage('failing', since, 'the service did not answer').reason, 'the service did not answer');
  });
});
