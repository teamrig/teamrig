import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { openKit } from '../../src/cli/kit.ts';
import { lineFrontPath, LineFrontStore } from '../../src/delivery/line-front-store.ts';
import { MemoryFiles } from '../../src/testing/memory-files.ts';
import { fileTicketStore, frontTaskOf, landingDirOf, type LandingTurn, landingTurn, parseTicket, signalAlive, type Ticket, type TicketStore, TURN_TIMES, type TurnAsk, type TurnClock, type TurnTimes } from './landing-turn.ts';

const TIMES: TurnTimes = { pollMs: 1000, staleMs: 10_000, timeoutMs: 60_000 };

interface FakeLine {
  store: TicketStore;
  tickets: Map<number, Ticket>;
  clock: TurnClock & { slept: number[]; at(ms: number, run: () => void): void };
}

/** Tickets in memory, and a clock whose sleep moves time on and runs what was due by then. */
function fakeLine(start = 1_000_000): FakeLine {
  const tickets = new Map<number, Ticket>();
  let now = start;
  const slept: number[] = [];
  const due: { ms: number; run: () => void }[] = [];
  return {
    tickets,
    store: {
      list: () => [...tickets.values()],
      write: ticket => tickets.set(ticket.pid, ticket),
      remove: pid => tickets.delete(pid),
    },
    clock: {
      slept,
      now: () => now,
      sleep: ms => {
        slept.push(ms);
        now += ms;
        for (const event of due.filter(item => item.ms <= now)) {
          due.splice(due.indexOf(event), 1);
          event.run();
        }
        return Promise.resolve();
      },
      at: (ms, run) => due.push({ ms: start + ms, run }),
    },
  };
}

const alive = (pids: ReadonlySet<number>) => (pid: number): boolean => pids.has(pid);

/** A merge that asked for the turn when it started and waits for it. */
const ready = (pid: number, startedAt: number, beatAt: number): Ticket => ({ pid, startedAt, beatAt, readyAt: startedAt, headAt: null, turnAt: null, task: null });

/** A merge still waiting on its checks. */
const inChecks = (pid: number, startedAt: number, beatAt: number): Ticket => ({ pid, startedAt, beatAt, readyAt: null, headAt: null, turnAt: null, task: null });

/** A merge that took the turn when it started and has proven its current head since `headAt`. */
const holder = (pid: number, startedAt: number, beatAt: number, headAt: number): Ticket => ({ ...ready(pid, startedAt, beatAt), headAt, turnAt: startedAt });

/** The `current` answer of a merge main moved past, and of one whose head holds main. */
const behind: TurnAsk = { task: null, current: () => false };
const current: TurnAsk = { task: null, current: () => true };

/** A line with no task at its front. */
const noFront = (): Promise<string | null> => Promise.resolve(null);

test('a merge takes its place in line when it starts, not ready, and leaves it as it ends', () => {
  const line = fakeLine();
  const turn = landingTurn({ store: line.store, pid: 7, pidAlive: alive(new Set([7])), frontTask: noFront, clock: line.clock }, TIMES);
  assert.deepEqual(line.tickets.get(7), inChecks(7, 1_000_000, 1_000_000));
  turn.end();
  assert.equal(line.tickets.size, 0);
});

test('a turn that ended stays out of the line: a later beat writes no ticket, and the next merge takes the turn at once (T8347)', async () => {
  const line = fakeLine();
  const join = (pid: number): LandingTurn => landingTurn({ store: line.store, pid, pidAlive: () => true, frontTask: noFront, clock: line.clock }, TIMES);
  const landed = join(7);
  await landed.wait(() => undefined, current);
  landed.end();
  landed.beat();
  assert.equal(line.tickets.has(7), false);
  const next = join(9);
  await next.wait(() => undefined, behind);
  assert.deepEqual(line.clock.slept, []);
  assert.equal(next.held(), true);
});

