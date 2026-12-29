import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MS_PER_DAY } from '../core/time.ts';
import type { HostPull } from '../issues/pull.ts';
import { outsideText } from '../outside-text/outside-text.ts';
import { formatAuthors, isActiveContributor, parseAuthors, recordAuthors } from './contributors.ts';

const NOW = Date.UTC(2030, 0, 31, 12);
const OURS = new Set(['octocat']);
const RULE = { activeDays: 30, contributors: [] };

/** A pull request as a read gives it; only its author's fields and update time matter here. */
function pull(author: string, updatedAt: number, fields: Partial<Pick<HostPull, 'authorAssociation' | 'authorKind'>> = {}): HostPull {
  return {
    repo: 'acme/web',
    number: 1,
    title: outsideText('Change'),
    url: 'https://github.com/acme/web/pull/1',
    state: 'merged',
    draft: false,
    createdAt: new Date(updatedAt).toISOString(),
    updatedAt: new Date(updatedAt).toISOString(),
    mergedAt: undefined,
    closedAt: undefined,
    authorAssociation: fields.authorAssociation ?? 'CONTRIBUTOR',
    author,
    authorKind: fields.authorKind ?? 'User',
    posts: [],
    head: outsideText('patch-1'),
    fork: true,
    mergeable: 'mergeable',
    checks: 'none',
    review: 'none',
    failedJobs: [],
    closes: [],
  };
}

describe('recordAuthors (T5798)', () => {
  it("keeps an outside author's newest pull request time by lowercase login", () => {
    const record = recordAuthors(new Map(), [pull('Ada', NOW - 2 * MS_PER_DAY), pull('ada', NOW - MS_PER_DAY), pull('ada', NOW - 5 * MS_PER_DAY)], OURS, NOW, 30);
    assert.deepEqual([...record], [['ada', NOW - MS_PER_DAY]]);
  });

  it('leaves out our own authors, the repository owner, bots and a deleted account', () => {
    const pulls = [pull('octocat', NOW, { authorAssociation: 'MEMBER' }), pull('boss', NOW, { authorAssociation: 'OWNER' }), pull('dependabot', NOW, { authorKind: 'Bot' }), pull('', NOW)];
    assert.deepEqual([...recordAuthors(new Map(), pulls, OURS, NOW, 30)], []);
  });

  it('counts a collaborator the team never named as outside, as the clock times them (#1366)', () => {
    assert.deepEqual([...recordAuthors(new Map(), [pull('contrib', NOW, { authorAssociation: 'COLLABORATOR' })], OURS, NOW, 30)], [['contrib', NOW]]);
  });

  it('keeps an author a later read no longer sees, and drops one past the window', () => {
    const before = new Map([['ada', NOW - 10 * MS_PER_DAY], ['bob', NOW - 31 * MS_PER_DAY]]);
    assert.deepEqual([...recordAuthors(before, [], OURS, NOW, 30)], [['ada', NOW - 10 * MS_PER_DAY]]);
  });
});

describe('isActiveContributor (T5798)', () => {
  const record = new Map([['ada', NOW - 30 * MS_PER_DAY]]);

  it('is true inside the window, at its edge too, and false past it', () => {
    assert.equal(isActiveContributor('ADA', record, RULE, NOW), true);
    assert.equal(isActiveContributor('ada', record, RULE, NOW + 1), false);
  });

  it('is true for a listed login with no pull request, and false for anyone else or no login', () => {
    assert.equal(isActiveContributor('Grace', record, { ...RULE, contributors: ['grace'] }, NOW), true);
    assert.equal(isActiveContributor('stranger', record, RULE, NOW), false);
    assert.equal(isActiveContributor('', record, { ...RULE, contributors: [''] }, NOW), false);
  });
});

describe('the contributors file (T5798)', () => {
  it('reads back what it wrote, and reads a damaged file, another format or a bad entry as none', () => {
    const record = new Map([['bob', NOW], ['ada', NOW - 1]]);
    assert.deepEqual(parseAuthors(formatAuthors(record)), new Map([['ada', NOW - 1], ['bob', NOW]]));
    assert.deepEqual(parseAuthors('{'), new Map());
    assert.deepEqual(parseAuthors(JSON.stringify({ v: 2, authors: { ada: NOW } })), new Map());
    assert.deepEqual(parseAuthors(JSON.stringify({ v: 1, authors: { ada: 'soon', bob: NOW } })), new Map([['bob', NOW]]));
  });
});
