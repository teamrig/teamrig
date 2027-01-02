import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  commitCeilingMb,
  holdersText,
  parseWindowsCommitReport,
  linuxCommitOf,
  freeMbOf,
  namedListCommand,
  namedRowsCommand,
  nodeHostMemory,
  nodeMemoryProbe,
  parseHolders,
  parseMeminfoCommit,
  parseNamedProcessRows,
  parseNamedPsRows,
  parseProcessRows,
  parsePsRows,
  psTimeMs,
  parseVmStatAvailable,
  parseWindowsCommit,
  treeCommittedMb,
  treeCpuDeltaMs,
  treeMb,
  watchMemory,
  withHolders,
  type CommitCharge,
  type Every,
  type MemoryProbe,
  type ProcessRow,
  type RunSync,
} from './memory.ts';
import { treeOf } from './processes.ts';

const MB = 2 ** 20;

/** A host of processes: 1 starts 10, 10 starts 11 and 12, 12 starts 13; 20 is apart. */
const ROWS: readonly ProcessRow[] = [
  { pid: 1, parent: 0, bytes: 5 * MB },
  { pid: 10, parent: 1, bytes: 100 * MB },
  { pid: 11, parent: 10, bytes: 200 * MB },
  { pid: 12, parent: 10, bytes: 300 * MB },
  { pid: 13, parent: 12, bytes: 400 * MB },
  { pid: 20, parent: 1, bytes: 900 * MB },
];

/** A probe whose free memory and process lists are set by the test, one list a sample. */
class FakeProbe implements MemoryProbe {
  free = 8000;
  readonly lists: (readonly ProcessRow[] | undefined)[] = [];
  listed = 0;
  private release: (() => void) | undefined;
  private held = false;

  freeMb(): number {
    return this.free;
  }

  totalMb(): number {
    return 32768;
  }

  async commit(): Promise<CommitCharge | undefined> {
    return undefined;
  }

  /** The next process list waits until `finish` is called, as a slow PowerShell does. */
  holdNext(): void {
    this.held = true;
  }

  finish(): void {
    this.release?.();
  }

  async processes(): Promise<readonly ProcessRow[] | undefined> {
    this.listed += 1;
    if (this.held) {
      this.held = false;
      await new Promise<void>((resolve) => {
        this.release = resolve;
      });
    }
    return this.lists.shift();
  }
}

/** A timer the test ticks by hand. */
class FakeTimer {
  tick: (() => void) | undefined;
  intervalMs: number | undefined;
  cancelled = false;

  readonly every: Every = (ms, tick) => {
    this.intervalMs = ms;
    this.tick = tick;
    return () => {
      this.cancelled = true;
    };
  };
}

describe('treeMb', () => {
  it('sums a process and every descendant, leaving out processes beside it', () => {
    assert.equal(treeMb(10, ROWS), 1000);
  });

  it('is 0 for a process that is not listed', () => {
    assert.equal(treeMb(99, ROWS), 0);
  });

  it('stops at a parent loop or a process that names itself as its parent', () => {
    const looped: ProcessRow[] = [
      { pid: 5, parent: 5, bytes: MB },
      { pid: 6, parent: 7, bytes: MB },
      { pid: 7, parent: 6, bytes: MB },
    ];
    assert.equal(treeMb(5, looped), 1);
    assert.equal(treeMb(6, looped), 2);
  });

  it('leave out a process listed as started before its parent: its own parent ended and the id was reused', () => {
    const reused: ProcessRow[] = [
      { pid: 30, parent: 1, bytes: 100 * MB, startedMs: 5_000 },
      { pid: 31, parent: 30, bytes: 200 * MB, startedMs: 6_000 },
      { pid: 32, parent: 30, bytes: 400 * MB, startedMs: 4_000 },
      { pid: 33, parent: 32, bytes: 800 * MB, startedMs: 7_000 },
      { pid: 34, parent: 30, bytes: 50 * MB },
    ];
    assert.deepEqual(
      treeOf(30, reused).map((row) => row.pid),
      [30, 31, 34],
      'a child with no start counts, as in a ps list',
    );
    assert.equal(treeMb(30, reused), 350);
  });
});

