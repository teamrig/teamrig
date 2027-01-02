import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeFolderSignals } from '../testing/fake-folder-signals.ts';
import { FakeHostCpu } from '../testing/fake-host-cpu.ts';
import { FakeHostMemory } from '../testing/fake-host-memory.ts';
import { FakeTimers } from '../testing/fake-timers.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { MemoryFiles, normalisePath } from '../testing/memory-files.ts';
import { WatchedFiles } from '../testing/watched-files.ts';
import type { HostShare, LockWaiter } from './host-lock.ts';
import { HostReadings } from './host-readings.ts';
import {
  LineKeeper,
  LOOK_GAP_MS,
  PID_CHECK_MS,
  SIGNAL_JOIN_MS,
  UNWATCHED_LOOK_MS,
  WHOLE_LOOK_MS,
  type Judgement,
  type KeptStep,
  type LineKeeperPorts,
  type StepOutcome,
} from './line-keeper.ts';
import { LineState, type LineTicket } from './line-state.ts';
import { stored } from './lock-records.ts';

const LOCK = join('state', 'host.lock');
const QUEUE = `${LOCK}.queue`;
const SHARED = `${LOCK}.shared`;
/** The file that guards a turn. */
const ADMIT = 'host.lock.admit';
const LATER = '2030-01-08T12:00:00.000Z';
const OWN_PID = 1;
const OTHER_PID = 2;

const ticketName = (id: string): string => `${String(Date.parse('2030-01-08T09:00:00Z')).padStart(15, '0')}-${id}.json`;
const ticketPath = (id: string): string => join(QUEUE, ticketName(id));
const sharePath = (id: string): string => join(SHARED, `${id}.json`);

function ticket(id: string, over: Partial<LockWaiter> = {}): LockWaiter {
  return { id, pid: OWN_PID, session: 'po', purpose: 'test', arrivedAt: '2030-01-08T09:00:00.000Z', expiresAt: LATER, ...over };
}

function share(id: string, over: Partial<HostShare> = {}): HostShare {
  return { id, pid: OTHER_PID, session: 'po', purpose: 'test', acquiredAt: '2030-01-08T09:30:00.000Z', expiresAt: LATER, reserveMb: 100, ...over };
}

type Readings = LineKeeperPorts<LineTicket[]>['readings'];

interface WorldOptions {
  /** The memory all shares together may take. */
  readonly roomMb?: number;
  readonly canWatch?: (folder: string) => boolean;
  readonly readings?: (clock: FakeClock, timers: FakeTimers) => Readings;
}

const NO_READINGS: Readings = {
  dueInMs: () => 0,
  take: () => Promise.reject(new Error('no step here waits on a reading')),
};

/** One process with its keeper, over a line in memory. The ordered line is the tickets as they arrived. */
class World {
  readonly clock = new FakeClock('2030-01-08T10:00:00Z');
  readonly memory = new MemoryFiles({}, this.clock);
  readonly faulty = new FaultyFiles(this.memory);
  readonly files = new WatchedFiles(this.faulty);
  readonly timers = new FakeTimers(this.clock);
  readonly signals: FakeFolderSignals;
  /** The processes that have ended. */
  readonly gone = new Set<number>();
  readonly line: LineState;
  readonly keeper: LineKeeper<LineTicket[]>;
  /** What happened to the steps, in order. */
  readonly events: string[] = [];
  /** Each time the line was put in order, and by which look. */
  readonly orders: string[] = [];
  readonly told: string[] = [];
  /** Runs while the line is put in order, the middle of a look. */
  whileOrdering: () => void = () => {};
  /** True while another process holds the file that guards a turn. */
  guarded = false;
  readonly roomMb: number;

  constructor({ roomMb = 0, canWatch, readings }: WorldOptions) {
    this.roomMb = roomMb;
    this.signals = new FakeFolderSignals(canWatch);
    const alive = (pid: number): boolean => !this.gone.has(pid);
    this.line = new LineState(LOCK, { files: this.files, clock: this.clock, alive });
    this.keeper = new LineKeeper({
      path: LOCK,
      beside: [ADMIT],
      line: this.line,
      signals: this.signals,
      timers: this.timers,
      clock: this.clock,
      alive,
      readings: readings?.(this.clock, this.timers) ?? NO_READINGS,
      order: async (look) => {
        this.orders.push(look);
        this.whileOrdering();
        return this.line.waiting();
      },
      tell: (text) => void this.told.push(text),
    });
  }

