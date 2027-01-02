import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { outsideText } from '../outside-text/outside-text.ts';
import { FakeIssueHost, heldRead, type GivenRead } from '../testing/fake-issue-host.ts';
import { assertSameHeld } from '../testing/held-texts.ts';
import { discussionDraftOf, draftOf, postOf } from '../testing/open-post-gate.ts';
import type { IssueTarget } from './host.ts';
import { markOf, type Seen, type ThreadMark } from './seen.ts';
import { seenRef } from './seen-store.ts';
import { StaleGuardTracker } from './stale-guard.ts';

const TARGET: IssueTarget = { repo: 'acme/web', number: 7 };

const READ: GivenRead = { state: 'open', title: 'Fix it', body: 'Steps', labels: ['bug'], assignees: [], comments: 2, pull: null };

const NOW = 5_000;

/** The mark of `read` once the host handed it on. */
function givenMark(read: GivenRead): ThreadMark {
  return markOf(heldRead(read));
}

/** The session's marks, holding TARGET as `read` showed it. */
function marksOf(read: GivenRead): Map<string, Seen> {
  return new Map([[seenRef(TARGET), { ref: seenRef(TARGET), at: 1_000, mark: givenMark(read) }]]);
}

function guarded(host: FakeIssueHost, read: GivenRead = READ): StaleGuardTracker {
  return new StaleGuardTracker(host, marksOf(read), NOW);
}

