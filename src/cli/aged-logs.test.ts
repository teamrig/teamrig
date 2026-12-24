import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ACT_LOG_AGE } from '../acts/act-log.ts';
import { HOOK_LOG_AGE, STATE_LOG_AGE, SUPERSEDED_KEEP_MS } from '../core/aged-log.ts';
import { teamPaths } from '../core/home.ts';
import { KIT } from '../testing/cli-harness.ts';
import { PUT_BACK_GRACE_MS, PUT_BACK_MAX_MS } from '../wake/asks.ts';
import { AGED_LOGS, agedLogSpec } from './aged-logs.ts';

const PATHS = teamPaths(KIT, 'app', undefined);

describe('agedLogSpec', () => {
  it("gives each hook log the hooks' week and the act log its month, each with its own file and lock", () => {
    const shown = agedLogSpec(PATHS, 'inbox-shown');
    assert.deepEqual({ live: shown.live, lock: shown.lock, policy: shown.policy }, { live: PATHS.inboxShown, lock: PATHS.inboxShownLock, policy: HOOK_LOG_AGE });
    assert.deepEqual(agedLogSpec(PATHS, 'bind-hints'), { live: PATHS.bindHints, lock: PATHS.bindHintsLock, policy: HOOK_LOG_AGE });
    assert.deepEqual(agedLogSpec(PATHS, 'prompt-answers'), { live: PATHS.promptAnswers, lock: PATHS.promptAnswersLock, policy: HOOK_LOG_AGE });
    assert.deepEqual(agedLogSpec(PATHS, 'hand-trace'), { live: PATHS.handTraceLog, lock: PATHS.handTraceLock, policy: HOOK_LOG_AGE });
    assert.deepEqual(agedLogSpec(PATHS, 'acts'), { live: PATHS.acts, lock: PATHS.actsLock, policy: ACT_LOG_AGE });
  });

  it('gives the wake and idle-pass logs two weeks, each with its own file and lock (T4689)', () => {
    assert.deepEqual(agedLogSpec(PATHS, 'wakes'), { live: PATHS.wakeLog, lock: PATHS.wakeLogLock, policy: STATE_LOG_AGE });
    assert.deepEqual(agedLogSpec(PATHS, 'idle-pass'), { live: PATHS.idlePassLog, lock: PATHS.idlePassLogLock, policy: STATE_LOG_AGE });
    assert.equal(STATE_LOG_AGE.keepDays, 14);
  });

  it('never shares a file or a lock between two logs', () => {
    const specs = AGED_LOGS.map((log) => agedLogSpec(PATHS, log));
    assert.equal(new Set(specs.map((spec) => spec.live)).size, AGED_LOGS.length);
    assert.equal(new Set(specs.map((spec) => spec.lock)).size, AGED_LOGS.length);
  });

  it("keys a shown mark by its inbox and host session, so a newer one supersedes it; a mark naming no session has no key", () => {
    const { keyOf } = agedLogSpec(PATHS, 'inbox-shown');
    assert.ok(keyOf !== undefined);
    assert.equal(keyOf({ area: 'dev', claudeSession: 'abc' }), JSON.stringify(['dev', 'abc']));
    assert.equal(keyOf({ area: 'dev' }), undefined);
    assert.equal(keyOf({ claudeSession: 'abc' }), undefined);
  });

  it('supersedes records in no other log', () => {
    for (const log of AGED_LOGS.filter((name) => name !== 'inbox-shown')) {
      assert.equal(agedLogSpec(PATHS, log).keyOf, undefined, log);
    }
  });

  it("keeps a superseded shown mark for longer than a dropped wake's ask is held, since the wake check then asks what the session had been shown", () => {
    assert.ok(SUPERSEDED_KEEP_MS > PUT_BACK_MAX_MS + PUT_BACK_GRACE_MS);
  });
});