describe('parseProcessRows', () => {
  it('reads PowerShell commas and ps columns, leaving out headers and damaged lines', () => {
    assert.deepEqual(parseProcessRows('4,0,1024\r\n  77   4  2048\nProcessId,ParentProcessId\n9,x,1\n\n'), [
      { pid: 4, parent: 0, bytes: 1024 },
      { pid: 77, parent: 4, bytes: 2048 },
    ]);
  });

  it('reads a fourth number as when the process started, a fifth as what it committed, a sixth as its CPU ms, and leaves out a line of seven', () => {
    assert.deepEqual(parseProcessRows('4,0,1024,0\r\n77,4,2048,1760000000000\n78,4,2048,1760000000000,4096\n79,4,2048,1760000000000,4096,1250\n8,4,1,2,3,5,6\n'), [
      { pid: 4, parent: 0, bytes: 1024, startedMs: 0 },
      { pid: 77, parent: 4, bytes: 2048, startedMs: 1_760_000_000_000 },
      { pid: 78, parent: 4, bytes: 2048, startedMs: 1_760_000_000_000, committed: 4096 },
      { pid: 79, parent: 4, bytes: 2048, startedMs: 1_760_000_000_000, committed: 4096, cpuMs: 1250 },
    ]);
  });
});

describe('psTimeMs (T7734)', () => {
  it("reads Linux's [dd-]hh:mm:ss", () => {
    assert.equal(psTimeMs('00:00:00'), 0);
    assert.equal(psTimeMs('01:02:03'), 3_723_000);
    assert.equal(psTimeMs('2-00:00:05'), 172_805_000);
  });

  it("reads macOS's [h:]m:ss.cc, whose minutes may pass 59", () => {
    assert.equal(psTimeMs('0:01.25'), 1250);
    assert.equal(psTimeMs('123:45.67'), 7_425_670);
    assert.equal(psTimeMs('1:02:03.5'), 3_723_500);
  });

  it("reads etime's [[dd-]hh:]mm:ss, the same on both (T7645)", () => {
    assert.equal(psTimeMs('00:07'), 7_000);
    assert.equal(psTimeMs('03:04:05'), 11_045_000);
    assert.equal(psTimeMs('12-01:00:00'), 1_040_400_000);
  });

  it('reads nothing that is not a time', () => {
    for (const text of ['', '-', '12', 'TIME', '1:2:3:4', '-01:02', '01:02.']) {
      assert.equal(psTimeMs(text), undefined, text);
    }
  });
});

describe('parsePsRows (T7734)', () => {
  it('reads pid, parent, resident KB and CPU time, leaving out headers and damaged lines', () => {
    assert.deepEqual(parsePsRows('    1     0  1024 00:01:02\n  77    1 2048   0:00.50\r\n  PID  PPID   RSS     TIME\n 9 x 1 00:00:01\n 9 1 1\n 9 1 1 00:00:01 extra\n'), [
      { pid: 1, parent: 0, bytes: 1024, cpuMs: 62_000 },
      { pid: 77, parent: 1, bytes: 2048, cpuMs: 500 },
    ]);
  });
});