  /** How often the line was looked at: each look reads the lock file once, and so does a step taking its turn. */
  get looks(): number {
    return this.files.opened().filter((path) => path === normalisePath(LOCK)).length;
  }

  /** Keeps `step` and notes how its wait ends. */
  keep(step: ScriptedStep): void {
    this.keeper.keep(step).then(
      () => this.events.push(`${step.id} over`),
      (error: unknown) => this.events.push(`${step.id} ended: ${error instanceof Error ? error.message : String(error)}`),
    );
  }

  /** Another process removes the share `id`; told to the watches unless `silently`. */
  async endShare(id: string, silently: boolean = false): Promise<void> {
    await this.memory.remove(sharePath(id));
    if (!silently) {
      this.signals.change(SHARED, `${id}.json`);
    }
  }
}

interface StepOptions {
  readonly needMb?: number;
  readonly stop?: AbortSignal;
  /** Runs at the start of its turn. */
  readonly onTake?: () => void;
}

/** A step that starts once it is first in line and the host has room for it. */
class ScriptedStep implements KeptStep<LineTicket[]> {
  readonly id: string;
  readonly ticket: string;
  readonly stop: AbortSignal | undefined;
  /** Why it waited, each new cause once. */
  readonly causes: string[] = [];
  /** How often it tried to take its turn. */
  tries = 0;
  due = Number.POSITIVE_INFINITY;
  /** When the time it may wait is over. */
  deadline = Number.POSITIVE_INFINITY;
  protected readonly world: World;
  private readonly needMb: number;
  private readonly onTake: () => void;

  constructor(world: World, id: string, { needMb = 100, stop, onTake = () => {} }: StepOptions = {}) {
    this.world = world;
    this.id = id;
    this.ticket = ticketName(id);
    this.needMb = needMb;
    this.stop = stop;
    this.onTake = onTake;
  }

  judge(view: LineTicket[]): Judgement {
    return this.causeToWait(view) === undefined ? { kind: 'ready' } : { kind: 'waits', onReading: false };
  }

  async take(): Promise<StepOutcome> {
    this.tries += 1;
    this.onTake();
    const { line, guarded, events } = this.world;
    if (guarded) {
      return 'waits';
    }
    await line.refreshToTake(new Set([this.ticket]));
    if (this.judge(line.waiting()).kind === 'waits') {
      return 'waits';
    }
    await line.shares.add(`${this.id}.json`, share(this.id, { pid: OWN_PID, reserveMb: this.needMb, acquiredAt: new Date(this.world.clock.now()).toISOString() }));
    await line.tickets.drop(this.ticket);
    events.push(`${this.id} took`);
    return 'done';
  }

  async stillWaits(view: LineTicket[]): Promise<StepOutcome> {
    const cause = this.causeToWait(view) ?? 'refused';
    if (this.causes.at(-1) !== cause) {
      this.causes.push(cause);
    }
    return 'waits';
  }

  dueAt(): number {
    return this.due;
  }

  isPastDeadline(): boolean {
    return this.deadline <= this.world.clock.now();
  }

  async withdrawn(): Promise<void> {
    this.world.events.push(`${this.id} withdrawn`);
  }

  async quit(): Promise<void> {
    this.world.events.push(`${this.id} quit`);
    await this.world.line.tickets.drop(this.ticket);
  }

  protected causeToWait(view: LineTicket[]): string | undefined {
    const first = view[0]?.waiter.id;
    if (first !== this.id) {
      return `behind ${first}`;
    }
    const takenMb = this.world.line.sharing().reduce((sum, { reserveMb }) => sum + reserveMb, 0);
    return takenMb + this.needMb > this.world.roomMb ? 'no room' : undefined;
  }
}

/** A step that, once first and with room, needs a reading that shows the load of every step sharing the host. */
class HeavyStep extends ScriptedStep {
  private readonly readings: HostReadings;

  constructor(world: World, id: string, readings: HostReadings) {
    super(world, id);
    this.readings = readings;
  }

