import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  LEFT_BEHIND_SWEEPS,
  LIST_TRIES,
  nodeLeftoverKill,
  nodeTreeKill,
  parseStartedProcesses,
  stragglersOf,
  sweepOrphans,
  sweepTree,
  SWEEP_ROUNDS,
  windowsSweepHostOf,
  windowsSweepOpenerOf,
  type HeldProcess,
  type ShellOpener,
  type StartedProcess,
  type SweepHost,
  type SweepOpener,
} from './tree-kill.ts';
import type { LineShellSpec, ScriptRun } from './line-shell.ts';
import { FakeSweepHost } from '../testing/fake-sweep-host.ts';

/**
 * A process the caller holds, as Node's ChildProcess: it records each signal sent through its handle, and says whether
 * it still ran to get it.
 */
class FakeHeld implements HeldProcess {
  readonly pid: number | undefined;
  readonly signals: NodeJS.Signals[] = [];
  private readonly running: boolean;

  constructor(pid: number | undefined, running = true) {
    this.pid = pid;
    this.running = running;
  }

  kill(signal: NodeJS.Signals): boolean {
    this.signals.push(signal);
    return this.running;
  }
}

/** `count` process lists that fail, as on a host too loaded to answer in time. */
const unlisted = (count: number): undefined[] => Array.from({ length: count }, () => undefined);

const proc = (pid: number, parent: number, startedMs: number): StartedProcess => ({ pid, parent, startedMs });

/** The `<id> = <start>` pairs of a kill script's `$want` table. */
function killTargets(script: string): StartedProcess[] {
  const table = /\$want = @\{([^}]*)\}/.exec(script)?.[1] ?? '';
  return [...table.matchAll(/(\d+) = (\d+)/g)].map((pair) => proc(Number(pair[1]), 0, Number(pair[2])));
}

/**
 * A process table behind fake `powershell.exe` runs. A run reads the table first, then the processes born during it
 * join: a list misses them, and so does a kill. A born process whose id a listed one holds replaces it: that one
 * ended, and Windows gave its id to the newcomer. A kill script ends each process it names whose start is the named
 * one.
 */
class ProcessTable {
  readonly runs: string[] = [];
  /** The ids each kill script named, in order. */
  readonly kills: (readonly number[])[] = [];
  private rows: StartedProcess[];
  private readonly births: ReadonlyMap<number, readonly StartedProcess[]>;

  /** `births` maps a run's index (0 for the first run) to the processes born while it runs. */
  constructor(rows: readonly StartedProcess[], births: ReadonlyMap<number, readonly StartedProcess[]>) {
    this.rows = [...rows];
    this.births = births;
  }

  readonly run: ScriptRun = (script) => {
    const born = this.births.get(this.runs.length) ?? [];
    this.runs.push(script);
    if (script.includes('.Kill()')) {
      const targets = killTargets(script);
      this.kills.push(targets.map((target) => target.pid));
      this.rows = this.rows.filter((row) => !targets.some((target) => target.pid === row.pid && target.startedMs === row.startedMs));
      this.join(born);
      return Promise.resolve('');
    }
    const printed = this.rows.map((row) => `${row.pid},${row.parent},${row.startedMs}`).join('\r\n');
    this.join(born);
    return Promise.resolve(printed);
  };

  now(): readonly StartedProcess[] {
    return this.rows;
  }

  pids(): number[] {
    return this.rows.map((row) => row.pid);
  }

  private join(born: readonly StartedProcess[]): void {
    this.rows = [...this.rows.filter((row) => !born.some((newcomer) => newcomer.pid === row.pid)), ...born];
  }
}

/** The step's shell 10 started 11; 20 runs beside it. */
const STEP = [proc(1, 0, 0), proc(10, 1, 100), proc(11, 10, 200), proc(20, 1, 50)];