describe('treeCpuDeltaMs (T7734)', () => {
  const before: ProcessRow[] = [
    { pid: 10, parent: 1, bytes: MB, cpuMs: 1000, startedMs: 5 },
    { pid: 11, parent: 10, bytes: MB, cpuMs: 4000, startedMs: 6 },
    { pid: 20, parent: 1, bytes: MB, cpuMs: 7000, startedMs: 7 },
  ];

  it('counts what each process of the tree used since the first list, and all the time of one started in between', () => {
    const after: ProcessRow[] = [
      { pid: 10, parent: 1, bytes: MB, cpuMs: 1200, startedMs: 5 },
      { pid: 11, parent: 10, bytes: MB, cpuMs: 4500, startedMs: 6 },
      { pid: 12, parent: 11, bytes: MB, cpuMs: 300, startedMs: 8 },
      { pid: 20, parent: 1, bytes: MB, cpuMs: 9000, startedMs: 7 },
    ];
    assert.equal(treeCpuDeltaMs(10, before, after), 1000);
  });

  it('counts a reused pid with a new start as a new process, never as negative time', () => {
    const after: ProcessRow[] = [
      { pid: 10, parent: 1, bytes: MB, cpuMs: 1000, startedMs: 5 },
      { pid: 11, parent: 10, bytes: MB, cpuMs: 250, startedMs: 9 },
    ];
    assert.equal(treeCpuDeltaMs(10, before, after), 250);
  });

  it('is undefined when a process of the tree is listed without its CPU time, and 0 for a root not listed', () => {
    assert.equal(treeCpuDeltaMs(10, before, [{ pid: 10, parent: 1, bytes: MB }]), undefined);
    assert.equal(treeCpuDeltaMs(99, before, before), 0);
  });
});

describe('treeCommittedMb', () => {
  it('sums what a process and every descendant committed, leaving out processes beside it', () => {
    const rows: ProcessRow[] = [
      { pid: 10, parent: 1, bytes: MB, committed: 900 * MB },
      { pid: 11, parent: 10, bytes: MB, committed: 200 * MB },
      { pid: 20, parent: 1, bytes: MB, committed: 5000 * MB },
    ];
    assert.equal(treeCommittedMb(10, rows), 1100);
  });

  it('is undefined when a process of the tree is listed without it, as a ps list gives', () => {
    assert.equal(treeCommittedMb(10, ROWS), undefined);
  });
});

describe('parseWindowsCommitReport', () => {
  const OS = '116790136,12436472\r\n';
  const NOW = { usedMb: 101_908, limitMb: 114_053 };
  const RAM = 65_536;

  it('reaches as far as a page file can grow to its maximum, the volume having room (T5622)', () => {
    assert.deepEqual(parseWindowsCommitReport(`${OS}page,49152,65536,189949,952789\r\n`, RAM), { ...NOW, reachMb: 130_437 });
  });

  it('grows a page file only as far as its volume has free space', () => {
    assert.deepEqual(parseWindowsCommitReport(`${OS}page,49152,65536,1000,952789\r\n`, RAM), { ...NOW, reachMb: 115_053 });
  });

  it("grows a system-managed page file to three times the RAM, at most an eighth of its volume", () => {
    assert.deepEqual(parseWindowsCommitReport(`${OS}page,49152,auto,500000,2000000\r\n`, RAM), { ...NOW, reachMb: 114_053 + 196_608 - 49_152 });
    assert.deepEqual(parseWindowsCommitReport(`${OS}page,49152,auto,500000,800000\r\n`, RAM), { ...NOW, reachMb: 114_053 + 100_000 - 49_152 });
  });

  it('sums the room of every page file', () => {
    assert.deepEqual(parseWindowsCommitReport(`${OS}page,4096,8192,50000,100000\npage,2048,4096,50000,100000\n`, RAM), { ...NOW, reachMb: 114_053 + 4096 + 2048 });
  });

  it('sets no reach when no page file can grow: at its maximum, a full volume or none listed', () => {
    for (const pages of ['page,65536,65536,189949,952789', 'page,49152,65536,0,952789', '']) {
      assert.deepEqual(parseWindowsCommitReport(`${OS}${pages}`, RAM), NOW, pages);
    }
  });

  it('counts no growth from a damaged page line, so the gate keeps the limit now', () => {
    for (const pages of ['page,49152,x,189949,952789', 'page,49152,65536,189949', 'page,49152,65536,189949,952789,1', 'disk,1,2,3,4', 'page,-1,65536,189949,952789']) {
      assert.deepEqual(parseWindowsCommitReport(`${OS}page,4096,8192,50000,100000\n${pages}\n`, RAM), NOW, pages);
    }
  });

  it('judges a charge against its reach, else its limit', () => {
    assert.equal(commitCeilingMb({ ...NOW, reachMb: 130_437 }), 130_437);
    assert.equal(commitCeilingMb(NOW), 114_053);
  });
});