  override judge(view: LineTicket[]): Judgement {
    if (this.causeToWait(view) !== undefined) {
      return { kind: 'waits', onReading: false };
    }
    const { current } = this.readings;
    return current !== undefined && this.readings.servesHeavy(current, this.world.line.sharing()) ? { kind: 'ready' } : { kind: 'waits', onReading: true };
  }

  override async take(): Promise<StepOutcome> {
    const outcome = await super.take();
    if (outcome === 'done') {
      this.readings.letInHeavy(this.id);
    }
    return outcome;
  }
}

/** A step that only a reading of the host could let in. */
class ReadingStep extends ScriptedStep {
  override judge(): Judgement {
    return { kind: 'waits', onReading: true };
  }
}

/** A world whose line holds `tickets` and `shares` already, their stamps old enough to be trusted. */
async function world(
  options: WorldOptions & { readonly tickets?: readonly LockWaiter[]; readonly shares?: readonly HostShare[] },
): Promise<World> {
  const made = new World(options);
  for (const each of options.tickets ?? []) {
    await made.memory.write(ticketPath(each.id), stored(each));
  }
  for (const each of options.shares ?? []) {
    await made.memory.write(sharePath(each.id), stored(each));
  }
  made.clock.advance(2_000);
  return made;
}

/** A world where `b` and `c` are kept and wait, as another step's share `s` fills the host; its first looks are over. */
async function fullWorld(options: WorldOptions = {}) {
  const made = await world({ roomMb: 100, tickets: [ticket('b'), ticket('c')], shares: [share('s')], ...options });
  const b = new ScriptedStep(made, 'b');
  const c = new ScriptedStep(made, 'c');
  made.keep(b);
  made.keep(c);
  await made.timers.advance(1_000);
  made.orders.length = 0;
  return { made, b, c };
}

describe('LineKeeper: a line where nothing moves (T8438)', () => {
  it('looks whole each 30 s for 100 steps together, opening no ticket again, writing nothing and reading no load', async () => {
    const ids = Array.from({ length: 100 }, (_, index) => `w${String(index).padStart(3, '0')}`);
    const made = await world({ tickets: ids.map((id) => ticket(id)), shares: [share('s')] });
    const steps = ids.map((id) => new ScriptedStep(made, id));
    steps.forEach((step) => made.keep(step));
    await made.timers.advance(0);
    // The first step's look was running when the other 99 came, so they share the one after it.
    assert.deepEqual(made.orders, ['whole', 'change']);
    const opened = made.files.opened().length;
    await made.timers.advance(600_000);
    assert.deepEqual(made.orders, ['whole', 'change', ...Array.from({ length: 20 }, () => 'whole')]);
    const queue = normalisePath(QUEUE);
    assert.deepEqual(made.files.opened().slice(opened).filter((path) => path.startsWith(queue)), []);
    assert.deepEqual(made.files.written(), []);
    assert.deepEqual(steps.map(({ causes }) => causes), ids.map((_, index) => [index === 0 ? 'no room' : `behind ${ids[0]}`]));
    assert.deepEqual(made.events, []);
    assert.deepEqual(made.told, []);
  });

  it('finds a change no signal told of at the next whole look', async () => {
    const { made } = await fullWorld();
    await made.endShare('s', true);
    await made.timers.advance(WHOLE_LOOK_MS - 1_001);
    assert.deepEqual(made.events, []);
    await made.timers.advance(1);
    assert.deepEqual(made.events, ['b took', 'b over']);
  });

  it('looks whole each 2 s while a folder of the line cannot be watched', async () => {
    const { made } = await fullWorld({ canWatch: (folder) => folder !== SHARED });
    await made.endShare('s', true);
    await made.timers.advance(UNWATCHED_LOOK_MS - 1_001);
    assert.deepEqual(made.events, []);
    await made.timers.advance(1);
    assert.deepEqual(made.events, ['b took', 'b over']);
  });

  it('looks whole at once when the clock was set back', async () => {
    const { made } = await fullWorld();
    await made.endShare('s', true);
    made.clock.advance(-3_600_000);
    // The timer set before runs by a count of its own on a real host; here any signal stands in for it.
    made.signals.change(QUEUE, ticketName('b'));
    await made.timers.advance(0);
    assert.equal(made.orders[0], 'whole');
    assert.deepEqual(made.events, ['b took', 'b over']);
  });

  it('judges a step again at its own time', async () => {
    const { made, b } = await fullWorld();
    b.due = made.clock.now() + 5_000;
    made.signals.change(SHARED);
    await made.timers.advance(4_999);
    assert.deepEqual(made.orders, []);
    await made.timers.advance(1);
    b.due = Number.POSITIVE_INFINITY;
    assert.deepEqual(made.orders, ['change']);
  });
});