test('a ticket the first end could not remove is removed by the next one, as the process exits (T8347)', () => {
  const line = fakeLine();
  let locked = true;
  const store: TicketStore = {
    ...line.store,
    remove: pid => {
      if (locked) throw new Error('EPERM: unlink');
      line.store.remove(pid);
    },
  };
  const turn = landingTurn({ store, pid: 7, pidAlive: alive(new Set([7])), frontTask: noFront, clock: line.clock }, TIMES);
  turn.end();
  assert.equal(line.tickets.has(7), true);
  locked = false;
  turn.end();
  assert.equal(line.tickets.has(7), false);
});

test('with no older merge in line it goes on at once and says nothing', async () => {
  const line = fakeLine();
  line.tickets.set(9, ready(9, 2_000_000, 2_000_000));
  const turn = landingTurn({ store: line.store, pid: 7, pidAlive: alive(new Set([7, 9])), frontTask: noFront, clock: line.clock }, TIMES);
  const said: string[] = [];
  await turn.wait(line => said.push(line), behind);
  assert.deepEqual(said, []);
  assert.deepEqual(line.clock.slept, []);
  assert.equal(line.tickets.has(9), true, 'a newer merge keeps its ticket');
});

test('waits while an older live merge is in line, then goes on once its ticket is gone (T4196)', async () => {
  const line = fakeLine();
  line.tickets.set(5, ready(5, 999_000, 999_000));
  const pids = new Set([5, 7]);
  const turn = landingTurn({ store: line.store, pid: 7, pidAlive: alive(pids), frontTask: noFront, clock: line.clock }, TIMES);
  // The older merge beats while it waits on its checks, then lands and leaves the line.
  line.clock.at(1000, () => line.tickets.set(5, ready(5, 999_000, 1_001_000)));
  line.clock.at(3000, () => line.tickets.delete(5));
  const said: string[] = [];
  await turn.wait(text => said.push(text), behind);
  assert.deepEqual(line.clock.slept, [1000, 1000, 1000]);
  assert.deepEqual(said, [
    'waiting for the landing turn behind 1 merge(s): pid 5 started 00:16:39 UTC',
    'has the landing turn after 3 s',
  ]);
  assert.equal(line.tickets.get(7)?.beatAt, 1_003_000, 'it beats each look');
});

test('an older ticket whose process ended frees the turn at once and is removed', async () => {
  const line = fakeLine();
  line.tickets.set(5, ready(5, 999_000, 1_000_000));
  const turn = landingTurn({ store: line.store, pid: 7, pidAlive: alive(new Set([7])), frontTask: noFront, clock: line.clock }, TIMES);
  await turn.wait(() => undefined, behind);
  assert.deepEqual(line.clock.slept, []);
  assert.equal(line.tickets.has(5), false);
});

test("an older ticket past its heartbeat's stale time is not waited on, though a process holds its id (Windows reuses ids)", async () => {
  const line = fakeLine();
  line.tickets.set(5, ready(5, 900_000, 1_000_000 - TIMES.staleMs - 1));
  const turn = landingTurn({ store: line.store, pid: 7, pidAlive: alive(new Set([5, 7])), frontTask: noFront, clock: line.clock }, TIMES);
  await turn.wait(() => undefined, behind);
  assert.deepEqual(line.clock.slept, []);
  assert.equal(line.tickets.has(5), false);
});

test('two merges started at the same ms land in pid order', async () => {
  const line = fakeLine();
  line.tickets.set(9, ready(9, 1_000_000, 1_000_000));
  line.tickets.set(3, ready(3, 1_000_000, 1_000_000));
  const turn = landingTurn({ store: line.store, pid: 7, pidAlive: alive(new Set([3, 7, 9])), frontTask: noFront, clock: line.clock }, TIMES);
  line.clock.at(1000, () => line.tickets.delete(3));
  const said: string[] = [];
  await turn.wait(text => said.push(text), behind);
  assert.match(said[0] ?? '', /: pid 3 started/);
  assert.deepEqual(line.clock.slept, [1000]);
});

