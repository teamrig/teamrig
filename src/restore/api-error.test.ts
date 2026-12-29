import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MS_PER_MINUTE } from '../core/time.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { API_RETRY_KEEP_MS, apiGaveUpLine, apiRetriesSpentOn, apiRetryLine, claimApiRetry, decideApiRetry, owesApiRetry } from './api-error.ts';
import type { ApiErrorState, RestoreEntry } from './entry.ts';
import { RestoreRegistry } from './registry.ts';

const ID = '0123abcd-0000-4000-8000-00000000000a';
const FAIL_AT = Date.parse('2030-01-08T09:00:00Z');
const DIR = '/kit/restore/sessions';

/** A tab whose last turn ended at FAIL_AT on `apiError` (server_error, no retry yet, by default). */
function failed(apiError: Partial<ApiErrorState> = {}, overrides: Partial<RestoreEntry> = {}): RestoreEntry {
  return {
    hostSession: ID,
    projectDir: '/work/app',
    transcriptPath: '/u/.claude/projects/app/x.jsonl',
    entrypoint: 'cli',
    sessionKind: undefined,
    pid: 6000,
    team: 'app',
    session: 'alpha',
    state: 'error',
    createdAt: FAIL_AT - 60 * MS_PER_MINUTE,
    updatedAt: FAIL_AT,
    restoreAttempts: 0,
    restoredAt: undefined,
    endedAt: undefined,
    endReason: undefined,
    apiError: { code: 'server_error', failedAt: FAIL_AT, retries: 0, retriedAt: undefined, ...apiError },
    ...overrides,
  };
}

describe('decideApiRetry', () => {
  it('retries a turn that ended on a transient error once a minute passed, not before, counting the retry', () => {
    assert.deepEqual(decideApiRetry(failed(), FAIL_AT + MS_PER_MINUTE - 1), { kind: 'later', at: FAIL_AT + MS_PER_MINUTE });
    const now = FAIL_AT + MS_PER_MINUTE;
    assert.deepEqual(decideApiRetry(failed(), now), {
      kind: 'retry',
      code: 'server_error',
      failedAt: FAIL_AT,
      n: 1,
      limit: 3,
      entry: failed({ retries: 1, retriedAt: now }),
    });
  });

  it('waits 5, then 15 minutes after the last retry, and from a failure that came after it', () => {
    const retriedAt = FAIL_AT + MS_PER_MINUTE;
    assert.deepEqual(decideApiRetry(failed({ retries: 1, retriedAt }), retriedAt), { kind: 'later', at: retriedAt + 5 * MS_PER_MINUTE });
    assert.deepEqual(decideApiRetry(failed({ retries: 2, retriedAt }), retriedAt), { kind: 'later', at: retriedAt + 15 * MS_PER_MINUTE });
    const failedAgainAt = retriedAt + 2 * MS_PER_MINUTE;
    assert.deepEqual(decideApiRetry(failed({ failedAt: failedAgainAt, retries: 1, retriedAt }), retriedAt), { kind: 'later', at: failedAgainAt + 5 * MS_PER_MINUTE });
  });

  it('gives up after the last retry', () => {
    assert.deepEqual(decideApiRetry(failed({ retries: 3, retriedAt: FAIL_AT }), FAIL_AT + 24 * 60 * MS_PER_MINUTE), { kind: 'none' });
  });

  it('retries an unnamed failure once after 5 minutes and an answer over its length limit once after a minute', () => {
    const cases = [
      [{ code: undefined, failure: 'unnamed' }, 5, 'unnamed'],
      [{ code: 'new_word', failure: 'unnamed' }, 5, 'new_word'],
      [{ code: 'max_output_tokens', failure: 'too-long' }, 1, 'max_output_tokens'],
    ] as const;
    for (const [apiError, minutes, named] of cases) {
      const at = FAIL_AT + minutes * MS_PER_MINUTE;
      assert.deepEqual(decideApiRetry(failed(apiError), at - 1), { kind: 'later', at }, named);
      const entry = failed({ ...apiError, retries: 1, retriedAt: at });
      assert.deepEqual(decideApiRetry(failed(apiError), at), { kind: 'retry', code: named, failedAt: FAIL_AT, n: 1, limit: 1, entry }, named);
      assert.deepEqual(decideApiRetry(entry, at + 60 * MS_PER_MINUTE), { kind: 'none' }, `${named}, retried`);
    }
  });

  it('retries no usage limit, expired login or lasting error', () => {
    const late = FAIL_AT + 60 * MS_PER_MINUTE;
    for (const failure of ['usage-limit', 'login', 'lasting'] as const) {
      assert.deepEqual(decideApiRetry(failed({ failure }), late), { kind: 'none' }, failure);
    }
  });

  it('goes by the code of an entry written before the class was kept', () => {
    const late = FAIL_AT + 60 * MS_PER_MINUTE;
    for (const code of ['overloaded', 'unknown', undefined]) {
      assert.equal(decideApiRetry(failed({ code }), late).kind, 'retry', String(code));
    }
    for (const code of ['rate_limit', 'authentication_failed', 'invalid_request']) {
      assert.deepEqual(decideApiRetry(failed({ code }), late), { kind: 'none' }, code);
    }
  });

  it('counts the retries over a change of class, so a new class wins none', () => {
    assert.deepEqual(decideApiRetry(failed({ failure: 'unnamed', retries: 1, retriedAt: FAIL_AT }), FAIL_AT + 60 * MS_PER_MINUTE), { kind: 'none' });
  });

  it('leaves a tab no longer stopped on the error: a prompt typed since, a good turn, an end, or no entry', () => {
    const late = FAIL_AT + 60 * MS_PER_MINUTE;
    assert.deepEqual(decideApiRetry(failed({}, { state: 'working' }), late), { kind: 'none' });
    assert.deepEqual(decideApiRetry(failed({}, { state: 'ready', apiError: undefined }), late), { kind: 'none' });
    assert.deepEqual(decideApiRetry(failed({}, { endedAt: FAIL_AT, endReason: 'other' }), late), { kind: 'none' });
    assert.deepEqual(decideApiRetry(undefined, late), { kind: 'none' });
  });
});

