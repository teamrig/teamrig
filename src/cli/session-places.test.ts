import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ProcessRow } from '../delivery/memory.ts';
import type { SessionRecord } from '../sessions/record.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { quietWorld } from '../testing/quiet-world.ts';
import { launchedTabRuns, placesOf, runsIn } from './session-places.ts';
import type { SessionProcessRuntime } from './session-process.ts';

const TEAM = 'app';
const START = Date.parse('2030-01-08T09:00:00.000Z');
/** Alpha's record names Claude Code 6800, which ended; its launcher runs 6700 since 09:00 (T7746). */
const ENDED: SessionRecord = { hostSession: 'c-alpha', claudePid: 6800, at: '2030-01-08T08:00:00.000Z' };
/** Bravo runs by its record in 5100. */
const BRAVO: SessionRecord = { hostSession: 'c-bravo', claudePid: 5100, at: '2030-01-08T08:30:00.000Z' };
const ROWS: readonly ProcessRow[] = [
  { pid: 5100, parent: 1, bytes: 1, startedMs: START - 3_600_000 },
  { pid: 6700, parent: 20, bytes: 1, startedMs: START + 1000 },
];

/** The session processes: alpha's launcher 20 runs Claude Code 6700, bravo's 5100 runs alone; `listings` counts each list. */
function hostOf(): { readonly runtime: SessionProcessRuntime; readonly listings: { count: number }; readonly processes: FakeSessionProcesses } {
  const listings = { count: 0 };
  const processes = new FakeSessionProcesses()
    .add({ pid: 20, parentPid: 1, name: 'node', commandLine: `node /kit/bin/session-launch.mjs launch alpha --team ${TEAM}` }, START)
    .add({ pid: 6700, parentPid: 20, name: 'claude', commandLine: 'claude' }, START + 1000)
    .add({ pid: 5100, parentPid: 1, name: 'claude', commandLine: 'claude' }, START - 3_600_000)
    .whenListed(() => {
      listings.count += 1;
    });
  const { host, shippedHosts } = quietWorld();
  return { runtime: { host, shippedHosts, env: {}, platform: 'linux', sessionProcesses: processes }, listings, processes };
}

describe('placesOf (T7746)', () => {
  it('runs a session in the tab its launcher runs when its record names an ended process, found by the launcher', async () => {
    const { runtime } = hostOf();
    const places = await placesOf(runtime, TEAM, new Map([['alpha', ENDED]]), ROWS);
    assert.deepEqual(
      places.map((place) => (place.state === 'running' ? [place.id, place.found, place.claudePid] : [place.id, place.state])),
      [['alpha', 'launcher', 6700]],
    );
    assert.equal(runsIn(places, 'alpha'), true);
  });

  it('runs an unrecorded session in its launched tab, as a start hook that never ran left it', async () => {
    const { runtime } = hostOf();
    const places = await placesOf(runtime, TEAM, new Map([['alpha', undefined]]), ROWS);
    assert.equal(runsIn(places, 'alpha'), true);
  });

  it('lists no session process while every session runs by its record', async () => {
    const { runtime, listings } = hostOf();
    const places = await placesOf(runtime, TEAM, new Map([['bravo', BRAVO]]), ROWS);
    assert.deepEqual(
      places.map((place) => [place.id, place.state === 'running' ? place.found : place.state]),
      [['bravo', 'record']],
    );
    assert.equal(listings.count, 0);
  });

  it('leaves the places as the records tell them when the system will not list its processes, or no launcher runs it', async () => {
    const hidden = hostOf();
    hidden.processes.hideListing();
    assert.deepEqual(await placesOf(hidden.runtime, TEAM, new Map([['alpha', ENDED]]), ROWS), [{ id: 'alpha', state: 'closed' }]);
    const { runtime } = hostOf();
    assert.deepEqual(await placesOf(runtime, 'shop', new Map([['alpha', ENDED]]), ROWS), [{ id: 'alpha', state: 'closed' }], "another team's launcher");
  });

  it('never runs a session in a launched tab another session recorded since it started (a /clear onto it)', async () => {
    const { runtime } = hostOf();
    const cleared: SessionRecord = { hostSession: 'c-charlie', claudePid: 6700, at: '2030-01-08T09:10:00.000Z' };
    const places = await placesOf(
      runtime,
      TEAM,
      new Map([
        ['alpha', ENDED],
        ['charlie', cleared],
      ]),
      ROWS,
    );
    assert.deepEqual(
      places.map((place) => [place.id, place.state]),
      [
        ['alpha', 'closed'],
        ['charlie', 'running'],
      ],
    );
  });
});

describe('launchedTabRuns', () => {
  it("is true while the session's launcher runs its AI CLI, false for another session, another team or no listing", async () => {
    const { runtime, processes } = hostOf();
    assert.equal(await launchedTabRuns(runtime, { session: 'alpha', team: TEAM }), true);
    assert.equal(await launchedTabRuns(runtime, { session: 'bravo', team: TEAM }), false);
    assert.equal(await launchedTabRuns(runtime, { session: 'alpha', team: 'shop' }), false);
    processes.hideListing();
    assert.equal(await launchedTabRuns(runtime, { session: 'alpha', team: TEAM }), false);
  });
});