describe('the stale-write gate (T3211)', () => {
  it('lets every write through on a thread as the session read it, reading it once', async () => {
    const host = new FakeIssueHost().holdsRead(7, READ);
    const guard = guarded(host);
    assert.deepEqual(await guard.comment(TARGET, postOf('Thanks')), { kind: 'done' });
    assert.deepEqual(await guard.addLabels(TARGET, ['status:in progress']), { kind: 'done' });
    assert.deepEqual(await guard.close(TARGET, 'completed'), { kind: 'done' });
    assert.deepEqual(
      host.calls.map((call) => call.kind),
      ['comment', 'label-add', 'close'],
    );
  });

  it('refuses a write on a thread the session never read, writing nothing', async () => {
    const host = new FakeIssueHost().holdsRead(7, READ);
    const end = await new StaleGuardTracker(host, new Map(), NOW).comment(TARGET, postOf('Thanks'));
    assert.deepEqual(end, { kind: 'failed', reason: 'this session has not read acme/web#7: run teamrig issue read acme/web#7, then write again' });
    assert.deepEqual(host.calls, []);
  });

  it('refuses every write on a thread someone changed since the read, naming each change', async () => {
    const host = new FakeIssueHost().holdsRead(7, { ...READ, comments: 3, labels: ['bug', 'blocked'] });
    const guard = guarded(host);
    const reason = 'acme/web#7 changed since your read (comments 2 -> 3; labels +blocked): run teamrig issue read acme/web#7, then write again';
    assert.deepEqual(await guard.comment(TARGET, postOf('Thanks')), { kind: 'failed', reason });
    assert.deepEqual(await guard.assign(TARGET, ['octocat']), { kind: 'failed', reason });
    assert.deepEqual(await guard.check(TARGET), { kind: 'stale', reason });
    assert.deepEqual(host.calls, []);
    assert.deepEqual(guard.kept(), []);
  });

  it("refuses a pull request pushed since the read, so no write lands on a head the session has not seen", async () => {
    const pull = { head: 'a'.repeat(40), base: 'main', commits: 1, reviews: 0, reviewComments: 0 };
    const host = new FakeIssueHost().holdsRead(7, { ...READ, pull: { ...pull, head: 'b'.repeat(40), commits: 2 } });
    const end = await guarded(host, { ...READ, pull }).comment(TARGET, postOf('LGTM'));
    assert.deepEqual(end, { kind: 'failed', reason: 'acme/web#7 changed since your read (head aaaaaaa -> bbbbbbb; commits 1 -> 2): run teamrig issue read acme/web#7, then write again' });
  });

  it("refuses when the thread cannot be read to check, naming the host's reason", async () => {
    assert.deepEqual(await guarded(new FakeIssueHost().readsWhole({ kind: 'failed', reason: 'gh timed out' })).comment(TARGET, postOf('x')), {
      kind: 'failed',
      reason: 'could not read acme/web#7 to check it is as you read it: gh timed out',
    });
    assert.deepEqual(await guarded(new FakeIssueHost().readsWhole({ kind: 'missing' })).editBody(TARGET, postOf('x', 'issue')), { kind: 'failed', reason: 'found no acme/web#7 to check it is as you read it' });
    assert.deepEqual(await guarded(new FakeIssueHost().readsWhole({ kind: 'failed', reason: 'gh timed out' })).check(TARGET), {
      kind: 'failed',
      reason: 'could not read acme/web#7 to check it is as you read it: gh timed out',
    });
  });

  it("keeps a mark moved by the session's own writes, so its next run's writes go and another's change still refuses", async () => {
    const host = new FakeIssueHost().holdsRead(7, { ...READ, assignees: ['Octocat'] });
    const first = guarded(host, { ...READ, assignees: ['Octocat'] });
    for (const end of [
      await first.comment(TARGET, postOf('Thanks')),
      await first.editBody(TARGET, postOf('New steps', 'issue')),
      await first.addLabels(TARGET, ['status:in progress', 'BUG']),
      await first.removeLabel(TARGET, 'bug'),
      await first.assign(TARGET, ['hubot', 'octocat']),
      await first.unassign(TARGET, 'octocat'),
      await first.close(TARGET),
    ]) {
      assert.deepEqual(end, { kind: 'done' });
    }
    const kept = first.kept();
    assert.deepEqual(kept.map((seen) => seen.at), [NOW]);
    const next = new StaleGuardTracker(host, new Map(kept.map((seen) => [seen.ref, seen])), NOW + 1);
    assert.equal(await next.check(TARGET), undefined);
    host.holdsRead(7, { ...READ, state: 'closed', body: 'New steps', labels: ['status:in progress'], assignees: ['hubot'], comments: 4 });
    const third = new StaleGuardTracker(host, new Map(kept.map((seen) => [seen.ref, seen])), NOW + 2);
    assert.deepEqual(await third.check(TARGET), { kind: 'stale', reason: 'acme/web#7 changed since your read (comments 3 -> 4): run teamrig issue read acme/web#7, then write again' });
  });

  it("moves no mark for a write the host failed, so the next run reads again", async () => {
    const host = new FakeIssueHost().holdsRead(7, READ).failsComment('gh: rate limited');
    const guard = guarded(host);
    assert.deepEqual(await guard.comment(TARGET, postOf('Thanks')), { kind: 'failed', reason: 'gh: rate limited' });
    assert.deepEqual(guard.kept().map((seen) => seen.mark), [givenMark(READ)]);
  });

  it('guards a link on the thread, and passes a write on no thread and every read straight through', async () => {
    const host = new FakeIssueHost().holdsRead(7, { ...READ, comments: 9 });
    const guard = guarded(host);
    assert.equal((await guard.addSubIssue(TARGET, 11)).kind, 'failed');
    assert.equal((await guard.removeSubIssue?.(TARGET, 11))?.kind, 'failed');
    assert.equal((await guard.addBlockedBy(TARGET, 12)).kind, 'failed');
    assert.equal((await guard.open(draftOf({ repo: 'acme/web', title: 'Next', body: '', labels: [] }))).kind, 'opened');
    assert.equal((await guard.thread(TARGET)).kind, 'read');
    assert.equal(guard.name, host.name);
  });

  it('lets every link on a thread as the session read it reach the host, the mark unmoved (T3155)', async () => {
    const host = new FakeIssueHost().holdsRead(7, READ);
    const guard = guarded(host);
    assert.equal((await guard.addSubIssue(TARGET, 11)).kind, 'done');
    assert.equal((await guard.removeSubIssue?.(TARGET, 11))?.kind, 'done');
    assert.equal((await guard.addBlockedBy(TARGET, 12)).kind, 'done');
    assert.deepEqual(host.calls, [
      { kind: 'sub-issue', parent: TARGET, childId: 11 },
      { kind: 'sub-issue-remove', parent: TARGET, childId: 11 },
      { kind: 'blocked-by', target: TARGET, blockerId: 12 },
    ]);
  });

  it('guards a reopen and moves its mark to open, so the next write on the reopened thread goes', async () => {
    const closed: GivenRead = { ...READ, state: 'closed' };
    const host = new FakeIssueHost().holdsRead(7, closed);
    const guard = guarded(host, closed);
    assert.deepEqual(await guard.reopen?.reopenIssue(TARGET), { kind: 'done' });
    assert.deepEqual(guard.kept().map((seen) => seen.mark.state), ['open']);
    const stale = guarded(new FakeIssueHost().holdsRead(7, { ...closed, comments: 3 }), closed);
    assert.equal((await stale.reopen?.reopenIssue(TARGET))?.kind, 'failed');
  });

  it('guards a move (T7571): a stale thread is refused, moving nothing, and a moved one keeps no mark', async () => {
    const stale = new FakeIssueHost().holdsRead(7, { ...READ, comments: 3 });
    const refused = await guarded(stale).transfers?.transferIssue(TARGET, 'acme/ui');
    assert.deepEqual(refused, { kind: 'refused', reason: 'acme/web#7 changed since your read (comments 2 -> 3): run teamrig issue read acme/web#7, then write again' });
    assert.deepEqual(stale.calls, []);
    const host = new FakeIssueHost().holdsRead(7, READ);
    const guard = guarded(host);
    assert.deepEqual(await guard.transfers?.transferIssue(TARGET, 'acme/ui'), { kind: 'moved', target: { repo: 'acme/ui', number: 107 } });
    assert.deepEqual(host.calls, [{ kind: 'transfer', target: TARGET, toRepo: 'acme/ui' }]);
    assert.deepEqual(guard.kept(), []);
  });

  it('keeps the mark of a thread whose move the tracker refused', async () => {
    const host = new FakeIssueHost().holdsRead(7, READ).failsTransfer({ kind: 'refused', reason: 'a pull request' });
    const guard = guarded(host);
    assert.deepEqual(await guard.transfers?.transferIssue(TARGET, 'acme/ui'), { kind: 'refused', reason: 'a pull request' });
    assert.deepEqual(guard.kept().map((seen) => seen.mark), [givenMark(READ)]);
  });

  it('opens a discussion with no thread read, as a new one has none to be stale (T7756)', async () => {
    const host = new FakeIssueHost();
    const guard = guarded(host);
    const draft = { repo: 'acme/web', category: 'Ideas', title: 'A dark theme', body: 'What would it change?' };
    assert.deepEqual(await guard.discussions?.openDiscussion(discussionDraftOf(draft)), { kind: 'opened', number: 1, url: 'https://host.example/acme/web/discussions/1' });
    assert.deepEqual(host.calls, [{ kind: 'discussion', draft }]);
    assert.deepEqual(guard.kept(), []);
  });

  it('stops every guarded write on a tracker with no whole read, and carries the capabilities it lacks as absent', async () => {
    const host = new FakeIssueHost().holdsRead(7, READ).withoutThreadReads().withoutReopen().withoutRenames().withoutTransfer().withoutDiscussions();
    const guard = guarded(host);
    const reason = 'the test host cannot read a thread whole (tracker.threadReads), so no write on acme/web#7 can be checked as you read it';
    assert.deepEqual(await guard.comment(TARGET, postOf('Thanks')), { kind: 'failed', reason });
    assert.deepEqual(await guard.check(TARGET), { kind: 'failed', reason });
    assert.equal(guard.threadReads, undefined);
    assert.equal(guard.reopen, undefined);
    assert.equal(guard.renames, undefined);
    assert.equal(guard.transfers, undefined);
    assert.equal(guard.discussions, undefined);
    assert.deepEqual(host.calls, []);
  });

  it('guards a comment edit, moving no mark, and passes its reads straight through (T5081)', async () => {
    const host = new FakeIssueHost().holdsRead(7, READ).holdsComment(TARGET, '42', 'sync-bot', 'Old words');
    const guard = guarded(host);
    assert.equal(guard.commentEdits?.commentId('https://github.com/acme/web/issues/7#issuecomment-42'), '42');
    assertSameHeld(await guard.commentEdits?.commentOf(TARGET, '42'), { kind: 'read', author: 'sync-bot', body: outsideText('Old words') });
    assert.deepEqual(await guard.commentEdits?.editComment(TARGET, '42', postOf('New words')), { kind: 'done' });
    assert.deepEqual(guard.kept().map((seen) => seen.mark), [givenMark(READ)]);
    assert.equal(host.commentText(TARGET, '42'), 'New words');
    const stale = new FakeIssueHost().holdsRead(7, { ...READ, comments: 3 }).holdsComment(TARGET, '42', 'sync-bot', 'Old words');
    assert.equal((await guarded(stale).commentEdits?.editComment(TARGET, '42', postOf('New words')))?.kind, 'failed');
    assert.deepEqual(stale.calls, []);
    assert.equal(guarded(new FakeIssueHost().withoutCommentEdits()).commentEdits, undefined);
  });

  it("passes the read of a thread's comments straight through, and has none when the tracker has none", async () => {
    const comment = { at: '2026-12-01T09:00:00Z', login: 'ada', authorAssociation: 'NONE', authorKind: 'User' };
    const guard = guarded(new FakeIssueHost().holdsComments(7, [{ ...comment, body: 'It fails here too' }]));
    assertSameHeld(await guard.commentReads?.threadComments(TARGET), { kind: 'read', comments: [{ ...comment, body: outsideText('It fails here too') }], more: false });
    assert.deepEqual(guard.kept(), []);
    assert.equal(guarded(new FakeIssueHost().withoutCommentReads()).commentReads, undefined);
  });

  it("passes the read of a thread's history straight through, and has none when the tracker has none (T7895)", async () => {
    const history = { labels: ['accepted'], labelEvents: [{ label: 'accepted', at: '2026-12-01T09:00:00Z', actor: 'boss', actorKind: 'User' }], editedAt: undefined, renamedAt: undefined };
    const guard = guarded(new FakeIssueHost().holdsHistory(7, history));
    assert.deepEqual(await guard.histories?.threadHistory(TARGET), { kind: 'read', history });
    assert.deepEqual(guard.kept(), []);
    assert.equal(guarded(new FakeIssueHost().withoutHistories()).histories, undefined);
  });

  it('has no sub-issue take-off when the tracker has none (T3155)', () => {
    const guard = guarded(new FakeIssueHost().holdsRead(7, READ).withoutSubIssueRemove());
    assert.equal(guard.removeSubIssue, undefined);
  });

  it('passes the rename read straight through, as it writes nothing (#1496)', async () => {
    const guard = guarded(new FakeIssueHost().moved('acme/old', 'acme/web'));
    assert.deepEqual(await guard.renames?.repoName('acme/web', 'acme/old'), { kind: 'found', name: 'acme/web' });
  });
});