describe('LineKeeper: a change in the line (T8438)', () => {
  it('starts one step when a share goes', async () => {
    const { made, c } = await fullWorld();
    await made.endShare('s');
    await made.timers.advance(SIGNAL_JOIN_MS);
    assert.deepEqual(made.events, ['b took', 'b over']);
    // Once for the share that went, once more for the start, which moved the step behind it up.
    assert.deepEqual(made.orders, ['change', 'change']);
    assert.deepEqual(c.causes, ['behind b', 'no room']);
  });

  it('starts every step one end has room for', async () => {
    const made = await world({ roomMb: 200, tickets: [ticket('b'), ticket('c'), ticket('d')], shares: [share('s', { reserveMb: 200 })] });
    for (const id of ['b', 'c', 'd']) {
      made.keep(new ScriptedStep(made, id));
    }
    await made.timers.advance(1_000);
    await made.endShare('s');
    await made.timers.advance(SIGNAL_JOIN_MS);
    assert.deepEqual(made.events, ['b took', 'b over', 'c took', 'c over']);
  });

  it('puts nothing in order again for the signals of its own writes', async () => {
    const { made } = await fullWorld();
    await made.endShare('s');
    await made.timers.advance(SIGNAL_JOIN_MS);
    made.orders.length = 0;
    made.signals.change('state', ADMIT);
    made.signals.change(SHARED, 'b.json');
    made.signals.change(QUEUE, ticketName('b'));
    await made.timers.advance(1_000);
    assert.deepEqual(made.orders, []);
  });

  it('looks at most twice for 50 signals that come together', async () => {
    const { made } = await fullWorld();
    const before = made.looks;
    for (let index = 0; index < 50; index += 1) {
      await made.memory.write(ticketPath(`n${index}`), stored(ticket(`n${index}`, { pid: OTHER_PID })));
      made.signals.change(QUEUE, ticketName(`n${index}`));
      await made.timers.advance(5);
    }
    await made.timers.advance(LOOK_GAP_MS);
    assert.equal(made.looks - before, 2);
    assert.equal(made.line.waiting().length, 52);
  });

  it('does not look for a name in the folder of the lock that is not of the line', async () => {
    const { made } = await fullWorld();
    const before = made.looks;
    made.signals.change('state', 'register.json');
    // No step could start, so the file that guards a turn moves none either.
    made.signals.change('state', ADMIT);
    await made.timers.advance(900);
    assert.equal(made.looks, before);
  });

  it('lets a step refused under the guard file try again only once that file changes', async () => {
    const made = await world({ roomMb: 100, tickets: [ticket('b')] });
    made.guarded = true;
    const b = new ScriptedStep(made, 'b');
    made.keep(b);
    await made.timers.advance(1_000);
    const { tries } = b;
    await made.timers.advance(5_000);
    assert.equal(b.tries, tries);
    made.guarded = false;
    made.signals.change('state', ADMIT);
    await made.timers.advance(SIGNAL_JOIN_MS);
    assert.deepEqual(made.events, ['b took', 'b over']);
  });
});

describe('LineKeeper: a process that ends (T8438)', () => {
  it('starts the next step within 2 s of the end of the one before it', async () => {
    const made = await world({ roomMb: 100, tickets: [ticket('a', { pid: OTHER_PID }), ticket('b')] });
    const b = new ScriptedStep(made, 'b');
    made.keep(b);
    await made.timers.advance(0);
    assert.deepEqual(b.causes, ['behind a']);
    made.gone.add(OTHER_PID);
    await made.timers.advance(PID_CHECK_MS);
    assert.deepEqual(made.events, ['b took', 'b over']);
  });

  it('looks once for a process that ended and left the lock behind, not at each check', async () => {
    const made = await world({ tickets: [ticket('b')] });
    await made.memory.write(LOCK, stored({ id: 'whole', pid: OTHER_PID, session: 'po', purpose: 'merge', acquiredAt: '2030-01-08T09:30:00.000Z', expiresAt: LATER }));
    made.keep(new ScriptedStep(made, 'b'));
    await made.timers.advance(1_000);
    const before = made.looks;
    made.gone.add(OTHER_PID);
    await made.timers.advance(20_000);
    assert.equal(made.looks - before, 1);
  });
});