describe('owesApiRetry', () => {
  it('holds while the class has a retry left, a tab closed since included', () => {
    assert.equal(owesApiRetry(failed({ retries: 2 }), FAIL_AT), true);
    assert.equal(owesApiRetry(failed({ retries: 3 }), FAIL_AT), false);
    assert.equal(owesApiRetry(failed({ failure: 'unnamed' }), FAIL_AT), true);
    assert.equal(owesApiRetry(failed({ failure: 'unnamed', retries: 1 }), FAIL_AT), false);
    assert.equal(owesApiRetry(failed({}, { endedAt: FAIL_AT, endReason: 'other' }), FAIL_AT), true);
    for (const failure of ['usage-limit', 'login', 'lasting'] as const) {
      assert.equal(owesApiRetry(failed({ failure }), FAIL_AT), false, failure);
    }
  });

  it('ends six hours after the failure', () => {
    assert.equal(owesApiRetry(failed(), FAIL_AT + API_RETRY_KEEP_MS - 1), true);
    assert.equal(owesApiRetry(failed(), FAIL_AT + API_RETRY_KEEP_MS), false);
  });

  it('is not owed once a restore reopened the tab after the failure, nor while a turn runs', () => {
    assert.equal(owesApiRetry(failed({}, { restoredAt: FAIL_AT }), FAIL_AT), false);
    assert.equal(owesApiRetry(failed({}, { restoredAt: FAIL_AT - 1 }), FAIL_AT), true);
    assert.equal(owesApiRetry(failed({}, { state: 'working' }), FAIL_AT), false);
  });
});

describe('claimApiRetry', () => {
  it('writes the counted retry before it answers, so the next check waits for the next backoff', async () => {
    const registry = new RestoreRegistry(new MemoryFiles(), DIR);
    await registry.write(failed());
    const now = FAIL_AT + MS_PER_MINUTE;
    assert.equal((await claimApiRetry(registry, ID, now)).kind, 'retry');
    assert.deepEqual((await registry.read(ID))?.apiError, { code: 'server_error', failedAt: FAIL_AT, retries: 1, retriedAt: now });
    assert.deepEqual(await claimApiRetry(registry, ID, now), { kind: 'later', at: now + 5 * MS_PER_MINUTE });
  });

  it('writes nothing when no retry is due, nor for a tab with no entry', async () => {
    const files = new MemoryFiles();
    const registry = new RestoreRegistry(files, DIR);
    await registry.write(failed());
    const before = await files.read(registry.pathOf(ID));
    assert.equal((await claimApiRetry(registry, ID, FAIL_AT)).kind, 'later');
    assert.equal(await files.read(registry.pathOf(ID)), before);
    const other = '0123abcd-0000-4000-8000-00000000000b';
    assert.deepEqual(await claimApiRetry(registry, other, FAIL_AT), { kind: 'none' });
    assert.equal(await files.read(registry.pathOf(other)), undefined);
  });
});

describe('apiRetriesSpentOn', () => {
  it('names the error once every retry is spent, and nothing before or for another error', () => {
    assert.deepEqual(apiRetriesSpentOn(failed({ retries: 3 })), { code: 'server_error', retries: 3 });
    assert.equal(apiRetriesSpentOn(failed({ retries: 2 })), undefined);
    assert.equal(apiRetriesSpentOn(failed({ retries: 3 }, { state: 'working' })), undefined);
  });

  it('names a lasting error at once, and an unnamed one after its only retry', () => {
    assert.deepEqual(apiRetriesSpentOn(failed({ code: 'invalid_request', failure: 'lasting' })), { code: 'invalid_request', retries: 0 });
    assert.equal(apiRetriesSpentOn(failed({ code: undefined, failure: 'unnamed' })), undefined);
    assert.deepEqual(apiRetriesSpentOn(failed({ code: undefined, failure: 'unnamed', retries: 1 })), { code: 'unnamed', retries: 1 });
  });

  it('leaves a usage limit and an expired login to their own resumes', () => {
    assert.equal(apiRetriesSpentOn(failed({ code: 'rate_limit', failure: 'usage-limit', retries: 3 })), undefined);
    assert.equal(apiRetriesSpentOn(failed({ code: 'authentication_failed', failure: 'login', retries: 3 })), undefined);
  });
});

describe('API error log lines', () => {
  it('names the tab, the error and the retry, or that it was given up', () => {
    assert.equal(apiRetryLine('app/alpha (x)', { code: 'overloaded', n: 2, limit: 3 }), 'api-error: retried app/alpha (x), its turn ended on overloaded; retry 2 of 3');
    const gaveUp = 'api-error: gave up on app/alpha (x): its turn ended on server_error';
    assert.equal(apiGaveUpLine('app/alpha (x)', { code: 'server_error', retries: 3 }), `${gaveUp} after 3 retries`);
    assert.equal(apiGaveUpLine('app/alpha (x)', { code: 'server_error', retries: 1 }), `${gaveUp} after 1 retry`);
    assert.equal(apiGaveUpLine('app/alpha (x)', { code: 'server_error', retries: 0 }), `${gaveUp}, which no retry cures`);
  });
});