describe('sweepTree', () => {
  it('kills the tree once when the next list finds nothing of it, and reports it swept', async () => {
    const host = new FakeSweepHost([STEP, [proc(1, 0, 0), proc(20, 1, 50)]]);
    assert.equal(await sweepTree(10, host), 'swept');
    assert.deepEqual(host.kills, [[10, 11]]);
    assert.equal(host.listCalls, 2);
  });

  it('kills a process the tree started while it was killed, with what that one started', async () => {
    const orphans = [proc(1, 0, 0), proc(20, 1, 50), proc(12, 11, 900), proc(13, 12, 950)];
    const host = new FakeSweepHost([STEP, orphans, [proc(1, 0, 0), proc(20, 1, 50)]]);
    await sweepTree(10, host);
    assert.deepEqual(host.kills, [[10, 11], [12, 13]]);
  });

  it('leaves alone an older process whose ended starter’s id a member took, as a detached waiter (T2785)', async () => {
    // Waiter 30 started at 50 from a launcher that ended; Windows gave that id, 11, to the step's console at 200.
    const waiter = proc(30, 11, 50);
    const host = new FakeSweepHost([[...STEP, waiter], [proc(1, 0, 0), proc(20, 1, 50), waiter]]);
    await sweepTree(10, host);
    assert.deepEqual(host.kills, [[10, 11]]);
  });

  it('kills again a member that outlived its kill', async () => {
    const host = new FakeSweepHost([STEP, [proc(20, 1, 50), proc(11, 10, 200)], []]);
    await sweepTree(10, host);
    assert.deepEqual(host.kills, [[10, 11], [11]]);
  });

  it('lists again when the first list fails, and sweeps from the second', async () => {
    const host = new FakeSweepHost([undefined, STEP, [proc(1, 0, 0), proc(20, 1, 50)]]);
    assert.equal(await sweepTree(10, host), 'swept');
    assert.deepEqual(host.kills, [[10, 11]]);
  });

  it('ends nothing and reports unlisted when no first list works: no blind walk of parent ids (T2336)', async () => {
    const host = new FakeSweepHost(Array.from({ length: LIST_TRIES + 1 }, () => undefined));
    assert.equal(await sweepTree(10, host), 'unlisted');
    assert.equal(host.listCalls, LIST_TRIES);
    assert.deepEqual(host.kills, []);
  });

  it('lists again when the list after a kill fails, and ends the straggler the next one shows (T7848)', async () => {
    const host = new FakeSweepHost([STEP, undefined, [proc(1, 0, 0), proc(12, 11, 900)], [proc(1, 0, 0)]]);
    assert.equal(await sweepTree(10, host), 'swept');
    assert.deepEqual(host.kills, [[10, 11], [12]]);
  });

  it('stops when no list after a kill works, killing no old id again', async () => {
    const host = new FakeSweepHost([STEP, ...unlisted(LIST_TRIES)]);
    assert.equal(await sweepTree(10, host), 'swept');
    assert.equal(host.listCalls, 1 + LIST_TRIES);
    assert.deepEqual(host.kills, [[10, 11]]);
  });

  it('kills nothing and reports gone when the root is no longer listed', async () => {
    const host = new FakeSweepHost([[proc(1, 0, 0)]]);
    assert.equal(await sweepTree(10, host), 'gone');
    assert.deepEqual(host.kills, []);
  });

  it('gives up after its rounds when every list shows a new straggler', async () => {
    const lists = [STEP, ...Array.from({ length: SWEEP_ROUNDS }, (_, round) => [proc(30 + round, round === 0 ? 11 : 29 + round, 500)])];
    const host = new FakeSweepHost(lists);
    await sweepTree(10, host);
    assert.equal(host.kills.length, SWEEP_ROUNDS);
    assert.deepEqual(host.kills.at(-1), [30 + SWEEP_ROUNDS - 2]);
  });
});