describe('LineKeeper: steps that need a reading of the host (T8438)', () => {
  /** Real readings of a host with room to spare; each takes 2 s and the next begins 5 s after it began. */
  async function heavyWorld(ids: readonly string[]) {
    const built: { readings?: HostReadings } = {};
    const made = await world({
      roomMb: 10_000,
      tickets: ids.map((id) => ticket(id)),
      readings: (clock, timers) => (built.readings = new HostReadings({ memory: new FakeHostMemory(), cpu: new FakeHostCpu(), clock, sleep: timers.sleep })),
    });
    const { readings } = built;
    assert.ok(readings !== undefined);
    ids.forEach((id) => made.keep(new HeavyStep(made, id, readings)));
    return { made, readings };
  }

  it('lets one in per reading, and the next only on a reading begun after the command of the first', async () => {
    const { made, readings } = await heavyWorld(['b', 'c']);
    await made.timers.advance(1_999);
    assert.deepEqual(made.events, []);
    await made.timers.advance(1);
    assert.deepEqual(made.events, ['b took', 'b over']);
    await made.timers.advance(19_000);
    readings.began('b');
    // The reading begun at 20 s ends at 22 s and may not show the load of `b`; the one begun at 25 s does.
    await made.timers.advance(5_999);
    assert.deepEqual(made.events, ['b took', 'b over']);
    await made.timers.advance(1);
    assert.deepEqual(made.events, ['b took', 'b over', 'c took', 'c over']);
  });

  it('needs a reading begun after the end of a step whose command never began', async () => {
    const { made, readings } = await heavyWorld(['b', 'c']);
    await made.timers.advance(11_000);
    await made.endShare('b');
    readings.ended('b');
    await made.timers.advance(2_999);
    assert.deepEqual(made.events, ['b took', 'b over']);
    await made.timers.advance(1);
    assert.deepEqual(made.events, ['b took', 'b over', 'c took', 'c over']);
  });

  it('needs a reading that shows the load of a step another process let in', async () => {
    const { made } = await heavyWorld(['b']);
    await made.timers.advance(1_000);
    await made.memory.write(sharePath('s'), stored(share('s', { acquiredAt: new Date(made.clock.now()).toISOString() })));
    made.signals.change(SHARED, 's.json');
    await made.timers.advance(5_999);
    assert.deepEqual(made.events, []);
    await made.timers.advance(1);
    assert.deepEqual(made.events, ['b took', 'b over']);
  });

  it('ends the waits on a reading alone after three readings in a row that failed', async () => {
    const readings: Readings = { dueInMs: () => 0, take: () => Promise.reject(systemError('EIO', 'a message with more')) };
    const made = await world({ roomMb: 100, tickets: [ticket('b'), ticket('c')], readings: () => readings });
    made.keep(new ReadingStep(made, 'b'));
    made.keep(new ScriptedStep(made, 'c'));
    await made.timers.advance(2 * WHOLE_LOOK_MS - 1);
    assert.deepEqual(made.events, []);
    await made.timers.advance(1);
    const text = "the host's CPU and free memory could not be read (EIO)";
    assert.deepEqual(made.events, ['b quit', `b ended: ${text}`, 'c took', 'c over']);
    assert.deepEqual(made.told, [text]);
  });
});

