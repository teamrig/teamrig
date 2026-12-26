import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Env } from '../core/home.ts';
import { loadClosure } from '../testing/load-closure.ts';
import { nodeSlowHookFiles, SLOW_HOOK_LOG_BYTES, SLOW_HOOK_MARK_MS, slowHookLogs, watchSlowHook, type SlowHookDeps, type SlowHookFiles } from './slow-hook.ts';

const HOME = join('/kit', 'home');
const LOGS = slowHookLogs(HOME);
const STARTED_AT = Date.UTC(2026, 11, 26, 1, 0, 0);
const ID = `42-${STARTED_AT}`;

function parseLines(text: string): unknown[] {
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line): unknown => JSON.parse(line));
}

/** The files in memory: an append needs its folder and a new folder its parent, as on disk. */
class FakeFiles implements SlowHookFiles {
  readonly texts = new Map<string, string>();
  readonly folders = new Set<string>([HOME]);

  append(path: string, text: string): void {
    if (!this.folders.has(dirname(path))) {
      throw new Error(`no folder for ${path}`);
    }
    this.texts.set(path, (this.texts.get(path) ?? '') + text);
  }

  makeFolder(path: string): void {
    if (!this.folders.has(dirname(path))) {
      throw new Error(`no parent for ${path}`);
    }
    this.folders.add(path);
  }

  size(path: string): number {
    return this.texts.get(path)?.length ?? 0;
  }

  rename(from: string, to: string): void {
    this.texts.set(to, this.texts.get(from) ?? '');
    this.texts.delete(from);
  }

  lines(path = LOGS.live): unknown[] {
    return parseLines(this.texts.get(path) ?? '');
  }
}

/** A hook's process as the recorder sees it: its clock, its one timer and its exit. */
class FakeRun {
  nowMs = 200;
  readonly timers: { readonly fire: () => void; readonly ms: number; unrefs: number }[] = [];
  readonly exits: (() => void)[] = [];
  readonly deps: SlowHookDeps;

  constructor(env: Env = { TEAMRIG_HOME: HOME }) {
    const { exits, timers } = this;
    this.deps = {
      process: {
        on(_event, listener) {
          exits.push(listener);
        },
        pid: 42,
        env,
      },
      clock: { timeOrigin: STARTED_AT, now: () => this.nowMs },
      setTimeout: (fire, ms) => {
        const timer = { fire, ms, unrefs: 0 };
        timers.push(timer);
        return {
          unref: () => {
            timer.unrefs += 1;
          },
        };
      },
      homedir: () => '/users-folder/u',
    };
  }

  /** Lets the process reach the mark, its timer firing. */
  reachMark(): void {
    this.nowMs = SLOW_HOOK_MARK_MS;
    for (const timer of this.timers) {
      timer.fire();
    }
  }

  endAt(ms: number): void {
    this.nowMs = ms;
    for (const listener of this.exits) {
      listener();
    }
  }
}

const HOSTLESS = { v: 1, id: ID, hook: 'prompt', at: '2026-12-26T01:00:00.000Z' };
const BEGUN = { ...HOSTLESS, host: 'some-host' };
const ARGV = ['hook', 'prompt', '--host', 'some-host'];