test('names the older merges again only when they change', async () => {
  const line = fakeLine();
  line.tickets.set(4, ready(4, 998_000, 1_000_000));
  line.tickets.set(5, ready(5, 999_000, 1_000_000));
  const turn = landingTurn({ store: line.store, pid: 7, pidAlive: alive(new Set([4, 5, 7])), frontTask: noFront, clock: line.clock }, TIMES);
  line.clock.at(2000, () => line.tickets.delete(4));
  line.clock.at(4000, () => line.tickets.delete(5));
  const said: string[] = [];
  await turn.wait(text => said.push(text), behind);
  assert.equal(said.length, 3);
  assert.match(said[0] ?? '', /behind 2 merge\(s\).*pid 4.*pid 5/);
  assert.match(said[1] ?? '', /behind 1 merge\(s\).*pid 5/);
});

test('takes the turn from a merge that held it on one head past the time out, saying so', async () => {
  const line = fakeLine();
  const turn = landingTurn({ store: line.store, pid: 7, pidAlive: () => true, frontTask: noFront, clock: line.clock }, TIMES);
  // The holder keeps beating on the head it began proving at 999_000 and never lands.
  for (let ms = 0; ms <= TIMES.timeoutMs; ms += TIMES.pollMs) line.clock.at(ms, () => line.tickets.set(5, holder(5, 999_000, 1_000_000 + ms, 999_000)));
  line.tickets.set(5, holder(5, 999_000, 1_000_000, 999_000));
  const said: string[] = [];
  await turn.wait(text => said.push(text), behind);
  assert.equal(line.clock.slept.length, TIMES.timeoutMs / TIMES.pollMs - 1, 'until its head proof is a time out old, not this wait');
  assert.deepEqual(said, [
    'waiting for the landing turn, held by pid 5 started 00:16:39 UTC',
    'took the landing turn from a merge past 1 min on one head (pid 5 on one head for 1 min)',
    'has the landing turn after 59 s',
  ]);
});

test('a holder stuck on one head when the wait starts holds nothing', async () => {
  const line = fakeLine();
  line.tickets.set(5, holder(5, 900_000, 1_000_000, 1_000_000 - TIMES.timeoutMs));
  const turn = landingTurn({ store: line.store, pid: 7, pidAlive: () => true, frontTask: noFront, clock: line.clock }, TIMES);
  const said: string[] = [];
  await turn.wait(text => said.push(text), behind);
  assert.deepEqual(line.clock.slept, []);
  assert.deepEqual(said, ['took the landing turn from a merge past 1 min on one head (pid 5 on one head for 1 min)']);
});

test('an older merge that only waits for the turn stays ahead with no time bound (T8332)', async () => {
  const line = fakeLine();
  const until = 3 * TIMES.timeoutMs;
  line.tickets.set(5, ready(5, 999_000, 1_000_000));
  for (let ms = 0; ms < until; ms += TIMES.pollMs) line.clock.at(ms, () => line.tickets.set(5, ready(5, 999_000, 1_000_000 + ms)));
  line.clock.at(until, () => line.tickets.delete(5));
  const turn = landingTurn({ store: line.store, pid: 7, pidAlive: () => true, frontTask: noFront, clock: line.clock }, TIMES);
  await turn.wait(() => undefined, behind);
  assert.equal(line.clock.slept.length, until / TIMES.pollMs);
});

test('a CI run of 45 min keeps the turn, and one head proven for 2 h gives it up (T8332)', async () => {
  const provenFor = async (minutes: number): Promise<number[]> => {
    const line = fakeLine(100_000_000);
    const since = 100_000_000 - minutes * 60_000;
    line.tickets.set(5, holder(5, since, 100_000_000, since));
    line.clock.at(TURN_TIMES.pollMs, () => line.tickets.delete(5));
    const turn = landingTurn({ store: line.store, pid: 7, pidAlive: () => true, frontTask: noFront, clock: line.clock });
    await turn.wait(() => undefined, behind);
    return line.clock.slept;
  };
  assert.deepEqual(await provenFor(45), [TURN_TIMES.pollMs]);
  assert.deepEqual(await provenFor(120), []);
});

