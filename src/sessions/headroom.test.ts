import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HeadroomConfig } from '../config/types.ts';
import type { CeilingAnswer } from '../delivery/cpu-ceiling.ts';
import { headroomFor, noRoomText, tabCapShort, tabFloorOf, type TabFloor } from './headroom.ts';

const CONFIG: HeadroomConfig = { sessionMb: 1200, commitMaxPct: 92, closeIdleMinutes: 60, loadMinutes: 5 };
const FLOOR: TabFloor = { mb: 4096, key: 'open.headroom.floorMb' };
const CPU_ROOM: CeilingAnswer = { kind: 'room' };
const ROOMY = { freeMb: 20_000, commit: undefined, runningCommittedMb: [], loading: [], teamTabs: 0, cpu: CPU_ROOM };
const NONE_RUNNING = { runningMb: [], runningCommittedMb: [], loading: [], teamTabs: 0, cpu: CPU_ROOM };

const QUEUE = { memoryFloorMb: 4096, heavyReserveMb: 2048 };
const GB = 1024;

describe('tabFloorOf', () => {
  it('is open.headroom.floorMb when set, whatever the host', () => {
    assert.deepEqual(tabFloorOf({ floorMb: 3000 }, QUEUE, 64 * GB), { mb: 3000, key: 'open.headroom.floorMb' });
    assert.deepEqual(tabFloorOf({ floorMb: 3000 }, QUEUE, 8 * GB), { mb: 3000, key: 'open.headroom.floorMb' });
  });

  it("is what queued steps keep free plus one heavy step's reserve on a host of 32 GB or more", () => {
    const key = 'delivery.queue.memoryFloorMb + heavyReserveMb, while open.headroom.floorMb is unset';
    assert.deepEqual(tabFloorOf({}, QUEUE, 32 * GB), { mb: 6144, key });
    assert.deepEqual(tabFloorOf({}, QUEUE, 64 * GB), { mb: 6144, key });
  });

  it("scales each part to at most an eighth of a smaller host's RAM, and the key says so (T7632)", () => {
    assert.deepEqual(tabFloorOf({}, QUEUE, 16 * GB), {
      mb: 4096,
      key: "delivery.queue.memoryFloorMb + heavyReserveMb, each at most an eighth of the host's 16384 MB, while open.headroom.floorMb is unset",
    });
    assert.equal(tabFloorOf({}, QUEUE, 8 * GB).mb, 2048);
    assert.equal(tabFloorOf({}, QUEUE, 15_800).mb, 3950, "a 16 GB Windows host reports a little under 16 GB: 1975 + 1975");
  });

  it('opens at least 3 sessions on a 16 GB host with a normal load, where the fixed floor opened 1 (T7632)', () => {
    // Windows, a browser and an editor hold 8 GB; each session takes 1200 MB resident and commits twice that.
    const opened = (floor: TabFloor): number => {
      const runningMb: number[] = [];
      const runningCommittedMb: number[] = [];
      for (;;) {
        const sessions = runningMb.length;
        const room = {
          freeMb: 8 * GB - sessions * 1200,
          commit: { usedMb: 14_000 + sessions * 2400, limitMb: 19_456, reachMb: 49_152 },
          runningMb,
          runningCommittedMb,
          loading: [],
          teamTabs: sessions,
          cpu: CPU_ROOM,
        };
        if (headroomFor(room, floor, CONFIG).short.length > 0) {
          return sessions;
        }
        runningMb.push(1200);
        runningCommittedMb.push(2400);
      }
    };
    assert.equal(opened(tabFloorOf({}, QUEUE, 16 * GB)), 3);
    assert.equal(opened(tabFloorOf({}, QUEUE, 32 * GB)), 1, 'the 6144 MB floor a 32 GB host keeps');
  });
});

const LOWER = 'the owner may keep less free, in their own terminal: teamrig config set open.headroom.floorMb <MB> --yes';