describe('watchSlowHook (T8047)', () => {
  it('writes nothing for a hook that ends under the mark', () => {
    const run = new FakeRun();
    const files = new FakeFiles();
    watchSlowHook(ARGV, run.deps, files);
    run.endAt(SLOW_HOOK_MARK_MS - 1);
    assert.deepEqual([...files.texts], []);
    assert.deepEqual([...files.folders], [HOME]);
  });

  it('counts the mark from the process start, by a timer that never holds the process open', () => {
    const run = new FakeRun();
    watchSlowHook(ARGV, run.deps, new FakeFiles());
    assert.deepEqual(
      run.timers.map(({ ms, unrefs }) => ({ ms, unrefs })),
      [{ ms: SLOW_HOOK_MARK_MS - 200, unrefs: 1 }],
    );
  });

  it('asks for no negative wait when the process is past the mark before it is armed', () => {
    const run = new FakeRun();
    run.nowMs = SLOW_HOOK_MARK_MS + 5_000;
    watchSlowHook(ARGV, run.deps, new FakeFiles());
    assert.deepEqual(
      run.timers.map(({ ms }) => ms),
      [0],
    );
  });

  it('writes one line at the mark, and its end as a second', () => {
    const run = new FakeRun();
    const files = new FakeFiles();
    watchSlowHook(ARGV, run.deps, files);
    run.reachMark();
    assert.deepEqual(files.lines(), [BEGUN]);
    run.endAt(4_200.4);
    assert.deepEqual(files.lines(), [BEGUN, { v: 1, id: ID, end: '2026-12-26T01:00:04.200Z', ms: 4_200 }]);
  });

  it('writes both lines at the end when work that held the event loop kept the timer from firing', () => {
    const run = new FakeRun();
    const files = new FakeFiles();
    watchSlowHook(ARGV, run.deps, files);
    run.endAt(9_000);
    assert.deepEqual(files.lines(), [BEGUN, { v: 1, id: ID, end: '2026-12-26T01:00:09.000Z', ms: 9_000 }]);
  });

  it('watches no other command, and no hook whose name is not a plain word', () => {
    for (const argv of [[], ['list'], ['hook'], ['hook', '--host'], ['hook', '../x'], ['hook', 'a'.repeat(65)]]) {
      const run = new FakeRun();
      watchSlowHook(argv, run.deps, new FakeFiles());
      assert.deepEqual([run.timers.length, run.exits.length], [0, 0], argv.join(' '));
    }
  });

  it('leaves out a host that is not given or not a plain word', () => {
    for (const argv of [['hook', 'prompt'], ['hook', 'prompt', '--host'], ['hook', 'prompt', '--host', 'Some Host']]) {
      const run = new FakeRun();
      const files = new FakeFiles();
      watchSlowHook(argv, run.deps, files);
      run.reachMark();
      assert.deepEqual(files.lines(), [HOSTLESS], argv.join(' '));
    }
  });

  it("writes under the user's own kit home when the environment names none", () => {
    const run = new FakeRun({});
    const files = new FakeFiles();
    const kitHome = join('/users-folder/u', '.teamrig');
    files.folders.add(kitHome);
    watchSlowHook(ARGV, run.deps, files);
    run.reachMark();
    assert.deepEqual(files.lines(slowHookLogs(kitHome).live), [BEGUN]);
  });

  it('never makes the kit home, and lets no failed write out', () => {
    const run = new FakeRun();
    const files = new FakeFiles();
    files.folders.clear();
    watchSlowHook(ARGV, run.deps, files);
    run.reachMark();
    run.endAt(4_000);
    assert.deepEqual([...files.texts], []);
    assert.deepEqual([...files.folders], []);
  });

  it('lets no failure to find the home folder out', () => {
    const run = new FakeRun({});
    const files = new FakeFiles();
    const homedir = (): string => {
      throw new Error('no home folder');
    };
    watchSlowHook(ARGV, { ...run.deps, homedir }, files);
    run.reachMark();
    run.endAt(4_000);
    assert.deepEqual([...files.texts], []);
  });

  it('moves a full record aside, over the one before it', () => {
    const run = new FakeRun();
    const files = new FakeFiles();
    const full = 'x'.repeat(SLOW_HOOK_LOG_BYTES);
    files.folders.add(dirname(LOGS.live));
    files.texts.set(LOGS.live, full);
    files.texts.set(LOGS.old, 'older');
    watchSlowHook(ARGV, run.deps, files);
    run.reachMark();
    assert.equal(files.texts.get(LOGS.old), full);
    assert.deepEqual(files.lines(), [BEGUN]);
  });
});

