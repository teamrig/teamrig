import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeHostMemory } from '../testing/fake-host-memory.ts';
import type { CommitCharge } from './memory.ts';
import { FREE_READS, hostFloorMb, MemoryGate, READ_GAP_MS, shortText, smallReserveOf, tabsText, type LoadingTab, type MemoryGateConfig } from './memory-gate.ts';

const CONFIG: MemoryGateConfig = { floorMb: 4096, heavyReserveMb: 4096, commitMaxPct: 92 };

/** Host memory that counts its commit-charge reads. */
class CountingMemory extends FakeHostMemory {
  commitReads = 0;

  override async commit(): Promise<CommitCharge | undefined> {
    this.commitReads += 1;
    return super.commit();
  }
}

/** A gate over `memory`, its reads spaced by a fake clock's sleeps, with `loading` the tabs still loading (none by default). */
function gateOf(memory: CountingMemory, config: MemoryGateConfig = CONFIG, loading: readonly LoadingTab[] = []): { gate: MemoryGate; clock: FakeClock } {
  const clock = new FakeClock();
  return { gate: new MemoryGate(memory, clock.sleep, config, async () => loading), clock };
}

/** Two tabs still loading: 1500 + 1000 MB of free memory, 3000 + 2000 MB of the commit charge. */
const TWO_TABS: readonly LoadingTab[] = [
  { needMb: 1500, needCommittedMb: 3000 },
  { needMb: 1000, needCommittedMb: 2000 },
];

