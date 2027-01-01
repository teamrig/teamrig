import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeCpuCounters } from '../testing/fake-cpu-counters.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { AdmitFile, admitFileOf } from './admit-file.ts';
import { CpuCeiling, MAX_WINDOW_MS } from './cpu-ceiling.ts';
import { HeldWakes, RELEASE_LASTS_MS, type WakeOf } from './held-wakes.ts';

const LOCK = '/locks/host.lock';
const FOLDER = `${LOCK}.held-wakes`;
const ALPHA: WakeOf = { team: 'app', session: 'alpha' };
const BRAVO: WakeOf = { team: 'app', session: 'bravo' };
const P0 = 0;
const P2 = 2;

/** The held wakes of a host `busyPct` busy, whose ceiling is `maxPct`. */
function hostAt(busyPct: number, maxPct = 95) {
  const clock = new FakeClock('2030-01-08T10:00:00Z');
  const files = new MemoryFiles();
  const cpu = new FakeCpuCounters(clock, busyPct);
  const admit = new AdmitFile(admitFileOf(LOCK), { files, clock, pid: 1, alive: () => true });
  let ids = 0;
  const held = new HeldWakes(LOCK, {
    files,
    clock,
    admit,
    ceiling: new CpuCeiling(LOCK, maxPct, { cpu, files, clock, sleep: async (ms) => clock.advance(ms) }),
    newId: () => `h${(ids += 1)}`,
  });
  /** The host is `pct` busy from now on, and a whole window of it has passed. */
  const settle = (pct: number): void => {
    cpu.busy(pct);
    clock.advance(MAX_WINDOW_MS + 1);
  };
  const isReleased = async (wake: WakeOf): Promise<boolean> => (await files.read(held.releaseFileOf(wake))) !== undefined;
  return { clock, files, cpu, admit, held, settle, isReleased };
}

describe('HeldWakes (T8427)', () => {
  it('lets a wake go on a host with room, leaving no file of it', async () => {
    const { files, held } = hostAt(20);
    assert.equal(await held.start(ALPHA, P2), 'go');
    assert.deepEqual(await files.list(FOLDER), []);
  });

  it('holds a wake on a full host until a release, which it uses once', async () => {
    const { held, settle, isReleased } = hostAt(100);
    assert.equal(await held.start(ALPHA, P2), 'held');
    await held.release();
    assert.equal(await isReleased(ALPHA), false, 'the host is full still');
    settle(20);
    await held.release();
    assert.equal(await isReleased(ALPHA), true);
    settle(100);
    assert.equal(await held.start(ALPHA, P2), 'go', 'its room was given to it at the release');
    assert.equal(await held.start(ALPHA, P2), 'held', 'the next wake asks anew');
  });

  it('releases the most urgent first, then the oldest, one per reading on a nearly full host', async () => {
    const { clock, held, settle, isReleased } = hostAt(100);
    const old: WakeOf = { team: 'web', session: 'alpha' };
    for (const [wake, urgency] of [[old, P2], [BRAVO, P2], [ALPHA, P0]] as const) {
      assert.equal(await held.start(wake, urgency), 'held');
      clock.advance(1);
    }
    const order: string[] = [];
    for (let pass = 0; pass < 3; pass += 1) {
      settle(90);
      await held.release();
      for (const wake of [old, BRAVO, ALPHA]) {
        const name = `${wake.team}/${wake.session}`;
        if (!order.includes(name) && (await isReleased(wake))) {
          order.push(name);
        }
      }
      assert.equal(order.length, pass + 1);
    }
    assert.deepEqual(order, ['app/alpha', 'web/alpha', 'app/bravo']);
  });

  it('releases in one pass as many as the host has room for', async () => {
    const { held, settle, isReleased } = hostAt(100);
    const wakes = ['alpha', 'bravo', 'carol'].map((session) => ({ team: 'app', session }));
    for (const wake of wakes) {
      await held.start(wake, P2);
    }
    settle(0);
    await held.release();
    assert.deepEqual(await Promise.all(wakes.map(isReleased)), [true, true, true]);
  });

  it('lets a more urgent held wake go before a new one, which waits for the next reading', async () => {
    const { held, settle, isReleased } = hostAt(100);
    await held.start(ALPHA, P0);
    settle(90);
    assert.equal(await held.start(BRAVO, P2), 'held');
    assert.equal(await isReleased(ALPHA), true);
  });

  it('spends a release on a tab that is gone once, and holds no one behind it', async () => {
    const { clock, files, held, settle, isReleased } = hostAt(100);
    await held.start(ALPHA, P0);
    clock.advance(1);
    await held.start(BRAVO, P2);
    settle(90);
    await held.release();
    settle(90);
    await held.release();
    assert.equal(await isReleased(BRAVO), true);
    clock.advance(RELEASE_LASTS_MS + 1);
    await held.release();
    assert.deepEqual((await files.list(FOLDER)).filter((name) => name.endsWith('.json')), []);
  });

  it('asks for room anew when its release went unused too long', async () => {
    const { clock, held, settle } = hostAt(100);
    await held.start(ALPHA, P2);
    settle(20);
    await held.release();
    settle(100);
    clock.advance(RELEASE_LASTS_MS);
    assert.equal(await held.start(ALPHA, P2), 'held');
    assert.equal(await held.start(ALPHA, P2), 'held', 'the old release frees no later hold');
  });

  it('ends the hold of a session with nothing left to wake for', async () => {
    const { held, settle, isReleased } = hostAt(100);
    await held.start(ALPHA, P2);
    await held.drop(ALPHA);
    settle(0);
    await held.release();
    assert.equal(await isReleased(ALPHA), false);
  });

  it('takes team and session from the name of a file, and skips one that names none or is damaged', async () => {
    const { files, held, settle } = hostAt(100);
    const hold = JSON.stringify({ v: 1, id: 'x', urgency: P0, since: 0, team: '../..', session: '../../x' });
    await files.write(`${FOLDER}/app.alpha.json`, hold);
    await files.write(`${FOLDER}/app..json`, hold);
    await files.write(`${FOLDER}/APP.alpha.json`, hold);
    await files.write(`${FOLDER}/app.bravo.json`, '{');
    settle(0);
    await held.release();
    assert.deepEqual((await files.list(FOLDER)).filter((name) => name.endsWith('.go')), ['app.alpha.go']);
  });

  it('is busy while another start is being admitted, holding nothing', async () => {
    const { admit, files, held } = hostAt(0);
    await admit.claim('a step');
    assert.equal(await held.start(ALPHA, P2), 'busy');
    assert.deepEqual(await files.list(FOLDER), []);
  });

  it('reads no CPU with the ceiling off, nor for a release with none held', async () => {
    const off = hostAt(100, 100);
    assert.equal(await off.held.start(ALPHA, P2), 'go');
    await off.held.release();
    const none = hostAt(100);
    await none.held.release();
    assert.deepEqual([off.cpu.reads, none.cpu.reads], [0, 0]);
  });
});