describe('nodeSlowHookFiles', () => {
  it('appends, sizes, moves and makes one folder on disk, and a missing file is 0 bytes', () => {
    const folder = mkdtempSync(join(tmpdir(), 'teamrig-slow-files-'));
    try {
      const logs = slowHookLogs(folder);
      assert.equal(nodeSlowHookFiles.size(logs.live), 0);
      assert.throws(() => nodeSlowHookFiles.append(logs.live, 'a'));
      nodeSlowHookFiles.makeFolder(dirname(logs.live));
      nodeSlowHookFiles.append(logs.live, 'ab');
      nodeSlowHookFiles.append(logs.live, 'c');
      assert.equal(nodeSlowHookFiles.size(logs.live), 3);
      writeFileSync(logs.old, 'older');
      nodeSlowHookFiles.rename(logs.live, logs.old);
      assert.equal(readFileSync(logs.old, 'utf8'), 'abc');
      assert.equal(existsSync(logs.live), false);
      assert.throws(() => nodeSlowHookFiles.makeFolder(join(folder, 'gone', 'hooks')));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

const SRC = fileURLToPath(new URL('..', import.meta.url));
/** What Node loads when it starts the entry, which loads `cli/node-main.ts` by a dynamic import only: a stand-in goes beside the copy. */
const COPIED = loadClosure(fileURLToPath(new URL('./main.ts', import.meta.url)), SRC, (file) => readFileSync(file, 'utf8'));
/** A CLI whose hook works for as many milliseconds as argv's last word says. */
const NODE_MAIN = `export async function runWithNode(argv) {
  await new Promise((resolve) => setTimeout(resolve, Number(argv.at(-1))));
  return 0;
}
`;
/** When a wait on a copy gives up, so a recorder that writes nothing fails its spec instead of hanging it. */
const GIVE_UP_MS = 60_000;

/** A running copy of the entry: its process, its exit code once it ended, and the record it writes. */
interface Copy {
  readonly child: ChildProcess;
  readonly ended: Promise<number | null>;
  readonly live: string;
}

/** Hands `use` a copy of the entry whose mark is 1 ms, so any run passes it, started as a hook that works for `workMs`. */
async function withCopy(workMs: number, use: (copy: Copy) => Promise<void>): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'teamrig-slow-hook-'));
  try {
    writeFileSync(join(folder, 'package.json'), '{ "type": "module" }\n');
    for (const name of COPIED) {
      mkdirSync(dirname(join(folder, name)), { recursive: true });
      copyFileSync(join(SRC, name), join(folder, name));
    }
    const recorder = join(folder, 'cli', 'slow-hook.ts');
    const mark = 'export const SLOW_HOOK_MARK_MS = 1;';
    const shortened = readFileSync(recorder, 'utf8').replace(/^export const SLOW_HOOK_MARK_MS = 3_000;$/m, mark);
    assert.ok(shortened.includes(mark), 'slow-hook.ts declares SLOW_HOOK_MARK_MS = 3_000');
    writeFileSync(recorder, shortened);
    writeFileSync(join(folder, 'cli', 'node-main.ts'), NODE_MAIN);
    const home = join(folder, 'home');
    mkdirSync(home);
    const args = [join(folder, 'cli', 'main.ts'), 'hook', 'prompt-refuse', String(workMs)];
    const child = spawn(process.execPath, args, { env: { ...process.env, TEAMRIG_HOME: home }, stdio: 'ignore' });
    const ended = new Promise<number | null>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    const giveUp = setTimeout(() => child.kill('SIGKILL'), GIVE_UP_MS);
    try {
      await use({ child, ended, live: slowHookLogs(home).live });
    } finally {
      clearTimeout(giveUp);
      child.kill('SIGKILL');
      await ended;
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Waits until the copy wrote its first line, or gives up. */
async function firstLine(live: string): Promise<void> {
  const until = Date.now() + GIVE_UP_MS;
  while (!(existsSync(live) && readFileSync(live, 'utf8').endsWith('\n'))) {
    assert.ok(Date.now() < until, 'the copy wrote no line');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function keysOf(line: unknown): string[] {
  assert.ok(typeof line === 'object' && line !== null);
  return Object.keys(line);
}

describe('main.ts records its slow hooks (T8047)', () => {
  it('leaves a run killed midway as a line with no end', async () => {
    await withCopy(2 * GIVE_UP_MS, async ({ child, ended, live }) => {
      await firstLine(live);
      child.kill('SIGKILL');
      await ended;
      assert.deepEqual(parseLines(readFileSync(live, 'utf8')).map(keysOf), [['v', 'id', 'hook', 'at']]);
    });
  });

  it('writes the end of a run that finishes', async () => {
    await withCopy(50, async ({ ended, live }) => {
      assert.equal(await ended, 0);
      assert.deepEqual(parseLines(readFileSync(live, 'utf8')).map(keysOf), [
        ['v', 'id', 'hook', 'at'],
        ['v', 'id', 'end', 'ms'],
      ]);
    });
  });
});