test("a holder's catch-up keeps the turn past the time out, until it lands (T5056)", async () => {
  const line = fakeLine();
  // Main moved past it: it catches up at 30 s and again at 80 s, each a fresh proof, and lands at 110 s.
  line.tickets.set(5, holder(5, 999_000, 1_000_000, 999_000));
  for (let ms = 0; ms < 110_000; ms += TIMES.pollMs) {
    const headAt = ms < 30_000 ? 999_000 : ms < 80_000 ? 1_030_000 : 1_080_000;
    line.clock.at(ms, () => line.tickets.set(5, holder(5, 999_000, 1_000_000 + ms, headAt)));
  }
  line.clock.at(110_000, () => line.tickets.delete(5));
  const turn = landingTurn({ store: line.store, pid: 7, pidAlive: () => true, frontTask: noFront, clock: line.clock }, TIMES);
  const said: string[] = [];
  await turn.wait(text => said.push(text), behind);
  assert.equal(line.clock.slept.length, 110, 'it waited past its own time out of 60 s');
  assert.equal(said.at(-1), 'has the landing turn after 110 s');
});

test('proving marks a new head on the ticket, its ready time kept', async () => {
  const line = fakeLine();
  const turn = landingTurn({ store: line.store, pid: 7, pidAlive: alive(new Set([7])), frontTask: noFront, clock: line.clock }, TIMES);
  turn.proving();
  assert.equal(line.tickets.get(7)?.headAt, 1_000_000);
  await turn.wait(() => undefined, behind);
  await line.clock.sleep(5000);
  turn.proving();
  assert.deepEqual(line.tickets.get(7), { pid: 7, startedAt: 1_000_000, beatAt: 1_005_000, readyAt: 1_000_000, headAt: 1_005_000, turnAt: 1_000_000, task: null });
});

/** A merge, pid 5, that took the turn at 0 s and stepped aside at 1 s; `join` starts another merge now. */
async function asideLine(): Promise<{ readonly line: FakeLine; readonly aside: LandingTurn; readonly join: (pid: number) => LandingTurn }> {
  const line = fakeLine();
  const join = (pid: number): LandingTurn => landingTurn({ store: line.store, pid, pidAlive: () => true, frontTask: noFront, clock: line.clock }, TIMES);
  const aside = join(5);
  await aside.wait(() => undefined, behind);
  await line.clock.sleep(1000);
  aside.stepAside();
  line.clock.slept.length = 0;
  return { line, aside, join };
}

test('a merge current with main lands past a holder that is aside, its beats included, which then waits for it (T8230)', async () => {
  const { line, aside, join } = await asideLine();
  const newer = join(7);
  aside.beat();
  assert.equal(line.tickets.get(5)?.readyAt, null, 'a beat while aside keeps it aside');
  await newer.wait(() => undefined, current);
  assert.deepEqual(line.clock.slept, [], 'the newer merge lands at once');

  await line.clock.sleep(1000);
  aside.stepIn();
  assert.equal(aside.held(), false, 'the newer merge took the turn meanwhile');
  assert.equal(newer.held(), true);
  line.clock.at(4000, () => newer.end());
  await aside.wait(() => undefined, behind);
  assert.deepEqual(line.clock.slept, [1000, 1000, 1000]);
  assert.equal(aside.held(), true, 'it takes the turn again once that merge landed');
});

test('a merge that must catch up waits for an older holder that is aside, which steps in on a fresh head and keeps the turn (T8332)', async () => {
  const { line, aside, join } = await asideLine();
  const newer = join(7);
  line.clock.at(3000, () => aside.stepIn());
  line.clock.at(5000, () => aside.end());
  const said: string[] = [];
  await newer.wait(text => said.push(text), behind);
  assert.deepEqual(line.clock.slept, [1000, 1000, 1000, 1000]);
  assert.match(said[0] ?? '', /behind 1 merge\(s\): pid 5/);
  assert.match(said[1] ?? '', /held by pid 5/);
});