describe('parseWindowsCommit and parseMeminfoCommit', () => {
  it('read the commit limit and what is used of it, in MB', () => {
    assert.deepEqual(parseWindowsCommit('103116800,15769600\r\n'), { usedMb: 85_300, limitMb: 100_700 });
    const meminfo = 'MemTotal:       16384000 kB\nCommitLimit:    20480000 kB\nCommitted_AS:   25600000 kB\n';
    assert.deepEqual(parseMeminfoCommit(meminfo), { usedMb: 25_000, limitMb: 20_000 }, 'Linux may commit past its limit');
  });

  it('read the Linux commit charge only under strict overcommit, where the kernel holds to the limit (#599)', () => {
    const meminfo = 'CommitLimit:    20480000 kB\nCommitted_AS:   25600000 kB\n';
    assert.deepEqual(linuxCommitOf('2\n', meminfo), { usedMb: 25_000, limitMb: 20_000 });
    for (const mode of ['0\n', '1\n', '']) {
      assert.equal(linuxCommitOf(mode, meminfo), undefined, `mode ${JSON.stringify(mode)}`);
    }
  });

  it('read nothing from damaged output', () => {
    for (const text of ['', '100', '100,x', '100,200', '0,0', '1,2,3']) {
      assert.equal(parseWindowsCommitReport(text, 32_768), undefined, text);
      assert.equal(parseWindowsCommit(text), undefined, text);
    }
    assert.equal(parseMeminfoCommit('MemTotal: 16384000 kB\nCommitLimit: 20480000 kB\n'), undefined);
    assert.equal(parseMeminfoCommit('CommitLimit: 0 kB\nCommitted_AS: 100 kB\n'), undefined);
  });
});

describe('watchMemory', () => {
  it('samples at once and on each tick, keeping the largest tree and the least free memory', async () => {
    const probe = new FakeProbe();
    const timer = new FakeTimer();
    probe.lists.push(ROWS, [...ROWS.filter((row) => row.pid !== 13), { pid: 14, parent: 11, bytes: 2000 * MB }]);
    const watch = watchMemory(probe, () => 10, 15_000, timer.every);
    assert.equal(timer.intervalMs, 15_000);
    await new Promise((resolve) => setImmediate(resolve));
    probe.free = 6500;
    timer.tick?.();
    await new Promise((resolve) => setImmediate(resolve));
    probe.free = 7000;
    assert.deepEqual(await watch.stop(), { peakTreeMb: 2600, lowFreeMb: 6500, startFreeMb: 8000 });
    assert.equal(timer.cancelled, true);
  });

  it('skips a tick while a sample still runs, and stop waits for that sample', async () => {
    const probe = new FakeProbe();
    const timer = new FakeTimer();
    probe.lists.push(ROWS);
    probe.holdNext();
    const watch = watchMemory(probe, () => 10, 15_000, timer.every);
    timer.tick?.();
    timer.tick?.();
    assert.equal(probe.listed, 1, 'no second list while the first runs');
    const stopped = watch.stop();
    probe.finish();
    assert.deepEqual(await stopped, { peakTreeMb: 1000, lowFreeMb: 8000, startFreeMb: 8000 });
  });

  it("sums the most CPU time seen of each process of the tree, a reused pid counted apart, and none beside it (T7734)", async () => {
    const probe = new FakeProbe();
    const timer = new FakeTimer();
    probe.lists.push(
      [
        { pid: 10, parent: 1, bytes: MB, startedMs: 100, cpuMs: 1_000 },
        { pid: 11, parent: 10, bytes: MB, startedMs: 200, cpuMs: 5_000 },
        { pid: 20, parent: 1, bytes: MB, startedMs: 100, cpuMs: 90_000 },
      ],
      [
        { pid: 10, parent: 1, bytes: MB, startedMs: 100, cpuMs: 3_000 },
        { pid: 11, parent: 10, bytes: MB, startedMs: 900, cpuMs: 2_000 },
      ],
    );
    const watch = watchMemory(probe, () => 10, 15_000, timer.every);
    await new Promise((resolve) => setImmediate(resolve));
    timer.tick?.();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(await watch.stop(), { peakTreeMb: 2, lowFreeMb: 8000, startFreeMb: 8000, cpuMs: 10_000 }, '3 s of 10, 5 s of the first 11 and 2 s of the second; 20 is not of the tree');
  });

  it('measures free memory alone when no process list could be read', async () => {
    const probe = new FakeProbe();
    const watch = watchMemory(probe, () => 10, 15_000, new FakeTimer().every);
    probe.free = 3000;
    assert.deepEqual(await watch.stop(), { lowFreeMb: 3000, startFreeMb: 8000 }, 'the first read is the start, before the host lost memory');
  });

  it('samples no tree until its root has started, then only the tree of that root, never its parent (T4291)', async () => {
    const probe = new FakeProbe();
    const timer = new FakeTimer();
    probe.lists.push(ROWS);
    let root: number | undefined;
    const watch = watchMemory(probe, () => root, 15_000, timer.every);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(probe.listed, 0, 'no process list while the step has not started');
    root = 12;
    timer.tick?.();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(await watch.stop(), { peakTreeMb: 700, lowFreeMb: 8000, startFreeMb: 8000 }, "the step's own tree, not the 1000 MB of the dispatcher at 10 running it beside others");
  });
});

