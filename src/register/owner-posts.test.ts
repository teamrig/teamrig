import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TEST_POSTS, testPosts } from '../testing/owner-posts.ts';
import { invitedPostOf, MAX_OWNER_POSTS, ownerPostsLines, ownerPostsProblem, parseOwnerPosts, sameOwnerPosts, type OwnerPost, type OwnerPosts } from './owner-posts.ts';

const [ROW] = TEST_POSTS.rows;
assert.ok(ROW !== undefined);
const row: OwnerPost = ROW;
/** A right-to-left override and a zero-width space, built at runtime so this file holds neither. */
const RLO = String.fromCodePoint(0x202e);
const ZERO_WIDTH = String.fromCodePoint(0x200b);

describe('ownerPostsProblem: a card asks for exact posts only (T8018)', () => {
  it('takes one post, and one at each kind of place', () => {
    const rows = [
      row,
      { ...row, kind: 'change-request' as const },
      { ...row, kind: 'advisory' as const, thread: 'ADV-ab12-cd34' },
      { ...row, repository: 'shop' },
      { ...row, repository: 'acme/group/shop.web_2' },
      { ...row, thread: '14', file: 'C:\\w\\reply.md' },
    ];
    assert.equal(ownerPostsProblem(TEST_POSTS), undefined);
    assert.equal(ownerPostsProblem({ rows, hours: 1 }), undefined);
  });

  it('refuses a place that is a pattern, a free address or a way out of the one named', () => {
    const repositories = ['', '*', 'acme/*', 'acme/', '/acme', 'acme//shop', 'acme/..', '../acme', './shop', 'Acme/shop', 'acme/shop?', 'https://forge.example/acme', 'acme shop', 'acme/shop\n'];
    for (const repository of repositories) {
      assert.equal(ownerPostsProblem(testPosts({ repository })), 'post 1: repository is not one exact repository in lowercase', JSON.stringify(repository));
    }
    for (const thread of ['', '0', '012', '-1', '1.5', '*', '12,13', '12\n', '#12', 'ADV-ab12']) {
      assert.equal(ownerPostsProblem(testPosts({ thread })), "post 1: thread is not an issue's number", JSON.stringify(thread));
    }
    assert.equal(ownerPostsProblem(testPosts({ kind: 'change-request', thread: 'x' })), "post 1: thread is not a change request's number");
    for (const thread of ['', '*', '-ab', 'ab-', 'a/b', 'a b']) {
      assert.equal(ownerPostsProblem(testPosts({ kind: 'advisory', thread })), "post 1: thread is not an advisory's id", JSON.stringify(thread));
    }
    for (const tracker of ['', 'Forge', '*', 'forge.example', '1forge']) {
      assert.equal(ownerPostsProblem(testPosts({ tracker })), "post 1: tracker is not a connector's id", JSON.stringify(tracker));
    }
  });

  it('refuses an account with no fixed id, or a name or path that does not read as it is', () => {
    for (const id of ['', '10 01', `1001${ZERO_WIDTH}`, 'x'.repeat(129)]) {
      assert.equal(ownerPostsProblem(testPosts({ account: { ...row.account, id } })), "post 1: account id is not one account's fixed id", JSON.stringify(id));
    }
    for (const name of ['', '  ', `Olive${RLO}renwO`, 'Olive\nOwner', 'x'.repeat(129)]) {
      assert.equal(ownerPostsProblem(testPosts({ account: { ...row.account, name } })), 'post 1: account name is not one plain line', JSON.stringify(name));
    }
    for (const file of ['', 'reply.md', './reply.md', `/w/${RLO}dm.ylper`, '/w/reply.md\n']) {
      assert.equal(ownerPostsProblem(testPosts({ file })), 'post 1: file is not an absolute path on one plain line', JSON.stringify(file));
    }
  });

  it('refuses a short sha256, one in upper case and one with more after it', () => {
    for (const sha256 of ['', 'a'.repeat(63), 'A'.repeat(64), 'g'.repeat(64), `${'a'.repeat(64)}\n`]) {
      assert.equal(ownerPostsProblem(testPosts({ sha256 })), 'post 1: sha256 is not 64 lowercase hex characters', JSON.stringify(sha256));
    }
  });

  it('holds an approval to whole hours, a day at most', () => {
    for (const hours of [0, -1, 1.5, 25, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.equal(ownerPostsProblem({ ...TEST_POSTS, hours }), 'posts hours is not a whole number from 1 to 24', String(hours));
    }
  });

  it('refuses no post, too many, and the same text twice at one place', () => {
    const numbered = (count: number): OwnerPosts => ({ rows: Array.from({ length: count }, (_, index) => ({ ...row, thread: String(index + 1) })), hours: 24 });
    assert.equal(ownerPostsProblem(numbered(0)), 'posts lists 0 rows: a card asks for 1 to 10');
    assert.equal(ownerPostsProblem(numbered(MAX_OWNER_POSTS)), undefined);
    assert.equal(ownerPostsProblem(numbered(MAX_OWNER_POSTS + 1)), 'posts lists 11 rows: a card asks for 1 to 10');
    const other = { ...row, thread: '13' };
    const again = { ...row, account: { id: '1002', name: 'Another' }, file: '/w/copy.md' };
    assert.equal(ownerPostsProblem({ rows: [row, other, again], hours: 24 }), 'post 3: the same text at the same place as post 1');
    assert.equal(ownerPostsProblem({ rows: [row, { ...row, sha256: 'b'.repeat(64) }], hours: 24 }), undefined, 'another text at the same place');
  });

  it("names the row by its number and never prints its place, file or text's hash", () => {
    const secret = { ...row, kind: 'advisory' as const, thread: 'ADV-private', repository: 'Acme/hidden' };
    const problem = ownerPostsProblem({ rows: [row, secret], hours: 24 }) ?? '';
    assert.match(problem, /^post 2: /);
    for (const part of [secret.thread, secret.repository, secret.file, secret.sha256]) {
      assert.equal(problem.includes(part), false, part);
    }
  });
});

describe('parseOwnerPosts: the posts a register line gives (T8018)', () => {
  const line = (change: Readonly<Record<string, unknown>>): unknown => ({ rows: [{ ...row, ...change }], hours: 24 });

  it('reads what was written, and leaves out a part it does not know', () => {
    assert.deepEqual(parseOwnerPosts(JSON.parse(JSON.stringify(TEST_POSTS))), TEST_POSTS);
    assert.deepEqual(parseOwnerPosts(line({ extra: 1 })), TEST_POSTS);
  });

  it('refuses what is no list of posts, a kind or an action it does not know, and a part of another type', () => {
    const shape = 'posts needs rows as a list and hours as a number';
    for (const bad of ['all', null, [], {}, { rows: row, hours: 24 }, { rows: [row] }, { rows: [row], hours: '24' }]) {
      assert.equal(parseOwnerPosts(bad), shape, JSON.stringify(bad));
    }
    assert.equal(parseOwnerPosts({ rows: ['a post'], hours: 24 }), 'post 1: not an object');
    assert.equal(parseOwnerPosts(line({ kind: 'release' })), 'post 1: kind is none of issue, change-request, advisory');
    assert.equal(parseOwnerPosts(line({ action: 'close' })), 'post 1: action is none of comment');
    for (const part of ['tracker', 'repository', 'thread', 'file', 'sha256']) {
      assert.equal(parseOwnerPosts(line({ [part]: 12 })), 'post 1: tracker, repository, thread, file and sha256 are not all text', part);
    }
    for (const account of [undefined, '1001', { id: 1001, name: 'Olive Owner' }, { id: '1001' }]) {
      assert.equal(parseOwnerPosts(line({ account })), 'post 1: account needs id and name as text', JSON.stringify(account));
    }
  });

  it('holds a line written by hand to what the command takes', () => {
    assert.equal(parseOwnerPosts(line({ repository: 'acme/*' })), 'post 1: repository is not one exact repository in lowercase');
    assert.equal(parseOwnerPosts({ ...TEST_POSTS, hours: 1000 }), 'posts hours is not a whole number from 1 to 24');
  });
});

describe('sameOwnerPosts and ownerPostsLines (T8018)', () => {
  it('tells two lists apart by a row, their order and how long they hold, and none from some', () => {
    const two: OwnerPosts = { rows: [row, { ...row, thread: '13' }], hours: 24 };
    assert.equal(sameOwnerPosts(undefined, undefined), true);
    assert.equal(sameOwnerPosts(TEST_POSTS, undefined), false);
    assert.equal(sameOwnerPosts(undefined, TEST_POSTS), false);
    assert.equal(sameOwnerPosts(TEST_POSTS, testPosts()), true);
    assert.equal(sameOwnerPosts(TEST_POSTS, { ...TEST_POSTS, hours: 23 }), false);
    assert.equal(sameOwnerPosts(two, { ...two, rows: [...two.rows].reverse() }), false);
  });

  it('prints a line per post, numbered, then how long the approval holds', () => {
    const lines = ownerPostsLines({ rows: [row, { ...row, kind: 'advisory', thread: 'ADV-ab12' }], hours: 6 });
    assert.deepEqual(lines, [
      `post 1: comment on issue 12 of acme/shop (forge) as Olive Owner (account 1001): /w/tasks/T5/reply.md, sha256 ${'a'.repeat(64)}`,
      `post 2: comment on advisory ADV-ab12 of acme/shop (forge) as Olive Owner (account 1001): /w/tasks/T5/reply.md, sha256 ${'a'.repeat(64)}`,
      'posts hold: 6 h from the answer',
    ]);
  });
});

describe('invitedPostOf: a post only the people let into its place read (T8018)', () => {
  it('names the first advisory by its number, and none among issues and change requests', () => {
    const advisory: OwnerPost = { ...row, kind: 'advisory', thread: 'ADV-ab12' };
    assert.equal(invitedPostOf({ rows: [row, advisory, { ...advisory, thread: 'ADV-cd34' }], hours: 24 }), 2);
    assert.equal(invitedPostOf({ rows: [row, { ...row, kind: 'change-request' }], hours: 24 }), undefined);
    assert.equal(invitedPostOf(undefined), undefined);
  });
});
