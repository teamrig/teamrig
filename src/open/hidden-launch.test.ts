import { describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { launchHidden, type HiddenLauncher, type LauncherPipe } from './hidden-launch.ts';

const LIMIT = 15_000;

class FakePipe extends EventEmitter implements LauncherPipe {
  destroyed = false;
  setEncoding(): void {}
  destroy(): void {
    this.destroyed = true;
  }
}

/** A launcher whose words and end the spec gives; `onKill` is what a kill does to it. */
class FakeLauncher extends EventEmitter implements HiddenLauncher {
  readonly stdout = new FakePipe();
  readonly stderr = new FakePipe();
  kills = 0;
  unrefs = 0;
  private readonly onKill: (launcher: FakeLauncher) => void;

  constructor(onKill: (launcher: FakeLauncher) => void = (launcher) => launcher.emit('close', null)) {
    super();
    this.onKill = onKill;
  }

  kill(): boolean {
    this.kills += 1;
    this.onKill(this);
    return true;
  }

  unref(): void {
    this.unrefs += 1;
  }

  begin(): void {
    this.stdout.emit('data', 'begun');
  }
}

/** Starts the given launchers in turn; `started` counts them. */
function starterOf(launchers: readonly FakeLauncher[]): { readonly start: () => HiddenLauncher; readonly started: () => number } {
  let count = 0;
  return {
    start: () => {
      const launcher = launchers[count];
      count += 1;
      assert.ok(launcher !== undefined, 'more launchers started than the spec gives');
      return launcher;
    },
    started: () => count,
  };
}

/** Lets the promise steps between two tries run. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const mockTimeouts = (t: TestContext): void => t.mock.timers.enable({ apis: ['setTimeout'] });

describe('launchHidden', () => {
  it('gives the exit code and error output of a launcher that ends by itself, and ends nothing', async (t) => {
    mockTimeouts(t);
    const launcher = new FakeLauncher();
    const end = launchHidden(starterOf([launcher]).start, LIMIT);
    launcher.begin();
    launcher.stderr.emit('data', 'no log');
    launcher.emit('close', 1);
    assert.deepEqual(await end, { kind: 'closed', code: 1, stderr: 'no log' });
    t.mock.timers.tick(LIMIT * 3);
    assert.equal(launcher.kills, 0);
  });

  it('puts no limit on a launcher that began', async (t) => {
    mockTimeouts(t);
    const launcher = new FakeLauncher();
    const end = launchHidden(starterOf([launcher]).start, LIMIT);
    launcher.begin();
    t.mock.timers.tick(LIMIT * 3);
    assert.equal(launcher.kills, 0);
    launcher.emit('close', 0);
    assert.deepEqual(await end, { kind: 'closed', code: 0, stderr: '' });
  });

  it('ends a launcher that never began and starts it once more (T7981)', async (t) => {
    mockTimeouts(t);
    const frozen = new FakeLauncher();
    const well = new FakeLauncher();
    const starter = starterOf([frozen, well]);
    const end = launchHidden(starter.start, LIMIT);
    t.mock.timers.tick(LIMIT - 1);
    assert.equal(frozen.kills, 0);
    t.mock.timers.tick(1);
    assert.equal(frozen.kills, 1);
    await settle();
    assert.equal(starter.started(), 2);
    well.begin();
    well.emit('close', 0);
    assert.deepEqual(await end, { kind: 'closed', code: 0, stderr: '' });
    assert.equal(well.kills, 0);
  });

  it('reports a launcher that never began twice as failed, and starts no third', async (t) => {
    mockTimeouts(t);
    const launchers = [new FakeLauncher(), new FakeLauncher()];
    const starter = starterOf(launchers);
    const end = launchHidden(starter.start, LIMIT);
    t.mock.timers.tick(LIMIT);
    await settle();
    t.mock.timers.tick(LIMIT);
    assert.deepEqual(await end, { kind: 'failed', error: 'its launcher did not begin within 15 s, 2 times, and was ended each time' });
    assert.deepEqual(launchers.map((each) => each.kills), [1, 1]);
    assert.equal(starter.started(), 2);
  });

  it('never tries again when the word came as the launcher was being ended, since its program may run', async (t) => {
    mockTimeouts(t);
    const late = new FakeLauncher((launcher) => {
      launcher.begin();
      launcher.emit('close', null);
    });
    const starter = starterOf([late]);
    const end = launchHidden(starter.start, LIMIT);
    t.mock.timers.tick(LIMIT);
    assert.deepEqual(await end, { kind: 'failed', error: 'its launcher began only after 15 s, as it was being ended, so the program may or may not run' });
    assert.equal(starter.started(), 1);
  });

  it('takes a launcher that finished before the kill reached it as ended by itself', async (t) => {
    mockTimeouts(t);
    const late = new FakeLauncher((launcher) => {
      launcher.begin();
      launcher.emit('close', 0);
    });
    const end = launchHidden(starterOf([late]).start, LIMIT);
    t.mock.timers.tick(LIMIT);
    assert.deepEqual(await end, { kind: 'closed', code: 0, stderr: '' });
  });

  it('lets go of a launcher that cannot be ended, and never tries again', async (t) => {
    mockTimeouts(t);
    const stuck = new FakeLauncher(() => undefined);
    const starter = starterOf([stuck]);
    const end = launchHidden(starter.start, LIMIT);
    t.mock.timers.tick(LIMIT);
    t.mock.timers.tick(LIMIT);
    assert.deepEqual(await end, { kind: 'failed', error: 'its launcher did not begin within 15 s and could not be ended' });
    assert.equal(starter.started(), 1);
    assert.deepEqual([stuck.stdout.destroyed, stuck.stderr.destroyed, stuck.unrefs], [true, true, 1]);
  });

  it('rejects with the error of a launcher that cannot be started, thrown or told', async (t) => {
    mockTimeouts(t);
    const thrown = new Error('bad argument');
    await assert.rejects(launchHidden(() => {
      throw thrown;
    }, LIMIT), thrown);
    const launcher = new FakeLauncher();
    const end = launchHidden(starterOf([launcher]).start, LIMIT);
    const told = new Error('spawn EPERM');
    launcher.emit('error', told);
    await assert.rejects(end, told);
    t.mock.timers.tick(LIMIT);
    assert.equal(launcher.kills, 0);
  });
});
