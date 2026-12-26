import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RestoreEntry } from './entry.ts';
import { RestoreRegistry } from './registry.ts';
import { claimLimitResume, decideLimitResume, holdsLimitStop, LIMIT_RESUME_MARGIN_MS, LIMIT_UNKNOWN_WAIT_MS, limitResetOf, limitResumeLine } from './limit-resume.ts';
import { MemoryFiles } from '../testing/memory-files.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const FAILED_AT = Date.parse('2030-01-08T10:00:00.000Z');
const TAB = '0123abcd-0000-4000-8000-0000000000a1';

function stopped(code: string, overrides: Partial<RestoreEntry> = {}, retriedAt?: number): RestoreEntry {
  return {
    hostSession: TAB,
    projectDir: '/work/app',
    transcriptPath: undefined,
    entrypoint: 'cli',
    sessionKind: undefined,
    pid: 6000,
    team: 'app',
    session: 'alpha',
    state: 'error',
    createdAt: FAILED_AT - HOUR,
    updatedAt: FAILED_AT,
    restoreAttempts: 0,
    restoredAt: undefined,
    endedAt: undefined,
    endReason: undefined,
    apiError: { code, failedAt: FAILED_AT, retries: 0, retriedAt },
    ...overrides,
  };
}

describe('limitResetOf', () => {
  it('takes the latest window read full, else the earliest still to reset, and none resetting before the stop', () => {
    const fiveHour = { usedPct: 100, resetsAt: FAILED_AT + 2 * HOUR };
    const sevenDay = { usedPct: 100, resetsAt: FAILED_AT + 50 * HOUR };
    assert.equal(limitResetOf({ fiveHour, sevenDay }, FAILED_AT), FAILED_AT + 50 * HOUR, 'both full: the later reset');
    assert.equal(limitResetOf({ fiveHour, sevenDay: { usedPct: 70, resetsAt: FAILED_AT + 50 * HOUR } }, FAILED_AT), FAILED_AT + 2 * HOUR, 'the full one');
    assert.equal(limitResetOf({ fiveHour: { usedPct: 97, resetsAt: FAILED_AT + 2 * HOUR }, sevenDay: { usedPct: 70, resetsAt: FAILED_AT + 50 * HOUR } }, FAILED_AT), FAILED_AT + 2 * HOUR, 'read before it filled: the earliest');
    assert.equal(limitResetOf({ fiveHour: { usedPct: 100, resetsAt: FAILED_AT - MINUTE }, sevenDay: { usedPct: 99, resetsAt: FAILED_AT + 50 * HOUR } }, FAILED_AT), FAILED_AT + 50 * HOUR, 'a window that reset before the stop was not it');
    assert.equal(limitResetOf({ fiveHour: null, sevenDay: null }, FAILED_AT), undefined);
    assert.equal(limitResetOf(null, FAILED_AT), undefined);
  });
});

