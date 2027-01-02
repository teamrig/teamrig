import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { commentNode, FakeGh, ghPull, reviewNode, type PullSpec } from '../../../testing/fake-gh.ts';
import { assertSameHeld } from '../../../testing/held-texts.ts';
import { isIssueQuery } from './gh.ts';
import { outsideText, type HostPull } from '../../../plugin-api/index.ts';
import { listPulls, pullOf, type PullListRequest } from './pulls.ts';
import type { RepoAccess } from './tokens.ts';

const TOKEN: RepoAccess = { env: { HOME: '/u', GH_TOKEN: 'read-token' }, owner: 'acme', scope: 'acme', credential: 'teamrig-gh-acme', save: 'save teamrig-gh-acme' };
const ALL: PullListRequest = { repo: 'acme/web', read: 'changed', since: undefined, limit: 200 };

/** A pull request of acme/web as read from what ghPull gives when a test sets nothing. */
function readPull(number: number, overrides: Partial<HostPull> = {}): HostPull {
  return {
    repo: 'acme/web',
    number,
    title: outsideText(`Change ${number}`),
    url: `https://github.com/acme/web/pull/${number}`,
    state: 'open',
    draft: false,
    createdAt: '2030-01-01T00:00:00Z',
    updatedAt: '2030-01-01T00:00:00Z',
    mergedAt: undefined,
    closedAt: undefined,
    authorAssociation: 'OWNER',
    author: 'maintainer',
    authorKind: 'User',
    posts: [],
    head: outsideText('t1-change'),
    fork: false,
    mergeable: 'mergeable',
    checks: 'none',
    review: 'none',
    failedJobs: [],
    closes: [],
    ...overrides,
  };
}

/** Pull requests 1 to `count`, the higher the number the later its change. */
function changed(count: number): ReturnType<typeof ghPull>[] {
  return Array.from({ length: count }, (_, index) => ghPull('acme/web', index + 1, { updatedAt: `2030-01-0${index + 1}T00:00:00Z` }));
}

describe('listPulls', () => {
  it('reads every pull request newest change first, through the shipped query only', async () => {
    const gh = new FakeGh().holdsPulls('acme/web', changed(3));
    const list = await listPulls(gh, TOKEN,ALL);
    assert.equal(list.kind, 'listed');
    assert.deepEqual(list.kind === 'listed' ? list.pulls.map((pull) => pull.number) : [], [3, 2, 1]);
    assert.ok(gh.ran.every((request) => isIssueQuery(request.args)));
  });

  it('reads only the open ones for the open read', async () => {
    const gh = new FakeGh().holdsPulls('acme/web', [...changed(2), ghPull('acme/web', 3, { state: 'MERGED' })]);
    const list = await listPulls(gh, TOKEN,{ ...ALL, read: 'open' });
    assert.deepEqual(list.kind === 'listed' ? list.pulls.map((pull) => pull.number) : [], [2, 1]);
  });

  it('stops at the first one changed before since, so a run reads only what changed', async () => {
    const gh = new FakeGh().pages(1).holdsPulls('acme/web', changed(5));
    const list = await listPulls(gh, TOKEN,{ ...ALL, since: '2030-01-04T00:00:00Z' });
    assertSameHeld(list, { kind: 'listed', pulls: [readPull(5, { updatedAt: '2030-01-05T00:00:00Z' }), readPull(4, { updatedAt: '2030-01-04T00:00:00Z' })], unreadable: 0, full: false });
    assert.equal(gh.ran.length, 3, 'the third page held the first older one');
  });

  it('stops at its limit, and says it left some out only when GitHub has more', async () => {
    const full = await listPulls(new FakeGh().pages(2).holdsPulls('acme/web', changed(5)), TOKEN,{ ...ALL, limit: 4 });
    assert.deepEqual(full.kind === 'listed' ? [full.pulls.length, full.full] : [], [4, true]);
    const exact = await listPulls(new FakeGh().pages(2).holdsPulls('acme/web', changed(4)), TOKEN,{ ...ALL, limit: 4 });
    assert.deepEqual(exact.kind === 'listed' ? [exact.pulls.length, exact.full] : [], [4, false]);
  });

  it('counts an item it cannot read and reads on past it', async () => {
    const gh = new FakeGh().holdsPulls('acme/web', [...changed(2), { ...ghPull('acme/web', 9), state: 'DRAFTED' }]);
    const list = await listPulls(gh, TOKEN,ALL);
    assert.deepEqual(list.kind === 'listed' ? [list.pulls.map((pull) => pull.number), list.unreadable] : [], [[2, 1], 1]);
  });

  it('runs nothing for a repository that is not owner/name', async () => {
    const gh = new FakeGh();
    assert.deepEqual(await listPulls(gh, TOKEN,{ ...ALL, repo: 'acme' }), { kind: 'failed', reason: 'acme is not owner/name: check github.repos' });
    assert.equal(gh.ran.length, 0);
  });

  it('words a refused read for pull requests, naming the permission a token needs', async () => {
    const gh = new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Resource not accessible by personal access token\n' });
    assert.deepEqual(await listPulls(gh, TOKEN, ALL), {
      kind: 'failed',
      reason: 'the token saved as teamrig-gh-acme may not read the pull requests of acme/web: on GitHub, edit that token and set Pull requests to Read-only; its text stays the same, so nothing needs saving again',
    });
  });

  it('fails on output that is not a page of pull requests', async () => {
    const gh = new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 0 }, stdout: '{"data":{"repository":{"issues":{}}}}', stderr: '' });
    assert.deepEqual(await listPulls(gh, TOKEN,ALL), { kind: 'failed', reason: 'gh printed no page of the pull requests of acme/web' });
  });

  it('runs gh with the token only in its environment', async () => {
    const gh = new FakeGh().holdsPulls('acme/web', changed(1));
    await listPulls(gh, TOKEN, ALL);
    assert.equal(gh.ran[0]?.env['GH_TOKEN'], 'read-token');
    assert.ok(!gh.ran[0]?.args.some((arg) => arg.includes('read-token')));
  });
});