test('a merge that stepped in keeps the turn no one took, its head counted from then (T8230)', async () => {
  const { line, aside } = await asideLine();
  aside.stepIn();
  assert.deepEqual(line.tickets.get(5), { pid: 5, startedAt: 1_000_000, beatAt: 1_001_000, readyAt: 1_000_000, headAt: 1_001_000, turnAt: 1_001_000, task: null });
  assert.equal(aside.held(), true);
});

test('an older merge takes the turn from a holder that is aside, though it must catch up (T8332)', async () => {
  const line = fakeLine();
  const join = (pid: number): LandingTurn => landingTurn({ store: line.store, pid, pidAlive: () => true, frontTask: noFront, clock: line.clock }, TIMES);
  // It was in its checks when the newer merge took the turn.
  const older = join(9);
  await line.clock.sleep(1000);
  const aside = join(5);
  await aside.wait(() => undefined, behind);
  aside.stepAside();
  line.clock.slept.length = 0;
  await older.wait(() => undefined, behind);
  assert.deepEqual(line.clock.slept, []);
  await line.clock.sleep(1000);
  aside.stepIn();
  assert.equal(aside.held(), false);
});

test('a merge current with main goes past waiting merges, never past a holder, and main is not read meanwhile (T8332)', async () => {
  const line = fakeLine();
  line.tickets.set(4, holder(4, 998_000, 1_000_000, 998_000));
  line.tickets.set(5, ready(5, 999_000, 1_000_000));
  line.clock.at(2000, () => line.tickets.delete(4));
  const turn = landingTurn({ store: line.store, pid: 7, pidAlive: () => true, frontTask: noFront, clock: line.clock }, TIMES);
  let reads = 0;
  await turn.wait(
    () => undefined,
    {
      task: null,
      current: () => {
        reads += 1;
        return true;
      },
    },
  );
  assert.deepEqual(line.clock.slept, [1000, 1000]);
  assert.equal(reads, 1);
  assert.equal(line.tickets.has(5), true, 'the older one still waits');
});

test('of two merges that take the turn at once the later gives way (T8332)', async () => {
  const line = fakeLine();
  let raced = false;
  // Pid 5's claim lands between this merge's look at the line and its own claim.
  const store: TicketStore = {
    ...line.store,
    write: ticket => {
      if (ticket.turnAt !== null && !raced) {
        raced = true;
        line.tickets.set(5, { ...holder(5, 999_000, 1_000_000, 999_000), turnAt: 999_999 });
      }
      line.store.write(ticket);
    },
  };
  const turn = landingTurn({ store, pid: 7, pidAlive: () => true, frontTask: noFront, clock: line.clock }, TIMES);
  line.clock.at(1000, () => {
    assert.equal(line.tickets.get(7)?.turnAt, null, 'the claim is given up');
    line.tickets.delete(5);
  });
  await turn.wait(() => undefined, behind);
  assert.deepEqual(line.clock.slept, [1000]);
  assert.equal(turn.held(), true);
});

