import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ACT_LOG_AGE } from '../acts/act-log.ts';
import { BY_AGE, HOOK_LOG_AGE, STATE_LOG_AGE, SUPERSEDED_KEEP_MS } from '../core/aged-log.ts';
import { teamPaths } from '../core/home.ts';
import { KIT } from '../testing/cli-harness.ts';
import { PUT_BACK_GRACE_MS, PUT_BACK_MAX_MS } from '../wake/asks.ts';
import { AGED_LOGS, agedLogSpec, readMarkKey, shownMarkKey } from './aged-logs.ts';

const PATHS = teamPaths(KIT, 'app', undefined);

describe('agedLogSpec', () => {
  it("gives each hook log the hooks' week and the act log its month, each with its own file and lock", () => {
    const shown = agedLogSpec(PATHS, 'inbox-shown');
    assert.deepEqual({ live: shown.live, lock: shown.lock, policy: shown.policy }, { live: PATHS.inboxShown, lock: PATHS.inboxShownLock, policy: HOOK_LOG_AGE });
    assert.deepEqual(agedLogSpec(PATHS, 'bind-hints'), { live: PATHS.bindHints, lock: PATHS.bindHintsLock, policy: HOOK_LOG_AGE, rule: BY_AGE });
    assert.deepEqual(agedLogSpec(PATHS, 'prompt-answers'), { live: PATHS.promptAnswers, lock: PATHS.promptAnswersLock, policy: HOOK_LOG_AGE, rule: BY_AGE });
    assert.deepEqual(agedLogSpec(PATHS, 'hand-trace'), { live: PATHS.handTraceLog, lock: PATHS.handTraceLock, policy: HOOK_LOG_AGE, rule: BY_AGE });
    assert.deepEqual(agedLogSpec(PATHS, 'acts'), { live: PATHS.acts, lock: PATHS.actsLock, policy: ACT_LOG_AGE, rule: BY_AGE });
  });

  it('gives the wake and idle-pass logs two weeks, each with its own file and lock (T4689)', () => {
    assert.deepEqual(agedLogSpec(PATHS, 'wakes'), { live: PATHS.wakeLog, lock: PATHS.wakeLogLock, policy: STATE_LOG_AGE, rule: BY_AGE });
    assert.deepEqual(agedLogSpec(PATHS, 'idle-pass'), { live: PATHS.idlePassLog, lock: PATHS.idlePassLogLock, policy: STATE_LOG_AGE, rule: BY_AGE });
    assert.equal(STATE_LOG_AGE.keepDays, 14);
  });

  it('never shares a file or a lock between two logs', () => {
    const specs = AGED_LOGS.map((log) => agedLogSpec(PATHS, log));
    assert.equal(new Set(specs.map((spec) => spec.live)).size, AGED_LOGS.length);
    assert.equal(new Set(specs.map((spec) => spec.lock)).size, AGED_LOGS.length);
  });

  it("keys a shown mark by its inbox and host session, so a newer one supersedes it; a mark naming no session has no key", () => {
    const keyOf = shownMarkKey;
    assert.equal(keyOf({ area: 'dev', claudeSession: 'abc' }), JSON.stringify(['dev', 'abc']));
    assert.equal(keyOf({ area: 'dev' }), undefined);
    assert.equal(keyOf({ claudeSession: 'abc' }), undefined);
  });

  it('archives a shown mark, whatever its age, once the mark that supersedes it is a day old, as no other log of the hooks does', () => {
    const at = '2030-01-19T00:00:00.000Z';
    const mark = (area: string): string => `${JSON.stringify({ v: 1, area, line: 1, at, claudeSession: 'abc' })}\n`;
    const text = mark('dev') + mark('dev');
    const cutoff = Date.parse('2030-01-13T00:00:00Z');
    const { rule } = agedLogSpec(PATHS, 'inbox-shown');
    const dayAfter = Date.parse(at) + SUPERSEDED_KEEP_MS;
    assert.equal(rule.split(text, cutoff, dayAfter).moved, '');
    assert.equal(rule.split(text, cutoff, dayAfter + 1).moved, mark('dev'));
    for (const log of AGED_LOGS.filter((name) => name !== 'inbox-shown' && name !== 'inbox-marks')) {
      assert.equal(agedLogSpec(PATHS, log).rule, BY_AGE, log);
    }
  });

  it("keeps a superseded shown mark for longer than a dropped wake's ask is held, since the wake check then asks what the session had been shown", () => {
    assert.ok(SUPERSEDED_KEEP_MS > PUT_BACK_MAX_MS + PUT_BACK_GRACE_MS);
  });
});

describe('inbox-marks (T4689)', () => {
  const cutoff = Date.parse('2030-01-06T00:00:00Z');
  const mark = (area: string, at: string, claudeSession?: string): string =>
    `${JSON.stringify({ v: 1, area, line: 1, at, ...(claudeSession === undefined ? {} : { claudeSession }) })}\n`;

  it('gives the read marks two weeks, their own file and lock', () => {
    const spec = agedLogSpec(PATHS, 'inbox-marks');
    assert.deepEqual({ live: spec.live, lock: spec.lock, policy: spec.policy }, { live: PATHS.inboxMarks, lock: PATHS.inboxMarksLock, policy: STATE_LOG_AGE });
  });

  it('keys a mark by its area and host session, a mark naming no session by its area alone', () => {
    assert.equal(readMarkKey({ area: 'dev', claudeSession: 'abc' }), JSON.stringify(['dev', 'abc']));
    assert.equal(readMarkKey({ area: 'dev' }), JSON.stringify(['dev', null]));
    assert.equal(readMarkKey({ claudeSession: 'abc' }), undefined);
  });

  it("never ages out an area's last mark of a tab, however old; moves only an old one a newer old one supersedes", () => {
    const first = mark('dev', '2030-01-01T00:00:00Z', 'abc');
    const second = mark('dev', '2030-01-02T00:00:00Z', 'abc');
    const otherTab = mark('dev', '2030-01-01T00:00:00Z', 'xyz');
    const noTab = mark('ops', '2030-01-01T00:00:00Z');
    const split = agedLogSpec(PATHS, 'inbox-marks').rule.split(first + otherTab + noTab + second, cutoff, cutoff + STATE_LOG_AGE.keepDays * 24 * 60 * 60 * 1000);
    assert.equal(split.moved, first);
    assert.equal(split.kept, otherTab + noTab + second);
  });
});
