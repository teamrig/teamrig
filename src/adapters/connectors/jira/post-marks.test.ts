import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { IssueComment } from '../../../plugin-api/index.ts';
import { jiraPostMarks, markJiraPost } from './post-marks.ts';

const VIEWER = '5b10ac8d82e05b22cc7d4ef5';
const NAMED = '712020:AbC-1';
const NO_ONE: ReadonlySet<string> = new Set();
const post = (login: string, authorKind = 'User'): IssueComment => ({ at: '2026-12-03T08:00:00Z', login, authorAssociation: '', authorKind });

describe('markJiraPost (T5799)', () => {
  it("marks an account the core counts as the team's ours, whatever its case, and any other theirs", () => {
    const team: ReadonlySet<string> = new Set([VIEWER]);
    assert.equal(markJiraPost(post(VIEWER.toUpperCase()), team, NO_ONE), 'ours');
    assert.equal(markJiraPost(post('557058:outsider'), team, NO_ONE), 'theirs');
  });

  it("marks an account connectors.jira.people names ours even when the list named no people", () => {
    assert.equal(markJiraPost(post(NAMED), NO_ONE, new Set([NAMED.toLowerCase()])), 'ours');
  });

  it('reads every comment as an outsider\'s when no account is the team\'s', () => {
    assert.equal(markJiraPost(post(VIEWER), NO_ONE, NO_ONE), 'theirs');
  });

  it('marks a post with no account theirs, never ours', () => {
    assert.equal(markJiraPost(post(''), new Set(['']), new Set([''])), 'theirs');
  });

  it("marks an app's post none, even one under a team account id, so it neither starts nor stops a clock", () => {
    assert.equal(markJiraPost(post('automation', 'Bot'), NO_ONE, NO_ONE), 'none');
    assert.equal(markJiraPost(post(VIEWER, 'Bot'), new Set([VIEWER]), NO_ONE), 'none');
  });
});

describe('jiraPostMarks (T5799)', () => {
  it('binds the account ids of connectors.jira.people, matched without case', () => {
    const marks = jiraPostMarks([NAMED]);
    assert.equal(marks.markPost(post(NAMED.toLowerCase()), NO_ONE), 'ours');
    assert.equal(marks.markPost(post(VIEWER), NO_ONE), 'theirs');
    assert.equal(marks.markPost(post(VIEWER), new Set([VIEWER])), 'ours');
  });
});