describe('sweepOrphans (#1492)', () => {
  /** Root 10 ran from 100 to 500 and is gone; 20 runs beside it. */
  const BESIDE = [proc(1, 0, 0), proc(20, 1, 50)];

  it('ends what the exited root started while it ran, with its tree, and reports it swept', async () => {
    const host = new FakeSweepHost([[...BESIDE, proc(11, 10, 200), proc(12, 11, 300)], BESIDE]);
    assert.equal(await sweepOrphans(10, 100, 500, host), 'swept');
    assert.deepEqual(host.kills, [[11, 12]]);
  });

  it("leaves alone what an earlier or a later holder of the root's id started", async () => {
    const host = new FakeSweepHost([[...BESIDE, proc(30, 10, 50), proc(11, 10, 200), proc(31, 10, 900)], [...BESIDE, proc(30, 10, 50), proc(31, 10, 900)]]);
    await sweepOrphans(10, 100, 500, host);
    assert.deepEqual(host.kills, [[11]]);
  });

  it("leaves alone what a later holder of the root's id started inside the window", async () => {
    const host = new FakeSweepHost([[...BESIDE, proc(10, 1, 400), proc(32, 10, 450)]]);
    assert.equal(await sweepOrphans(10, 100, 500, host), 'gone');
    assert.deepEqual(host.kills, []);
  });

  it("still ends what the root started before a later holder took its id", async () => {
    const host = new FakeSweepHost([[...BESIDE, proc(11, 10, 200), proc(10, 1, 400), proc(32, 10, 450)], [...BESIDE, proc(10, 1, 400), proc(32, 10, 450)]]);
    assert.equal(await sweepOrphans(10, 100, 500, host), 'swept');
    assert.deepEqual(host.kills, [[11]]);
  });

  it('kills nothing and reports gone when the root left nothing running', async () => {
    const host = new FakeSweepHost([BESIDE]);
    assert.equal(await sweepOrphans(10, 100, 500, host), 'gone');
    assert.deepEqual(host.kills, []);
  });

  it('ends nothing and reports unlisted when no first list works', async () => {
    const host = new FakeSweepHost(Array.from({ length: LIST_TRIES }, () => undefined));
    assert.equal(await sweepOrphans(10, 100, 500, host), 'unlisted');
    assert.deepEqual(host.kills, []);
  });
});

describe('sweepTree on the Windows host', () => {
  it('ends a command born after the list and the grandchild it starts while the kill runs (T990)', async () => {
    // The list sees the shell 10 alone; its command 12 starts during that list, and starts 13 during the first kill.
    const table = new ProcessTable(
      [proc(1, 0, 0), proc(10, 1, 100)],
      new Map([
        [0, [proc(12, 10, 900)]],
        [1, [proc(13, 12, 950)]],
      ]),
    );
    await sweepTree(10, windowsSweepHostOf(table.run, () => 1_000));
    assert.deepEqual(table.pids(), [1]);
    assert.deepEqual(table.kills, [[10], [12, 13]]);
  });

  it('leaves alone a stranger that took the id of a member ended during the list (T1562)', async () => {
    // The list sees shell 10 and its console 11; 11 ends by itself while the list runs, and Windows hands its id to
    // stranger 11, born under process 1 just before the kill.
    const table = new ProcessTable([proc(1, 0, 0), proc(10, 1, 100), proc(11, 10, 150)], new Map([[0, [proc(11, 1, 960)]]]));
    await sweepTree(10, windowsSweepHostOf(table.run, () => 1_000));
    assert.deepEqual(table.now(), [proc(1, 0, 0), proc(11, 1, 960)]);
  });

  it('leaves a process beside the tree running', async () => {
    const table = new ProcessTable(STEP, new Map());
    await sweepTree(10, windowsSweepHostOf(table.run, () => 1_000));
    assert.deepEqual(table.pids(), [1, 20]);
  });
});

describe('windowsSweepHostOf', () => {
  /** A run that records each call; a kill script prints nothing, and a list fails. */
  function recorder(): { runs: string[]; run: ScriptRun } {
    const runs: string[] = [];
    return {
      runs,
      run: (script) => {
        runs.push(script);
        return Promise.resolve(script.includes('.Kill()') ? '' : undefined);
      },
    };
  }

  it('ends exactly the processes it is given, each by id and start in one script, without taskkill', async () => {
    const { runs, run } = recorder();
    await windowsSweepHostOf(run).kill([proc(10, 1, 100), proc(11, 10, 200)]);
    assert.equal(runs.length, 1);
    const script = runs[0] ?? '';
    assert.doesNotMatch(script, /[\r\n]/, 'a line shell runs it as one script');
    assert.match(script, /\$want = @\{ 10 = 100; 11 = 200 \}/);
    assert.ok(script.indexOf('.Handle') < script.indexOf('.StartTime'), 'it holds each id before it reads the starts');
    assert.ok(script.indexOf('.StartTime') < script.indexOf('.Kill()'), 'it checks each start before it ends the process');
    // T5031: the start comes from the held handle, so the kill loads no CIM module and runs no second process query.
    assert.doesNotMatch(script, /Get-CimInstance|Win32_Process/);
    assert.doesNotMatch(script, /taskkill/);
  });

  it('runs nothing for no targets', async () => {
    const { runs, run } = recorder();
    await windowsSweepHostOf(run).kill([]);
    assert.deepEqual(runs, []);
  });

  it('lists nothing when PowerShell fails', async () => {
    const { run } = recorder();
    assert.equal(await windowsSweepHostOf(run).list(), undefined);
  });
});

