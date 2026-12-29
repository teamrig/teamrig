import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HostReach, HostThread, Tracker } from '../issues/host.ts';
import { FakeIssueHost } from '../testing/fake-issue-host.ts';
import { testHostIssue } from '../testing/host-issue.ts';
import { postOf } from '../testing/open-post-gate.ts';
import { trackerOnly } from '../testing/split-hosts.ts';
import { heldTracker } from './held-tracker.ts';
import { outsideText } from './outside-text.ts';

const TARGET = { repo: 'acme/web', number: 12 };
const QUERY = { words: 'cart', state: 'all', kind: 'all' } as const;
const WORDS = 'words an outsider wrote';
const HELD = outsideText(WORDS);

/** A sound tracker with `reads` in place of its own, whatever they give: a connector built without the types. */
function trackerWith(reads: object): Tracker {
  return Object.assign(trackerOnly(new FakeIssueHost()), { name: 'Loose' }, reads);
}

/** One read a connector answers with `answer`: how a caller asks for it. */
interface Read {
  readonly given: (answer: unknown) => object;
  readonly ask: (tracker: Tracker) => Promise<unknown>;
}

const LIST: Read = { given: (answer) => ({ list: () => Promise.resolve(answer) }), ask: (tracker) => tracker.list(TARGET.repo, '2026-12-01') };
const THREAD: Read = { given: (answer) => ({ thread: () => Promise.resolve(answer) }), ask: (tracker) => tracker.thread(TARGET) };
const WHOLE: Read = {
  given: (answer) => ({ threadReads: { threadRead: () => Promise.resolve(answer) } }),
  ask: (tracker) => tracker.threadReads?.threadRead(TARGET) ?? Promise.resolve('left out'),
};
const SEARCH: Read = {
  given: (answer) => ({ search: { searchIssues: () => Promise.resolve(answer) } }),
  ask: (tracker) => tracker.search?.searchIssues(TARGET.repo, QUERY) ?? Promise.resolve('left out'),
};
const COMMENT: Read = {
  given: (answer) => ({ commentEdits: { commentId: () => '7', commentOf: () => Promise.resolve(answer), editComment: () => Promise.resolve({ kind: 'done' }) } }),
  ask: (tracker) => tracker.commentEdits?.commentOf(TARGET, '7') ?? Promise.resolve('left out'),
};
const COMMENTS: Read = {
  given: (answer) => ({ commentReads: { threadComments: () => Promise.resolve(answer) } }),
  ask: (tracker) => tracker.commentReads?.threadComments(TARGET) ?? Promise.resolve('left out'),
};

describe('heldTracker', () => {
  it('fails a read that gives a bare string, naming what it is and no word of it', async () => {
    const issue = testHostIssue(12);
    const cases: readonly (readonly [Read, unknown, string])[] = [
      [LIST, { kind: 'listed', issues: [issue, { ...issue, title: WORDS }], notes: [] }, "an issue's title"],
      [LIST, { kind: 'listed', issues: [{ ...issue, body: WORDS }], notes: [] }, "an issue's body"],
      [LIST, { kind: 'listed', issues: [{ ...issue, authorName: WORDS }], notes: [] }, "an author's name"],
      [THREAD, { kind: 'read', thread: { body: WORDS } }, "a thread's body"],
      [THREAD, { kind: 'read', thread: { body: HELD, title: WORDS } }, "a thread's title"],
      [WHOLE, { kind: 'read', read: { title: WORDS, body: HELD } }, "a thread's title"],
      [WHOLE, { kind: 'read', read: { title: HELD, body: WORDS } }, "a thread's body"],
      [SEARCH, { kind: 'found', issues: [{ title: HELD }, { title: WORDS }], more: false }, "a found issue's title"],
      [COMMENT, { kind: 'read', author: 'ada', body: WORDS }, "a comment's text"],
      [COMMENTS, { kind: 'read', comments: [{ body: HELD }, { body: WORDS }], more: false }, "a comment's text"],
    ];
    for (const [read, answer, what] of cases) {
      assert.deepEqual(await read.ask(heldTracker(trackerWith(read.given(answer)))), {
        kind: 'failed',
        reason: `the Loose connector gave ${what} it did not hold: it must pass each text it reads through outsideText`,
      });
    }
  });

  it('gives the very answer of a read that held its texts, or that read none', async () => {
    const cases: readonly (readonly [Read, unknown])[] = [
      [LIST, { kind: 'listed', issues: [testHostIssue(12)], notes: ['one note'] }],
      [THREAD, { kind: 'read', thread: { body: HELD, title: HELD } }],
      // A connector may leave a thread's title out.
      [THREAD, { kind: 'read', thread: { body: HELD } }],
      [WHOLE, { kind: 'read', read: { title: HELD, body: HELD } }],
      [SEARCH, { kind: 'found', issues: [{ title: HELD }], more: true }],
      [COMMENT, { kind: 'read', author: 'ada', body: HELD }],
      [COMMENTS, { kind: 'read', comments: [{ body: HELD }], more: true }],
      ...[LIST, THREAD, WHOLE, SEARCH, COMMENT, COMMENTS].map((read) => [read, { kind: 'failed', reason: 'the host is down' }] as const),
      ...[THREAD, WHOLE, COMMENT, COMMENTS].map((read) => [read, { kind: 'missing' }] as const),
    ];
    for (const [read, answer] of cases) {
      assert.equal(await read.ask(heldTracker(trackerWith(read.given(answer)))), answer);
    }
  });

  it('leaves out what the connector leaves out, so a command still says it cannot', () => {
    const tracker = heldTracker(trackerOnly(new FakeIssueHost()));
    assert.equal(tracker.search, undefined);
    assert.equal(tracker.threadReads, undefined);
    assert.equal(tracker.commentEdits, undefined);
    assert.equal(tracker.commentReads, undefined);
    assert.equal(tracker.renames, undefined);
  });

  it('passes every other part on as the connector built it', async () => {
    const renames = { repoName: () => Promise.resolve({ kind: 'missing' }) };
    const edits = COMMENT.given({ kind: 'missing' });
    const tracker = heldTracker(trackerWith({ ...edits, renames }));
    assert.equal(tracker.renames, renames);
    assert.equal(tracker.commentEdits?.commentId('a link'), '7');
    assert.deepEqual(await tracker.commentEdits?.editComment(TARGET, '7', postOf('new')), { kind: 'done' });
  });

  it('runs a class instance on itself, so its private fields are there', async () => {
    const reached: HostReach = { kind: 'reached', access: 'a saved key', scope: 'issues' };
    class Own {
      readonly #reached = reached;
      reach(): Promise<HostReach> {
        return Promise.resolve(this.#reached);
      }
      thread(): Promise<HostThread> {
        return Promise.resolve(this.#reached === reached ? { kind: 'missing' } : { kind: 'failed', reason: 'another this' });
      }
    }
    const own = Object.assign(new Own(), { ...trackerOnly(new FakeIssueHost()), reach: Own.prototype.reach, thread: Own.prototype.thread });
    const tracker = heldTracker(own);
    assert.equal(await tracker.reach(TARGET.repo, 'read'), reached);
    assert.deepEqual(await tracker.thread(TARGET), { kind: 'missing' });
  });

  it('checks a tracker its connector froze', async () => {
    const tracker = heldTracker(Object.freeze(trackerWith(THREAD.given({ kind: 'read', thread: { body: WORDS } }))));
    const got = await tracker.thread(TARGET);
    assert.equal(got.kind, 'failed');
    assert.equal(tracker.labelName('p1'), 'p1');
  });
});