describe('the task at the front of the line (T8332)', () => {
  /** Merge 7 of task T7, asking behind an older merge 5 of task T5 that `older` gives; `front` answers each look. */
  const asking = async (line: FakeLine, front: () => Promise<string | null>): Promise<string[]> => {
    const turn = landingTurn({ store: line.store, pid: 7, pidAlive: () => true, frontTask: front, clock: line.clock }, TIMES);
    const said: string[] = [];
    await turn.wait(text => said.push(text), { task: 'T7', current: () => false });
    assert.equal(turn.held(), true);
    assert.equal(line.tickets.get(7)?.task, 'T7');
    return said;
  };
  const waiting: Ticket = { ...ready(5, 999_000, 1_000_000), task: 'T5' };

  it('goes before an older merge that waits, also when it is put there while both wait', async () => {
    const line = fakeLine();
    line.tickets.set(5, waiting);
    await asking(line, () => Promise.resolve('T7'));
    assert.deepEqual(line.clock.slept, []);

    const later = fakeLine();
    later.tickets.set(5, waiting);
    let front: string | null = null;
    later.clock.at(2000, () => {
      front = 'T7';
    });
    await asking(later, () => Promise.resolve(front));
    assert.deepEqual(later.clock.slept, [1000, 1000]);
  });

  it('holds back an older merge of another task', async () => {
    const line = fakeLine();
    line.tickets.set(9, { ...ready(9, 2_000_000, 1_000_000), task: 'T9' });
    line.clock.at(1000, () => line.tickets.delete(9));
    const said = await asking(line, () => Promise.resolve('T9'));
    assert.deepEqual(line.clock.slept, [1000]);
    assert.match(said[0] ?? '', /behind 1 merge\(s\): pid 9/);
  });

  it('takes no turn from a holder in its CI run, and takes it from one that is aside', async () => {
    const line = fakeLine();
    line.tickets.set(5, { ...holder(5, 999_000, 1_000_000, 999_000), task: 'T5' });
    line.clock.at(2000, () => line.tickets.delete(5));
    await asking(line, () => Promise.resolve('T7'));
    assert.deepEqual(line.clock.slept, [1000, 1000]);

    const away = fakeLine();
    away.tickets.set(5, { ...holder(5, 999_000, 1_000_000, 999_000), readyAt: null, task: 'T5' });
    await asking(away, () => Promise.resolve('T7'));
    assert.deepEqual(away.clock.slept, []);
  });

  it('that cannot be read leaves the line oldest first', async () => {
    const line = fakeLine();
    line.tickets.set(5, waiting);
    line.clock.at(1000, () => line.tickets.delete(5));
    await asking(line, () => Promise.reject(new Error('EACCES')));
    assert.deepEqual(line.clock.slept, [1000]);
  });

  it('is read from the state folder of the team the environment names', async () => {
    const files = new MemoryFiles();
    const reader = { env: { TEAMRIG_HOME: '/kit', TEAMRIG_TEAM: 'app' }, userHome: '/u', files, clock: { now: () => 0 } };
    assert.equal(await frontTaskOf(reader), null, 'none put there');
    const { paths } = await openKit(reader, 'app');
    await new LineFrontStore(files, lineFrontPath(paths.state)).put({ task: 'T7', at: '2026-12-29T04:00:00.000Z', by: 'lead' });
    assert.equal(await frontTaskOf(reader), 'T7');
    assert.equal(await frontTaskOf({ ...reader, env: { TEAMRIG_HOME: '/kit' } }), null, 'no team named');
  });
});

/** A clock shared by merges that run side by side: `run` moves time to the earliest sleeper until all of them ended. */
function sharedClock(): { readonly clock: TurnClock; readonly run: (merges: readonly Promise<void>[]) => Promise<void> } {
  let now = 0;
  const sleepers: { readonly at: number; readonly wake: () => void }[] = [];
  return {
    clock: { now: () => now, sleep: ms => new Promise(wake => sleepers.push({ at: now + ms, wake })) },
    run: async merges => {
      for (;;) {
        await setImmediate();
        const next = sleepers.reduce<(typeof sleepers)[number] | null>((first, one) => (first === null || one.at < first.at ? one : first), null);
        if (next === null) break;
        sleepers.splice(sleepers.indexOf(next), 1);
        now = next.at;
        next.wake();
      }
      await Promise.all(merges);
    },
  };
}