describe('nodeMemoryProbe', () => {
  it('lists this process and leaves out the lister it started', async () => {
    const probe = nodeMemoryProbe(process.platform);
    assert.ok(probe.freeMb() > 0);
    const rows = await probe.processes();
    assert.ok(rows !== undefined, 'the host lists its processes');
    assert.ok(treeMb(process.pid, rows) > 0, 'this process is listed with its memory');
    const cpuMs = rows.find((row) => row.pid === process.pid)?.cpuMs;
    assert.ok(cpuMs !== undefined && cpuMs >= 0, 'this process is listed with its CPU time (T7734)');
    const committed = treeCommittedMb(process.pid, rows);
    if (process.platform === 'win32') {
      assert.ok(committed !== undefined && committed > 0, 'Windows lists what this process committed');
    } else {
      assert.equal(committed, undefined, 'ps lists no commit');
    }
    assert.deepEqual(
      treeOf(process.pid, rows).filter((row) => row.pid !== process.pid),
      [],
      'this process has no child left in its list: the lister is left out',
    );
  });

  it("reads the host's RAM, never less than its free memory", () => {
    const probe = nodeMemoryProbe(process.platform);
    assert.ok(probe.totalMb() >= probe.freeMb() && probe.totalMb() > 0, `${probe.freeMb()} of ${probe.totalMb()} MB free`);
  });

  it('reads the commit charge on Windows and on Linux under strict overcommit, and nothing elsewhere', async () => {
    const charge = await nodeMemoryProbe(process.platform).commit();
    const strict = process.platform === 'linux' && readFileSync('/proc/sys/vm/overcommit_memory', 'utf8').trim() === '2';
    if (process.platform !== 'win32' && !strict) {
      assert.equal(charge, undefined);
      return;
    }
    assert.ok(charge !== undefined, 'the host gives its commit charge');
    assert.ok(charge.usedMb > 0 && charge.limitMb > 0, `${charge.usedMb} of ${charge.limitMb} MB`);
  });
});

/** vm_stat as an Apple silicon Mac prints it: 16 KB pages, 2,000 free, 150,000 inactive, 8,000 speculative. */
const VM_STAT = [
  'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
  'Pages free:                                2000.',
  'Pages active:                            300000.',
  'Pages inactive:                          150000.',
  'Pages speculative:                         8000.',
  'Pages throttled:                              0.',
  'Pages wired down:                        120000.',
  'Pages purgeable:                          12000.',
  '"Translation faults":                 987654321.',
  'File-backed pages:                       140000.',
].join('\n');

/** 160,000 pages of 16 KB: 2,500 MB. */
const VM_STAT_AVAILABLE_MB = 2500;

