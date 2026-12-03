import assert from 'node:assert/strict';
import { constants } from 'node:os';
import { describe, it } from 'node:test';
import { DEFAULT_TERM, endOfExit, nodePtyModuleOf, nodePtyStarter, type NodePtyModule } from './node-pty.ts';
import type { PtyStart } from './pty.ts';

const START: PtyStart = { program: 'ai-cli', args: ['--resume', 'a b'], cwd: 'work', env: { TEAMRIG_SESSION: 's1' }, size: { cols: 120, rows: 40 } };

/** A node-pty process as a spec drives it: it keeps what it was sent and lets the spec draw and exit for it. */
class FakeProcess {
  readonly written: string[] = [];
  readonly resized: [number, number][] = [];
  kills = 0;
  private dataListener: (data: string) => void = () => undefined;
  private exitListener: (exit: unknown) => void = () => undefined;

  write(data: string): void {
    this.written.push(data);
  }

  resize(cols: number, rows: number): void {
    this.resized.push([cols, rows]);
  }

  kill(): void {
    this.kills += 1;
  }

  onData(listener: (data: string) => void): void {
    this.dataListener = listener;
  }

  onExit(listener: (exit: unknown) => void): void {
    this.exitListener = listener;
  }

  draw(data: string): void {
    this.dataListener(data);
  }

  exit(exit: unknown): void {
    this.exitListener(exit);
  }
}

/** A node-pty module whose spawn answers `started`, keeping each call's arguments. */
function moduleStarting(started: unknown): { readonly module: NodePtyModule; readonly calls: unknown[][] } {
  const calls: unknown[][] = [];
  return {
    calls,
    module: {
      spawn: (...args: readonly unknown[]) => {
        calls.push([...args]);
        return started;
      },
    },
  };
}

describe('nodePtyModuleOf', () => {
  it("takes spawn from a CommonJS module's default exports, or from the module itself", () => {
    const spawn = (): undefined => undefined;
    assert.equal(nodePtyModuleOf({ default: { spawn } })?.spawn, spawn);
    assert.equal(nodePtyModuleOf({ spawn })?.spawn, spawn);
  });

  it('gives undefined for a module with no spawn function', () => {
    for (const loaded of [undefined, null, 'node-pty', { default: { spawn: 'no' } }, { open: () => undefined }]) {
      assert.equal(nodePtyModuleOf(loaded), undefined, String(loaded));
    }
  });
});

describe('nodePtyStarter', () => {
  it('spawns the program with its arguments, size, folder and environment as given, typed by the default TERM', () => {
    const { module, calls } = moduleStarting(new FakeProcess());
    nodePtyStarter(module).start(START);
    assert.deepEqual(calls, [['ai-cli', ['--resume', 'a b'], { name: DEFAULT_TERM, cols: 120, rows: 40, cwd: 'work', env: { TEAMRIG_SESSION: 's1' } }]]);
  });

  it("keeps the session's own TERM", () => {
    const { module, calls } = moduleStarting(new FakeProcess());
    nodePtyStarter(module).start({ ...START, env: { TERM: 'screen-256color' } });
    assert.deepEqual(calls[0]?.[2], { name: 'screen-256color', cols: 120, rows: 40, cwd: 'work', env: { TERM: 'screen-256color' } });
  });

  it('passes writes, resizes, kills and what the program draws through to the process', () => {
    const process = new FakeProcess();
    const child = nodePtyStarter(moduleStarting(process).module).start(START);
    const drawn: string[] = [];
    child.onData((data) => drawn.push(data));
    child.write('hi\r');
    child.resize({ cols: 90, rows: 30 });
    child.kill();
    process.draw('ready> ');
    assert.deepEqual([process.written, process.resized, process.kills, drawn], [['hi\r'], [[90, 30]], 1, ['ready> ']]);
  });

  it('ends as the process exits: its code, or the name of the signal that stopped it', async () => {
    const coded = new FakeProcess();
    const child = nodePtyStarter(moduleStarting(coded).module).start(START);
    coded.exit({ exitCode: 3, signal: 0 });
    assert.deepEqual(await child.ended, { kind: 'exited', code: 3 });
    const signalled = new FakeProcess();
    const stopped = nodePtyStarter(moduleStarting(signalled).module).start(START);
    signalled.exit({ exitCode: 0, signal: constants.signals.SIGTERM });
    assert.deepEqual(await stopped.ended, { kind: 'signal', signal: 'SIGTERM' });
  });

  it('fails its end on an exit of no known shape', async () => {
    const process = new FakeProcess();
    const child = nodePtyStarter(moduleStarting(process).module).start(START);
    process.exit({ code: 1 });
    await assert.rejects(child.ended, /node-pty reported an exit of no known shape/u);
  });

  it('throws when spawn answers no process, and as spawn throws', () => {
    assert.throws(() => nodePtyStarter(moduleStarting({ write: () => undefined }).module).start(START), /node-pty started no process of the known shape/u);
    const failing: NodePtyModule = {
      spawn: () => {
        throw new Error('File not found: ai-cli');
      },
    };
    assert.throws(() => nodePtyStarter(failing).start(START), /File not found: ai-cli/u);
  });
});

describe('endOfExit', () => {
  it('reads Windows exits with no signal as their code, and a signal Node does not name by its number', () => {
    assert.deepEqual(endOfExit({ exitCode: 1 }), { kind: 'exited', code: 1 });
    assert.deepEqual(endOfExit({ exitCode: 0, signal: 250 }), { kind: 'signal', signal: 'signal 250' });
  });
});