test('ten ready merges land one at a time, one CI run at once and at most two catch-ups each, a CI run of 45 min (T8332)', async () => {
  const tickets = new Map<number, Ticket>();
  const store: TicketStore = { list: () => [...tickets.values()], write: ticket => tickets.set(ticket.pid, ticket), remove: pid => tickets.delete(pid) };
  const { clock, run } = sharedClock();
  let main = 0;
  let running = 0;
  let mostRunning = 0;
  const landed: number[] = [];
  const catchUps = new Map<number, number>();
  const merge = async (pid: number): Promise<void> => {
    const turn = landingTurn({ store, pid, pidAlive: () => true, frontTask: noFront, clock });
    let base = main;
    for (;;) {
      await turn.wait(
        () => undefined,
        { task: null, current: () => base === main },
      );
      if (base === main) break;
      base = main;
      catchUps.set(pid, (catchUps.get(pid) ?? 0) + 1);
      turn.proving();
      running += 1;
      mostRunning = Math.max(mostRunning, running);
      for (let minutes = 0; minutes < 45; minutes += 5) {
        await clock.sleep(5 * 60_000);
        turn.beat();
      }
      running -= 1;
    }
    main += 1;
    landed.push(pid);
    turn.end();
  };
  const pids = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  await run(pids.map(merge));
  assert.deepEqual(landed, pids, 'oldest first');
  assert.equal(mostRunning, 1);
  assert.ok(Math.max(...catchUps.values()) <= 2, JSON.stringify([...catchUps]));
});

test('a merge that was never ready is not made ready by stepping aside and in (T8230)', () => {
  const line = fakeLine();
  const turn = landingTurn({ store: line.store, pid: 7, pidAlive: alive(new Set([7])), frontTask: noFront, clock: line.clock }, TIMES);
  turn.stepAside();
  turn.stepIn();
  assert.equal(line.tickets.get(7)?.readyAt, null);
});

test('a store that cannot write or remove never stops the merge', async () => {
  const line = fakeLine();
  line.tickets.set(5, ready(5, 999_000, 1_000_000));
  const broken: TicketStore = {
    list: line.store.list,
    write: () => {
      throw new Error('EPERM: rename');
    },
    remove: () => {
      throw new Error('EPERM: unlink');
    },
  };
  const turn = landingTurn({ store: broken, pid: 7, pidAlive: alive(new Set([7])), frontTask: noFront, clock: line.clock }, TIMES);
  await turn.wait(() => undefined, behind);
  turn.beat();
  turn.end();
  assert.deepEqual(line.clock.slept, []);
});

test('an older merge still waiting on its checks does not hold a merge whose checks passed (T4196)', async () => {
  const line = fakeLine();
  line.tickets.set(4, inChecks(4, 998_000, 1_000_000));
  line.tickets.set(5, inChecks(5, 999_000, 1_000_000));
  const turn = landingTurn({ store: line.store, pid: 7, pidAlive: alive(new Set([4, 5, 7])), frontTask: noFront, clock: line.clock }, TIMES);
  const said: string[] = [];
  await turn.wait(text => said.push(text), behind);
  assert.deepEqual(line.clock.slept, [], 'it lands at once');
  assert.deepEqual(said, []);
  assert.equal(line.tickets.has(4) && line.tickets.has(5), true, 'a live merge in its checks keeps its ticket');
});

test('an older merge that turns ready while a newer one waits holds it until it lands', async () => {
  const line = fakeLine();
  line.tickets.set(4, ready(4, 998_000, 1_000_000));
  line.tickets.set(5, inChecks(5, 999_000, 1_000_000));
  const turn = landingTurn({ store: line.store, pid: 7, pidAlive: alive(new Set([4, 5, 7])), frontTask: noFront, clock: line.clock }, TIMES);
  line.clock.at(1000, () => line.tickets.set(5, { ...inChecks(5, 999_000, 1_001_000), readyAt: 1_001_000 }));
  line.clock.at(2000, () => line.tickets.delete(4));
  line.clock.at(3000, () => line.tickets.delete(5));
  const said: string[] = [];
  await turn.wait(text => said.push(text), behind);
  assert.deepEqual(line.clock.slept, [1000, 1000, 1000]);
  assert.match(said[0] ?? '', /behind 1 merge\(s\).*pid 4 started/);
  assert.match(said[1] ?? '', /behind 2 merge\(s\).*pid 4.*pid 5/);
  assert.match(said[2] ?? '', /behind 1 merge\(s\).*pid 5 started/);
});