describe('decideLimitResume', () => {
  const limits = { fiveHour: { usedPct: 100, resetsAt: FAILED_AT + 2 * HOUR }, sevenDay: null };

  it('waits until the reset plus its margin, then resumes once with the resume marked', () => {
    const at = FAILED_AT + 2 * HOUR + LIMIT_RESUME_MARGIN_MS;
    assert.deepEqual(decideLimitResume(stopped('rate_limit'), limits, at - 1), { kind: 'later', at });
    const resume = decideLimitResume(stopped('rate_limit'), limits, at);
    assert.equal(resume.kind, 'resume');
    if (resume.kind === 'resume') {
      assert.equal(resume.resetAt, FAILED_AT + 2 * HOUR);
      assert.deepEqual(resume.entry.apiError, { code: 'rate_limit', failedAt: FAILED_AT, retries: 0, retriedAt: at });
      assert.deepEqual(decideLimitResume(resume.entry, limits, at + HOUR), { kind: 'none' }, 'sent once per stop');
    }
  });

  it('waits an hour after the stop with no window known', () => {
    assert.deepEqual(decideLimitResume(stopped('rate_limit'), undefined, FAILED_AT), { kind: 'later', at: FAILED_AT + LIMIT_UNKNOWN_WAIT_MS });
  });

  it('treats a stop after an earlier resume as a new stop', () => {
    assert.deepEqual(decideLimitResume(stopped('rate_limit', {}, FAILED_AT - HOUR), limits, FAILED_AT), { kind: 'later', at: FAILED_AT + 2 * HOUR + LIMIT_RESUME_MARGIN_MS });
  });

  it('leaves any other error, a tab working or ended, and one with no stop', () => {
    const late = FAILED_AT + 10 * HOUR;
    assert.deepEqual(decideLimitResume(stopped('server_error'), limits, late), { kind: 'none' });
    assert.deepEqual(decideLimitResume(stopped('rate_limit', { state: 'working' }), limits, late), { kind: 'none' });
    assert.deepEqual(decideLimitResume(stopped('rate_limit', { endedAt: FAILED_AT + MINUTE, endReason: 'other' }), limits, late), { kind: 'none' });
    assert.deepEqual(decideLimitResume(stopped('rate_limit', { apiError: undefined }), limits, late), { kind: 'none' });
    assert.deepEqual(decideLimitResume(undefined, limits, late), { kind: 'none' });
  });
});

describe('holdsLimitStop', () => {
  it('holds a usage-limit stop with no resume since it, ended or not, and nothing else', () => {
    assert.equal(holdsLimitStop(stopped('rate_limit')), true);
    assert.equal(holdsLimitStop(stopped('rate_limit', { endedAt: FAILED_AT + MINUTE, endReason: 'other' })), true, 'an end leaves it owed');
    assert.equal(holdsLimitStop(stopped('rate_limit', {}, FAILED_AT - HOUR)), true, 'a resume before the stop was an earlier stop');
    assert.equal(holdsLimitStop(stopped('rate_limit', {}, FAILED_AT)), false, 'resumed');
    assert.equal(holdsLimitStop(stopped('rate_limit', { state: 'ready' })), false);
    assert.equal(holdsLimitStop(stopped('server_error')), false);
    assert.equal(holdsLimitStop(stopped('rate_limit', { apiError: undefined })), false);
  });

  it("goes by the class the stop's host gave, whatever its code, and resumes one with no code", () => {
    const apiError = { code: undefined, failure: 'usage-limit', failedAt: FAILED_AT, retries: 0, retriedAt: undefined } as const;
    const entry = stopped('rate_limit', { apiError });
    assert.equal(holdsLimitStop(entry), true);
    const resume = decideLimitResume(entry, undefined, FAILED_AT + LIMIT_UNKNOWN_WAIT_MS);
    assert.equal(resume.kind === 'resume' ? resume.code : resume.kind, 'unnamed');
    assert.equal(holdsLimitStop(stopped('rate_limit', { apiError: { ...apiError, code: 'rate_limit', failure: 'transient' } })), false);
  });
});

describe('claimLimitResume', () => {
  it('writes the marked entry for a resume due, and nothing before', async () => {
    const registry = new RestoreRegistry(new MemoryFiles(), '/kit/restore/sessions');
    await registry.write(stopped('rate_limit'));
    assert.equal((await claimLimitResume(registry, TAB, null, FAILED_AT)).kind, 'later');
    assert.equal((await registry.read(TAB))?.apiError?.retriedAt, undefined);
    const now = FAILED_AT + LIMIT_UNKNOWN_WAIT_MS;
    assert.equal((await claimLimitResume(registry, TAB, null, now)).kind, 'resume');
    assert.equal((await registry.read(TAB))?.apiError?.retriedAt, now);
    assert.equal((await claimLimitResume(registry, TAB, null, now)).kind, 'none');
  });
});

describe('limitResumeLine', () => {
  it('names the tab and the stop', () => {
    assert.equal(limitResumeLine('app/alpha (t1)', 'rate_limit'), 'usage-limit: resumed app/alpha (t1), its turn ended on rate_limit');
  });
});