describe('windowsSweepOpenerOf', () => {
  it('opens one PowerShell for the session, lists and kills through it, and closes it with the session', async () => {
    const specs: LineShellSpec[] = [];
    const table = new ProcessTable(STEP, new Map());
    let closes = 0;
    const openShell: ShellOpener = (spec) => {
      specs.push(spec);
      return { run: table.run, close: () => (closes += 1) };
    };
    const session = windowsSweepOpenerOf(openShell)();
    assert.equal(await sweepTree(10, session.host), 'swept');
    session.close();
    assert.deepEqual(
      specs.map((spec) => [spec.file, spec.args]),
      [['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '-']]],
    );
    // A loaded host's PowerShell start gets its own allowance, so it never eats the first list's limit (T5667).
    assert.deepEqual(specs.map((spec) => [spec.timeoutMs, spec.startMs]), [[30_000, 30_000]]);
    assert.deepEqual(table.pids(), [1, 20]);
    assert.equal(closes, 1);
  });
});

describe('stragglersOf', () => {
  const members = new Map([
    [10, 100],
    [11, 200],
  ]);

  it('leaves alone a stranger that took a member’s id, and what it started', () => {
    const rows = [proc(11, 1, 950), proc(40, 11, 960)];
    assert.deepEqual(stragglersOf(rows, members, 1_000), []);
  });

  it('leaves alone a process started after the kill ended, under a member’s freed id', () => {
    assert.deepEqual(stragglersOf([proc(41, 10, 1_001)], members, 1_000), []);
  });

  it('leaves alone a process that started before the member holding its parent’s id, with its tree (T2785)', () => {
    assert.deepEqual(stragglersOf([proc(42, 11, 150), proc(43, 42, 160)], members, 1_000), []);
  });

  it('leaves alone a process beside the tree', () => {
    assert.deepEqual(stragglersOf([proc(20, 1, 50)], members, 1_000), []);
  });

  it('lists an orphan of a member once, with its tree, even when its child is a seed too', () => {
    const rows = [proc(12, 11, 900), proc(13, 12, 950), proc(14, 10, 990)];
    assert.deepEqual(
      stragglersOf(rows, members, 1_000).map((row) => row.pid),
      [12, 13, 14],
    );
  });
});

describe('parseStartedProcesses', () => {
  it('reads the PowerShell lines, leaving out damaged ones', () => {
    assert.deepEqual(parseStartedProcesses('0,0,0\r\n4880,4,1791979177632\nProcessId\n'), [proc(0, 0, 0), proc(4880, 4, 1791979177632)]);
  });
});

/** An opener handing out `host` for each sweep; it counts the sessions opened and closed. */
class CountingOpener {
  opened = 0;
  closed = 0;
  readonly open: SweepOpener;

  constructor(host: SweepHost) {
    this.open = () => {
      this.opened += 1;
      return { host, close: () => (this.closed += 1) };
    };
  }
}

describe('nodeLeftoverKill', () => {
  it("sweeps the exited step's orphans through one session of the host on Windows, and closes it", async () => {
    const host = new FakeSweepHost([[proc(1, 0, 0), proc(11, 10, 200)], [proc(1, 0, 0)]]);
    const opener = new CountingOpener(host);
    await nodeLeftoverKill('win32', opener.open)(10, 100, 500);
    assert.deepEqual(host.kills, [[11]]);
    assert.deepEqual([opener.opened, opener.closed], [1, 1]);
  });

  it('closes the session and never rejects when the sweep throws', async () => {
    const broken: SweepHost = { list: () => Promise.reject(new Error('no PowerShell')), kill: () => Promise.resolve(), now: () => 0 };
    const opener = new CountingOpener(broken);
    await nodeLeftoverKill('win32', opener.open)(10, 100, 500);
    assert.equal(opener.closed, 1);
  });
});

describe('nodeTreeKill', () => {
  it('sweeps through one session of the host on Windows, closes it, and sends nothing through the held handle', async () => {
    const host = new FakeSweepHost([STEP, []]);
    const opener = new CountingOpener(host);
    const held = new FakeHeld(10);
    await nodeTreeKill('win32', opener.open)(held, 100);
    assert.deepEqual(host.kills, [[10, 11]]);
    assert.deepEqual(held.signals, []);
    assert.deepEqual([opener.opened, opener.closed], [1, 1]);
  });

  it('ends the held process alone through its handle while the host cannot be listed, and closes the session (T2336)', async () => {
    const host = new FakeSweepHost(Array.from({ length: LIST_TRIES }, () => undefined));
    const opener = new CountingOpener(host);
    const held = new FakeHeld(10);
    await nodeTreeKill('win32', opener.open)(held, 100);
    assert.deepEqual(host.kills, []);
    assert.deepEqual(held.signals, ['SIGKILL']);
    assert.equal(opener.closed, 1);
  });

  it('ends what the held process left running once a later list works, and no stranger under its id (T7848)', async () => {
    // Held 10 ran from 100 to the fake clock's 1000. 30 came from an earlier holder of its id, 31 from a later one.
    const strangers = [proc(1, 0, 0), proc(20, 1, 50), proc(30, 10, 50), proc(31, 10, 1_500)];
    const host = new FakeSweepHost([...unlisted(LIST_TRIES), [...strangers, proc(11, 10, 200), proc(12, 11, 300)], strangers]);
    const opener = new CountingOpener(host);
    const held = new FakeHeld(10);
    await nodeTreeKill('win32', opener.open)(held, 100);
    assert.deepEqual(held.signals, ['SIGKILL']);
    assert.deepEqual(host.kills, [[11, 12]]);
    assert.deepEqual([opener.opened, opener.closed], [1, 1]);
  });

  it('gives up on what the held process left after its sweeps, so an unreadable host never holds the caller for good (T7848)', async () => {
    const host = new FakeSweepHost([]);
    await nodeTreeKill('win32', new CountingOpener(host).open)(new FakeHeld(10), 100);
    assert.equal(host.listCalls, LIST_TRIES * (1 + LEFT_BEHIND_SWEEPS));
    assert.deepEqual(host.kills, []);
  });

  it('sweeps nothing by the id of a held process that had already exited, which Windows may have handed on (T7848)', async () => {
    const host = new FakeSweepHost([...unlisted(LIST_TRIES), STEP]);
    const held = new FakeHeld(10, false);
    await nodeTreeKill('win32', new CountingOpener(host).open)(held, 100);
    assert.deepEqual(host.kills, []);
  });

  it('closes the session when the sweep throws', async () => {
    const broken: SweepHost = { list: () => Promise.reject(new Error('no PowerShell')), kill: () => Promise.resolve(), now: () => 0 };
    const opener = new CountingOpener(broken);
    await assert.rejects(nodeTreeKill('win32', opener.open)(new FakeHeld(10), 100), /no PowerShell/);
    assert.equal(opener.closed, 1);
  });

  it('sends nothing to a held process the list no longer has', async () => {
    const held = new FakeHeld(10);
    await nodeTreeKill('win32', new CountingOpener(new FakeSweepHost([[proc(1, 0, 0)]])).open)(held, 100);
    assert.deepEqual(held.signals, []);
  });

  it('opens no session and ends nothing for a process that never started', async () => {
    for (const platform of ['win32', 'linux'] as const) {
      const host = new FakeSweepHost([STEP, []]);
      const opener = new CountingOpener(host);
      const held = new FakeHeld(undefined);
      await nodeTreeKill(platform, opener.open)(held, 100);
      assert.equal(opener.opened, 0, platform);
      assert.deepEqual(held.signals, [], platform);
    }
  });

  it('settles at once on POSIX when the group has already ended', async () => {
    const opener = new CountingOpener(new FakeSweepHost([]));
    const held = new FakeHeld(2 ** 22 + 7);
    await nodeTreeKill('linux', opener.open)(held, 100);
    assert.equal(opener.opened, 0);
    assert.deepEqual(held.signals, []);
  });
});
