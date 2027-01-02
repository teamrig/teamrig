import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { MemoryFiles } from '../testing/memory-files.ts';
import { FollowTold } from './follow-told.ts';

const DIR = '/team/state/deploys/follow-told';

describe('FollowTold', () => {
  it('gives the line about a task to one of many claimers, and another task its own', async () => {
    const files = new MemoryFiles();
    const claims = await Promise.all(['dev', 'ops', 'dev'].map((session) => new FollowTold(files, DIR).claim('T1', 'plain', session)));
    assert.deepEqual(claims.filter((won) => won).length, 1);
    assert.equal(await new FollowTold(files, DIR).claim('T2', 'plain', 'dev'), true);
  });

  it('lets an urgent line follow a plain one once, and no plain line follow an urgent one', async () => {
    const told = new FollowTold(new MemoryFiles(), DIR);
    assert.equal(await told.claim('T1', 'plain', 'dev'), true);
    assert.equal(await told.claim('T1', 'urgent', 'dev'), true);
    assert.equal(await told.claim('T1', 'urgent', 'ops'), false);
    assert.equal(await told.claim('T2', 'urgent', 'dev'), true);
    assert.equal(await told.claim('T2', 'plain', 'dev'), false);
  });

  it('is claimed again once given back, or once its task landed', async () => {
    const told = new FollowTold(new MemoryFiles(), DIR);
    await told.claim('T1', 'plain', 'dev');
    await told.giveBack('T1', 'plain');
    assert.equal(await told.claim('T1', 'plain', 'ops'), true);
    await told.claim('T1', 'urgent', 'ops');
    await told.landed('T1');
    assert.equal(await told.claim('T1', 'plain', 'dev'), true);
    assert.equal(await told.claim('T1', 'urgent', 'dev'), true);
  });
});