describe('MemoryGate.look', () => {
  it('finds room once three reads a second apart clear the floor and the reserve, then reads the commit charge once', async () => {
    const memory = new CountingMemory().readsFree(9000, 8500, 8800);
    const { gate, clock } = gateOf(memory);
    assert.deepEqual(await gate.look(4096, 0), { kind: 'room', freeMb: 8500 });
    assert.equal(FREE_READS, 3);
    assert.deepEqual(clock.sleeps, [READ_GAP_MS, READ_GAP_MS]);
    assert.equal(memory.commitReads, 1);
  });

  it('is short at once on a first read under the need, with no wait and no commit read', async () => {
    const memory = new CountingMemory().readsFree(6000);
    const { gate, clock } = gateOf(memory);
    assert.deepEqual(await gate.look(2048, 0), { kind: 'memory', freeMb: 6000, heldMb: 0, needMb: 6144, floorMb: 4096, reserveMb: 2048 });
    assert.deepEqual(clock.sleeps, []);
    assert.equal(memory.commitReads, 0);
  });

  it('counts the least of its reads: a later read under the need makes it short', async () => {
    const memory = new CountingMemory().readsFree(9000, 7000, 9000);
    const { gate, clock } = gateOf(memory);
    assert.deepEqual(await gate.look(4096, 0), { kind: 'memory', freeMb: 7000, heldMb: 0, needMb: 8192, floorMb: 4096, reserveMb: 4096 });
    assert.deepEqual(clock.sleeps, [READ_GAP_MS]);
    assert.equal(memory.commitReads, 0);
  });

  it('counts the MB held for the small steps sharing the host as taken', async () => {
    const memory = new CountingMemory();
    memory.free = 9000;
    const { gate } = gateOf(memory);
    assert.equal((await gate.look(2048, 2048)).kind, 'room', '9000 - 2048 held leaves 6952 of the 6144 needed');
    assert.deepEqual(await gate.look(2048, 3000), { kind: 'memory', freeMb: 9000, heldMb: 3000, needMb: 6144, floorMb: 4096, reserveMb: 2048 });
  });

  it('keeps free an eighth of a small host, so an 8 GB host runs a small step (T5676)', async () => {
    const memory = new CountingMemory();
    memory.total = 7168;
    memory.free = 3038;
    const { gate } = gateOf(memory);
    assert.deepEqual(await gate.look(1024, 0), { kind: 'room', freeMb: 3038 }, '896 kept free + 1024 = 1920 MB of the 3038 free');
    memory.free = 1900;
    assert.deepEqual(await gate.look(1024, 0), { kind: 'memory', freeMb: 1900, heldMb: 0, needMb: 1920, floorMb: 896, reserveMb: 1024, floorOfHostMb: 7168 });
  });

  it('keeps the config floor on a host of 32 GB or more: a 65536 MB host still needs 6144 MB for a 2048 MB step', async () => {
    const memory = new CountingMemory();
    memory.total = 65_536;
    memory.free = 6000;
    const { gate } = gateOf(memory);
    assert.deepEqual(await gate.look(2048, 0), { kind: 'memory', freeMb: 6000, heldMb: 0, needMb: 6144, floorMb: 4096, reserveMb: 2048 });
  });

  it('needs at most half the host RAM, so a small host still runs a step', async () => {
    const memory = new CountingMemory();
    memory.total = 12000;
    memory.free = 6500;
    const { gate } = gateOf(memory);
    assert.equal((await gate.look(6000, 0)).kind, 'room', 'the floor (an eighth, 1500 MB) and the reserve (7500 MB) pass half of 12000 MB, so 6000 MB is needed');
    memory.free = 5000;
    assert.deepEqual(await gate.look(6000, 0), { kind: 'memory', freeMb: 5000, heldMb: 0, needMb: 6000, floorMb: 1500, reserveMb: 6000, floorOfHostMb: 12000, hostMb: 12000 });
  });

  it('is short on a commit charge the reserve would push past its percent of the limit, and passes one at it exactly', async () => {
    const memory = new CountingMemory().lists([], { usedMb: 27392, limitMb: 32000 });
    memory.free = 16000;
    const { gate } = gateOf(memory);
    assert.deepEqual(await gate.look(2049, 0), { kind: 'commit', usedMb: 27392, limitMb: 32000, maxPct: 92, reserveMb: 2049 });
    assert.equal((await gate.look(2048, 0)).kind, 'room', '27392 + 2048 = 29440 MB is 92% of 32000 MB exactly');
  });

  it('judges the commit charge against the limit the page files can grow to, and waits at that grown limit (T5622)', async () => {
    const memory = new CountingMemory().lists([], { usedMb: 101_908, limitMb: 114_053, reachMb: 130_437 });
    memory.free = 30_000;
    const { gate } = gateOf(memory);
    assert.deepEqual(await gate.look(7000, 0), { kind: 'room', freeMb: 30_000 }, '108908 MB passes 92% of the limit now but not of 130437 MB');
    memory.lists([], { usedMb: 113_003, limitMb: 114_053, reachMb: 130_437 });
    assert.deepEqual(await gate.look(7000, 0), { kind: 'commit', usedMb: 113_003, limitMb: 114_053, reachMb: 130_437, maxPct: 92, reserveMb: 7000 }, '120003 MB passes 92% of 130437 MB (120002)');
  });

  it('checks free memory only on a host that gives no commit charge', async () => {
    const memory = new CountingMemory();
    memory.free = 16000;
    const { gate } = gateOf(memory);
    assert.deepEqual(await gate.look(4096, 0), { kind: 'room', freeMb: 16000 });
    assert.equal(memory.commitReads, 1);
  });

  it('counts the free memory the tabs still loading will take as held, beside the small steps (T2199)', async () => {
    const memory = new CountingMemory();
    memory.free = 10_000;
    assert.equal((await gateOf(memory).gate.look(2048, 2000)).kind, 'room', 'with no tab loading 10000 - 2000 held leaves 8000 of the 6144 needed');
    const { gate } = gateOf(memory, CONFIG, TWO_TABS);
    assert.equal((await gate.look(2048, 0)).kind, 'room', '10000 - 2500 for the tabs leaves 7500 of the 6144 needed');
    assert.deepEqual(await gate.look(2048, 2000), {
      kind: 'memory',
      freeMb: 10_000,
      heldMb: 2000,
      needMb: 6144,
      floorMb: 4096,
      reserveMb: 2048,
      loading: { tabs: 2, mb: 2500 },
    });
  });

  it('counts the commit charge the tabs still loading will add, the step\'s reserve on top (T2199)', async () => {
    const memory = new CountingMemory().lists([], { usedMb: 22_000, limitMb: 32_000 });
    memory.free = 16_000;
    assert.equal((await gateOf(memory).gate.look(4096, 0)).kind, 'room', 'with no tab loading 22000 + 4096 MB is under 92% of 32000 MB (29440)');
    const { gate } = gateOf(memory, CONFIG, TWO_TABS);
    assert.deepEqual(await gate.look(4096, 0), { kind: 'commit', usedMb: 22_000, limitMb: 32_000, maxPct: 92, reserveMb: 4096, loading: { tabs: 2, mb: 5000 } });
    assert.equal((await gate.look(2440, 0)).kind, 'room', '22000 + 5000 for the tabs + 2440 = 29440 MB is 92% exactly');
    assert.equal((await gate.look(2441, 0)).kind, 'commit');
  });
});

