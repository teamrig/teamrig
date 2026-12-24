import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { branchTaskOf, folderTaskOf } from './branch-task.ts';

describe('folderTaskOf', () => {
  it('reads the task a worktree folder is named for, after a type or another word too, the first id counting', () => {
    assert.equal(folderTaskOf('t4-parser'), 'T4');
    assert.equal(folderTaskOf('fix-t12-parser'), 'T12');
    assert.equal(folderTaskOf('proof-T12-old-code-t5'), 'T12');
    assert.equal(folderTaskOf('app-t4'), 'T4');
  });

  it('finds none in a folder named for no task', () => {
    assert.equal(folderTaskOf('main'), undefined);
    assert.equal(folderTaskOf('fix-t4parser'), undefined);
    assert.equal(folderTaskOf('fix-xt4-parser'), undefined);
    assert.equal(folderTaskOf('fix-t05-parser'), undefined);
  });
});

describe('branchTaskOf', () => {
  it('reads the task a branch is named for', () => {
    assert.equal(branchTaskOf('t4-parser'), 'T4');
    assert.equal(branchTaskOf('T1319-worktree-owners'), 'T1319');
    assert.equal(branchTaskOf('t12'), 'T12');
  });

  it('reads a task id that starts a later part of the name, the first one counting', () => {
    assert.equal(branchTaskOf('feat/t4-parser'), 'T4');
    assert.equal(branchTaskOf('lead/fix/T5-routes'), 'T5');
    assert.equal(branchTaskOf('feat/t4/parser'), 'T4');
    assert.equal(branchTaskOf('fix/t4-a/t5-b'), 'T4');
  });

  it('finds none in a branch named for no task', () => {
    assert.equal(branchTaskOf('main'), undefined);
    assert.equal(branchTaskOf('tools-t4'), undefined);
    assert.equal(branchTaskOf('t4parser'), undefined);
    assert.equal(branchTaskOf('feat/xt4-parser'), undefined);
    assert.equal(branchTaskOf('feat/parser-t4'), undefined);
    assert.equal(branchTaskOf(undefined), undefined);
  });

  it('reads no task from an id with a leading zero, which the register never writes (T3269)', () => {
    assert.equal(branchTaskOf('t05-parser'), undefined);
    assert.equal(branchTaskOf('feat/T012-routes'), undefined);
    assert.equal(branchTaskOf('t0'), undefined);
    assert.equal(branchTaskOf('feat/t05-a/t5-b'), 'T5');
  });
});