describe('pullOf', () => {
  it('reads the state, fork, mergeable, review and check rollup GitHub sends', () => {
    const merged = ghPull('acme/web', 7, {
      state: 'MERGED',
      updatedAt: '2030-01-02T00:00:00Z',
      authorAssociation: 'NONE',
      author: 'outsider',
      head: 'patch-1',
      fork: true,
      mergeable: 'CONFLICTING',
      reviewDecision: 'CHANGES_REQUESTED',
      checks: 'ERROR',
      isDraft: true,
    });
    assertSameHeld(
      pullOf(merged, 'acme/web'),
      readPull(7, {
        state: 'merged',
        draft: true,
        updatedAt: '2030-01-02T00:00:00Z',
        mergedAt: '2030-01-02T00:00:00Z',
        closedAt: '2030-01-02T00:00:00Z',
        authorAssociation: 'NONE',
        author: 'outsider',
        head: outsideText('patch-1'),
        fork: true,
        mergeable: 'conflicting',
        review: 'changes-requested',
        checks: 'failing',
      }),
    );
    const rollups = [['SUCCESS', 'passing'], ['FAILURE', 'failing'], ['PENDING', 'pending'], ['EXPECTED', 'pending'], [null, 'none']] as const;
    for (const [state, checks] of rollups) {
      assert.equal(pullOf(ghPull('acme/web', 1, { checks: state }), 'acme/web')?.checks, checks, String(state));
    }
    assert.equal(pullOf(ghPull('acme/web', 1, { state: 'CLOSED', reviewDecision: 'APPROVED', mergeable: 'UNKNOWN' }), 'acme/web')?.mergedAt, undefined);
  });

  it('names each failed check run with its job id, leaving out passing runs, status contexts and bad ids', () => {
    const run = (name: string, conclusion: string | null, databaseId: unknown) => ({ __typename: 'CheckRun', name, conclusion, databaseId });
    const contexts = [
      run('test (ubuntu-latest)', 'FAILURE', 41),
      run('lint', 'SUCCESS', 42),
      run('test (windows-latest)', 'TIMED_OUT', 43),
      run('build', 'CANCELLED', 44),
      run('setup', 'STARTUP_FAILURE', 45),
      run('still running', null, 46),
      run('no id', 'FAILURE', null),
      run('bad id', 'FAILURE', -1),
      { __typename: 'StatusContext', context: 'ci/external', state: 'FAILURE' },
      'junk',
    ];
    assertSameHeld(pullOf(ghPull('acme/web', 1, { checks: 'FAILURE', contexts }), 'acme/web')?.failedJobs, [
      { name: outsideText('test (ubuntu-latest)'), id: 41 },
      { name: outsideText('test (windows-latest)'), id: 43 },
      { name: outsideText('build'), id: 44, cancelled: true },
      { name: outsideText('setup'), id: 45 },
    ]);
    assert.deepEqual(pullOf(ghPull('acme/web', 1, { checks: null }), 'acme/web')?.failedJobs, []);
  });

  describe('cancelledOnly (T8209)', () => {
    /** A check run that ran from minute `from` to minute `to`, or still runs. */
    const run = (name: string, conclusion: string | null, databaseId: unknown, from: number, to: number) => ({
      __typename: 'CheckRun',
      name,
      conclusion,
      databaseId,
      startedAt: `2030-01-01T00:${String(from).padStart(2, '0')}:00Z`,
      completedAt: conclusion === null ? null : `2030-01-01T00:${String(to).padStart(2, '0')}:00Z`,
    });
    const status = (state: string) => ({ __typename: 'StatusContext', state });
    const lint = run('lint', 'SUCCESS', 1, 0, 5);
    const untaken = run('test (macos)', 'CANCELLED', 2, 0, 20);
    const summary = run('every check passed', 'FAILURE', 3, 20, 21);
    const cancelledOnly = (contexts: readonly unknown[], moreContexts = false): unknown => pullOf(ghPull('acme/web', 1, { checks: 'FAILURE', contexts, moreContexts }), 'acme/web')?.cancelledOnly;

    it('is set when every failure is a cancelled job, or the one check that started after all the others ended', () => {
      const cases: Record<string, readonly unknown[]> = {
        'one cancelled job': [lint, untaken],
        'its summary beside it': [lint, untaken, summary, run('docs', 'SKIPPED', 4, 0, 0), run('size', 'NEUTRAL', 5, 0, 1)],
        'a passing status context': [untaken, summary, status('SUCCESS')],
        'another check still running': [untaken, run('slow', null, 6, 0, 0)],
      };
      for (const [what, contexts] of Object.entries(cases)) {
        assert.equal(cancelledOnly(contexts), true, what);
      }
    });

    it('is left out when another check failed, and on any doubt', () => {
      const cases: Record<string, readonly unknown[]> = {
        'no cancelled job': [lint, summary],
        'a failure while others still ran': [untaken, run('test (linux)', 'FAILURE', 7, 0, 9)],
        'two failures': [untaken, run('test (linux)', 'FAILURE', 7, 0, 9), summary],
        'a last check that timed out': [untaken, run('every check passed', 'TIMED_OUT', 3, 20, 21)],
        'a summary beside a check still running': [untaken, summary, run('slow', null, 6, 0, 0)],
        'a failed summary with no start': [untaken, { ...summary, startedAt: null }],
        'a cancelled job with no id': [run('test (macos)', 'CANCELLED', null, 0, 20)],
        'a conclusion that does not read': [untaken, { ...lint, conclusion: 7 }],
        'a failed status context': [untaken, status('FAILURE')],
        'a pending status context': [untaken, status('PENDING')],
        'a node that does not read': [untaken, 'junk'],
      };
      for (const [what, contexts] of Object.entries(cases)) {
        assert.equal(cancelledOnly(contexts), undefined, what);
      }
      assert.equal(cancelledOnly([lint, untaken], true), undefined, 'contexts cut');
    });
  });

  it('reads the sha of its last commit, with or without checks, and leaves it out when GitHub sends none (T8209)', () => {
    for (const checks of ['FAILURE', null] as const) {
      assert.equal(pullOf(ghPull('acme/web', 1, { checks, oid: 'aaa' }), 'acme/web')?.headCommit, 'aaa', String(checks));
    }
    const pull = pullOf(ghPull('acme/web', 1, { checks: 'FAILURE' }), 'acme/web');
    assert.ok(pull !== null && !('headCommit' in pull));
  });

  describe('landing (#2206)', () => {
    const at = '2030-01-02T00:00:00Z';

    it('reads its place in the merge queue, and since when auto-merge is on and whether a bot switched it on', () => {
      const landing = (spec: PullSpec): HostPull['landing'] => pullOf(ghPull('acme/web', 1, spec), 'acme/web')?.landing;
      assert.deepEqual(landing({ enqueuedAt: at }), { queued: true });
      assert.deepEqual(landing({ autoMerge: { at } }), { queued: false, auto: { at, bot: false } });
      assert.deepEqual(landing({ autoMerge: { at, kind: 'Bot' } }), { queued: false, auto: { at, bot: true } });
      assert.deepEqual(landing({ enqueuedAt: at, autoMerge: { at } }), { queued: true, auto: { at, bot: false } });
    });

    it("counts a deleted account's auto-merge as a person's", () => {
      assert.deepEqual(pullOf(ghPull('acme/web', 1, { autoMerge: { at, kind: null } }), 'acme/web')?.landing, { queued: false, auto: { at, bot: false } });
    });

    it('is left out when neither is on, when GitHub sends neither field, and for an auto-merge with no time', () => {
      const { mergeQueueEntry: _entry, autoMergeRequest: _auto, ...unasked } = ghPull('acme/web', 1);
      for (const item of [ghPull('acme/web', 1), unasked, ghPull('acme/web', 1, { autoMerge: { at: 'soon' } })]) {
        const pull = pullOf(item, 'acme/web');
        assert.ok(pull !== null && !('landing' in pull));
      }
    });
  });

  it('reads its comments and submitted reviews as posts, oldest first, without their text (#1351)', () => {
    const item = ghPull('acme/web', 1, {
      authorKind: 'Bot',
      comments: [commentNode('2030-01-03T00:00:00Z', 'NONE', 'User', { login: 'stranger', body: 'any news?' }), { authorAssociation: 'NONE' }],
      reviews: [reviewNode('2030-01-02T00:00:00Z', 'MEMBER'), reviewNode(null, 'MEMBER')],
    });
    const pull = pullOf(item, 'acme/web');
    assert.equal(pull?.authorKind, 'Bot');
    assert.deepEqual(pull?.posts, [
      { at: '2030-01-02T00:00:00Z', login: 'reviewer', authorAssociation: 'MEMBER', authorKind: 'User' },
      { at: '2030-01-03T00:00:00Z', login: 'stranger', authorAssociation: 'NONE', authorKind: 'User' },
    ]);
  });

  it("reads the issues of its own repository it closes, once each, leaving out another repository's and a bad node", () => {
    const closing = ghPull('acme/web', 8, { closes: [9, 'acme/api#4', 'ACME/Web#12', 9] });
    assert.deepEqual(pullOf(closing, 'acme/web')?.closes, [9, 12]);
    const nodes = [{ number: 0, repository: { nameWithOwner: 'acme/web' } }, { number: 3 }, 'text', { number: 5, repository: { nameWithOwner: 'acme/web' } }];
    assert.deepEqual(pullOf({ ...closing, closingIssuesReferences: { nodes } }, 'acme/web')?.closes, [5]);
    assert.deepEqual(pullOf({ ...closing, closingIssuesReferences: null }, 'acme/web')?.closes, []);
  });

  it('gives null for an item missing what a monitor needs', () => {
    const good = ghPull('acme/web', 1);
    for (const bad of [null, 'text', { ...good, number: 0 }, { ...good, url: 'javascript:alert(1)' }, { ...good, state: 'DRAFT' }, { ...good, updatedAt: 'yesterday' }, { ...good, createdAt: null }, { ...good, headRefName: null }]) {
      assert.equal(pullOf(bad, 'acme/web'), null, JSON.stringify(bad));
    }
  });
});