describe('hostFloorMb and smallReserveOf', () => {
  it('scale the floor to an eighth and the small reserve to a seventh of a small host, never past the config (T5676)', () => {
    assert.deepEqual([hostFloorMb(4096, 7168), smallReserveOf(2048, 7168)], [896, 1024]);
    assert.deepEqual([hostFloorMb(4096, 32_768), smallReserveOf(2048, 32_768)], [4096, 2048], 'a 32 GB host keeps the config');
    assert.deepEqual([hostFloorMb(4096, 131_072), smallReserveOf(2048, 131_072)], [4096, 2048], 'never raised');
    assert.deepEqual([hostFloorMb(500, 7168), smallReserveOf(300, 7168)], [500, 300], 'a config under the scale holds');
  });
});

describe('shortText', () => {
  it('names the free memory, the need and how it is counted', () => {
    assert.equal(
      shortText({ kind: 'memory', freeMb: 6000, heldMb: 0, needMb: 8192, floorMb: 4096, reserveMb: 4096 }, 0),
      'host memory: 6000 MB free, 8192 MB needed (4096 kept free for the host + 4096 for this step)',
    );
  });

  it('names the MB held for the small steps sharing the host', () => {
    const short = { kind: 'memory', freeMb: 7000, heldMb: 2048, needMb: 6144, floorMb: 4096, reserveMb: 2048 } as const;
    assert.equal(shortText(short, 1), 'host memory: 7000 MB free, 2048 MB held for it, 6144 MB needed (4096 kept free for the host + 2048 for this step)');
    assert.equal(shortText(short, 2), 'host memory: 7000 MB free, 2048 MB held for them, 6144 MB needed (4096 kept free for the host + 2048 for this step)');
  });

  it('names a floor scaled to a small host as an eighth of its RAM (T5676)', () => {
    assert.equal(
      shortText({ kind: 'memory', freeMb: 1900, heldMb: 0, needMb: 1920, floorMb: 896, reserveMb: 1024, floorOfHostMb: 7168 }, 0),
      'host memory: 1900 MB free, 1920 MB needed (896 kept free for the host (an eighth of its 7168 MB) + 1024 for this step)',
    );
  });

  it('names a need capped at half the host', () => {
    assert.equal(
      shortText({ kind: 'memory', freeMb: 5000, heldMb: 0, needMb: 6000, floorMb: 4096, reserveMb: 4096, hostMb: 12000 }, 0),
      "host memory: 5000 MB free, 6000 MB needed (half the host's 12000 MB)",
    );
  });

  it('names the commit charge, the reserve and the key that sets its percent', () => {
    assert.equal(
      shortText({ kind: 'commit', usedMb: 30000, limitMb: 32000, maxPct: 92, reserveMb: 2048 }, 0),
      'host commit charge: 30000 of 32000 MB, 2048 MB more for this step would pass 92% (open.headroom.commitMaxPct)',
    );
  });

  it('names the limit the page files can grow to beside the limit now (T5622)', () => {
    assert.equal(
      shortText({ kind: 'commit', usedMb: 113_000, limitMb: 114_053, reachMb: 130_437, maxPct: 92, reserveMb: 7000 }, 0),
      'host commit charge: 113000 of 114053 MB (130437 MB the page files can grow to), 7000 MB more for this step would pass 92% (open.headroom.commitMaxPct)',
    );
  });

  it('counts the steps the held MB is for where no text before it names them (T8438)', () => {
    const short = { kind: 'memory', freeMb: 7000, heldMb: 2048, needMb: 6144, floorMb: 4096, reserveMb: 2048 } as const;
    const texts = [0, 1, 2].map((sharing) => shortText(short, sharing, 'counted'));
    const need = '6144 MB needed (4096 kept free for the host + 2048 for this step)';
    assert.deepEqual(texts, [
      `host memory: 7000 MB free, ${need}`,
      `host memory: 7000 MB free, 2048 MB held for 1 running step, ${need}`,
      `host memory: 7000 MB free, 2048 MB held for 2 running steps, ${need}`,
    ]);
  });

  it('names the MB held for the tabs still loading after the small steps\' (T2199)', () => {
    const loading = { tabs: 2, mb: 2500 };
    assert.equal(
      shortText({ kind: 'memory', freeMb: 7000, heldMb: 0, needMb: 6144, floorMb: 4096, reserveMb: 2048, loading }, 0),
      'host memory: 7000 MB free, 2500 MB held for 2 tabs still loading, 6144 MB needed (4096 kept free for the host + 2048 for this step)',
    );
    assert.equal(
      shortText({ kind: 'memory', freeMb: 9000, heldMb: 2048, needMb: 6144, floorMb: 4096, reserveMb: 2048, loading }, 1),
      'host memory: 9000 MB free, 2048 MB held for it, 2500 MB held for 2 tabs still loading, 6144 MB needed (4096 kept free for the host + 2048 for this step)',
    );
    assert.equal(
      shortText({ kind: 'commit', usedMb: 22_000, limitMb: 32_000, maxPct: 92, reserveMb: 4096, loading: { tabs: 1, mb: 3000 } }, 0),
      'host commit charge: 22000 of 32000 MB, 3000 MB held for 1 tab still loading and 4096 MB more for this step would pass 92% (open.headroom.commitMaxPct)',
    );
  });

  it('counts tabs in words', () => {
    assert.equal(tabsText(1), '1 tab');
    assert.equal(tabsText(3), '3 tabs');
  });

  it('names where the step\'s MB came from when its need says, except for a need capped at half the host (T2209)', () => {
    const basis = 'learned from 2 runs';
    assert.equal(
      shortText({ kind: 'memory', freeMb: 10_000, heldMb: 0, needMb: 11_596, floorMb: 4096, reserveMb: 7500, basis }, 0),
      'host memory: 10000 MB free, 11596 MB needed (4096 kept free for the host + 7500 for this step, learned from 2 runs)',
    );
    assert.equal(
      shortText({ kind: 'commit', usedMb: 30000, limitMb: 32000, maxPct: 92, reserveMb: 2048, basis }, 0),
      'host commit charge: 30000 of 32000 MB, 2048 MB more for this step (learned from 2 runs) would pass 92% (open.headroom.commitMaxPct)',
    );
    assert.equal(
      shortText({ kind: 'memory', freeMb: 5000, heldMb: 0, needMb: 6000, floorMb: 4096, reserveMb: 7500, hostMb: 12000, basis }, 0),
      "host memory: 5000 MB free, 6000 MB needed (half the host's 12000 MB)",
    );
  });
});