describe('LineKeeper: a wait that ends without a turn (T8438)', () => {
  it('ends the wait of a step whose ticket another process removed', async () => {
    const { made, c } = await fullWorld();
    await made.memory.remove(ticketPath('b'));
    made.signals.change(QUEUE, ticketName('b'));
    await made.timers.advance(SIGNAL_JOIN_MS);
    assert.deepEqual(made.events, ['b withdrawn', 'b over']);
    assert.deepEqual(c.causes, ['behind b', 'no room']);
  });

  it('takes a step stopped before it came out of the line, opening no watch', async () => {
    const made = await world({ roomMb: 100, tickets: [ticket('b')] });
    made.keep(new ScriptedStep(made, 'b', { stop: AbortSignal.abort(new Error('stopped')) }));
    await made.timers.advance(0);
    assert.deepEqual(made.events, ['b quit', 'b ended: stopped']);
    assert.equal(await made.memory.read(ticketPath('b')), undefined);
    assert.equal(made.signals.watchCount, 0);
  });

  /** `b`, first in line, needs more than the host has; `c` behind it would fit. */
  async function blockedWorld(stop: AbortSignal): Promise<World> {
    const made = await world({ roomMb: 100, tickets: [ticket('b'), ticket('c')] });
    made.keep(new ScriptedStep(made, 'b', { needMb: 200, stop }));
    made.keep(new ScriptedStep(made, 'c'));
    return made;
  }

  it('moves the others up at once when a waiting step is stopped', async () => {
    const controller = new AbortController();
    const made = await blockedWorld(controller.signal);
    await made.timers.advance(1_000);
    assert.deepEqual(made.events, []);
    controller.abort(new Error('stopped'));
    await made.timers.advance(0);
    assert.deepEqual(made.events, ['b quit', 'b ended: stopped', 'c took', 'c over']);
  });

  it('moves the others up in the same look when a step is stopped during it', async () => {
    const controller = new AbortController();
    const made = await blockedWorld(controller.signal);
    made.whileOrdering = () => controller.abort(new Error('stopped'));
    await made.timers.advance(0);
    assert.deepEqual(made.events, ['b quit', 'b ended: stopped', 'c took', 'c over']);
  });

  it('ends only the wait of a step whose turn throws', async () => {
    const made = await world({ roomMb: 100, tickets: [ticket('b'), ticket('c')] });
    const fails = (): void => {
      throw new Error('the disk is full');
    };
    made.keep(new ScriptedStep(made, 'b', { onTake: fails }));
    made.keep(new ScriptedStep(made, 'c'));
    await made.timers.advance(0);
    assert.deepEqual(made.events, ['b quit', 'b ended: the disk is full', 'c took', 'c over']);
  });

  it('ends a step stopped during a turn that then throws with the reason it was stopped for', async () => {
    const controller = new AbortController();
    const made = await world({ roomMb: 100, tickets: [ticket('b')] });
    const stopsAndFails = (): void => {
      controller.abort(new Error('stopped'));
      throw new Error('the disk is full');
    };
    made.keep(new ScriptedStep(made, 'b', { stop: controller.signal, onTake: stopsAndFails }));
    await made.timers.advance(0);
    assert.deepEqual(made.events, ['b quit', 'b ended: stopped']);
  });
});