describe('headroomFor', () => {
  it('counts a session at the median running tree, else at sessionMb', () => {
    assert.equal(headroomFor({ ...ROOMY, runningMb: [] }, FLOOR, CONFIG).needMb, 1200);
    assert.equal(headroomFor({ ...ROOMY, runningMb: [900, 300, 2000] }, FLOOR, CONFIG).needMb, 900);
    assert.equal(headroomFor({ ...ROOMY, runningMb: [800, 1000, 300, 2000] }, FLOOR, CONFIG).needMb, 900);
  });

  it('counts what a session commits at the median running tree, else at sessionMb, apart from what it holds', () => {
    const room = { ...ROOMY, runningMb: [500, 450, 480], runningCommittedMb: [1100, 1230, 790] };
    assert.deepEqual(headroomFor(room, FLOOR, CONFIG), { needMb: 480, needCommittedMb: 1100, short: [], cpuOnly: false });
    assert.equal(headroomFor({ ...room, runningCommittedMb: [] }, FLOOR, CONFIG).needCommittedMb, 1200, 'a ps list gives no commit');
  });

  it('checks the commit charge with what a session commits, not what it holds resident', () => {
    const room = { freeMb: 20_000, commit: { usedMb: 91_000, limitMb: 100_000 }, runningMb: [480], runningCommittedMb: [1100], loading: [], teamTabs: 0, cpu: CPU_ROOM };
    assert.deepEqual(headroomFor(room, FLOOR, CONFIG).short, [
      'with it the commit charge would be 92100 MB, over 92% of its 100000 MB limit (open.headroom.commitMaxPct)',
    ]);
  });

  it('judges the commit charge against the limit the page files can grow to, not the limit now (T5622)', () => {
    const room = { freeMb: 20_000, commit: { usedMb: 101_908, limitMb: 114_053, reachMb: 130_437 }, runningMb: [480], runningCommittedMb: [1100], loading: [], teamTabs: 0, cpu: CPU_ROOM };
    assert.deepEqual(headroomFor(room, FLOOR, CONFIG).short, [], '103008 MB is 90% of the limit now but 79% of what it can grow to');
    assert.deepEqual(headroomFor({ ...room, commit: { usedMb: 119_000, limitMb: 125_000, reachMb: 130_000 } }, FLOOR, CONFIG).short, [
      'with it the commit charge would be 120100 MB, over 92% of the 130000 MB its 125000 MB limit can grow to with the page files (open.headroom.commitMaxPct)',
    ]);
  });

  it('fits with free memory at the floor plus the session and the commit charge at its cap', () => {
    const room = { freeMb: 5296, commit: { usedMb: 91_444, limitMb: 100_700 }, ...NONE_RUNNING };
    assert.deepEqual(headroomFor(room, FLOOR, CONFIG), { needMb: 1200, needCommittedMb: 1200, short: [], cpuOnly: false });
  });

  it('is short one MB under the floor plus the session, and names the key of the floor', () => {
    assert.deepEqual(headroomFor({ freeMb: 5295, commit: undefined, ...NONE_RUNNING }, FLOOR, CONFIG).short, [
      `5295 MB free, under the 4096 MB a new tab keeps free (open.headroom.floorMb) plus 1200 MB for it (${LOWER})`,
    ]);
  });

  it('is short when the commit charge would pass its cap with the session', () => {
    const room = { freeMb: 20_000, commit: { usedMb: 91_445, limitMb: 100_700 }, ...NONE_RUNNING };
    assert.deepEqual(headroomFor(room, FLOOR, CONFIG).short, [
      'with it the commit charge would be 92645 MB, over 92% of its 100700 MB limit (open.headroom.commitMaxPct)',
    ]);
  });

  it('takes what the tabs still loading hold off free memory: a room that fits alone is short one MB with them', () => {
    const loading = [
      { needMb: 1000, needCommittedMb: 0 },
      { needMb: 2000, needCommittedMb: 0 },
    ];
    const room = { freeMb: 8295, commit: undefined, runningMb: [], runningCommittedMb: [], loading, teamTabs: 0, cpu: CPU_ROOM };
    assert.deepEqual(headroomFor({ ...room, freeMb: 8296 }, FLOOR, CONFIG).short, []);
    assert.deepEqual(headroomFor(room, FLOOR, CONFIG).short, [
      '8295 MB free, 3000 MB of it held for 2 tabs still loading, under the 4096 MB a new tab keeps free (open.headroom.floorMb) plus 1200 MB for it (' + LOWER + ')',
    ]);
  });

  it('adds what the tabs still loading commit to the commit charge', () => {
    const room = { freeMb: 20_000, commit: { usedMb: 90_001, limitMb: 100_000 }, runningMb: [], runningCommittedMb: [], loading: [{ needMb: 0, needCommittedMb: 800 }], teamTabs: 0, cpu: CPU_ROOM };
    assert.deepEqual(headroomFor({ ...room, commit: { usedMb: 90_000, limitMb: 100_000 } }, FLOOR, CONFIG).short, []);
    assert.deepEqual(headroomFor(room, FLOOR, CONFIG).short, [
      'with it and the 1 tab still loading the commit charge would be 92001 MB, over 92% of its 100000 MB limit (open.headroom.commitMaxPct)',
    ]);
  });

  it('names every reason, and the refusal says how to make room', () => {
    const room = { freeMb: 3000, commit: { usedMb: 99_000, limitMb: 100_700 }, runningMb: [1500], runningCommittedMb: [1700], loading: [], teamTabs: 0, cpu: CPU_ROOM };
    assert.equal(
      noRoomText('open web', headroomFor(room, FLOOR, CONFIG)),
      'no room on the host to open web, counted at 1500 MB resident and 1700 MB committed: 3000 MB free, under the 4096 MB ' +
        `a new tab keeps free (open.headroom.floorMb) plus 1500 MB for it (${LOWER}); with it the commit charge would be ` +
        '100700 MB, over 92% of its 100700 MB limit (open.headroom.commitMaxPct). Close a session first: teamrig sessions ' +
        'lists what each one holds',
    );
  });

  it("is short once the team's open tabs reach maxTabs, however roomy the host, and never with no cap set (T5479)", () => {
    const capped = { ...CONFIG, maxTabs: 6 };
    assert.deepEqual(headroomFor({ ...ROOMY, runningMb: [], teamTabs: 5 }, FLOOR, capped).short, [], 'one under the cap fits');
    assert.deepEqual(headroomFor({ ...ROOMY, runningMb: [], teamTabs: 6 }, FLOOR, capped).short, ['the team has 6 tabs open, at its cap of 6 (open.headroom.maxTabs)']);
    assert.deepEqual(headroomFor({ ...ROOMY, runningMb: [], teamTabs: 40 }, FLOOR, CONFIG).short, [], 'unset: no cap');
  });
});

