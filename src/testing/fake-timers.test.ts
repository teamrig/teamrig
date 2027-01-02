import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from './fake-clock.ts';
import { RunningTimers } from './fake-timers.ts';

describe('RunningTimers (T8438)', () => {
  it('runs each timer at its time, the nearest first, with no one passing the time', async () => {
    const clock = new FakeClock();
    const timers = new RunningTimers(clock);
    const ran: [string, number][] = [];
    timers.after(300, () => ran.push(['late', clock.now()]));
    timers.after(100, () => ran.push(['early', clock.now()]));
    await timers.sleep(500);
    assert.deepEqual(ran, [['early', 100], ['late', 300]]);
    assert.deepEqual([clock.now(), clock.sleeps, timers.running], [500, [100, 200, 200], 0]);
  });

  it('starts again for a timer set after the last one ran', async () => {
    const clock = new FakeClock();
    const timers = new RunningTimers(clock);
    await timers.sleep(100);
    await timers.sleep(50);
    assert.equal(clock.now(), 150);
  });

  it('lets the work a timer started end before the time passes on', async () => {
    const clock = new FakeClock();
    const timers = new RunningTimers(clock);
    const ends: number[] = [];
    timers.after(100, () => {
      void Promise.resolve()
        .then(() => undefined)
        .then(() => ends.push(clock.now()));
    });
    await timers.sleep(200);
    assert.deepEqual(ends, [100]);
  });

  it('passes the time by the given sleep, and heeds what that calls off or sets', async () => {
    const clock = new FakeClock();
    const ran: [string, number][] = [];
    const timers: RunningTimers = new RunningTimers(clock, async (ms) => {
      await clock.sleep(ms);
      if (clock.now() === 100) {
        callOff();
        timers.after(50, () => ran.push(['set meanwhile', clock.now()]));
      }
    });
    const callOff = timers.after(100, () => ran.push(['called off', clock.now()]));
    await timers.sleep(400);
    assert.deepEqual(ran, [['set meanwhile', 150]]);
  });
});