/** A runner that prints `output` for vm_stat and records what it ran. */
function fakeRun(output: string | undefined): { readonly run: RunSync; readonly ran: string[] } {
  const ran: string[] = [];
  return {
    ran,
    run: (file, args) => {
      ran.push([file, ...args].join(' '));
      return output;
    },
  };
}

describe('parseVmStatAvailable (T2634)', () => {
  it('sums free, inactive and speculative pages at the page size vm_stat prints', () => {
    assert.equal(parseVmStatAvailable(VM_STAT), VM_STAT_AVAILABLE_MB * MB);
    assert.equal(parseVmStatAvailable(VM_STAT.replace('16384', '4096').replaceAll('\n', '\r\n')), (VM_STAT_AVAILABLE_MB * MB) / 4);
  });

  it('reads nothing without the page size or one of the three counts', () => {
    assert.equal(parseVmStatAvailable(VM_STAT.replace(/^Mach.*$/m, '')), undefined);
    for (const label of ['free', 'inactive', 'speculative']) {
      assert.equal(parseVmStatAvailable(VM_STAT.replace(new RegExp(`^Pages ${label}:.*$`, 'm'), '')), undefined, label);
    }
    assert.equal(parseVmStatAvailable(''), undefined);
  });
});

describe('freeMbOf (T2634)', () => {
  const nodeFree = (): number => 300 * MB;

  it("reads vm_stat on macOS, not Node's free pages alone", () => {
    const { run, ran } = fakeRun(VM_STAT);
    assert.equal(freeMbOf('darwin', run, nodeFree), VM_STAT_AVAILABLE_MB);
    assert.deepEqual(ran, ['vm_stat']);
  });

  it("falls back to Node's count on macOS when vm_stat fails or prints no counts", () => {
    assert.equal(freeMbOf('darwin', fakeRun(undefined).run, nodeFree), 300);
    assert.equal(freeMbOf('darwin', fakeRun('vm_stat: error').run, nodeFree), 300);
  });

  it("keeps Node's count on Windows and Linux, running nothing", () => {
    for (const platform of ['win32', 'linux'] as const) {
      const { run, ran } = fakeRun(VM_STAT);
      assert.equal(freeMbOf(platform, run, nodeFree), 300, platform);
      assert.deepEqual(ran, [], platform);
    }
  });

  it('is what the node probe reads as free memory on macOS', () => {
    assert.equal(nodeMemoryProbe('darwin', fakeRun(VM_STAT).run).freeMb(), VM_STAT_AVAILABLE_MB);
  });
});

describe('parseHolders (T2209)', () => {
  it('sums a Windows list by program, `.exe` left out, most memory first', () => {
    const text = [`${1000 * MB},msedge.exe`, `${500 * MB},msedge.exe`, `${2048 * MB},Vmmem`, `${100 * MB},claude.EXE`, ''].join('\r\n');
    assert.deepEqual(parseHolders(text, 1), [
      { name: 'Vmmem', mb: 2048, processes: 1 },
      { name: 'msedge', mb: 1500, processes: 2 },
      { name: 'claude', mb: 100, processes: 1 },
    ]);
  });

  it('reads a `ps` list in KB, a full path by its last part and a slashed kernel name whole', () => {
    const text = '  204800 node\n 102400 /usr/lib/firefox/firefox\n  51200 kworker/0:1\n 1024 Google Chrome Helper\n';
    assert.deepEqual(parseHolders(text, 1024), [
      { name: 'node', mb: 200, processes: 1 },
      { name: 'firefox', mb: 100, processes: 1 },
      { name: 'kworker/0:1', mb: 50, processes: 1 },
      { name: 'Google Chrome Helper', mb: 1, processes: 1 },
    ]);
  });

  it("reads a Linux `ps` command line by its first word's last part, whatever the main thread is named", () => {
    const text = '  204800 node -e setTimeout(()=>{},4000)\n 102400 /usr/bin/node /srv/app/main.js --port 1\n  51200 [kworker/0:1]\n';
    assert.deepEqual(parseHolders(text, 1024, 'commandLine'), [
      { name: 'node', mb: 300, processes: 2 },
      { name: '[kworker/0:1]', mb: 50, processes: 1 },
    ]);
  });

  it('asks `ps` for whole lines on Linux and macOS, so a narrow terminal cuts no program path', () => {
    assert.deepEqual(namedListCommand('linux').args, ['-A', '-ww', '-o', 'rss=,args=']);
    assert.deepEqual(namedListCommand('darwin').args, ['-A', '-ww', '-o', 'rss=,comm=']);
    assert.equal(namedListCommand('win32').file, 'powershell.exe');
  });

  it('leaves out a line with no number or no name, and orders equal holders by name', () => {
    const text = [`${10 * MB},beta`, 'junk', `,nameless`, `${10 * MB}`, `${10 * MB},alpha`, `${99 * MB}`].join('\n');
    assert.deepEqual(parseHolders(text, 1), [
      { name: 'alpha', mb: 10, processes: 1 },
      { name: 'beta', mb: 10, processes: 1 },
    ]);
  });
});