describe('tabCapShort', () => {
  it('names one tab in the singular', () => {
    assert.equal(tabCapShort(1, 1), 'the team has 1 tab open, at its cap of 1 (open.headroom.maxTabs)');
    assert.equal(tabCapShort(0, 1), undefined);
    assert.equal(tabCapShort(3, undefined), undefined);
  });

  it('is short on a full CPU alone, whose refusal asks no one to close a session, and beside other reasons', () => {
    const full: CeilingAnswer = { kind: 'full', busyPct: 99, startingCores: 2, maxPct: 95 };
    const alone = headroomFor({ ...ROOMY, runningMb: [], cpu: full }, FLOOR, CONFIG);
    assert.equal(
      noRoomText('open web', alone),
      'no room on the host to open web: host CPU 99% busy, and 2 of its cores counted for what just started; nothing new starts over 95% (host.cpuMaxPct). Try again once it has room: teamrig pipeline shows what runs',
    );
    const both = headroomFor({ ...ROOMY, runningMb: [], teamTabs: 6, cpu: full }, FLOOR, { ...CONFIG, maxTabs: 6 });
    assert.deepEqual([both.short.length, both.cpuOnly], [2, false]);
    assert.match(noRoomText('open web', both), /at its cap of 6 .*; host CPU 99% busy.* Close a session first: /);
  });
});
