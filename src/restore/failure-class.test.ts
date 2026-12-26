import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TURN_FAILURES } from '../ports/host/index.ts';
import type { ApiErrorState } from './entry.ts';
import { failureOf } from './failure-class.ts';

const FAILED: ApiErrorState = { code: undefined, failedAt: 0, retries: 0, retriedAt: undefined };

describe('failureOf', () => {
  it('goes by the class the entry names, whatever its code says', () => {
    for (const failure of TURN_FAILURES) {
      assert.equal(failureOf({ ...FAILED, code: 'server_error', failure }), failure);
    }
  });

  it('sorts the code of an entry written before the class was kept', () => {
    const classes = ['server_error', 'overloaded', 'rate_limit', 'authentication_failed', 'unknown', 'invalid_request'].map((code) => failureOf({ ...FAILED, code }));
    assert.deepEqual(classes, ['transient', 'transient', 'usage-limit', 'login', 'unnamed', 'lasting']);
  });

  it('is unnamed with neither a class nor a code', () => {
    assert.equal(failureOf(FAILED), 'unnamed');
  });
});