describe('holdersText (T2209)', () => {
  it('names the top three: GB with one decimal from 1 GB, else MB, and the processes of a program with more than one', () => {
    const holders = [
      { name: 'vmmem', mb: 22_938, processes: 1 },
      { name: 'msedge', mb: 21_402, processes: 35 },
      { name: 'claude', mb: 1023, processes: 12 },
      { name: 'node', mb: 400, processes: 3 },
    ];
    assert.equal(holdersText(holders), 'top memory holders: vmmem 22.4 GB, msedge 20.9 GB in 35 processes, claude 1023 MB in 12 processes');
    assert.equal(holdersText(holders, 1), 'top memory holders: vmmem 22.4 GB');
  });

  it('names nothing for a host that lists no holder', () => {
    assert.equal(holdersText([]), undefined);
  });
});

describe('nodeHostMemory holders (T2209)', () => {
  it('lists the programs of this host, node among them with memory held', async () => {
    const holders = await nodeHostMemory(process.platform).holders();
    assert.ok(holders !== undefined, 'the host lists its programs');
    const node = holders.find((holder) => holder.name === 'node');
    assert.ok(node !== undefined && node.mb > 0 && node.processes >= 1, `node holds ${node?.mb} MB`);
    assert.deepEqual(holders.map((holder) => holder.mb), holders.map((holder) => holder.mb).sort((a, b) => b - a), 'most memory first');
  });
});

describe('parseNamedProcessRows (T8494)', () => {
  it('reads a Windows row and its program, whose name may hold commas and blanks', () => {
    assert.deepEqual(parseNamedProcessRows('10,1,2048,500,4096,1250,node.exe\r\n11,10,1024,600,2048,40,My App, v2.EXE\r\n'), [
      { pid: 10, parent: 1, bytes: 2048, startedMs: 500, committed: 4096, cpuMs: 1250, program: 'node' },
      { pid: 11, parent: 10, bytes: 1024, startedMs: 600, committed: 2048, cpuMs: 40, program: 'My App, v2' },
    ]);
  });

  it('gives a line with no name its row alone, and leaves out a damaged or short line', () => {
    assert.deepEqual(parseNamedProcessRows('12,1,1024,0,0,0\n13,1,1024,0,0,0,\n9,x,1,0,0,0,bad.exe\n14,1,1024,node.exe\n\n'), [
      { pid: 12, parent: 1, bytes: 1024, startedMs: 0, committed: 0, cpuMs: 0 },
      { pid: 13, parent: 1, bytes: 1024, startedMs: 0, committed: 0, cpuMs: 0 },
    ]);
  });
});

