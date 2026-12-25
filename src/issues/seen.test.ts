import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { textHash } from '../core/text-hash.ts';
import { outsideText } from '../outside-text/outside-text.ts';
import { formatSeen, markChanges, markOf, parseSeen, staleCheck, type Seen } from './seen.ts';
import type { ThreadRead } from './thread-read.ts';

const PR: ThreadRead = {
  state: 'open',
  title: outsideText('Fix the parser'),
  body: outsideText('Closes #4'),
  labels: ['bug', 'status:in review'],
  assignees: ['octocat'],
  comments: 2,
  pull: { head: 'a'.repeat(40), base: 'main', commits: 3, reviews: 1, reviewComments: 0 },
};

const ISSUE: ThreadRead = { ...PR, pull: null };

function seenOf(read: ThreadRead): Seen {
  return { ref: 'gh:acme/web#7', at: 1_000, mark: markOf(read) };
}

describe('the stale-write check (T3211)', () => {
  it('lets a write go when nothing changed since the read, labels and assignees in any order', () => {
    assert.deepEqual(staleCheck(seenOf(PR), markOf({ ...PR, labels: ['status:in review', 'bug'] })), { kind: 'fresh' });
  });

  it('refuses a thread this session never read', () => {
    assert.deepEqual(staleCheck(undefined, markOf(ISSUE)), { kind: 'unread' });
  });

  it('names each change to a pull request: a push, a comment, a review, a review comment, an edit, labels, the base', () => {
    const now: ThreadRead = {
      state: 'open',
      title: outsideText('Fix the parser, take two'),
      body: outsideText('Closes #4 and #5'),
      labels: ['bug', 'blocked'],
      assignees: ['octocat'],
      comments: 3,
      pull: { head: 'b'.repeat(40), base: 'release', commits: 4, reviews: 2, reviewComments: 5 },
    };
    assert.deepEqual(staleCheck(seenOf(PR), markOf(now)), {
      kind: 'changed',
      changes: [
        'head aaaaaaa -> bbbbbbb',
        'commits 3 -> 4',
        'reviews 1 -> 2',
        'review comments 0 -> 5',
        'base main -> release',
        'comments 2 -> 3',
        'title edited',
        'body edited',
        'labels +blocked, -status:in review',
      ],
    });
  });

  it('names a close, a reopen and an assignee change on an issue', () => {
    assert.deepEqual(markChanges(markOf(ISSUE), markOf({ ...ISSUE, state: 'closed', assignees: [] })), ['closed since your read', 'assignees -octocat']);
    assert.deepEqual(markChanges(markOf({ ...ISSUE, state: 'closed' }), markOf(ISSUE)), ['reopened since your read']);
  });

  it('keeps no text: the title and body only as hashes', () => {
    const kept = formatSeen(new Map([['gh:acme/web#7', seenOf(PR)]]));
    assert.equal(kept.includes('Fix the parser'), false);
    assert.equal(kept.includes(textHash('Fix the parser')), true);
  });

  it('reads back what it writes, and reads a damaged or other-format file or entry as unread', () => {
    const seen = new Map([['gh:acme/web#7', seenOf(PR)], ['gh:acme/web#8', { ...seenOf(ISSUE), ref: 'gh:acme/web#8' }]]);
    assert.deepEqual(parseSeen(formatSeen(seen)), seen);
    assert.equal(parseSeen('not json').size, 0);
    assert.equal(parseSeen('{"v":2,"seen":[]}').size, 0);
    const good = JSON.stringify(seenOf(ISSUE));
    const damaged = JSON.stringify({ ...seenOf(PR), ref: 'gh:acme/web#9', mark: { ...markOf(PR), pull: { head: 'x', base: 'main', commits: -1, reviews: 0, reviewComments: 0 } } });
    assert.deepEqual([...parseSeen(`{"v":1,"seen":[${damaged},${good},{"ref":"r","at":1.5}]}`).keys()], ['gh:acme/web#7']);
  });
});