test('a merge turns ready as it first waits, and stays ready through its catch-ups', async () => {
  const line = fakeLine();
  const turn = landingTurn({ store: line.store, pid: 7, pidAlive: alive(new Set([7])), frontTask: noFront, clock: line.clock }, TIMES);
  await line.clock.sleep(5000);
  await turn.wait(() => undefined, behind);
  assert.equal(line.tickets.get(7)?.readyAt, 1_005_000);
  // Main moved: its catch-up runs its checks again, beating meanwhile, and waits again once they pass.
  await line.clock.sleep(60_000);
  turn.beat();
  assert.equal(line.tickets.get(7)?.readyAt, 1_005_000, 'a beat in the catch-up keeps it ready');
  await turn.wait(() => undefined, behind);
  assert.equal(line.tickets.get(7)?.readyAt, 1_005_000, 'it keeps its first ready time');
});

test('parseTicket reads a written ticket, one written before readyAt as not ready, and refuses a torn or foreign one', () => {
  assert.deepEqual(parseTicket('{"pid":5,"startedAt":1,"beatAt":2,"readyAt":1}'), ready(5, 1, 2));
  assert.deepEqual(parseTicket('{"pid":5,"startedAt":1,"beatAt":2,"readyAt":null}'), inChecks(5, 1, 2));
  assert.deepEqual(parseTicket('{"pid":5,"startedAt":1,"beatAt":2}'), inChecks(5, 1, 2));
  assert.equal(parseTicket('{"pid":5,"startedAt":1,"beatAt":2,"readyAt":"1"}'), null);
  assert.deepEqual(parseTicket('{"pid":5,"startedAt":1,"beatAt":2,"readyAt":1,"headAt":3}'), { ...ready(5, 1, 2), headAt: 3 });
  assert.equal(parseTicket('{"pid":5,"startedAt":1,"beatAt":2,"readyAt":1,"headAt":"3"}'), null);
  assert.deepEqual(parseTicket('{"pid":5,"startedAt":1,"beatAt":2,"readyAt":1,"headAt":3,"turnAt":1}'), holder(5, 1, 2, 3));
  assert.equal(parseTicket('{"pid":5,"startedAt":1,"beatAt":2,"readyAt":1,"turnAt":"1"}'), null);
  assert.deepEqual(parseTicket('{"pid":5,"startedAt":1,"beatAt":2,"readyAt":1,"task":"T5"}'), { ...ready(5, 1, 2), task: 'T5' });
  assert.equal(parseTicket('{"pid":5,"startedAt":1,"beatAt":2,"readyAt":1,"task":5}'), null);
  assert.equal(parseTicket('{"pid":5,"startedAt":1'), null);
  assert.equal(parseTicket('{"pid":"5","startedAt":1,"beatAt":2}'), null);
  assert.equal(parseTicket('[1,2]'), null);
});

test('the file store writes, lists and removes tickets, skipping files that are not one', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-'));
  try {
    const dir = join(root, 'ship-landing');
    const store = fileTicketStore(dir);
    assert.deepEqual(store.list(), [], 'no folder yet is an empty line');
    store.write(ready(5, 1, 2));
    store.write(ready(5, 1, 3));
    writeFileSync(join(dir, '6.json'), '{"pid":6');
    writeFileSync(join(dir, 'notes.txt'), 'x');
    assert.deepEqual(store.list(), [ready(5, 1, 3)]);
    assert.deepEqual(readdirSync(dir).sort(), ['5.json', '6.json', 'notes.txt'], 'a write leaves no part file');
    store.remove(5);
    store.remove(5);
    assert.deepEqual(store.list(), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the line sits in the git common dir, resolved against the repo dir when git answers a relative one', () => {
  const asked: string[][] = [];
  const git = (...args: string[]): string => {
    asked.push(args);
    return '../main/.git';
  };
  assert.equal(landingDirOf('/repos/wt', git).replaceAll('\\', '/').replace(/^[A-Z]:/, ''), '/repos/main/.git/ship-landing');
  assert.deepEqual(asked, [['rev-parse', '--git-common-dir']]);
});

test('signalAlive answers for this process and for an id no process holds', () => {
  assert.equal(signalAlive(process.pid), true);
  assert.equal(signalAlive(2 ** 31 - 2), false);
});
