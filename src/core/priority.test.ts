import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { constants } from 'node:os';
import { nodeProgramRunner } from './program-runner.ts';
import { atNormalPriority, lowerStep, NODE_PRIORITIES, raiseToNormal, STEP_PRIORITY, type Priorities } from './priority.ts';

/** Priorities held in a map, each `set` recorded; `fail` makes a read or a set throw as the system does. */
class FakePriorities implements Priorities {
  readonly sets: Array<readonly [number, number]> = [];
  failing: 'of' | 'set' | undefined;
  private readonly held: Map<number, number>;

  constructor(held: Map<number, number>) {
    this.held = held;
  }

  of(pid: number): number {
    if (this.failing === 'of') {
      throw new Error('ESRCH: no such process');
    }
    return this.held.get(pid) ?? constants.priority.PRIORITY_NORMAL;
  }

  set(pid: number, priority: number): void {
    if (this.failing === 'set') {
      throw new Error('EACCES: permission denied');
    }
    this.sets.push([pid, priority]);
    this.held.set(pid, priority);
  }
}

describe('raiseToNormal', () => {
  const { PRIORITY_ABOVE_NORMAL, PRIORITY_BELOW_NORMAL, PRIORITY_NORMAL } = constants.priority;

  it('raises a program that inherited a lower priority, and leaves one at normal or above', () => {
    const priorities = new FakePriorities(new Map([[41, PRIORITY_BELOW_NORMAL], [42, PRIORITY_NORMAL], [43, PRIORITY_ABOVE_NORMAL]]));
    for (const pid of [41, 42, 43]) {
      raiseToNormal(priorities, pid);
    }
    assert.deepEqual(priorities.sets, [[41, PRIORITY_NORMAL]]);
  });

  it('leaves a program at its priority, without failing it, when the system cannot read or set it', () => {
    for (const failing of ['of', 'set'] as const) {
      const priorities = new FakePriorities(new Map([[41, PRIORITY_BELOW_NORMAL]]));
      priorities.failing = failing;
      assert.doesNotThrow(() => raiseToNormal(priorities, 41));
      assert.deepEqual(priorities.sets, []);
    }
  });

  // POSIX lets no process without privilege raise a priority, and only Windows' key read asks for it.
  if (process.platform === 'win32') {
    it('runs a program at normal under a below-normal parent, as a queued step\'s key read is', async () => {
      const own = NODE_PRIORITIES.of(process.pid);
      const print = ['-e', 'process.stdin.once("data", () => { process.stdout.write(String(require("node:os").getPriority())); process.stdin.destroy(); })'];
      const request = { program: process.execPath, args: print, input: 'go' };
      NODE_PRIORITIES.set(process.pid, STEP_PRIORITY);
      try {
        const started = (pid: number): void => raiseToNormal(NODE_PRIORITIES, pid);
        const [raised, inherited] = await Promise.all([
          nodeProgramRunner(60_000, undefined, { started })(request),
          nodeProgramRunner(60_000)(request),
        ]);
        assert.equal(raised.stdout, String(PRIORITY_NORMAL));
        assert.equal(inherited.stdout, String(STEP_PRIORITY));
      } finally {
        NODE_PRIORITIES.set(process.pid, own);
      }
    });
  }
});

describe('atNormalPriority (T7966)', () => {
  const { PRIORITY_BELOW_NORMAL, PRIORITY_HIGH, PRIORITY_LOW, PRIORITY_NORMAL } = constants.priority;

  it('runs the work at normal under a lowered process, then puts its own priority back', () => {
    for (const own of [PRIORITY_BELOW_NORMAL, PRIORITY_LOW]) {
      const priorities = new FakePriorities(new Map([[41, own]]));
      assert.equal(atNormalPriority(() => priorities.of(41), priorities, 41), PRIORITY_NORMAL);
      assert.equal(priorities.of(41), own);
    }
  });

  it('puts the priority back when the work throws', () => {
    const priorities = new FakePriorities(new Map([[41, PRIORITY_BELOW_NORMAL]]));
    assert.throws(() => atNormalPriority(() => { throw new Error('work failed'); }, priorities, 41), /work failed/);
    assert.equal(priorities.of(41), PRIORITY_BELOW_NORMAL);
  });

  it('sets nothing on a process at normal or above', () => {
    for (const own of [PRIORITY_NORMAL, PRIORITY_HIGH]) {
      const priorities = new FakePriorities(new Map([[41, own]]));
      assert.equal(atNormalPriority(() => 'done', priorities, 41), 'done');
      assert.deepEqual(priorities.sets, []);
    }
  });

  it('runs the work all the same when the system cannot read or set the priority, as POSIX without privilege', () => {
    for (const failing of ['of', 'set'] as const) {
      const priorities = new FakePriorities(new Map([[41, PRIORITY_BELOW_NORMAL]]));
      priorities.failing = failing;
      assert.equal(atNormalPriority(() => 'done', priorities, 41), 'done');
      assert.deepEqual(priorities.sets, []);
    }
  });
});

describe('lowerStep', () => {
  it('is below normal priority, so the owner’s apps win the CPU', () => {
    assert.equal(STEP_PRIORITY, constants.priority.PRIORITY_BELOW_NORMAL);
  });

  it('lowers a step that runs at normal priority', () => {
    const priorities = new FakePriorities(new Map());
    lowerStep(priorities, 41);
    assert.deepEqual(priorities.sets, [[41, STEP_PRIORITY]]);
  });

  it('never raises a step that runs lower already', () => {
    const priorities = new FakePriorities(new Map([[41, constants.priority.PRIORITY_LOW]]));
    lowerStep(priorities, 41);
    assert.deepEqual(priorities.sets, []);
  });

  it('leaves a step at its priority, without failing it, when the system cannot read or set it', () => {
    for (const failing of ['of', 'set'] as const) {
      const priorities = new FakePriorities(new Map());
      priorities.failing = failing;
      assert.doesNotThrow(() => lowerStep(priorities, 41));
      assert.deepEqual(priorities.sets, []);
    }
  });
});

describe('NODE_PRIORITIES', () => {
  // A run that starts below normal (under `teamrig queue`) hands that priority to every step, so lowerStep never sets
  // one there: this spec sets and reads a real process's priority whatever the run starts at.
  it('sets and reads back the priority of a process on this host', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30_000)'], { stdio: 'ignore' });
    await once(child, 'spawn');
    try {
      const pid = child.pid;
      assert.ok(pid !== undefined);
      NODE_PRIORITIES.set(pid, constants.priority.PRIORITY_LOW);
      assert.equal(NODE_PRIORITIES.of(pid), constants.priority.PRIORITY_LOW);
    } finally {
      child.kill();
    }
  });
});
