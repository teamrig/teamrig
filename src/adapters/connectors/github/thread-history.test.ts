import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ghIssue, labeledEvent, renamedEvent } from '../../../testing/fake-gh.ts';
import { threadHistoryIn } from './thread-history.ts';

/** An answer to the history query holding `issueOrPullRequest` as gh prints it. */
function answer(issueOrPullRequest: unknown): string {
  return JSON.stringify({ data: { repository: { issueOrPullRequest } } });
}

describe('threadHistoryIn (T7895)', () => {
  it('reads the labels on a thread, who put each on, its last edit and its newest change of title', () => {
    const timeline = [
      renamedEvent('2030-01-02T00:00:00Z'),
      labeledEvent('accepted', 'maintainer', '2030-01-03T00:00:00Z'),
      renamedEvent('2030-01-05T00:00:00Z'),
      labeledEvent('bug', 'triage', '2030-01-04T00:00:00Z', 'Bot'),
    ];
    assert.deepEqual(threadHistoryIn(answer(ghIssue('acme/web', 7, { labels: ['accepted', 'bug'], lastEditedAt: '2030-01-01T00:00:00Z', timeline }))), {
      kind: 'read',
      history: {
        labels: ['accepted', 'bug'],
        labelEvents: [
          { label: 'accepted', at: '2030-01-03T00:00:00Z', actor: 'maintainer', actorKind: 'User' },
          { label: 'bug', at: '2030-01-04T00:00:00Z', actor: 'triage', actorKind: 'Bot' },
        ],
        editedAt: '2030-01-01T00:00:00Z',
        renamedAt: '2030-01-05T00:00:00Z',
      },
    });
  });

  it('reads a thread never labelled, edited or renamed', () => {
    assert.deepEqual(threadHistoryIn(answer(ghIssue('acme/web', 7))), { kind: 'read', history: { labels: [], labelEvents: [], editedAt: undefined, renamedAt: undefined } });
  });

  it('keeps the label of an account GitHub no longer has, with no login to take for a person', () => {
    const read = threadHistoryIn(answer(ghIssue('acme/web', 7, { timeline: [{ ...labeledEvent('accepted', 'x', '2030-01-03T00:00:00Z'), actor: null }] })));
    assert.ok(read.kind === 'read');
    assert.deepEqual(read.history.labelEvents, [{ label: 'accepted', at: '2030-01-03T00:00:00Z', actor: '', actorKind: '' }]);
  });

  it('is missing when GitHub answers null', () => {
    assert.deepEqual(threadHistoryIn(answer(null)), { kind: 'missing' });
  });

  it('is unreadable, never a thread with no edit, when a part is off its shape', () => {
    const issue = ghIssue('acme/web', 7);
    const { lastEditedAt: _left, ...noEditField } = issue;
    const event = (part: unknown): string => answer({ ...issue, timelineItems: { nodes: [labeledEvent('accepted', 'maintainer', '2030-01-03T00:00:00Z'), part] } });
    const odd: readonly string[] = [
      '',
      '{}',
      JSON.stringify({ data: { repository: null } }),
      JSON.stringify({ data: { repository: {} } }),
      answer('7'),
      answer(noEditField),
      answer({ ...issue, lastEditedAt: 'soon' }),
      answer({ ...issue, lastEditedAt: 0 }),
      answer({ ...issue, labels: null }),
      answer({ ...issue, timelineItems: { nodes: null } }),
      event(null),
      event({ __typename: 'RenamedTitleEvent' }),
      event({ __typename: 'RenamedTitleEvent', createdAt: 'soon' }),
      event({ ...labeledEvent('accepted', 'ada', '2030-01-04T00:00:00Z'), createdAt: null }),
      event({ ...labeledEvent('accepted', 'ada', '2030-01-04T00:00:00Z'), label: null }),
      event({ __typename: 'UnlabeledEvent', createdAt: '2030-01-04T00:00:00Z' }),
    ];
    for (const stdout of odd) {
      assert.deepEqual(threadHistoryIn(stdout), { kind: 'unreadable' }, stdout);
    }
  });
});
