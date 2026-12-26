import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isTurnFailure, TURN_FAILURES } from './turn-failure.ts';

describe('isTurnFailure', () => {
  it("takes each of teamrig's names, and no host's word or other value", () => {
    for (const failure of TURN_FAILURES) {
      assert.equal(isTurnFailure(failure), true, failure);
    }
    for (const value of ['server_error', 'Transient', '', undefined, null, 3]) {
      assert.equal(isTurnFailure(value), false, String(value));
    }
  });
});
