import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { defaultFollows, followReadiness, isLanded, type FollowedTask, type FollowLook } from './follows.ts';

const SET_AT = '2026-11-17T08:00:00.000Z';

function task(id: string, status: FollowedTask['status'], after: readonly string[] = []): FollowedTask {
  return { id, owner: 'dev', status, statusAt: SET_AT, after };
}

function lookOf(tasks: readonly FollowedTask[], follows: readonly string[], extra: Partial<FollowLook> = {}): FollowLook {
  const byId = new Map(tasks.map((one) => [one.id, one]));
  return { own: 'T10', follows, task: (id) => byId.get(id), mergedAt: () => undefined, team: 'web', ...extra };
}

describe('isLanded', () => {
  it('counts a verifying or done task as landed, and no other status', () => {
    assert.equal(isLanded(task('T1', 'verifying'), undefined), true);
    assert.equal(isLanded(task('T1', 'done'), undefined), true);
    for (const status of ['open', 'in-progress', 'waiting'] as const) {
      assert.equal(isLanded(task('T1', status), undefined), false, status);
    }
  });

  it('counts a merge since its status last changed, and not one before it', () => {
    assert.equal(isLanded(task('T1', 'waiting'), '2026-11-17T08:30:00.000Z'), true);
    assert.equal(isLanded(task('T1', 'waiting'), SET_AT), true);
    assert.equal(isLanded(task('T1', 'in-progress'), '2026-11-17T07:59:00.000Z'), false);
  });
});

describe('defaultFollows', () => {
  it("follows a merge or ship step's own after-links while the key is on", () => {
    const own = { after: ['T3', 'T4'] };
    assert.deepEqual(defaultFollows('merge', own, true), ['T3', 'T4']);
    assert.deepEqual(defaultFollows('ship', own, true), ['T3', 'T4']);
  });

  it('follows nothing for another kind, with the key off, or with no task', () => {
    const own = { after: ['T3'] };
    assert.deepEqual(defaultFollows('test', own, true), []);
    assert.deepEqual(defaultFollows('build', own, true), []);
    assert.deepEqual(defaultFollows('merge', own, false), []);
    assert.deepEqual(defaultFollows('merge', undefined, true), []);
  });
});

describe('followReadiness', () => {
  it('goes once every followed task has landed, and at once with none to follow', () => {
    const tasks = [task('T1', 'verifying'), task('T2', 'waiting')];
    assert.deepEqual(followReadiness(lookOf(tasks, ['T1', 'T2'], { mergedAt: (id) => (id === 'T2' ? '2026-11-17T09:00:00.000Z' : undefined) })), { kind: 'go' });
    assert.deepEqual(followReadiness(lookOf([], [])), { kind: 'go' });
  });

  it('waits on each task not landed, named with its status, once each', () => {
    const tasks = [task('T1', 'verifying'), task('T2', 'waiting'), task('T3', 'in-progress')];
    assert.deepEqual(followReadiness(lookOf(tasks, ['T1', 'T2', 'T3', 'T2'])), {
      kind: 'wait',
      reason: 'waiting on T2 (waiting), T3 (in-progress) to land, not yet in line',
      pending: [
        { id: 'T2', status: 'waiting', owner: 'dev' },
        { id: 'T3', status: 'in-progress', owner: 'dev' },
      ],
    });
  });

  it('ignores the step naming its own task', () => {
    assert.deepEqual(followReadiness(lookOf([task('T10', 'in-progress')], ['T10'])), { kind: 'go' });
  });

  it('refuses an id the team does not hold, never reading it as landed', () => {
    assert.deepEqual(followReadiness(lookOf([task('T1', 'done')], ['T1', 'T99'])), { kind: 'refuse', reason: 'T99 is no task of team web' });
  });

  it('refuses a followed task that was dropped', () => {
    assert.deepEqual(followReadiness(lookOf([task('T2', 'dropped')], ['T2'])), { kind: 'refuse', reason: 'T2 was dropped' });
  });

  it("reads a moved id as the task it moved to", () => {
    const moved = task('T7', 'waiting');
    const look = lookOf([], ['T2'], { task: (id) => (id === 'T2' || id === 'T7' ? moved : undefined) });
    assert.deepEqual(followReadiness(look), { kind: 'wait', reason: 'waiting on T7 (waiting) to land, not yet in line', pending: [{ id: 'T7', status: 'waiting', owner: 'dev' }] });
  });

  it('refuses a cycle of after-links back to its own task', () => {
    const tasks = [task('T2', 'waiting', ['T3']), task('T3', 'in-progress', ['T10'])];
    assert.deepEqual(followReadiness(lookOf(tasks, ['T2'])), {
      kind: 'refuse',
      reason: 'its after-links run in a cycle (T10 after T2 after T3 after T10), so no task in it lands first: drop one of them',
    });
  });

  it('refuses a cycle further up, which its followed task would wait on for ever', () => {
    const tasks = [task('T2', 'waiting', ['T3']), task('T3', 'open', ['T2'])];
    assert.equal(followReadiness(lookOf(tasks, ['T2'], { own: undefined })).kind, 'refuse');
  });

  it('reads no cycle through a task that landed or was dropped, nor a diamond', () => {
    const landed = [task('T2', 'waiting', ['T3']), task('T3', 'verifying', ['T10'])];
    assert.equal(followReadiness(lookOf(landed, ['T2'])).kind, 'wait');
    const dropped = [task('T2', 'waiting', ['T3']), task('T3', 'dropped', ['T10'])];
    assert.equal(followReadiness(lookOf(dropped, ['T2'])).kind, 'wait');
    const diamond = [task('T2', 'waiting', ['T4']), task('T3', 'waiting', ['T4']), task('T4', 'open')];
    assert.equal(followReadiness(lookOf(diamond, ['T2', 'T3'])).kind, 'wait');
  });
});
