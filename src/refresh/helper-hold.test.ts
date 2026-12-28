import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DEFAULT_REFRESH } from '../config/defaults.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { formatRestartHold, helperCapOf, HelperHoldWatch, holdAlive, parseRestartHold, type HelperCap, type RestartHold } from './helper-hold.ts';
import type { RestartRequest } from './state.ts';
import { RefreshStore } from './store.ts';

const PATHS = { refresh: join('/', 'team', 'state', 'refresh'), handover: join('/', 'team', 'handover') };
/** The session whose restart is watched. */
const SESSION = 'alpha';
const HOLD_PATH = join(PATHS.refresh, `${SESSION}.hold.json`);
const AT = '2030-01-08T10:00:00.000Z';
const NOW = Date.parse(AT);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TAB = 'c-1';
const HOLD: RestartHold = { at: AT, hostSession: TAB, aliveUntil: new Date(NOW + 20 * MINUTE).toISOString(), helpers: { since: NOW, why: 'a helper' }, toldOf: null };
const REQUEST: RestartRequest = { phase: 'pending', at: AT, pid: 4100, hostSession: TAB, transcript: null, cwd: null, supervised: true, effort: null };

describe('helperCapOf', () => {
  it("takes the team's minutes and action: 2 hours, then a line, by default", () => {
    assert.deepEqual(helperCapOf(DEFAULT_REFRESH), { maxMs: 2 * HOUR, action: 'ask' });
    assert.deepEqual(helperCapOf({ helperHoldMaxMinutes: 0, helperHoldAction: 'clear' }), { maxMs: 0, action: 'clear' });
  });
});

describe('the hold record', () => {
  it('reads back what was written, and a damaged one as none', () => {
    for (const hold of [HOLD, { ...HOLD, helpers: null, toldOf: NOW }]) {
      assert.deepEqual(parseRestartHold(formatRestartHold(hold)), hold);
    }
    const bad: readonly object[] = [{ v: 2 }, { at: 3 }, { hostSession: null }, { aliveUntil: 'soon' }, { helpers: 'a' }, { helpers: { since: -1, why: 'a' } }, { helpers: { since: NOW } }, { toldOf: 'x' }];
    for (const fields of bad) {
      assert.equal(parseRestartHold(JSON.stringify({ v: 1, ...HOLD, ...fields })), undefined, JSON.stringify(fields));
    }
    assert.equal(parseRestartHold('not json'), undefined);
  });

  it('says its restart is alive until the time it names, for its own request only', () => {
    const until = NOW + 20 * MINUTE;
    assert.equal(holdAlive(HOLD, undefined, AT, until - 1), true);
    assert.equal(holdAlive(HOLD, undefined, AT, until), false);
    assert.equal(holdAlive(HOLD, undefined, '2030-01-08T11:00:00.000Z', NOW), false);
    assert.equal(holdAlive(undefined, undefined, AT, NOW), false, 'no record');
  });

  it('counts a record it cannot read, or one that names a time too far off, as alive for an hour after its last write', () => {
    for (const hold of [undefined, { ...HOLD, aliveUntil: '2040-01-01T00:00:00.000Z' }]) {
      assert.equal(holdAlive(hold, NOW, AT, NOW + HOUR - 1), true);
      assert.equal(holdAlive(hold, NOW, AT, NOW + HOUR), false);
    }
  });
});

describe('HelperHoldWatch', () => {
  /** A watch over a restart that started now, with the lines it posted. */
  function watched(helperCap: HelperCap = { maxMs: HOUR, action: 'ask' }) {
    const clock = new FakeClock(NOW);
    const files = new MemoryFiles({}, clock);
    const store = new RefreshStore(files, PATHS);
    const told: number[] = [];
    const deps = { store, clock, tellLeader: async (hold: { readonly since: number }) => void told.push(hold.since) };
    const watch = new HelperHoldWatch(deps, { id: SESSION, at: AT, delayMs: 15_000, helperCap }, { hostSession: TAB, started: NOW, giveUpMs: HOUR });
    return { clock, files, store, told, watch };
  }
  const pending = async (): Promise<boolean> => true;

  it('writes its record before the line, and posts none when the record cannot be written or the request is gone', async () => {
    const { clock, store, told, watch } = watched();
    clock.advance(HOUR);
    await watch.held('a helper', NOW, async () => false);
    assert.deepEqual([told, (await store.hold(SESSION))?.toldOf], [[], null], 'the request is gone');
    store.setHold = async () => Promise.reject(new Error('disk full'));
    await watch.held('a helper', NOW, pending);
    assert.deepEqual(told, [], 'no record');
  });

  it('tells of a later hold anew, as the first one ended', async () => {
    const { clock, told, watch } = watched();
    clock.advance(HOUR);
    await watch.held('a helper', NOW, pending);
    await watch.held('a helper', NOW, pending);
    const later = clock.now();
    clock.advance(HOUR);
    await watch.held('another helper', later, pending);
    assert.deepEqual(told, [NOW, later]);
  });

  it("takes over whether the leader was told only from a restart of the same tab", async () => {
    for (const { hostSession, lines } of [{ hostSession: TAB, lines: 0 }, { hostSession: 'c-2', lines: 1 }]) {
      const { clock, store, told, watch } = watched();
      await store.setHold(SESSION, { ...HOLD, hostSession, toldOf: NOW });
      await watch.begin();
      clock.advance(HOUR);
      await watch.held('a helper', NOW, pending);
      assert.equal(told.length, lines, hostSession);
    }
  });

  it('writes no record until helpers held it, and leaves the record to a newer request', async () => {
    const { clock, files, store, watch } = watched();
    await watch.beat(15_000);
    await watch.held('a draft', undefined, pending);
    assert.equal(files.get(HOLD_PATH), undefined);
    clock.advance(MINUTE);
    await watch.held('a helper', NOW, pending);
    await store.setRestart(SESSION, { ...REQUEST, at: '2030-01-08T11:00:00.000Z' });
    await watch.end();
    assert.notEqual(files.get(HOLD_PATH), undefined);
    await store.setRestart(SESSION, REQUEST);
    await watch.end();
    assert.equal(files.get(HOLD_PATH), undefined);
  });

  it('keeps clearing past the cap through a hold that is not the helpers', async () => {
    const { clock, watch } = watched({ maxMs: HOUR, action: 'clear' });
    clock.advance(HOUR - 1);
    await watch.held('a helper', NOW, pending);
    assert.equal(watch.clears, false);
    clock.advance(1);
    await watch.held('a helper', NOW, pending);
    assert.equal(watch.clears, true);
    await watch.held('the band counts down', undefined, pending);
    assert.equal(watch.clears, true);
  });
});
