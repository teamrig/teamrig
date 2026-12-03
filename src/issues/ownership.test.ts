import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AdminRoleRead } from './admin-role.ts';
import { adminText, writeRight, type OwnedTask, type RightFacts } from './ownership.ts';

const ADMIN: AdminRoleRead = { kind: 'admin', role: { team: 'acme', session: 'keeper', setAt: '2030-01-05T10:00:00.000Z' } };
const NONE: AdminRoleRead = { kind: 'none' };

const TASKS: readonly OwnedTask[] = [
  { id: 'T7', owner: 'web', ref: 'gh:acme/web#7' },
  { id: 'T8', owner: 'api', ref: null },
];

/** The facts of `caller` writing on acme/web#9, which no task holds, unless `over` says otherwise; counts admin reads. */
function factsOf(caller: string, over: Partial<RightFacts> = {}, admin: AdminRoleRead = NONE): { facts: RightFacts; adminReads: () => number } {
  let reads = 0;
  const facts: RightFacts = {
    caller,
    shown: 'acme/web#9',
    ref: 'gh:acme/web#9',
    tasks: TASKS,
    answerer: undefined,
    branchTask: undefined,
    admin: async () => {
      reads += 1;
      return admin;
    },
    ...over,
  };
  return { facts, adminReads: () => reads };
}

describe('writeRight', () => {
  it('lets a session write on a thread one of its tasks has as its ref, in any case, without reading the admin role', async () => {
    const { facts, adminReads } = factsOf('web', { shown: 'acme/web#7', ref: 'gh:Acme/Web#7' });
    assert.deepEqual(await writeRight(facts), { kind: 'allowed', why: 'T7 of web has it as its ref' });
    assert.equal(adminReads(), 0);
  });

  it('refuses a session whose task holds a different thread', async () => {
    const right = await writeRight(factsOf('web').facts);
    assert.equal(right.kind, 'refused');
  });

  it("refuses another session on a thread a task of someone else's holds", async () => {
    const right = await writeRight(factsOf('api', { shown: 'acme/web#7', ref: 'gh:acme/web#7' }).facts);
    assert.equal(right.kind, 'refused');
  });

  it('lets the session that owes the reply write, as replies assign hands it on', async () => {
    assert.deepEqual(await writeRight(factsOf('api', { answerer: 'api' }).facts), { kind: 'allowed', why: 'api owes its reply' });
    assert.equal((await writeRight(factsOf('web', { answerer: 'api' }).facts)).kind, 'refused');
  });

  it("lets a session write on a pull request whose own branch names one of its tasks, and no one else's", async () => {
    assert.deepEqual(await writeRight(factsOf('api', { branchTask: 'T8' }).facts), { kind: 'allowed', why: 'its branch is one of T8 of api' });
    const other = await writeRight(factsOf('web', { branchTask: 'T8' }).facts);
    assert.equal(other.kind, 'refused');
    assert.match(other.kind === 'refused' ? other.reason : '', /its branch names T8, which is not web's/u);
  });

  it('refuses a branch naming a task no one has', async () => {
    assert.equal((await writeRight(factsOf('api', { branchTask: 'T99' }).facts)).kind, 'refused');
  });

  it('lets the issue admin write on any thread, and only the admin', async () => {
    assert.deepEqual(await writeRight(factsOf('keeper', {}, ADMIN).facts), { kind: 'allowed', why: 'keeper is the issue admin' });
    const right = await writeRight(factsOf('web', {}, ADMIN).facts);
    assert.deepEqual(right, {
      kind: 'refused',
      reason: 'web writes only on its own issues and pull requests, and acme/web#9 is not one: no task of web has it as its ref, web owes no reply on it; the issue admin, keeper, writes on the rest',
    });
  });

  it('reads a broken role as no admin, naming why', async () => {
    const right = await writeRight(factsOf('keeper', {}, { kind: 'broken', reason: 'the role file was changed' }).facts);
    assert.equal(right.kind, 'refused');
    assert.match(right.kind === 'refused' ? right.reason : '', /the role reads broken \(the role file was changed\)/u);
  });
});

describe('adminText', () => {
  it('names how the owner sets an admin when none is set', () => {
    assert.equal(adminText(NONE), 'the issue admin writes on the rest, and none is set: the owner names one with teamrig owner issue-admin <session>');
  });
});