describe('parseNamedPsRows (T8494)', () => {
  it("reads a Linux row in KB and its program, the command line's first word", () => {
    assert.deepEqual(parseNamedPsRows('    1     0  1024 00:01:02 /usr/bin/node /srv/app/main.js --port 1\n    2     0     0 00:00:00 [kworker/0:1]\n', 'commandLine'), [
      { pid: 1, parent: 0, bytes: 1024, cpuMs: 62_000, program: 'node' },
      { pid: 2, parent: 0, bytes: 0, cpuMs: 0, program: '[kworker/0:1]' },
    ]);
  });

  it('reads a macOS row and its program, whose path may hold blanks', () => {
    assert.deepEqual(parseNamedPsRows('  77    1 2048   0:00.50 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome\n', 'program'), [
      { pid: 77, parent: 1, bytes: 2048, cpuMs: 500, program: 'Google Chrome' },
    ]);
  });

  it('gives a line with no name its row alone, and leaves out a header or damaged line', () => {
    assert.deepEqual(parseNamedPsRows('  PID  PPID   RSS     TIME COMM\n 9 1 1 00:00:01\n 9 x 1 00:00:01 node\n 9 1 node\n', 'program'), [{ pid: 9, parent: 1, bytes: 1, cpuMs: 1000 }]);
  });
});

describe('namedRowsCommand (T8494)', () => {
  it('asks `ps` for whole lines with the name last on Linux and macOS, and gives the memory in bytes', () => {
    const linux = namedRowsCommand('linux');
    const mac = namedRowsCommand('darwin');
    assert.deepEqual(linux.args, ['-A', '-ww', '-o', 'pid=,ppid=,rss=,time=,args=']);
    assert.deepEqual(mac.args, ['-A', '-ww', '-o', 'pid=,ppid=,rss=,time=,comm=']);
    assert.deepEqual(linux.rows('5 1 2 00:00:01 node main.js\n'), [{ pid: 5, parent: 1, bytes: 2048, cpuMs: 1000, program: 'node' }]);
    assert.deepEqual(mac.rows('5 1 2 0:01.00 /opt/my tools/node\n'), [{ pid: 5, parent: 1, bytes: 2048, cpuMs: 1000, program: 'node' }]);
  });

  it('asks PowerShell for the name as the last column on Windows', () => {
    const windows = namedRowsCommand('win32');
    assert.equal(windows.file, 'powershell.exe');
    assert.match(windows.args.at(-1) ?? '', /,\$_\.Name \}$/);
  });
});

describe('withHolders (T8494)', () => {
  it('gives the rows without their program and what each program holds, a row that names none counted in no holder', () => {
    const listed = [
      { pid: 10, parent: 1, bytes: 100 * MB, cpuMs: 5, program: 'node' },
      { pid: 11, parent: 1, bytes: 300 * MB, program: 'claude' },
      { pid: 12, parent: 1, bytes: 50 * MB, program: 'node' },
      { pid: 13, parent: 1, bytes: 900 * MB },
    ];
    assert.deepEqual(withHolders(listed), {
      rows: [
        { pid: 10, parent: 1, bytes: 100 * MB, cpuMs: 5 },
        { pid: 11, parent: 1, bytes: 300 * MB },
        { pid: 12, parent: 1, bytes: 50 * MB },
        { pid: 13, parent: 1, bytes: 900 * MB },
      ],
      holders: [
        { name: 'claude', mb: 300, processes: 1 },
        { name: 'node', mb: 150, processes: 2 },
      ],
    });
  });
});

describe('nodeHostMemory processesWithHolders (T8494)', () => {
  it('lists this process and node among the holders from one list, and leaves out the lister it started', async () => {
    const both = await nodeHostMemory(process.platform).processesWithHolders();
    assert.ok(both !== undefined, 'the host lists its processes');
    const { rows, holders } = both;
    assert.ok(treeMb(process.pid, rows) > 0, 'this process is listed with its memory');
    assert.ok((rows.find((row) => row.pid === process.pid)?.cpuMs ?? -1) >= 0, 'this process is listed with its CPU time');
    assert.deepEqual(
      treeOf(process.pid, rows).filter((row) => row.pid !== process.pid),
      [],
      'this process has no child left in its list: the lister is left out',
    );
    const node = holders.find((holder) => holder.name === 'node');
    assert.ok(node !== undefined && node.mb > 0, `node holds ${node?.mb} MB`);
    assert.ok(holders.reduce((total, holder) => total + holder.processes, 0) <= rows.length, 'the holders count no process the rows leave out');
  });
});