describe('LineKeeper: files that fail (T8438)', () => {
  it('holds every start while a share cannot be read, tells it once and ends no wait', async () => {
    const made = await world({ roomMb: 200, tickets: [ticket('b')], shares: [share('s')] });
    made.faulty.fail('read', sharePath('s'), systemError('EBUSY', 'a message with the content'));
    made.keep(new ScriptedStep(made, 'b'));
    await made.timers.advance(10 * PID_CHECK_MS);
    assert.ok(made.looks >= 10);
    assert.deepEqual(made.events, []);
    assert.deepEqual(made.told, [`${sharePath('s')} could not be read or removed (EBUSY)`]);
    made.faulty.mend('read', sharePath('s'));
    await made.timers.advance(PID_CHECK_MS);
    assert.deepEqual(made.events, ['b took', 'b over']);
  });

  it('ends every wait at the third whole look in a row that failed, telling the trouble once and by its code', async () => {
    const made = await world({ tickets: [ticket('b'), ticket('c')] });
    made.faulty.fail('list', QUEUE, systemError('EIO', 'a message with more'));
    made.keep(new ScriptedStep(made, 'b'));
    made.keep(new ScriptedStep(made, 'c'));
    await made.timers.advance(2 * WHOLE_LOOK_MS - 1);
    assert.deepEqual(made.events, []);
    await made.timers.advance(1);
    const text = `the line of ${LOCK} could not be looked at (EIO)`;
    assert.deepEqual(made.told, [text]);
    assert.deepEqual([...made.events].sort(), [`b ended: ${text}`, 'b quit', `c ended: ${text}`, 'c quit']);
    assert.equal(made.timers.running, 0);
  });

  it('ends no wait while a listing is refused for a moment, though its looks are 2 s apart, and goes on once it is not', async () => {
    const made = await world({ roomMb: 100, tickets: [ticket('b'), ticket('c')], canWatch: () => false });
    made.faulty.fail('list', QUEUE, systemError('EBUSY'));
    made.keep(new ScriptedStep(made, 'b'));
    made.keep(new ScriptedStep(made, 'c'));
    await made.timers.advance(5 * UNWATCHED_LOOK_MS);
    assert.deepEqual([made.events, made.told], [[], [`the line of ${LOCK} could not be looked at (EBUSY)`]]);
    made.faulty.mend('list', QUEUE);
    await made.timers.advance(UNWATCHED_LOOK_MS);
    assert.deepEqual(made.events, ['b took', 'b over']);
    await made.endShare('b');
    await made.timers.advance(UNWATCHED_LOOK_MS);
    assert.deepEqual(made.events, ['b took', 'b over', 'c took', 'c over']);
  });

  it('ends the wait of a step whose time is over while a listing stays refused, and no other', async () => {
    const made = await world({ tickets: [ticket('b'), ticket('c')], canWatch: () => false });
    made.faulty.fail('list', QUEUE, systemError('EBUSY'));
    const late = new ScriptedStep(made, 'b');
    late.deadline = made.clock.now() + 10 * UNWATCHED_LOOK_MS;
    made.keep(late);
    made.keep(new ScriptedStep(made, 'c'));
    await made.timers.advance(10 * UNWATCHED_LOOK_MS - 1);
    assert.deepEqual(made.events, []);
    await made.timers.advance(UNWATCHED_LOOK_MS);
    assert.deepEqual(made.events, ['b quit', `b ended: the line of ${LOCK} could not be looked at (EBUSY)`]);
    assert.equal(await made.memory.read(ticketPath('b')), undefined, 'it left the line');
    await made.timers.advance(10 * UNWATCHED_LOOK_MS);
    assert.equal(made.events.length, 2, 'the other waits on');
  });

  it('reads the rules at the first look that gets as far as the order, though the whole look before it failed', async () => {
    const made = await world({ tickets: [ticket('b')] });
    made.faulty.fail('list', QUEUE, systemError('EIO'));
    made.keep(new ScriptedStep(made, 'b'));
    await made.timers.advance(0);
    assert.deepEqual(made.orders, []);
    made.faulty.mend('list', QUEUE);
    await made.timers.advance(PID_CHECK_MS);
    assert.deepEqual(made.orders, ['whole']);
  });
});

describe('LineKeeper: with no step waiting (T8438)', () => {
  it('opens no watch for a step that starts at its first look', async () => {
    const made = await world({ roomMb: 100, tickets: [ticket('b')] });
    made.keep(new ScriptedStep(made, 'b'));
    await made.timers.advance(0);
    assert.deepEqual(made.events, ['b took', 'b over']);
    assert.equal(made.signals.watchCount, 0);
    assert.equal(made.timers.running, 0);
  });

  it('holds no watch and no timer once the last wait is over, and keeps a later step as it did the first', async () => {
    const made = await world({ roomMb: 100, tickets: [ticket('b')], shares: [share('s')] });
    made.keep(new ScriptedStep(made, 'b'));
    await made.timers.advance(1_000);
    assert.equal(made.signals.openWatches, 1);
    await made.endShare('s');
    await made.timers.advance(SIGNAL_JOIN_MS);
    assert.deepEqual(made.events, ['b took', 'b over']);
    assert.equal(made.signals.openWatches, 0);
    assert.equal(made.timers.running, 0);

    made.orders.length = 0;
    await made.memory.write(ticketPath('c'), stored(ticket('c')));
    made.keep(new ScriptedStep(made, 'c'));
    await made.timers.advance(1_000);
    assert.deepEqual(made.orders, ['whole']);
    await made.endShare('b');
    await made.timers.advance(SIGNAL_JOIN_MS);
    assert.deepEqual(made.events, ['b took', 'b over', 'c took', 'c over']);
  });
});