describe('MemoryGate.judgeFree and judgeCommit (T8438)', () => {
  it('judge numbers read before, with no read of free memory, of the commit charge or of the tabs', () => {
    const memory = new CountingMemory().readsFree(1);
    const clock = new FakeClock();
    const gate = new MemoryGate(memory, clock.sleep, CONFIG, async () => assert.fail('the caller reads the tabs'));
    assert.equal(gate.judgeFree(6144, 2048, 0, []), undefined, '4096 kept free and 2048 for the step fit exactly');
    assert.deepEqual(gate.judgeFree(6144, 2048, 1, []), { kind: 'memory', freeMb: 6144, heldMb: 1, needMb: 6144, floorMb: 4096, reserveMb: 2048 });
    assert.equal(gate.judgeCommit({ usedMb: 27_392, limitMb: 32_000 }, 2048, []), undefined, '29440 MB is 92% of 32000 MB exactly');
    assert.deepEqual(gate.judgeCommit({ usedMb: 27_392, limitMb: 32_000 }, 2049, []), { kind: 'commit', usedMb: 27_392, limitMb: 32_000, maxPct: 92, reserveMb: 2049 });
    assert.equal(gate.judgeCommit(undefined, 2048, []), undefined, 'a host that gives no charge has room');
    assert.equal(memory.freeMb(), 1, 'the queued read is still there');
    assert.equal(memory.commitReads, 0);
    assert.deepEqual(clock.sleeps, []);
  });

  it('count the tabs they are given, which the gate reads for its caller (T2199)', async () => {
    const { gate } = gateOf(new CountingMemory(), CONFIG, TWO_TABS);
    const charge: CommitCharge = { usedMb: 24_000, limitMb: 32_000 };
    assert.deepEqual([gate.judgeFree(8000, 2048, 0, []), gate.judgeCommit(charge, 2048, [])], [undefined, undefined]);
    const tabs = await gate.loading();
    assert.deepEqual(gate.judgeFree(8000, 2048, 0, tabs)?.loading, { tabs: 2, mb: 2500 });
    assert.deepEqual(gate.judgeCommit(charge, 2048, tabs)?.loading, { tabs: 2, mb: 5000 });
  });
});
