import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MANAGED_LABEL_SPECS, MAX_COMMENT, outsideText, withStampFooter, type HostPull, type JsonRecord } from '../../../plugin-api/index.ts';
import { secretScanner } from '../../../testing/adapter-deps.ts';
import { FakeCredentials, TEST_OWNERS } from '../../../testing/fake-credentials.ts';
import { commentNode, FakeGh, ghCommit, ghIssue, ghPull, ghPullStand, labeledEvent, restComment, sentBody, sentOf, STAND_HEAD } from '../../../testing/fake-gh.ts';
import { assertSameHeld } from '../../../testing/held-texts.ts';
import { discussionDraftOf, draftOf, labelPostOf, postOf } from '../../../testing/open-post-gate.ts';
import {
  assigneeReadArgs,
  COMMENTS_PAGE,
  commentReadArgs,
  commitReadArgs,
  isAssigneeRead,
  isCommentEdit,
  isCommentRead,
  isCommentsRead,
  isPullFilesRead,
  isIssueAssign,
  isIssueAssigneeRead,
  issueAssigneeReadArgs,
  isIssueBodyEdit,
  isIssueClose,
  isIssueReopen,
  isIssueComment,
  isIssueCreate,
  isIssueQuery,
  isIssueSearch,
  issueSearchArgs,
  isIssueRead,
  isIssueUnassign,
  isLabelAdd,
  isFileLabelCreate,
  isLabelCreate,
  isLabelFileRead,
  isLabelRead,
  isLabelRemove,
  isFieldValueSet,
  isIssueTypeSet,
  isLinkAdd,
  isPullRead,
  isAllowedGh,
  isRepoRead,
  isReviewRead,
  isWatchProbe,
  isUserRead,
  LabelFileReads,
  labelCreateArgs,
  pullApproveArgs,
  pullCompareArgs,
  pullEnqueueArgs,
  pullMergeArgs,
  pullStandArgs,
  PULL_FILES_PAGE,
  userReadArgs,
  repoReadArgs,
  threadHistoryArgs,
  issueReadArgs,
  issueTransferArgs,
  discussionCreateCall,
  isAllowedGhCall,
  type GhRequest,
  type GhResult,
  type GhRunner,
} from './gh.ts';
import { fullNameIn, GitHubIssueHost, githubCommentId, issueIdIn, labelNamesIn, loginIn, postedCommentIn, pullMarkIn, threadIn, threadReadIn } from './host.ts';
import { ISSUE_LIMIT, issuePageArgs } from './issues.ts';
import { CLOSED_ISSUES_QUERY, discussionCategoriesArgs, PULL_PAGE_SIZE } from './queries.ts';
import { PULL_LIMIT } from './pulls.ts';
import { COMMIT_FILES_MAX, COMPARE_COMMITS_MAX } from './pull-work.ts';
import { RepoTokens } from './tokens.ts';

const ENV = { HOME: '/u' };
const TARGET = { repo: 'acme/web', number: 7 };
const DRAFT = draftOf({ repo: 'acme/web', title: 'Fix login', body: 'Steps', labels: ['bug'] });

function hostWith(
  gh: GhRunner,
  credentials: FakeCredentials = new FakeCredentials().savesTokensFor(TEST_OWNERS),
  stamp = true,
): GitHubIssueHost {
  return new GitHubIssueHost(gh, new RepoTokens(credentials, ENV), secretScanner(['tok_[a-z0-9]{8}']), stamp);
}


/** Whether `text` carries one footer, at its end: stamping takes every earlier footer out first, so only such a text stays as it is. */
function stampedOnce(text: string | undefined): boolean {
  return text !== undefined && withStampFooter(text) === text;
}

/** A gh whose closed read fails, as a rate limit hit between the two reads would; the open read is one page. */
class ClosedFails implements GhRunner {
  readonly ran: GhRequest[] = [];
  private readonly open: readonly JsonRecord[];

  constructor(open: readonly JsonRecord[]) {
    this.open = open;
  }

  async run(request: GhRequest): Promise<GhResult> {
    this.ran.push(request);
    const page = { data: { repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: this.open } } } };
    return request.args.includes(`query=${CLOSED_ISSUES_QUERY}`)
      ? { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'HTTP 403: API rate limit exceeded\n' }
      : { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify(page), stderr: '' };
  }
}

/** A pull request as GitHub's REST issue read prints it. */
const REST_PULL = { state: 'open', title: 'Fix it', body: 'Closes #4', labels: [{ name: 'bug' }], assignees: [], comments: 3, pull_request: { url: 'x' } };

/** The fields GitHub's REST pull request read prints that its mark takes. */
const PULL_FIELDS = { head: { sha: 'f'.repeat(40), ref: 't1' }, base: { ref: 'main', sha: 'e'.repeat(40) }, commits: 2, review_comments: 5 };

/** The path of the one page of #7's reviews the whole read takes. */
const REVIEWS_PATH = 'repos/acme/web/pulls/7/reviews?per_page=100';

/** A gh that answers each read by its path with the JSON given, Not Found for any other. */
class PathGh implements GhRunner {
  readonly ran: (readonly string[])[] = [];
  private readonly answers: Readonly<Record<string, unknown>>;

  constructor(answers: Readonly<Record<string, unknown>>) {
    this.answers = answers;
  }

  /** The paths read, in order. */
  get paths(): string[] {
    return this.ran.map((args) => args[1] ?? '');
  }

  run(request: GhRequest): Promise<GhResult> {
    this.ran.push(request.args);
    const answer = this.answers[request.args[1] ?? ''];
    return Promise.resolve(
      answer === undefined ? { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' } : { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify(answer), stderr: '' },
    );
  }
}

describe('GitHubIssueHost.reach', () => {
  it('words the access for what the run does, scoped to the owner', async () => {
    const host = hostWith(new FakeGh(), new FakeCredentials().saves('teamrig-gh-acme', 'k'));
    assert.deepEqual(await host.reach('acme/web', 'read'), { kind: 'reached', access: 'acme: read with the token saved as teamrig-gh-acme', scope: 'acme' });
    assert.deepEqual(await host.reach('acme/api', 'open'), { kind: 'reached', access: 'acme: opens issues with the token saved as teamrig-gh-acme', scope: 'acme' });
  });

  it("words the access as the repository's own when it has its own key, and runs gh with that key", async () => {
    const gh = new FakeGh();
    const host = hostWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'owner-key').saves('teamrig-gh-acme.web', 'web-key'));
    assert.deepEqual(await host.reach('acme/web', 'read'), { kind: 'reached', access: 'acme/web: read with the token saved as teamrig-gh-acme.web', scope: 'acme/web' });
    assert.deepEqual(await host.reach('acme/api', 'read'), { kind: 'reached', access: 'acme: read with the token saved as teamrig-gh-acme', scope: 'acme' });
    await host.list('acme/web', '2029-12-25');
    assert.ok(gh.ran.length > 0);
    assert.ok(gh.ran.every((request) => request.env['GH_TOKEN'] === 'web-key'));
  });
});

describe('GitHubIssueHost.list', () => {
  it('reads the open issues, then those closed since the day, a page of each shipped query when a page holds them', async () => {
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 7), ghIssue('acme/web', 8, { state: 'CLOSED', stateReason: 'COMPLETED' })]);
    const list = await hostWith(gh).list('acme/web', '2029-12-25');
    assert.equal(list.kind, 'listed');
    assert.deepEqual(list.kind === 'listed' && list.issues.map((issue) => [issue.number, issue.state]), [[7, 'open'], [8, 'closed']]);
    assert.deepEqual(list.kind === 'listed' && list.notes, []);
    assert.deepEqual(
      gh.ran.map((request) => request.args),
      [
        issuePageArgs({ repo: 'acme/web', state: 'open', limit: ISSUE_LIMIT }, undefined),
        issuePageArgs({ repo: 'acme/web', state: 'closed', closedSince: '2029-12-25', limit: ISSUE_LIMIT }, undefined),
      ],
    );
    assert.ok(gh.ran.every((request) => isIssueQuery(request.args)));
  });

  it('says when a list may be cut short, or held items it could not read', async () => {
    // One more open issue than the limit: the read stops at the limit with a page still on GitHub.
    const many = Array.from({ length: ISSUE_LIMIT + 1 }, (_, index) => ghIssue('acme/web', index + 1));
    const gh = new FakeGh().holds('acme/web', [...many, { ...ghIssue('acme/web', 900, { state: 'CLOSED' }), number: 'nine hundred' }]);
    const list = await hostWith(gh).list('acme/web', '2029-12-25');
    assert.deepEqual(list.kind === 'listed' && list.notes, [
      `the open list reached ${ISSUE_LIMIT} issues, so it may leave some out`,
      '1 closed item(s) gh printed did not read as issues and were left out',
    ]);
    // T5451: the push reads this to name an unlisted issue as cut off, not closed.
    assert.equal(list.kind === 'listed' && list.cut, true);
  });

  it('says how many issues it read with no label and title history, as GitHub gave only part of it', async () => {
    const timeline = Array.from({ length: 320 }, () => labeledEvent('teamrig', 'maintainer', '2030-01-03T00:00:00Z'));
    const gh = new FakeGh().capsEvents(310).holds('acme/web', [ghIssue('acme/web', 7, { labels: ['teamrig'], timeline }), ghIssue('acme/web', 8)]);
    const list = await hostWith(gh).list('acme/web', '2029-12-25');
    assert.deepEqual(list.kind === 'listed' && list.notes, ['GitHub gave only part of the label and title history of 1 open issue(s), so they were read as ones with none']);
    assert.equal(list.kind === 'listed' && list.cut, false);
  });

  it('lists the newest open issue of a repository past 500 open issues, as the list runs oldest first', async () => {
    // T4949: a cap of 500 left every newer open issue out of the sync and the status push.
    const many = Array.from({ length: 600 }, (_, index) => ghIssue('acme/web', index + 1));
    const list = await hostWith(new FakeGh().holds('acme/web', many)).list('acme/web', '2029-12-25');
    assert.equal(list.kind, 'listed');
    assert.equal(list.kind === 'listed' && list.issues.length, 600);
    assert.ok(list.kind === 'listed' && list.issues.some((issue) => issue.number === 600));
    assert.deepEqual(list.kind === 'listed' && list.notes, []);
    assert.equal(list.kind === 'listed' && list.cut, false);
  });

  it('gives nothing of the repository when either read fails', async () => {
    assert.deepEqual(await hostWith(new FakeGh()).list('acme/nope', '2029-12-25'), {
      kind: 'failed',
      reason: 'acme/nope is not visible to the token saved as teamrig-gh-acme: check github.repos, and on GitHub give that token this repository',
    });
    const gh = new ClosedFails([ghIssue('acme/web', 7)]);
    assert.deepEqual(await hostWith(gh).list('acme/web', '2029-12-25'), {
      kind: 'failed',
      reason: 'gh api graphql for the issues of acme/web exited with code 1: HTTP 403: API rate limit exceeded',
    });
    assert.equal(gh.ran.length, 2);
  });
});

describe('GitHubIssueHost.search (T4860)', () => {
  const QUERY = { words: 'login', state: 'open', kind: 'issue' } as const;

  it('searches one page of the repository through the allowlisted search, and reads what it found', async () => {
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 7, { title: 'Login fails' }), ghIssue('acme/web', 8, { title: 'Docs' })]);
    assertSameHeld(await hostWith(gh).search.searchIssues('acme/web', QUERY), {
      kind: 'found',
      issues: [{ target: { repo: 'acme/web', number: 7 }, title: outsideText('Login fails'), state: 'open', pull: false }],
      more: false,
    });
    assert.deepEqual(gh.ran.map((request) => request.args), [issueSearchArgs('acme/web', QUERY)]);
    assert.ok(gh.ran.every((request) => isIssueSearch(request.args)));
  });

  it('searches both kinds as two searches, issues then pull requests, since GitHub refuses a query of neither', async () => {
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 7, { title: 'Login fails' })]);
    const all = { ...QUERY, kind: 'all' } as const;
    assertSameHeld(await hostWith(gh).search.searchIssues('acme/web', all), {
      kind: 'found',
      issues: [{ target: { repo: 'acme/web', number: 7 }, title: outsideText('Login fails'), state: 'open', pull: false }],
      more: false,
    });
    assert.deepEqual(
      gh.ran.map((request) => request.args),
      [issueSearchArgs('acme/web', { ...QUERY, kind: 'issue' }), issueSearchArgs('acme/web', { ...QUERY, kind: 'pull' })],
    );
  });

  it('fails both kinds on the first search that fails, reading no further', async () => {
    const down = new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'HTTP 403: API rate limit exceeded\n' });
    const found = await hostWith(down).search.searchIssues('acme/web', { ...QUERY, kind: 'all' });
    assert.equal(found.kind, 'failed');
    assert.equal(down.ran.length, 1);
  });

  it('refuses words that would reach past the repository, running no gh', async () => {
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 7)]);
    const found = await hostWith(gh).search.searchIssues('acme/web', { ...QUERY, words: 'x repo:other/secret' });
    assert.deepEqual(found, { kind: 'failed', reason: 'a search stays in its repository: its words may not name a repo:, org:, user: or owner: qualifier' });
    assert.deepEqual(gh.ran, []);
  });

  it('refuses words that are only double quotes, running no gh', async () => {
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 7)]);
    const found = await hostWith(gh).search.searchIssues('acme/web', { ...QUERY, words: '"" "' });
    assert.deepEqual(found, { kind: 'failed', reason: 'the words hold nothing to look for once their double quotes are dropped' });
    assert.deepEqual(gh.ran, []);
  });

  it('fails when GitHub shows no repository, or gh prints no search answer', async () => {
    const missing = new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' });
    assert.deepEqual(await hostWith(missing).search.searchIssues('acme/web', QUERY), { kind: 'failed', reason: 'GitHub shows no repository acme/web to search, or the access may not see it' });
    const odd = new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 0 }, stdout: '{}', stderr: '' });
    assert.deepEqual(await hostWith(odd).search.searchIssues('acme/web', QUERY), { kind: 'failed', reason: 'gh printed no search answer for acme/web' });
  });
});

describe('GitHubIssueHost.pulls', () => {
  it('reads every open pull request, then those changed since the time, through the shipped queries with the saved token', async () => {
    const gh = new FakeGh().holdsPulls('acme/web', [
      ghPull('acme/web', 1, { updatedAt: '2030-01-01T00:00:00Z' }),
      ghPull('acme/web', 2, { updatedAt: '2030-01-03T00:00:00Z', state: 'MERGED' }),
      ghPull('acme/web', 3, { updatedAt: '2030-01-04T00:00:00Z' }),
    ]);
    const read = await hostWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'tok_abcdefgh')).pulls('acme/web', '2030-01-02T00:00:00Z');
    const numbers = (pulls: readonly HostPull[]): number[] => pulls.map((pull) => pull.number);
    assert.deepEqual(read.kind === 'listed' && [numbers(read.open), numbers(read.changed), read.notes], [[3, 1], [3, 2], []]);
    assert.ok(gh.ran.every((request) => isIssueQuery(request.args) && request.env['GH_TOKEN'] === 'tok_abcdefgh'));
  });

  it('says when the read may be cut short, or held items it could not read', async () => {
    const many = Array.from({ length: PULL_LIMIT + 1 }, (_, index) => ghPull('acme/web', index + 1));
    const first = await hostWith(new FakeGh().holdsPulls('acme/web', many)).pulls('acme/web', undefined);
    assert.deepEqual(first.kind === 'listed' && [first.open.length, first.changed.length, first.notes], [PULL_LIMIT, PULL_PAGE_SIZE, ['the open pull request read reached 200, so it may leave some out']]);
    const later = await hostWith(new FakeGh().holdsPulls('acme/web', many)).pulls('acme/web', '2029-12-31T00:00:00Z');
    assert.deepEqual(later.kind === 'listed' && later.notes, ['the open pull request read reached 200, so it may leave some out', 'the changed pull request read reached 200, so it may leave some out']);
    const odd = await hostWith(new FakeGh().holdsPulls('acme/web', [{ ...ghPull('acme/web', 900), state: 'DRAFTED' }])).pulls('acme/web', undefined);
    assert.deepEqual(odd.kind === 'listed' && odd.notes, ['1 item(s) gh printed did not read as pull requests and were left out']);
  });

  it('gives the one line when the read fails', async () => {
    assert.deepEqual(await hostWith(new FakeGh()).pulls('acme/nope', undefined), {
      kind: 'failed',
      reason: 'acme/nope is not visible to the token saved as teamrig-gh-acme: check github.repos, and on GitHub give that token this repository',
    });
  });
});

describe('GitHubIssueHost.jobLog', () => {
  it("reads the failed job's log with the saved token and gives its excerpt, a secret shape redacted", async () => {
    const stdout = ['check\tRun tests\t2030-01-01T00:00:00.0000000Z not ok 1 - reads', 'check\tRun tests\t2030-01-01T00:00:01.0000000Z token tok_abcdefgh leaked'].join('\n');
    const gh = new FakeGh().holdsJobLog(41, stdout);
    const log = await hostWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'tok_zzzzzzzz')).jobLog('acme/web', 41);
    assertSameHeld(log, { kind: 'read', step: outsideText('Run tests'), lines: outsideText('not ok 1 - reads\ntoken [redacted secret pattern from the team config] leaked') });
    assert.deepEqual(
      gh.ran.map((request) => [request.args, request.env['GH_TOKEN']]),
      [[['run', 'view', '--job', '41', '--log-failed', '--repo', 'acme/web'], 'tok_zzzzzzzz']],
    );
  });

  it('says the run still goes when gh holds the log back until it ends, whether the job or only its run is unfinished (T5091)', async () => {
    for (const what of ['run 900', 'job 41']) {
      const early: GhResult = { end: { kind: 'exited', code: 1 }, stdout: '', stderr: `${what} is still in progress; logs will be available when it is complete\n` };
      assert.deepEqual(await hostWith(new FakeGh().answers('acme/web', early)).jobLog('acme/web', 41), { kind: 'running' }, what);
    }
  });

  it('reads a cancelled job before its log: one that ran no step is untaken, though its run still goes (T8209)', async () => {
    const gh = new FakeGh().holdsJob(41, 'cancelled', []).runsJob(41);
    assert.deepEqual(await hostWith(gh).jobLog('acme/web', 41, true), { kind: 'untaken' });
    assert.deepEqual(gh.ran.map(({ args }) => args), [['api', 'repos/acme/web/actions/jobs/41']]);
  });

  it('goes on to the log of a cancelled job that ran a step or could not be read (T8209)', async () => {
    const log = 'check\tRun tests\t2030-01-01T00:00:00.0000000Z stopped';
    for (const gh of [new FakeGh().holdsJob(41, 'cancelled', ['Set up job']), new FakeGh()]) {
      assertSameHeld(await hostWith(gh.holdsJobLog(41, log)).jobLog('acme/web', 41, true), { kind: 'read', step: outsideText('Run tests'), lines: outsideText('stopped') });
      assert.equal(gh.ran.length, 2);
    }
  });

  it('gives the one line, naming the Actions permission, when the read fails', async () => {
    const forbidden: GhResult = { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'HTTP 403: Resource not accessible by personal access token\n' };
    const log =await hostWith(new FakeGh().answers('acme/web', forbidden), new FakeCredentials().saves('teamrig-gh-acme', 'k')).jobLog('acme/web', 41);
    assert.equal(log.kind === 'failed' && log.reason.includes('may not read the failed job logs of acme/web') && log.reason.includes('set Actions to Read-only'), true, JSON.stringify(log));
    const odd: GhResult = { end: { kind: 'exited', code: 2 }, stdout: '', stderr: 'boom tok_abcdefgh\n' };
    const failed = await hostWith(new FakeGh().answers('acme/web', odd)).jobLog('acme/web', 41);
    assert.deepEqual(failed.kind === 'failed' && failed.reason.startsWith('gh run view for the failed job logs of acme/web') && !failed.reason.includes('tok_abcdefgh'), true, JSON.stringify(failed));
  });
});

describe('GitHubIssueHost.rerunRun', () => {
  const failing = (code: number, stderr: string): GhResult => ({ end: { kind: 'exited', code }, stdout: '', stderr });

  it('reads the run, then re-runs its failed jobs with the saved token, when it ended failed, cancelled or timed out', async () => {
    for (const conclusion of ['failure', 'cancelled', 'timed_out']) {
      const gh = new FakeGh().holdsRun(45027704561, 'completed', conclusion, { workflow: '.github/workflows/check.yml', event: 'pull_request', attempt: 2 });
      const end = await hostWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'tok_zzzzzzzz')).rerunRun('acme/web', 45027704561);
      assert.deepEqual(end, { kind: 'done', workflow: 'check.yml', event: 'pull_request', attempt: 3 }, conclusion);
      assert.deepEqual(
        gh.ran.map((request) => [request.args, request.env['GH_TOKEN']]),
        [
          [['api', 'repos/acme/web/actions/runs/45027704561'], 'tok_zzzzzzzz'],
          [['api', 'repos/acme/web/actions/runs/45027704561/rerun-failed-jobs', '-X', 'POST'], 'tok_zzzzzzzz'],
        ],
      );
    }
  });

  it('refuses, writing nothing, a run that passed (a release would publish again), has not ended, a privileged event started, or ran three times', async () => {
    const refusalOf = async (gh: FakeGh): Promise<string> => {
      const end = await hostWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'k')).rerunRun('acme/web', 7);
      assert.deepEqual(gh.ran.map((request) => request.args), [['api', 'repos/acme/web/actions/runs/7']]);
      return end.kind === 'refused' ? end.reason : end.kind;
    };
    assert.equal(
      await refusalOf(new FakeGh().holdsRun(7, 'completed', 'success', { workflow: '.github/workflows/release.yml' })),
      'run 7 of acme/web (release.yml, push, attempt 1) ended success: only a failed, cancelled or timed-out run is re-run (a passed release run would publish again); nothing was re-run',
    );
    assert.match(await refusalOf(new FakeGh().holdsRun(7, 'in_progress', null)), /is in_progress, not ended/u);
    assert.match(await refusalOf(new FakeGh().holdsRun(7, 'completed', 'action_required')), /ended action_required/u);
    assert.match(await refusalOf(new FakeGh().holdsRun(7, 'completed', 'failure', { event: 'pull_request_target' })), /was started by pull_request_target/u);
    assert.match(await refusalOf(new FakeGh().holdsRun(7, 'completed', 'failure', { event: 'workflow_run' })), /was started by workflow_run/u);
    assert.match(await refusalOf(new FakeGh().holdsRun(7, 'completed', 'failure', { attempt: 3 })), /has run 3 times/u);
  });

  it('fails, writing nothing, when the run read fails or prints no run', async () => {
    const reasonOf = async (gh: FakeGh): Promise<string> => {
      const end = await hostWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'k')).rerunRun('acme/web', 7);
      assert.equal(gh.ran.length, 1, JSON.stringify(gh.ran));
      return end.kind === 'failed' ? end.reason : end.kind;
    };
    assert.equal(
      await reasonOf(new FakeGh()),
      'run 7 of acme/web is not there for the token saved as teamrig-gh-acme: check the run id (the number after /runs/ in its address), and that the token reaches acme/web',
    );
    assert.equal(
      await reasonOf(new FakeGh().answers('acme/web', failing(1, 'HTTP 403: Resource not accessible by personal access token\n'))),
      'the token saved as teamrig-gh-acme may not read the CI runs of acme/web: on GitHub, edit that token and set Actions to Read-only; its text stays the same, so nothing needs saving again',
    );
    assert.equal(await reasonOf(new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 0 }, stdout: 'not json', stderr: '' })), 'the read of run 7 of acme/web printed no status and conclusion; nothing was re-run');
  });

  it('names the Actions write, a run not there, or gh\'s own line with any secret shape redacted, when GitHub refuses', async () => {
    const reasonOf = async (result: GhResult): Promise<string> => {
      const end = await hostWith(new FakeGh().holdsRun(7, 'completed', 'failure').failsWrite(result), new FakeCredentials().saves('teamrig-gh-acme', 'k')).rerunRun('acme/web', 7);
      return end.kind === 'failed' ? end.reason : 'done';
    };
    assert.equal(
      await reasonOf(failing(1, 'HTTP 403: Resource not accessible by personal access token\n')),
      'the token saved as teamrig-gh-acme may not re-run run 7 of acme/web: on GitHub, edit that token and set Actions to Read and write; its text stays the same, so nothing needs saving again',
    );
    assert.equal(
      await reasonOf(failing(1, 'HTTP 404: Not Found\n')),
      'run 7 of acme/web is not there for the token saved as teamrig-gh-acme: check the run id (the number after /runs/ in its address), and that the token reaches acme/web',
    );
    const odd = await reasonOf(failing(1, 'HTTP 403: This workflow is already running tok_abcdefgh\n'));
    assert.equal(odd.startsWith('gh api to re-run run 7 of acme/web') && odd.includes('already running') && !odd.includes('tok_abcdefgh'), true, odd);
  });

  it('reads the run again after an odd gh failure, so a re-run GitHub started is done and one it did not start says so (T5610)', async () => {
    const emptyBody = failing(1, 'unexpected end of JSON input\n');
    const started = new FakeGh().holdsRun(7, 'completed', 'failure').failsWrite(emptyBody).startsRerunAnyway();
    assert.deepEqual(await hostWith(started, new FakeCredentials().saves('teamrig-gh-acme', 'k')).rerunRun('acme/web', 7), { kind: 'done', workflow: 'ci.yml', event: 'push', attempt: 2 });
    assert.deepEqual(started.ran.map((request) => request.args[1]), ['repos/acme/web/actions/runs/7', 'repos/acme/web/actions/runs/7/rerun-failed-jobs', 'repos/acme/web/actions/runs/7']);
    const none = await hostWith(new FakeGh().holdsRun(7, 'completed', 'failure').failsWrite(emptyBody), new FakeCredentials().saves('teamrig-gh-acme', 'k')).rerunRun('acme/web', 7);
    assert.deepEqual(none, { kind: 'failed', reason: 'gh api to re-run run 7 of acme/web exited with code 1: unexpected end of JSON input; the run reads attempt 1 still, so nothing was re-run: run it again' });
    const known = new FakeGh().holdsRun(7, 'completed', 'failure').failsWrite(failing(1, 'HTTP 403: Resource not accessible by personal access token\n'));
    await hostWith(known, new FakeCredentials().saves('teamrig-gh-acme', 'k')).rerunRun('acme/web', 7);
    assert.equal(known.ran.length, 2, 'a known refusal reads nothing after it');
  });

  it('says to look on GitHub after a signal, and fails with no saved token, running nothing', async () => {
    const stopped = await hostWith(new FakeGh().holdsRun(7, 'completed', 'failure').failsWrite({ end: { kind: 'signal', signal: 'SIGTERM' }, stdout: '', stderr: '' })).rerunRun('acme/web', 7);
    assert.deepEqual(stopped, { kind: 'failed', reason: 'gh was stopped (SIGTERM) on its way to re-run run 7 of acme/web: look on GitHub before a rerun' });
    const gh = new FakeGh();
    const none = await hostWith(gh, new FakeCredentials()).rerunRun('acme/web', 7);
    assert.equal(none.kind, 'failed');
    assert.deepEqual(gh.ran, []);
  });
});

describe('GitHubIssueHost.posts', () => {
  it('reads the posts with the saved token and says how many items it left out', async () => {
    const gh = new FakeGh().holdsPosts('acme/web', 'issues/comments', [restComment('acme/web', 3, 11, { body: 'hi @octocat' }), { id: 12, updated_at: '2030-01-10T00:00:00Z' }]);
    const read = await hostWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'tok_zzzzzzzz')).posts('acme/web', '2030-01-01T00:00:00Z');
    assert.deepEqual(read.kind === 'read' ? [read.posts.map((post) => post.key), read.cutAt, read.notes] : read, [
      ['comment:11'],
      undefined,
      ['1 item(s) gh printed did not read as comments, reviews or bodies and were left out'],
    ]);
    assert.ok(gh.ran.every((request) => request.env['GH_TOKEN'] === 'tok_zzzzzzzz'));
  });

  it('gives the one line, naming the Issues permission, a secret shape redacted, when a read fails', async () => {
    const forbidden: GhResult = { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'HTTP 403: Resource not accessible by personal access token\n' };
    const read = await hostWith(new FakeGh().answers('acme/web', forbidden), new FakeCredentials().saves('teamrig-gh-acme', 'k')).posts('acme/web', '2030-01-01T00:00:00Z');
    assert.equal(read.kind === 'failed' && read.reason.includes('may not read the issue comments of acme/web') && read.reason.includes('set Issues to Read-only'), true, JSON.stringify(read));
    const odd: GhResult = { end: { kind: 'exited', code: 2 }, stdout: '', stderr: 'boom tok_abcdefgh\n' };
    const failed = await hostWith(new FakeGh().answers('acme/web', odd)).posts('acme/web', '2030-01-01T00:00:00Z');
    assert.equal(failed.kind === 'failed' && !failed.reason.includes('tok_abcdefgh'), true, JSON.stringify(failed));
  });
});

describe('GitHubIssueHost.open', () => {
  it("opens the issue through the allowlisted create, with the owner's token, and gives its number", async () => {
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 7)]);
    assert.deepEqual(await hostWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'acme-issues-token')).open(DRAFT), { kind: 'opened', target: { repo: 'acme/web', number: 8 } });
    assert.ok(isIssueCreate(gh.ran[0] ?? { args: [] }));
    assert.equal(gh.ran[0]?.env['GH_TOKEN'], 'acme-issues-token');
  });

  it('says to look before a rerun when gh may have opened it, and redacts a secret shape in gh error text', async () => {
    const look = "look for it on acme/web before a rerun, and set the task's ref if it is there";
    const stopped = new FakeGh().failsCreate('acme/web', { end: { kind: 'signal', signal: 'SIGTERM' }, stdout: '', stderr: '' });
    assert.deepEqual(await hostWith(stopped).open(DRAFT), { kind: 'failed', reason: `gh was stopped (SIGTERM) while opening the issue: ${look}` });
    const silent = new FakeGh().failsCreate('acme/web', { end: { kind: 'exited', code: 0 }, stdout: 'created', stderr: '' });
    assert.deepEqual(await hostWith(silent).open(DRAFT), { kind: 'failed', reason: `gh printed no issue number: ${look}` });
    const secret = ['tok', '_abcd1234'].join('');
    const odd = new FakeGh().failsCreate('acme/web', { end: { kind: 'exited', code: 1 }, stdout: '', stderr: `gh: unexpected ${secret}\n` });
    const end = await hostWith(odd).open(DRAFT);
    assert.ok(end.kind === 'failed' && !end.reason.includes(secret) && end.reason.startsWith('gh api for an issue of acme/web exited with code 1: gh: unexpected [redacted'));
    const absent = new FakeGh().failsWith(Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }));
    const notInstalled = await hostWith(absent).open(DRAFT);
    assert.ok(notInstalled.kind === 'failed' && notInstalled.reason.startsWith('gh, the GitHub CLI, is not installed'));
  });
});

describe('GitHubIssueHost stamp', () => {
  it('ends an opened issue, a comment and a replaced body with one made-with-teamrig footer (#1102)', async () => {
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 7)]);
    const host = hostWith(gh);
    await host.open(DRAFT);
    await host.comment(TARGET, postOf('Thanks'));
    await host.editBody(TARGET, postOf('Spec', 'issue'));
    assert.deepEqual(gh.ran.map((request) => sentBody(request)), [withStampFooter('Steps'), withStampFooter('Thanks'), withStampFooter('Spec')]);
    assert.ok(isIssueCreate(gh.ran[0] ?? { args: [] }) && isIssueComment(gh.ran[1] ?? { args: [] }) && isIssueBodyEdit(gh.ran[2] ?? { args: [] }));
  });

  it("names the team it posts for in the footer's hidden marker, the visible line the same (#3673)", async () => {
    const gh = new FakeGh();
    const host = new GitHubIssueHost(gh, new RepoTokens(new FakeCredentials().savesTokensFor(TEST_OWNERS), ENV), secretScanner([]), true, 'web');
    await host.comment(TARGET, postOf('Thanks'));
    assert.equal(sentBody(gh.ran[0]), withStampFooter('Thanks', undefined, 'web'));
    assert.ok(sentBody(gh.ran[0])?.endsWith('<!-- teamrig-stamp team=web -->'));
  });

  it('keeps one footer when a stamped text is posted again: a rerun, or a body read back and edited', async () => {
    const gh = new FakeGh();
    const host = hostWith(gh);
    await host.comment(TARGET, postOf(withStampFooter('Thanks')));
    await host.editBody(TARGET, postOf(`${withStampFooter('Spec', '0.1.0')}\n\nOne more step.`, 'issue'));
    assert.deepEqual(gh.ran.map((request) => stampedOnce(sentBody(request))), [true, true]);
    assert.equal(sentBody(gh.ran[1]), withStampFooter('Spec\n\nOne more step.'));
  });

  it('posts the text as given when the stamp is off, or when the footer would take it past what GitHub holds', async () => {
    const off = new FakeGh();
    assert.deepEqual(await hostWith(off, new FakeCredentials().savesTokensFor(TEST_OWNERS), false).comment(TARGET, postOf('Thanks')), { kind: 'done' });
    assert.equal(sentBody(off.ran[0]), 'Thanks');
    const full = new FakeGh();
    const long = 'x'.repeat(MAX_COMMENT - 10);
    await hostWith(full).comment(TARGET, postOf(long));
    assert.equal(sentBody(full.ran[0]), long);
  });
});

describe('GitHubIssueHost long text (T5636)', () => {
  it('opens, comments and replaces a body past the 32,767 characters Windows lets a command line hold, the text whole on stdin', async () => {
    const long = `${'## Step\n\nA line of the spec, $(x) @file | y.\n'.repeat(1000)}end`;
    assert.ok(long.length > 40_000);
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 7)]);
    const host = hostWith(gh);
    assert.equal((await host.open({ ...DRAFT, body: postOf(long, 'issue') })).kind, 'opened');
    assert.deepEqual(await host.comment(TARGET, postOf(long)), { kind: 'done' });
    assert.deepEqual(await host.editBody(TARGET, postOf(long, 'issue')), { kind: 'done' });
    assert.deepEqual(gh.ran.map(sentBody), [withStampFooter(long), withStampFooter(long), withStampFooter(long)]);
    assert.ok(gh.ran.every((request) => request.args.join(' ').length < 100), 'every argument list stays short');
  });
});

describe('GitHubIssueHost.commentEdits (T5081)', () => {
  it('reads a comment id from its digits or a GitHub comment link, and nothing else', () => {
    assert.equal(githubCommentId(' 123456 '), '123456');
    assert.equal(githubCommentId('https://github.com/acme/web/issues/7#issuecomment-123456'), '123456');
    assert.equal(githubCommentId('https://github.com/acme/web/pull/8#issuecomment-99'), '99');
    for (const text of ['0123', 'abc', '', 'https://github.com/acme/web/issues/7', 'https://example.com/acme/web/issues/7#issuecomment-1', 'https://github.com/acme/web/issues/7#issuecomment-1 x']) {
      assert.equal(githubCommentId(text), undefined, text);
    }
  });

  it('reads the author and text of a comment of the thread named, elsewhere for another thread, undefined when a field lacks', () => {
    const answer = (fields: Record<string, unknown>): string => JSON.stringify({ id: 5, body: 'Hi', user: { login: 'octo' }, issue_url: 'https://api.github.com/repos/acme/web/issues/7', ...fields });
    assert.deepEqual(postedCommentIn(answer({}), 7), { author: 'octo', body: 'Hi' });
    assert.equal(postedCommentIn(answer({}), 17), 'elsewhere');
    assert.equal(postedCommentIn(answer({ issue_url: 'https://api.github.com/repos/acme/web/issues/77' }), 7), 'elsewhere');
    for (const broken of [answer({ body: null }), answer({ user: null }), answer({ issue_url: 1 }), answer({ user: { login: 'not a login' } }), 'not json', '[]']) {
      assert.equal(postedCommentIn(broken, 7), undefined, broken);
    }
  });

  it('reads a comment of the thread through the allowlisted read, missing for another thread, a bad id or one GitHub does not show', async () => {
    const gh = new FakeGh().holdsPostedComment('acme/web', 41, { issue: 7, author: 'octo', body: 'Old' }).holdsPostedComment('acme/web', 42, { issue: 8, author: 'octo', body: 'Other' });
    const edits = hostWith(gh).commentEdits;
    assertSameHeld(await edits.commentOf(TARGET, '41'), { kind: 'read', author: 'octo', body: outsideText('Old') });
    assert.deepEqual(await edits.commentOf(TARGET, '42'), { kind: 'missing' });
    assert.deepEqual(await edits.commentOf(TARGET, '43'), { kind: 'missing' });
    assert.deepEqual(await edits.commentOf(TARGET, '4x'), { kind: 'missing' });
    assert.deepEqual(gh.ran.map((request) => request.args), [commentReadArgs('acme/web', '41'), commentReadArgs('acme/web', '42'), commentReadArgs('acme/web', '43')]);
    assert.ok(gh.ran.every((request) => isCommentRead(request.args)));
    const odd = new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 0 }, stdout: '{}', stderr: '' });
    const failed = await hostWith(odd).commentEdits.commentOf(TARGET, '41');
    assert.ok(failed.kind === 'failed' && failed.reason === 'gh printed no author and text for the comment 41', JSON.stringify(failed));
  });

  it("replaces a comment's text stamped through the allowlisted edit, with the owner's token, and says a comment GitHub does not show", async () => {
    const gh = new FakeGh().holdsPostedComment('acme/web', 41, { issue: 7, author: 'octo', body: 'Old' });
    const host = hostWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'acme-issues-token'));
    assert.deepEqual(await host.commentEdits.editComment(TARGET, '41', postOf('New $(x) @file')), { kind: 'done' });
    assert.deepEqual(gh.ran.map(sentOf), [{ args: ['api', 'repos/acme/web/issues/comments/41', '-X', 'PATCH', '--input', '-'], input: JSON.stringify({ body: withStampFooter('New $(x) @file') }) }]);
    assert.ok(isCommentEdit(gh.ran[0] ?? { args: [] }));
    assert.deepEqual(gh.ran.map((request) => request.env['GH_TOKEN']), ['acme-issues-token']);
    assert.equal(gh.postedCommentText('acme/web', 41), withStampFooter('New $(x) @file'));
    assert.deepEqual(await host.commentEdits.editComment(TARGET, '43', postOf('New')), { kind: 'failed', reason: 'GitHub shows no comment 43 the access can see' });
  });

  it('reads a stamped comment as the text the team wrote, so the same text again is no change', async () => {
    const gh = new FakeGh().holdsPostedComment('acme/web', 41, { issue: 7, author: 'octo', body: withStampFooter('Done.\n\nMore.', '0.1.0') });
    assertSameHeld(await hostWith(gh).commentEdits.commentOf(TARGET, '41'), { kind: 'read', author: 'octo', body: outsideText('Done.\n\nMore.') });
  });
});

describe('GitHubIssueHost', () => {
  it("comments and closes through the allowlisted calls, with the owner's token in gh's environment only", async () => {
    const gh = new FakeGh();
    const host = hostWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'acme-issues-token'));
    assert.deepEqual(await host.reach('acme/web', 'write'), { kind: 'reached', access: 'acme: writes with the token saved as teamrig-gh-acme', scope: 'acme' });
    assert.deepEqual(await host.comment(TARGET, postOf('Thanks')), { kind: 'done' });
    assert.deepEqual(await host.close(TARGET), { kind: 'done' });
    assert.deepEqual(gh.ran.map(sentOf), [
      { args: ['api', 'repos/acme/web/issues/7/comments', '-X', 'POST', '--input', '-'], input: JSON.stringify({ body: withStampFooter('Thanks') }) },
      { args: ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'state=closed'] },
    ]);
    assert.ok(isIssueComment(gh.ran[0] ?? { args: [] }) && isIssueClose(gh.ran[1]?.args ?? []));
    assert.deepEqual(gh.ran.map((request) => request.env['GH_TOKEN']), ['acme-issues-token', 'acme-issues-token']);
  });

  it("replaces a body through the allowlisted call, with the owner's token, and says a refused one in plain words", async () => {
    const gh = new FakeGh();
    const host = hostWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'acme-issues-token'));
    assert.deepEqual(await host.editBody(TARGET, postOf('## Spec\n\nStep one: $(x) @file', 'issue')), { kind: 'done' });
    assert.deepEqual(gh.ran.map(sentOf), [{ args: ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '--input', '-'], input: JSON.stringify({ body: withStampFooter('## Spec\n\nStep one: $(x) @file') }) }]);
    assert.ok(isIssueBodyEdit(gh.ran[0] ?? { args: [] }));
    assert.deepEqual(gh.ran.map((request) => request.env['GH_TOKEN']), ['acme-issues-token']);
    const denied = new FakeGh().failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Resource not accessible by personal access token (HTTP 403)\n' });
    const end = await hostWith(denied, new FakeCredentials().saves('teamrig-gh-acme', 'k')).editBody(TARGET, postOf('b', 'issue'));
    assert.ok(end.kind === 'failed' && end.reason.startsWith('the token saved as teamrig-gh-acme may not edit the body of acme/web#7'), JSON.stringify(end));
  });

  it("closes with a reason and adds and takes off labels through the allowlisted calls, with the owner's token", async () => {
    const gh = new FakeGh();
    const host = hostWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'acme-issues-token'));
    assert.deepEqual(await host.close(TARGET, 'duplicate'), { kind: 'done' });
    assert.deepEqual(await host.addLabels(TARGET, ['type: bug', 'p1']), { kind: 'done' });
    assert.deepEqual(await host.removeLabel(TARGET, 'needs triage'), { kind: 'done' });
    assert.deepEqual(gh.ran.map((request) => request.args), [
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'state=closed', '-f', 'state_reason=duplicate'],
      ['api', 'repos/acme/web/issues/7/labels', '-X', 'POST', '-f', 'labels[]=type: bug', '-f', 'labels[]=p1'],
      ['api', 'repos/acme/web/issues/7/labels/needs%20triage', '-X', 'DELETE'],
    ]);
    const [close, add, remove] = gh.ran.map((request) => request.args);
    assert.ok(isIssueClose(close ?? []) && isLabelAdd(add ?? []) && isLabelRemove(remove ?? []));
    assert.deepEqual(gh.ran.map((request) => request.env['GH_TOKEN']), ['acme-issues-token', 'acme-issues-token', 'acme-issues-token']);
  });

  it("reopens an issue or pull request through the allowlisted call, with the owner's token, and says a refused one in plain words", async () => {
    const gh = new FakeGh();
    const host = hostWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'acme-issues-token'));
    assert.deepEqual(await host.reopen.reopenIssue(TARGET), { kind: 'done' });
    assert.deepEqual(gh.ran.map((request) => request.args), [['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'state=open']]);
    assert.ok(isIssueReopen(gh.ran[0]?.args ?? []));
    assert.deepEqual(gh.ran.map((request) => request.env['GH_TOKEN']), ['acme-issues-token']);
    const denied = new FakeGh().failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Resource not accessible by personal access token (HTTP 403)\n' });
    const end = await hostWith(denied, new FakeCredentials().saves('teamrig-gh-acme', 'k')).reopen.reopenIssue(TARGET);
    assert.ok(end.kind === 'failed' && end.reason.startsWith('the token saved as teamrig-gh-acme may not reopen acme/web#7'), JSON.stringify(end));
  });

  it("moves an issue through its reads and the one allowlisted mutation, with the owner's token, and says a refused one in plain words (T7571)", async () => {
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 7)]).holds('acme/docs', []);
    const host = hostWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'acme-issues-token'));
    assert.deepEqual(await host.transfers.transferIssue(TARGET, 'acme/docs'), { kind: 'moved', target: { repo: 'acme/docs', number: 107 } });
    assert.deepEqual(gh.ran.map((request) => request.args), [
      issueReadArgs(TARGET),
      repoReadArgs('acme/web'),
      repoReadArgs('acme/docs'),
      issueTransferArgs('I_kw7', 'R_acme_docs'),
    ]);
    assert.ok(gh.ran.every((request) => isAllowedGh(request.args)));
    assert.deepEqual(gh.ran.map((request) => request.env['GH_TOKEN']), ['acme-issues-token', 'acme-issues-token', 'acme-issues-token', 'acme-issues-token']);
    const denied = new FakeGh()
      .holds('acme/web', [ghIssue('acme/web', 7)])
      .holds('acme/docs', [])
      .failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Resource not accessible by personal access token (HTTP 403)\n' });
    const end = await hostWith(denied, new FakeCredentials().saves('teamrig-gh-acme', 'k')).transfers.transferIssue(TARGET, 'acme/docs');
    assert.ok(end.kind === 'failed' && end.reason.startsWith('the token saved as teamrig-gh-acme may not move acme/web#7'), JSON.stringify(end));
  });

  it("opens a discussion through its category read and the one allowlisted mutation, stamped, with the owner's token, and says a refused one in plain words (T7756)", async () => {
    const written = { repo: 'acme/web', category: 'ideas', title: 'A dark theme', body: 'What would it change?' };
    const draft = discussionDraftOf(written);
    const gh = new FakeGh().hasDiscussions('acme/web', ['Q&A', 'Ideas']);
    const host = hostWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'acme-issues-token'));
    assert.deepEqual(await host.discussions.openDiscussion(draft), { kind: 'opened', number: 1, url: 'https://github.com/acme/web/discussions/1' });
    assert.deepEqual(gh.ran.map(sentOf), [
      { args: discussionCategoriesArgs('acme', 'web') },
      discussionCreateCall({ repo: 'R_acme_web', category: 'DIC_kw2', title: written.title, body: withStampFooter(written.body) }),
    ]);
    assert.ok(gh.ran.every((request) => isAllowedGhCall(request)));
    assert.deepEqual(gh.ran.map((request) => request.env['GH_TOKEN']), ['acme-issues-token', 'acme-issues-token']);
    const refusals: readonly [string, string][] = [
      ['gh: Resource not accessible by personal access token (HTTP 403)\n', 'the token saved as teamrig-gh-acme may not open a discussion in acme/web: on GitHub, edit that token and set Discussions to Read and write'],
      ['gh: Bad credentials (HTTP 401)\n', 'GitHub refused the token saved as teamrig-gh-acme'],
      ['gh: Something odd\n', 'gh api to open a discussion in acme/web exited with code 1: gh: Something odd'],
    ];
    for (const [stderr, reason] of refusals) {
      const denied = new FakeGh().hasDiscussions('acme/web', ['Ideas']).failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr });
      const end = await hostWith(denied, new FakeCredentials().saves('teamrig-gh-acme', 'k')).discussions.openDiscussion(draft);
      assert.ok(end.kind === 'failed' && end.reason.startsWith(reason), JSON.stringify(end));
    }
    const cut = new FakeGh().hasDiscussions('acme/web', ['Ideas']).failsWrite({ end: { kind: 'signal', signal: 'SIGTERM' }, stdout: '', stderr: '' });
    assert.deepEqual(await hostWith(cut).discussions.openDiscussion(draft), { kind: 'failed', reason: 'gh was stopped (SIGTERM) on its way to open a discussion in acme/web: look on GitHub before a rerun' });
  });

  it("reads an issue's comments since a time with their claim match, and fails on an issue GitHub does not show", async () => {
    const comments = [
      commentNode('2030-01-01T09:00:00Z', 'NONE', 'User', { login: 'old', body: '/take' }),
      commentNode('2030-01-01T11:00:00Z', 'NONE', 'User', { login: 'ada', body: '/take' }),
      commentNode('2030-01-01T10:00:00Z', 'MEMBER', 'User', { login: 'maintainer', body: 'Thanks.' }),
    ];
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 7, { comments })]);
    const host = hostWith(gh);
    assert.deepEqual(await host.newComments(TARGET, Date.parse('2030-01-01T10:00:00Z')), {
      kind: 'read',
      comments: [
        { at: '2030-01-01T10:00:00Z', login: 'maintainer', authorAssociation: 'MEMBER', authorKind: 'User', claims: false },
        { at: '2030-01-01T11:00:00Z', login: 'ada', authorAssociation: 'NONE', authorKind: 'User', claims: true },
      ],
    });
    assert.ok(gh.ran.every((request) => isCommentsRead(request.args)));
    const gone = await host.newComments({ repo: 'acme/web', number: 8 }, 0);
    assert.ok(gone.kind === 'failed' && gone.reason.includes('acme/web#8'), JSON.stringify(gone));
    const odd = await hostWith(new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 0 }, stdout: '{}', stderr: '' })).newComments(TARGET, 0);
    assert.deepEqual(odd, { kind: 'failed', reason: 'gh printed no comment list for the new comments of acme/web#7' });
  });

  it("reads a thread's comments from the first with their text held, by the claim pass's own line, and says when a page came full", async () => {
    const comments = [
      commentNode('2030-01-01T11:00:00Z', 'MEMBER', 'User', { login: 'maintainer', body: 'Thanks.' }),
      commentNode('2030-01-01T09:00:00Z', 'NONE', 'User', { login: 'ada', body: 'It fails here too' }),
    ];
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 7, { comments })]);
    const host = hostWith(gh);
    assertSameHeld(await host.commentReads.threadComments(TARGET), {
      kind: 'read',
      comments: [
        { at: '2030-01-01T09:00:00Z', login: 'ada', authorAssociation: 'NONE', authorKind: 'User', body: outsideText('It fails here too'), editedAt: '2030-01-01T09:00:00Z' },
        { at: '2030-01-01T11:00:00Z', login: 'maintainer', authorAssociation: 'MEMBER', authorKind: 'User', body: outsideText('Thanks.'), editedAt: '2030-01-01T11:00:00Z' },
      ],
      more: false,
    });
    assert.ok(gh.ran.every((request) => isCommentsRead(request.args)));
    assert.deepEqual(await host.commentReads.threadComments({ repo: 'acme/web', number: 8 }), { kind: 'missing' });
    const many = Array.from({ length: COMMENTS_PAGE }, () => commentNode('2030-01-01T09:00:00Z', 'NONE', 'User', { login: 'ada', body: 'again' }));
    const full = await hostWith(new FakeGh().holds('acme/web', [ghIssue('acme/web', 7, { comments: many })])).commentReads.threadComments(TARGET);
    assert.ok(full.kind === 'read' && full.more && full.comments.length === COMMENTS_PAGE);
    const odd = await hostWith(new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 0 }, stdout: '{}', stderr: '' })).commentReads.threadComments(TARGET);
    assert.deepEqual(odd, { kind: 'failed', reason: 'gh printed no comment list for the comments of acme/web#7' });
  });

  it('reads who labelled an issue or a pull request in one line, missing for a number GitHub answers null, and fails on an answer off its shape (T7895)', async () => {
    const timeline = [labeledEvent('accepted', 'maintainer', '2030-01-03T00:00:00Z')];
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 7, { labels: ['accepted'], lastEditedAt: '2030-01-02T00:00:00Z', timeline })]).holdsPulls('acme/web', [ghPull('acme/web', 9)]);
    const host = hostWith(gh);
    assert.deepEqual(await host.histories.threadHistory(TARGET), {
      kind: 'read',
      history: {
        labels: ['accepted'],
        labelEvents: [{ label: 'accepted', at: '2030-01-03T00:00:00Z', actor: 'maintainer', actorKind: 'User' }],
        editedAt: '2030-01-02T00:00:00Z',
        renamedAt: undefined,
      },
    });
    assert.deepEqual(gh.ran.map((request) => request.args), [threadHistoryArgs(TARGET)]);
    assert.deepEqual(await host.histories.threadHistory({ repo: 'acme/web', number: 9 }), { kind: 'read', history: { labels: [], labelEvents: [], editedAt: undefined, renamedAt: undefined } });
    assert.deepEqual(await host.histories.threadHistory({ repo: 'acme/web', number: 8 }), { kind: 'missing' });
    const odd = await hostWith(new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 0 }, stdout: '{}', stderr: '' })).histories.threadHistory(TARGET);
    assert.deepEqual(odd, { kind: 'failed', reason: 'gh printed no label history for acme/web#7' });
  });

  it("reads a pull request's changed paths through the one files read, and fails on one GitHub does not show (T3187)", async () => {
    const gh = new FakeGh().pullFiles('acme/web#7', ['src/a.ts', { filename: 'docs/b.md', from: 'src/b.md' }]);
    const host = hostWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'acme-issues-token'));
    assert.deepEqual(await host.changedFiles.pullFiles(TARGET), { kind: 'read', paths: ['src/a.ts', 'docs/b.md', 'src/b.md'], leftOut: 0, listed: 2, perRead: PULL_FILES_PAGE });
    assert.ok(gh.ran.every((request) => isPullFilesRead(request.args)));
    assert.deepEqual(gh.ran.map((request) => request.env['GH_TOKEN']), ['acme-issues-token']);
    assert.deepEqual(await host.changedFiles.pullFiles({ repo: 'acme/web', number: 8 }), { kind: 'failed', reason: 'GitHub shows no pull request acme/web#8: it is an issue, or one this access cannot see' });
    const odd = await hostWith(new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 0 }, stdout: '{}', stderr: '' })).changedFiles.pullFiles(TARGET);
    assert.deepEqual(odd, { kind: 'failed', reason: 'gh printed no file list for the changed files of acme/web#7' });
  });

  it("reads whether the repository has a label: found, missing on Not Found, else failed with gh's line", async () => {
    const gh = new FakeGh().hasLabels('acme/web', ['type: bug']);
    const host = hostWith(gh);
    assert.deepEqual(await host.labelExists('acme/web', 'type: bug'), { kind: 'found' });
    assert.deepEqual(await host.labelExists('acme/web', 'typo'), { kind: 'missing' });
    assert.deepEqual(gh.ran.map((request) => request.args), [['api', 'repos/acme/web/labels/type%3A%20bug'], ['api', 'repos/acme/web/labels/typo']]);
    assert.ok(gh.ran.every((request) => isLabelRead(request.args)));
    const secret = ['tok', '_abcd1234'].join('');
    const odd = await hostWith(new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 1 }, stdout: '', stderr: `gh: HTTP 502 ${secret}\n` })).labelExists('acme/web', 'p1');
    assert.ok(odd.kind === 'failed' && !odd.reason.includes(secret) && odd.reason.startsWith('gh api to read the label "p1" of acme/web exited with code 1: gh: HTTP 502 [redacted'), JSON.stringify(odd));
  });

  it('holds every label under its own name, with no request (T4754)', () => {
    const gh = new FakeGh();
    assert.equal(hostWith(gh).labelName('status:in progress'), 'status:in progress');
    assert.deepEqual(gh.ran, []);
  });

  it("reads an issue's id: found, missing on Not Found, else failed with gh's line redacted, or with no id printed", async () => {
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 7)]);
    const host = hostWith(gh);
    assert.deepEqual(await host.issueId(TARGET), { kind: 'found', id: 1007 });
    assert.deepEqual(await host.issueId({ repo: 'acme/web', number: 8 }), { kind: 'missing' });
    assert.deepEqual(gh.ran.map((request) => request.args), [['api', 'repos/acme/web/issues/7', '-X', 'GET'], ['api', 'repos/acme/web/issues/8', '-X', 'GET']]);
    assert.ok(gh.ran.every((request) => isIssueRead(request.args)));
    const secret = ['tok', '_abcd1234'].join('');
    const odd = await hostWith(new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 1 }, stdout: '', stderr: `gh: HTTP 502 ${secret}\n` })).issueId(TARGET);
    assert.ok(odd.kind === 'failed' && !odd.reason.includes(secret) && odd.reason.startsWith('gh api to read acme/web#7 exited with code 1: gh: HTTP 502 [redacted'), JSON.stringify(odd));
    const blank = new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 0 }, stdout: '{"number":7}', stderr: '' });
    assert.deepEqual(await hostWith(blank).issueId(TARGET), { kind: 'failed', reason: 'gh printed no id for acme/web#7' });
    const stopped = new FakeGh().answers('acme/web', { end: { kind: 'signal', signal: 'SIGTERM' }, stdout: '', stderr: '' });
    assert.deepEqual(await hostWith(stopped).issueId(TARGET), { kind: 'failed', reason: 'gh was stopped (SIGTERM) while reading acme/web#7' });
    const absent = new FakeGh().failsWith(Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }));
    const notInstalled = await hostWith(absent).issueId(TARGET);
    assert.ok(notInstalled.kind === 'failed' && notInstalled.reason.startsWith('gh, the GitHub CLI, is not installed'));
    const lockedGh = new FakeGh();
    const locked = await hostWith(lockedGh, new FakeCredentials().failsOn('teamrig-gh-acme', 'the keyring is locked')).issueId(TARGET);
    assert.equal(locked.kind, 'failed');
    assert.deepEqual(lockedGh.ran, []);
  });

  it("reads an issue as it is now through the id's allowlisted read: missing on Not Found, failed when gh prints no issue", async () => {
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 7, { labels: ['bug', 'status:open'], assignees: ['octo'], body: 'Steps' })]);
    const host = hostWith(gh);
    const opener = { at: '2030-01-01T00:00:00Z', login: 'maintainer', authorAssociation: 'OWNER', authorKind: 'User' };
    assertSameHeld(await host.thread(TARGET), { kind: 'read', thread: { state: 'open', labels: ['bug', 'status:open'], assignees: ['octo'], pull: false, body: outsideText('Steps'), title: outsideText('Issue 7'), opener } });
    assert.deepEqual(await host.thread({ repo: 'acme/web', number: 8 }), { kind: 'missing' });
    assert.ok(gh.ran.every((request) => isIssueRead(request.args)));
    const blank = new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 0 }, stdout: '{"id":7}', stderr: '' });
    assert.deepEqual(await hostWith(blank).thread(TARGET), { kind: 'failed', reason: 'gh printed no issue for acme/web#7' });
  });

  it('reads a pull request whole through its three allowlisted reads, an issue through one (T3211)', async () => {
    const gh = new PathGh({ 'repos/acme/web/issues/7': REST_PULL, 'repos/acme/web/pulls/7': PULL_FIELDS, [REVIEWS_PATH]: [{ id: 1 }, { id: 2 }] });
    assertSameHeld(await hostWith(gh).threadReads.threadRead(TARGET), {
      kind: 'read',
      read: { state: 'open', title: outsideText('Fix it'), body: outsideText('Closes #4'), labels: ['bug'], assignees: [], comments: 3, pull: { head: 'f'.repeat(40), base: 'main', commits: 2, reviews: 2, reviewComments: 5 } },
    });
    assert.deepEqual(gh.paths, ['repos/acme/web/issues/7', 'repos/acme/web/pulls/7', REVIEWS_PATH]);
    assert.ok(gh.ran.every((args) => isIssueRead(args) || isPullRead(args) || isReviewRead(args)));
    const issue = new PathGh({ 'repos/acme/web/issues/7': { ...REST_PULL, pull_request: undefined } });
    const read = await hostWith(issue).threadReads.threadRead(TARGET);
    assert.ok(read.kind === 'read' && read.read.pull === null);
    assert.equal(issue.paths.length, 1);
  });

  it('fails a whole read of a pull request whose own reads find nothing or print no shape, and is missing for no issue', async () => {
    assert.deepEqual(await hostWith(new PathGh({})).threadReads.threadRead(TARGET), { kind: 'missing' });
    assert.deepEqual(await hostWith(new PathGh({ 'repos/acme/web/issues/7': REST_PULL })).threadReads.threadRead(TARGET), { kind: 'failed', reason: 'gh found no pull request acme/web#7' });
    assert.deepEqual(await hostWith(new PathGh({ 'repos/acme/web/issues/7': REST_PULL, 'repos/acme/web/pulls/7': PULL_FIELDS })).threadReads.threadRead(TARGET), { kind: 'failed', reason: 'gh found no reviews of acme/web#7' });
    assert.deepEqual(await hostWith(new PathGh({ 'repos/acme/web/issues/7': REST_PULL, 'repos/acme/web/pulls/7': {}, [REVIEWS_PATH]: [] })).threadReads.threadRead(TARGET), {
      kind: 'failed',
      reason: 'gh printed no pull request for acme/web#7',
    });
    assert.deepEqual(await hostWith(new PathGh({ 'repos/acme/web/issues/7': { ...REST_PULL, comments: 'x' } })).threadReads.threadRead(TARGET), { kind: 'failed', reason: 'gh printed no issue for acme/web#7' });
  });

  it("takes a whole read's fields only in the REST shape", () => {
    assertSameHeld(threadReadIn(JSON.stringify(REST_PULL)), { read: { state: 'open', title: outsideText('Fix it'), body: outsideText('Closes #4'), labels: ['bug'], assignees: [], comments: 3 }, pull: true });
    for (const odd of [{ ...REST_PULL, title: 3 }, { ...REST_PULL, comments: -1 }, { ...REST_PULL, comments: 1.5 }, { ...REST_PULL, state: 'OPEN' }]) {
      assert.equal(threadReadIn(JSON.stringify(odd)), undefined, JSON.stringify(odd));
    }
    const reviews = JSON.stringify([{}, {}, {}]);
    assert.deepEqual(pullMarkIn(JSON.stringify(PULL_FIELDS), reviews), { head: 'f'.repeat(40), base: 'main', commits: 2, reviews: 3, reviewComments: 5 });
    for (const odd of [{ ...PULL_FIELDS, head: 'x' }, { ...PULL_FIELDS, base: { sha: 'x' } }, { ...PULL_FIELDS, commits: '2' }, { ...PULL_FIELDS, review_comments: null }]) {
      assert.equal(pullMarkIn(JSON.stringify(odd), reviews), undefined, JSON.stringify(odd));
    }
    assert.equal(pullMarkIn(JSON.stringify(PULL_FIELDS), '{}'), undefined);
    assert.equal(pullMarkIn('not json', reviews), undefined);
  });

  it('takes a printed issue only in the REST shape, telling a pull request by its pull_request field, with its title when it is text', () => {
    const rest = { state: 'closed', labels: [{ name: 'p1' }], assignees: [{ login: 'octo' }], body: null, pull_request: { url: 'x' } };
    assertSameHeld(threadIn(JSON.stringify(rest)), { state: 'closed', labels: ['p1'], assignees: ['octo'], pull: true, body: outsideText('') });
    assertSameHeld(threadIn(JSON.stringify({ ...rest, pull_request: null, body: 'b' })), { state: 'closed', labels: ['p1'], assignees: ['octo'], pull: false, body: outsideText('b') });
    assertSameHeld(threadIn(JSON.stringify({ ...rest, title: 'Crash on start' })), { state: 'closed', labels: ['p1'], assignees: ['octo'], pull: true, body: outsideText(''), title: outsideText('Crash on start') });
    assertSameHeld(threadIn(JSON.stringify({ ...rest, title: 4 })), { state: 'closed', labels: ['p1'], assignees: ['octo'], pull: true, body: outsideText('') });
    const opened = { ...rest, user: { login: 'octo', type: 'User' }, author_association: 'NONE', created_at: '2030-01-01T00:00:00Z' };
    assert.deepEqual(threadIn(JSON.stringify(opened))?.opener, { at: '2030-01-01T00:00:00Z', login: 'octo', authorAssociation: 'NONE', authorKind: 'User' });
    for (const half of [{ ...opened, user: null }, { ...opened, user: { login: 'octo' } }, { ...opened, author_association: null }, { ...opened, created_at: 3 }]) {
      assert.equal(threadIn(JSON.stringify(half))?.opener, undefined, JSON.stringify(half));
    }
    for (const odd of [{ ...rest, state: 'OPEN' }, { ...rest, labels: [{}] }, { ...rest, labels: 'p1' }, { ...rest, assignees: [{ login: 3 }] }, { ...rest, body: 4 }]) {
      assert.equal(threadIn(JSON.stringify(odd)), undefined, JSON.stringify(odd));
    }
    for (const stdout of ['', 'not json', 'null', '[]']) {
      assert.equal(threadIn(stdout), undefined, stdout);
    }
  });

  it('takes as an id only a positive whole number in the printed issue', () => {
    assert.equal(issueIdIn('{"id":4242,"number":7}'), 4242);
    for (const stdout of ['', 'not json', 'null', '[]', '7', '{"number":7}', '{"id":"4242"}', '{"id":0}', '{"id":-3}', '{"id":1.5}', '{"id":1e300}']) {
      assert.equal(issueIdIn(stdout), undefined, stdout);
    }
  });

  it('makes a status label through the allowlisted create, after which the label reads found (T2999)', async () => {
    const [label] = MANAGED_LABEL_SPECS;
    assert.ok(label !== undefined);
    const gh = new FakeGh();
    const host = hostWith(gh);
    assert.deepEqual(await host.labelExists('acme/web', label.name), { kind: 'missing' });
    assert.deepEqual(await host.createLabel('acme/web', labelPostOf(label)), { kind: 'done' });
    assert.deepEqual(await host.labelExists('acme/web', label.name), { kind: 'found' });
    assert.ok(isLabelCreate(gh.ran[1]?.args ?? []));
  });

  it("reads the repository's label file raw, then makes a label it names through the runner's file-label create (T3198)", async () => {
    const area = { name: 'area:cli', color: '1d76db', description: 'Area: the command line' };
    const gh = new FakeGh().holdsLabelFile('acme/web', JSON.stringify({ labels: [area] }));
    const host = hostWith(gh);
    assert.deepEqual(await host.labelFile('acme/web'), { kind: 'read', labels: [area] });
    assert.deepEqual(await host.createLabel('acme/web', labelPostOf(area)), { kind: 'done' });
    assert.deepEqual(await host.labelExists('acme/web', area.name), { kind: 'found' });
    assert.ok(isLabelFileRead(gh.ran[0]?.args ?? []));
    const reads = new LabelFileReads();
    reads.note(gh.ran[0]?.args ?? [], { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify({ labels: [area] }), stderr: '' });
    assert.ok(isFileLabelCreate(gh.ran[1]?.args ?? [], reads.of) && !isLabelCreate(gh.ran[1]?.args ?? []));
    assert.deepEqual(gh.ran[1]?.args, labelCreateArgs('acme/web', area));
  });

  it('gives no label file as missing on Not Found, and a malformed one or a refused read as failed', async () => {
    assert.deepEqual(await hostWith(new FakeGh()).labelFile('acme/web'), { kind: 'missing' });
    const broken = await hostWith(new FakeGh().holdsLabelFile('acme/web', '{"labels":[{"name":"x"}]}')).labelFile('acme/web');
    assert.ok(broken.kind === 'failed' && broken.reason.startsWith('the .github/labels.json of acme/web does not parse: labels.json: each label needs'), JSON.stringify(broken));
    const junk = await hostWith(new FakeGh().holdsLabelFile('acme/web', 'not json')).labelFile('acme/web');
    assert.ok(junk.kind === 'failed' && junk.reason.startsWith('the .github/labels.json of acme/web does not parse: '), JSON.stringify(junk));
    const refused = await hostWith(new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: HTTP 502\n' })).labelFile('acme/web');
    assert.ok(refused.kind === 'failed' && refused.reason.startsWith('gh api to read .github/labels.json of acme/web exited with code 1'), JSON.stringify(refused));
  });

  it('gives gh\'s own line when the create fails', async () => {
    const [label] = MANAGED_LABEL_SPECS;
    assert.ok(label !== undefined);
    const gh = new FakeGh().failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Validation Failed (HTTP 422)\n' });
    const made = await hostWith(gh).createLabel('acme/web', labelPostOf(label));
    assert.equal(made.kind, 'failed');
    assert.match(made.kind === 'failed' ? made.reason : '', /^gh api to make the label "status:open" in acme\/web .*HTTP 422/u);
  });

  it('reads whether a login may be assigned, found or missing on Not Found, and assigns through the allowlisted call (T2999)', async () => {
    const gh = new FakeGh().cannotAssign('acme/web', ['acme']);
    const host = hostWith(gh);
    assert.deepEqual(await host.assigneeExists('acme/web', 'octocat'), { kind: 'found', login: 'octocat' });
    assert.deepEqual(await host.assigneeExists('acme/web', 'acme'), { kind: 'missing' });
    assert.deepEqual(await host.assign(TARGET, ['octocat']), { kind: 'done' });
    assert.deepEqual(await host.unassign(TARGET, 'octocat'), { kind: 'done' });
    const [user, found, acme, missing, assign, unassign] = gh.ran.map((request) => request.args);
    assert.ok(isUserRead(user ?? []) && isUserRead(acme ?? []) && isAssigneeRead(found ?? []) && isAssigneeRead(missing ?? []) && isIssueAssign(assign ?? []));
    assert.ok(isIssueUnassign(unassign ?? []));
    const stopped = new FakeGh().answers('acme/web', { end: { kind: 'signal', signal: 'SIGTERM' }, stdout: '', stderr: '' });
    assert.deepEqual(await hostWith(stopped).assigneeExists('acme/web', 'octocat'), { kind: 'failed', reason: 'gh was stopped (SIGTERM) while reading whether octocat may be assigned in acme/web' });
  });

  it('reads a login in the case GitHub spells it, so the case-exact assignee check finds it (T2999)', async () => {
    const gh = new FakeGh().spells('OctoCat');
    assert.deepEqual(await hostWith(gh).assigneeExists('acme/web', 'octocat'), { kind: 'found', login: 'OctoCat' });
    assert.deepEqual(gh.ran.map((request) => request.args), [userReadArgs('octocat'), assigneeReadArgs('acme/web', 'OctoCat')]);
  });

  it('reads the login the token belongs to through gh api user, and fails a read that gives none (T4581)', async () => {
    const gh = new FakeGh().answersViewerRead({ end: { kind: 'exited', code: 0 }, stdout: '{"login":"GeneralA6","type":"User"}', stderr: '' });
    assert.deepEqual(await hostWith(gh).viewer('acme/web'), { kind: 'found', login: 'GeneralA6' });
    assert.deepEqual(gh.ran.map((request) => request.args), [['api', 'user']]);
    const app = new FakeGh().answersViewerRead({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Resource not accessible by integration (HTTP 403)\n' });
    assert.equal((await hostWith(app).viewer('acme/web')).kind, 'failed');
    const blank = new FakeGh().answersViewerRead({ end: { kind: 'exited', code: 0 }, stdout: '{}', stderr: '' });
    assert.deepEqual(await hostWith(blank).viewer('acme/web'), { kind: 'failed', reason: 'gh printed no login for the GitHub user the token belongs to' });
    const absent = new FakeGh().answersViewerRead({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' });
    assert.deepEqual(await hostWith(absent).viewer('acme/web'), { kind: 'failed', reason: 'GitHub shows no user the token belongs to' });
  });

  it('gives missing for no such user and failed for a user read naming another login, reading no assignee', async () => {
    const absent = new FakeGh().answersUserRead({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' });
    assert.deepEqual(await hostWith(absent).assigneeExists('acme/web', 'ghost'), { kind: 'missing' });
    assert.equal(absent.ran.length, 1);
    const other = new FakeGh().answersUserRead({ end: { kind: 'exited', code: 0 }, stdout: '{"login":"mallory"}', stderr: '' });
    assert.deepEqual(await hostWith(other).assigneeExists('acme/web', 'octocat'), { kind: 'failed', reason: 'gh printed no login octocat for the GitHub user octocat' });
    assert.equal(other.ran.length, 1);
  });

  it('reads whether a login may be assigned to one item, so one who took part in it may be though the repository read says not (T3228)', async () => {
    const gh = new FakeGh().spells('OctoCat').cannotAssign('acme/web', ['OctoCat', 'mallory']).tookPart('acme/web', 7, ['OctoCat']);
    const host = hostWith(gh);
    assert.deepEqual(await host.assignableOn(TARGET, 'octocat'), { kind: 'found', login: 'OctoCat' });
    assert.deepEqual(await host.assigneeExists('acme/web', 'octocat'), { kind: 'missing' });
    assert.deepEqual(await host.assignableOn(TARGET, 'mallory'), { kind: 'missing' });
    assert.deepEqual(await host.assignableOn({ repo: 'acme/web', number: 8 }, 'octocat'), { kind: 'missing' });
    assert.deepEqual(gh.ran.slice(0, 2).map((request) => request.args), [userReadArgs('octocat'), issueAssigneeReadArgs(TARGET, 'OctoCat')]);
    assert.ok(isIssueAssigneeRead(gh.ran[1]?.args ?? []));
  });

  it("refuses a login of no GitHub shape before any read, and gives gh's own line when the item read fails (T3228)", async () => {
    const gh = new FakeGh();
    assert.deepEqual(await hostWith(gh).assignableOn(TARGET, 'a/b'), { kind: 'failed', reason: '"a/b" is no GitHub login' });
    assert.deepEqual(await hostWith(gh).assigneeExists('acme/web', '-x'), { kind: 'failed', reason: '"-x" is no GitHub login' });
    assert.equal(gh.ran.length, 0);
    const stopped = new FakeGh().answers('acme/web', { end: { kind: 'signal', signal: 'SIGTERM' }, stdout: '', stderr: '' });
    assert.deepEqual(await hostWith(stopped).assignableOn(TARGET, 'octocat'), { kind: 'failed', reason: 'gh was stopped (SIGTERM) while reading whether octocat may be assigned to acme/web#7' });
  });

  it('reads the labels an issue carries, missing for no such issue, failed for an answer with no label list (T3228)', async () => {
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 7, { labels: ['design', 'type:feature'] })]);
    const host = hostWith(gh);
    assert.deepEqual(await host.issueLabels(TARGET), { kind: 'read', labels: ['design', 'type:feature'] });
    assert.deepEqual(await host.issueLabels({ repo: 'acme/web', number: 9 }), { kind: 'missing' });
    assert.ok(gh.ran.every((request) => isIssueRead(request.args)));
    const bare = new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 0 }, stdout: '{"id":1007}', stderr: '' });
    assert.deepEqual(await hostWith(bare).issueLabels(TARGET), { kind: 'failed', reason: 'gh printed no label list for acme/web#7' });
  });

  it('takes as label names only a list of objects each with a name string', () => {
    assert.deepEqual(labelNamesIn('{"labels":[{"name":"design"},{"name":"p1","color":"fff"}]}'), ['design', 'p1']);
    assert.deepEqual(labelNamesIn('{"labels":[]}'), []);
    assert.equal(labelNamesIn('{"labels":[{"name":7}]}'), undefined);
    assert.equal(labelNamesIn('{"labels":["design"]}'), undefined);
    assert.equal(labelNamesIn('{"labels":{"name":"design"}}'), undefined);
    assert.equal(labelNamesIn('[]'), undefined);
    assert.equal(labelNamesIn('not json'), undefined);
  });

  it('reads the name a repository goes by now with the access of the listed one, missing on Not Found', async () => {
    const gh = new FakeGh().moved('acme/old', 'acme/web');
    const { renames } = hostWith(gh);
    assert.deepEqual(await renames.repoName('acme/web', 'acme/old'), { kind: 'found', name: 'acme/web' });
    assert.deepEqual(await renames.repoName('acme/web', 'acme/gone'), { kind: 'missing' });
    assert.deepEqual(gh.ran.map((request) => request.args), [repoReadArgs('acme/old'), repoReadArgs('acme/gone')]);
    assert.ok(gh.ran.every((request) => isRepoRead(request.args) && isAllowedGh(request.args)));
    const odd = new FakeGh().answers('acme/old', { end: { kind: 'exited', code: 0 }, stdout: '{"id":1}', stderr: '' });
    assert.deepEqual(await hostWith(odd).renames.repoName('acme/web', 'acme/old'), { kind: 'failed', reason: 'gh printed no repository name for acme/old' });
  });

  it('takes as a repository name only a string of that shape in the printed repository', () => {
    assert.equal(fullNameIn('{"full_name":"Acme/Web","id":1}'), 'Acme/Web');
    for (const stdout of ['', 'not json', 'null', '[]', '{}', '{"full_name":7}', '{"full_name":"acme"}', '{"full_name":"acme/.."}']) {
      assert.equal(fullNameIn(stdout), undefined, stdout);
    }
  });

  it("takes as a login only a string of a login's shape in the printed user", () => {
    assert.equal(loginIn('{"login":"OctoCat","type":"User"}'), 'OctoCat');
    for (const stdout of ['', 'not json', 'null', '[]', '{}', '{"login":7}', '{"login":"-x"}', '{"login":"a b"}']) {
      assert.equal(loginIn(stdout), undefined, stdout);
    }
  });

  it('names a label read that gh could not start, was stopped, or had no key to run with', async () => {
    const absent = new FakeGh().failsWith(Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }));
    const notInstalled = await hostWith(absent).labelExists('acme/web', 'p1');
    assert.ok(notInstalled.kind === 'failed' && notInstalled.reason.startsWith('gh, the GitHub CLI, is not installed'));
    const stopped = new FakeGh().answers('acme/web', { end: { kind: 'signal', signal: 'SIGTERM' }, stdout: '', stderr: '' });
    assert.deepEqual(await hostWith(stopped).labelExists('acme/web', 'p1'), { kind: 'failed', reason: 'gh was stopped (SIGTERM) while reading the label "p1" of acme/web' });
    const locked = hostWith(new FakeGh(), new FakeCredentials().failsOn('teamrig-gh-acme', 'the keyring is locked'));
    assert.match((await locked.labelExists('acme/web', 'p1')).kind, /^failed$/u);
  });

  it('says a label taken off is not on the issue when GitHub answers Not Found, and the usual fix for a refused token', async () => {
    const missing = new FakeGh().failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Label does not exist (HTTP 404)\n' });
    assert.deepEqual(await hostWith(missing).removeLabel(TARGET, 'p1'), { kind: 'failed', reason: 'acme/web#7 does not carry the label "p1", or is not there' });
    const denied = new FakeGh().failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Resource not accessible by personal access token (HTTP 403)\n' });
    const end = await hostWith(denied, new FakeCredentials().saves('teamrig-gh-acme', 'k')).addLabels(TARGET, ['p1']);
    assert.ok(end.kind === 'failed' && end.reason.startsWith('the token saved as teamrig-gh-acme may not label acme/web#7'), JSON.stringify(end));
  });

  it('writes with the saved token and says so, and with no token saved reaches nothing, running no gh, never the gh login', async () => {
    const gh = new FakeGh();
    const host = hostWith(gh);
    assert.deepEqual(await host.reach('acme/web', 'write'), { kind: 'reached', access: 'acme: writes with the token saved as teamrig-gh-acme', scope: 'acme' });
    assert.deepEqual(await host.close(TARGET), { kind: 'done' });
    assert.equal(gh.ran[0]?.env['GH_TOKEN'], 'acme-token');
    const none = new FakeGh();
    const keyless = hostWith(none, new FakeCredentials());
    const missing = "no token for acme is saved as teamrig-gh-acme in the test store; teamrig reaches a repository only with its owner's saved token, never the gh login: save one with: save teamrig-gh-acme";
    assert.deepEqual(await keyless.reach('acme/web', 'write'), { kind: 'unreachable', reason: missing });
    assert.deepEqual(await keyless.close(TARGET), { kind: 'failed', reason: missing });
    assert.deepEqual(none.ran, []);
  });

  it('reaches nothing and runs no gh when the store holds the key but cannot read it', async () => {
    const gh = new FakeGh();
    const host = hostWith(gh, new FakeCredentials().failsOn('teamrig-gh-acme', 'the keyring is locked'));
    const reason = 'could not read teamrig-gh-acme from the test store: the keyring is locked; unlock the store and rerun, or save the key again with: save teamrig-gh-acme';
    assert.deepEqual(await host.reach('acme/web', 'read'), { kind: 'unreachable', reason });
    assert.deepEqual(await host.list('acme/web', '2029-12-25'), { kind: 'failed', reason });
    assert.deepEqual(await host.pulls('acme/web', undefined), { kind: 'failed', reason });
    assert.deepEqual(await host.open(DRAFT), { kind: 'failed', reason });
    assert.deepEqual(await host.comment(TARGET, postOf('Thanks')), { kind: 'failed', reason });
    assert.deepEqual(await host.close(TARGET), { kind: 'failed', reason });
    assert.deepEqual(await host.watch('acme/web', new Map()), { kind: 'failed', reason });
    assert.deepEqual(gh.ran, []);
  });

  it('says how to fix a token that may not write, and redacts a secret shape in gh error text', async () => {
    const denied = new FakeGh().failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Resource not accessible by personal access token (HTTP 403)\n' });
    assert.deepEqual(await hostWith(denied, new FakeCredentials().saves('teamrig-gh-acme', 'k')).close(TARGET), {
      kind: 'failed',
      reason: 'the token saved as teamrig-gh-acme may not close acme/web#7: on GitHub, edit that token and set Issues and Pull requests to Read and write; its text stays the same, so nothing needs saving again',
    });
    const secret = ['tok', '_abcd1234'].join('');
    const odd = new FakeGh().failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: `gh: unexpected ${secret}\n` });
    const end = await hostWith(odd).comment(TARGET, postOf('Thanks'));
    assert.equal(end.kind, 'failed');
    assert.ok(end.kind === 'failed' && !end.reason.includes(secret) && end.reason.startsWith('gh api to comment on acme/web#7 exited with code 1: gh: unexpected [redacted'));
  });

  it('names an issue not there, a gh that could not start, and one stopped by a signal', async () => {
    const missing = new FakeGh().failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' });
    assert.deepEqual(await hostWith(missing).close(TARGET), { kind: 'failed', reason: 'acme/web#7 is not there for the token saved as teamrig-gh-acme: check the number, and that the token reaches acme/web' });
    const absent = new FakeGh().failsWith(Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }));
    const notInstalled = await hostWith(absent).close(TARGET);
    assert.ok(notInstalled.kind === 'failed' && notInstalled.reason.startsWith('gh, the GitHub CLI, is not installed'));
    const stopped = new FakeGh().failsWrite({ end: { kind: 'signal', signal: 'SIGTERM' }, stdout: '', stderr: '' });
    assert.deepEqual(await hostWith(stopped).comment(TARGET, postOf('Thanks')), { kind: 'failed', reason: 'gh was stopped (SIGTERM) on its way to comment on acme/web#7: look on GitHub before a rerun' });
  });
});

describe('GitHubIssueHost links', () => {
  it("adds a sub-issue and a blocker through the allowlisted calls with the owner's token, and a links read then has them", async () => {
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 7), ghIssue('acme/web', 8, { hostId: 6375244885 }), ghIssue('acme/web', 9)]);
    const host = hostWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'acme-issues-token'));
    assert.deepEqual(await host.addSubIssue(TARGET, 6375244885), { kind: 'done' });
    assert.deepEqual(await host.addBlockedBy(TARGET, 1009), { kind: 'done' });
    assert.deepEqual(gh.ran.map((request) => request.args), [
      ['api', 'repos/acme/web/issues/7/sub_issues', '-X', 'POST', '-F', 'sub_issue_id=6375244885'],
      ['api', 'repos/acme/web/issues/7/dependencies/blocked_by', '-X', 'POST', '-F', 'issue_id=1009'],
    ]);
    assert.ok(gh.ran.every((request) => isLinkAdd(request.args) && request.env['GH_TOKEN'] === 'acme-issues-token'));
    const links = await host.links('acme/web');
    assert.deepEqual(links.kind === 'listed' && links.issues, [
      { number: 7, hostId: 1007, parent: undefined, blockedBy: [9] },
      { number: 8, hostId: 6375244885, parent: { repo: 'acme/web', number: 7 }, blockedBy: [] },
      { number: 9, hostId: 1009, parent: undefined, blockedBy: [] },
    ]);
    assert.ok(isIssueQuery(gh.ran[2]?.args ?? []) && gh.ran[2]?.env['GH_TOKEN'] === 'acme-issues-token');
  });

  it("takes a sub-issue off its parent through the allowlisted call with the owner's token, and refuses one not under it (T3155)", async () => {
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 7), ghIssue('acme/web', 8, { hostId: 6375244885, parent: { repo: 'acme/web', number: 7 } }), ghIssue('acme/web', 9)]);
    const host = hostWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'acme-issues-token'));
    assert.deepEqual(await host.removeSubIssue({ repo: 'acme/web', number: 9 }, 6375244885), { kind: 'failed', reason: 'gh api to take a sub-issue off acme/web#9 exited with code 1: gh: Validation Failed (HTTP 422)' });
    assert.deepEqual(await host.removeSubIssue(TARGET, 6375244885), { kind: 'done' });
    assert.deepEqual(gh.ran[1]?.args, ['api', 'repos/acme/web/issues/7/sub_issue', '-X', 'DELETE', '-F', 'sub_issue_id=6375244885']);
    assert.equal(gh.ran[1]?.env['GH_TOKEN'], 'acme-issues-token');
    const links = await host.links('acme/web');
    assert.equal(links.kind === 'listed' ? links.issues.find((issue) => issue.number === 8)?.parent : 'unread', undefined);
  });

  it('names the link a refusal was for: one GitHub has already, or one the token may not add', async () => {
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 7, { blockedBy: [{ repo: 'acme/web', number: 9 }] }), ghIssue('acme/web', 9)]);
    assert.deepEqual(await hostWith(gh).addBlockedBy(TARGET, 1009), { kind: 'failed', reason: 'gh api to add a blocker to acme/web#7 exited with code 1: gh: Validation Failed (HTTP 422)' });
    const denied = new FakeGh().failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Resource not accessible by personal access token (HTTP 403)\n' });
    assert.deepEqual(await hostWith(denied).addSubIssue(TARGET, 1008), {
      kind: 'failed',
      reason: 'the token saved as teamrig-gh-acme may not add a sub-issue to acme/web#7: on GitHub, edit that token and set Issues and Pull requests to Read and write; its text stays the same, so nothing needs saving again',
    });
  });

  it('refuses a blocker GitHub turns down as a cycle, apart from a failure, so the caller may add the next link (T6160)', async () => {
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 7), ghIssue('acme/web', 9, { blockedBy: [{ repo: 'acme/web', number: 7 }] })]);
    assert.deepEqual(await hostWith(gh).addBlockedBy(TARGET, 1009), {
      kind: 'refused',
      reason: 'GitHub refuses it as a cycle: the issues are already linked the other way round, directly or through others',
    });
  });

  it('reads and writes no link, and runs no gh, when the store holds the key but cannot read it', async () => {
    const gh = new FakeGh();
    const host = hostWith(gh, new FakeCredentials().failsOn('teamrig-gh-acme', 'the keyring is locked'));
    const reason = 'could not read teamrig-gh-acme from the test store: the keyring is locked; unlock the store and rerun, or save the key again with: save teamrig-gh-acme';
    assert.deepEqual(await host.links('acme/web'), { kind: 'failed', reason });
    assert.deepEqual(await host.addSubIssue(TARGET, 1008), { kind: 'failed', reason });
    assert.deepEqual(await host.addBlockedBy(TARGET, 1008), { kind: 'failed', reason });
    assert.deepEqual(gh.ran, []);
  });
});

describe('GitHubIssueHost fields (T3406)', () => {
  const PRIORITY = { name: 'Priority', kind: 'single-select', id: 11, options: ['P1'] } as const;

  it("reads the fields with the owner's token, and sets a field's value and an issue's type through the allowlisted calls", async () => {
    const stdout = JSON.stringify({
      data: {
        repository: {
          issueTypes: { nodes: [{ name: 'Bug', isEnabled: true }] },
          issueFields: { nodes: [{ __typename: 'IssueFieldSingleSelect', name: 'Priority', fullDatabaseId: '11', options: [{ name: 'P1' }] }] },
          issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ number: 7, issueType: null, issueFieldValues: { nodes: [] } }] },
        },
      },
    });
    const reader = new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 0 }, stdout, stderr: '' });
    const read = await hostWith(reader, new FakeCredentials().saves('teamrig-gh-acme', 'acme-issues-token')).fields.read('acme/web');
    assert.deepEqual(read, { kind: 'read', fields: [PRIORITY], types: ['Bug'], issues: [{ number: 7, type: undefined, values: new Map() }], notes: [] });
    assert.ok(isIssueQuery(reader.ran[0]?.args ?? []) && reader.ran[0]?.env['GH_TOKEN'] === 'acme-issues-token');
    const gh = new FakeGh();
    const host = hostWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'acme-issues-token'));
    assert.deepEqual(await host.fields.setField(TARGET, PRIORITY, 'P1'), { kind: 'done' });
    assert.deepEqual(await host.fields.setType(TARGET, 'Bug'), { kind: 'done' });
    assert.deepEqual(gh.ran.map((request) => request.args), [
      ['api', 'repos/acme/web/issues/7/issue-field-values', '-X', 'POST', '-F', 'issue_field_values[][field_id]=11', '-f', 'issue_field_values[][value]=P1'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'type=Bug'],
    ]);
    assert.ok(isFieldValueSet(gh.ran[0]?.args ?? []) && isIssueTypeSet(gh.ran[1]?.args ?? []));
    assert.ok(gh.ran.every((request) => request.env['GH_TOKEN'] === 'acme-issues-token'));
  });

  it('names the field or type a refusal was for, and runs no gh when the store cannot read the key', async () => {
    const denied = new FakeGh().failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Resource not accessible by personal access token (HTTP 403)\n' });
    const host = hostWith(denied);
    assert.deepEqual(await host.fields.setField(TARGET, PRIORITY, 'P1'), {
      kind: 'failed',
      reason: 'the token saved as teamrig-gh-acme may not set the field "Priority" of acme/web#7: on GitHub, edit that token and set Issues and Pull requests to Read and write; its text stays the same, so nothing needs saving again',
    });
    const refused = new FakeGh().failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Validation Failed (HTTP 422)\n' });
    assert.deepEqual(await hostWith(refused).fields.setType(TARGET, 'Bug'), { kind: 'failed', reason: 'gh api to set the type of acme/web#7 exited with code 1: gh: Validation Failed (HTTP 422)' });
    const gh = new FakeGh();
    const locked = hostWith(gh, new FakeCredentials().failsOn('teamrig-gh-acme', 'the keyring is locked'));
    const reason = 'could not read teamrig-gh-acme from the test store: the keyring is locked; unlock the store and rerun, or save the key again with: save teamrig-gh-acme';
    assert.deepEqual(await locked.fields.read('acme/web'), { kind: 'failed', reason });
    assert.deepEqual(await locked.fields.setType(TARGET, 'Bug'), { kind: 'failed', reason });
    assert.deepEqual(gh.ran, []);
  });
});

describe('GitHubIssueHost.watch', () => {
  const ISSUES = 'issues?state=all&sort=updated&per_page=1';
  const RUNS = 'actions/runs?per_page=5';

  it('reads a repository with no marks as changed, then unchanged until GitHub moves, at no list read', async () => {
    const gh = new FakeGh().holds('acme/web', []);
    const host = hostWith(gh);
    const first = await host.watch('acme/web', new Map());
    assert.deepEqual(first, { kind: 'changed', marks: new Map([[ISSUES, 'W/"v1"'], [RUNS, 'W/"v1"']]) });
    assert.ok(first.kind === 'changed');
    assert.deepEqual(await host.watch('acme/web', first.marks), { kind: 'unchanged' });
    gh.changes('acme/web', RUNS);
    assert.deepEqual(await host.watch('acme/web', first.marks), { kind: 'changed', marks: new Map([[ISSUES, 'W/"v1"'], [RUNS, 'W/"v2"']]) });
    assert.deepEqual(gh.probes(), Array.from({ length: 3 }, () => [`acme/web/${ISSUES}`, `acme/web/${RUNS}`]).flat());
    assert.ok(gh.ran.every((request) => isWatchProbe(request.args)));
  });

  it('sends each path its own tag, with the token the repository is read with', async () => {
    const gh = new FakeGh().holds('acme/web', []);
    await hostWith(gh, new FakeCredentials().saves('teamrig-gh-acme', 'k')).watch('acme/web', new Map([[ISSUES, 'W/"a"']]));
    assert.deepEqual(
      gh.ran.map((request) => request.args),
      [
        ['api', '-i', '-H', 'If-None-Match: W/"a"', `repos/acme/web/${ISSUES}`],
        ['api', '-i', `repos/acme/web/${RUNS}`],
      ],
    );
    assert.ok(gh.ran.every((request) => request.env['GH_TOKEN'] === 'k'));
  });

  it('fails only when nothing changed, naming the probe, a secret shape redacted', async () => {
    const secret = ['tok', '_abcd1234'].join('');
    const gh = new FakeGh().failsProbe('acme/web', { end: { kind: 'exited', code: 1 }, stdout: 'HTTP/2.0 403 Forbidden\r\n\r\n{}', stderr: `gh: denied ${secret}\n` });
    const failed = await hostWith(gh).watch('acme/web', new Map([[ISSUES, 'W/"v1"'], [RUNS, 'W/"v1"']]));
    assert.ok(failed.kind === 'failed' && failed.reason.startsWith('acme/web issues: GitHub answered HTTP 403: gh: denied [redacted') && !failed.reason.includes(secret));
    const absent = new FakeGh().failsWith(Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }));
    const notInstalled = await hostWith(absent).watch('acme/web', new Map());
    assert.ok(notInstalled.kind === 'failed' && notInstalled.reason.startsWith('acme/web issues: gh, the GitHub CLI, is not installed'));
  });

  it('reads one changed path as changed though the other failed, the failed one keeping its old tag', async () => {
    const runsFail: GhRunner = {
      run: async (request) =>
        request.args.at(-1)?.endsWith(RUNS) === true
          ? { end: { kind: 'exited', code: 1 }, stdout: 'HTTP/2.0 502 Bad Gateway\r\n\r\n', stderr: '' }
          : { end: { kind: 'exited', code: 0 }, stdout: 'HTTP/2.0 200 OK\r\nEtag: "n"\r\n\r\n[]', stderr: '' },
    };
    assert.deepEqual(await hostWith(runsFail).watch('acme/web', new Map([[ISSUES, '"o"'], [RUNS, '"r"']])), { kind: 'changed', marks: new Map([[ISSUES, '"n"'], [RUNS, '"r"']]) });
  });

  it('drops the mark of a path whose answer has no usable tag, so the next probe reads it whole', async () => {
    const untagged: GhRunner = { run: async () => ({ end: { kind: 'exited', code: 0 }, stdout: 'HTTP/2.0 200 OK\r\n\r\n[]', stderr: '' }) };
    assert.deepEqual(await hostWith(untagged).watch('acme/web', new Map([[ISSUES, '"o"']])), { kind: 'changed', marks: new Map() });
  });
});

describe('GitHubIssueHost pull landing (T4817)', () => {
  const PULL = { repo: 'acme/web', number: 12 };
  const STAND = { id: 'PR_kwDOAbc', state: 'open', draft: false, head: STAND_HEAD, base: 'main', defaultBranch: 'main', mergeQueue: true, queued: false, conflicts: false, checks: 'passing', checksHead: STAND_HEAD } as const;

  it("reads where a pull request stands with the owner's token: read, missing when GitHub answers Not Found, failed on an answer off its shape", async () => {
    const gh = new FakeGh().holdsPullStand('acme/web', 12, ghPullStand({ mergeQueue: true }));
    const host = hostWith(gh);
    assert.deepEqual(await host.pullStand(PULL), { kind: 'read', pull: STAND });
    assert.deepEqual(gh.ran.map((request) => request.args), [pullStandArgs(PULL)]);
    assert.equal(typeof gh.ran[0]?.env['GH_TOKEN'], 'string');
    assert.deepEqual(await host.pullStand({ repo: 'acme/web', number: 13 }), { kind: 'missing' });
    const odd = new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 0 }, stdout: '{"data":{}}', stderr: '' });
    assert.deepEqual(await hostWith(odd).pullStand(PULL), { kind: 'failed', reason: 'gh printed no pull request for acme/web#12' });
  });

  describe('pullWork (T5117)', () => {
    const HEAD = 'c'.repeat(40);
    const ONE = ghCommit('1'.repeat(40), 'feat: one', [{ path: 'b.ts' }, { path: 'a.ts', status: 'added', patch: '@@ -0,0 +1 @@\n+x' }]);
    const TWO = ghCommit('2'.repeat(40), 'fix: two', [{ path: 'logo.png', patch: null, blob: 'd'.repeat(40) }]);

    it('reads the compare, then each commit oldest first, with their files as GitHub lists them', async () => {
      const gh = new FakeGh().holdsCompare('acme/web', 'main', HEAD, [ONE, TWO]);
      assertSameHeld(await hostWith(gh).pullWork(PULL, 'main', HEAD), {
        kind: 'read',
        commits: [
          {
            sha: '1'.repeat(40),
            subject: outsideText('feat: one'),
            parents: 1,
            files: [
              { path: 'b.ts', previousPath: null, status: 'modified', patch: outsideText('@@ -1 +1 @@\n-a\n+b'), blob: 'b'.repeat(40) },
              { path: 'a.ts', previousPath: null, status: 'added', patch: outsideText('@@ -0,0 +1 @@\n+x'), blob: 'b'.repeat(40) },
            ],
          },
          { sha: '2'.repeat(40), subject: outsideText('fix: two'), parents: 1, files: [{ path: 'logo.png', previousPath: null, status: 'modified', patch: null, blob: 'd'.repeat(40) }] },
        ],
      });
      assert.deepEqual(
        gh.ran.map((request) => request.args),
        [pullCompareArgs('acme/web', 'main', HEAD), commitReadArgs('acme/web', '1'.repeat(40)), commitReadArgs('acme/web', '2'.repeat(40))],
      );
      assert.ok(gh.ran.every((request) => typeof request.env['GH_TOKEN'] === 'string'));
    });

    it('reads partial when GitHub lists fewer commits than the head carries, more than a landing compares, or a commit at the file cap', async () => {
      const short = await hostWith(new FakeGh().holdsCompare('acme/web', 'main', HEAD, [ONE], 2)).pullWork(PULL, 'main', HEAD);
      assert.equal(short.kind, 'partial');
      const many = Array.from({ length: COMPARE_COMMITS_MAX + 1 }, (_, index) => ghCommit(String(index).padStart(40, 'e'), 'chore: n', [{ path: 'a.ts' }]));
      const tooMany = await hostWith(new FakeGh().holdsCompare('acme/web', 'main', HEAD, many)).pullWork(PULL, 'main', HEAD);
      assert.equal(tooMany.kind, 'partial');
      const wide = ghCommit('3'.repeat(40), 'feat: wide', Array.from({ length: COMMIT_FILES_MAX }, (_, index) => ({ path: `f${String(index)}.ts` })));
      const capped = await hostWith(new FakeGh().holdsCompare('acme/web', 'main', HEAD, [wide])).pullWork(PULL, 'main', HEAD);
      assert.ok(capped.kind === 'partial' && capped.reason.includes('333333333'), JSON.stringify(capped));
    });

    it('reads partial for a commit that names a file by no plain path, saying so without the name (T8317)', async () => {
      const odd = ghCommit('4'.repeat(40), 'feat: odd', [{ path: 'a.ts' }, { path: `b${String.fromCharCode(0x202e)}words.ts` }]);
      const read = await hostWith(new FakeGh().holdsCompare('acme/web', 'main', HEAD, [ONE, odd])).pullWork(PULL, 'main', HEAD);
      assert.deepEqual(read, { kind: 'partial', reason: 'the commit 444444444 names a file by a path with a control or format character, or longer than 400 characters' });
    });

    it('reads partial for a base name a compare path cannot take, running no gh', async () => {
      const gh = new FakeGh();
      assert.equal((await hostWith(gh).pullWork(PULL, 'main..evil', HEAD)).kind, 'partial');
      assert.deepEqual(gh.ran, []);
    });

    it('reads missing when GitHub knows no such head, and failed on an answer off its shape', async () => {
      assert.deepEqual(await hostWith(new FakeGh()).pullWork(PULL, 'main', HEAD), { kind: 'missing' });
      const odd = new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 0 }, stdout: '{"commits":"no"}', stderr: '' });
      assert.deepEqual(await hostWith(odd).pullWork(PULL, 'main', HEAD), { kind: 'failed', reason: `gh printed no compare for ccccccccc over main in acme/web` });
    });
  });

  it('gives missing when GitHub answers the pull request null', async () => {
    const gh = new FakeGh().holdsPullStand('acme/web', 12, { ...ghPullStand(), pullRequest: null });
    assert.deepEqual(await hostWith(gh).pullStand(PULL), { kind: 'missing' });
  });

  it('approves at the head through the allowlisted review, and gives the refusal in plain words', async () => {
    const gh = new FakeGh();
    assert.deepEqual(await hostWith(gh).approvePull(PULL, STAND_HEAD), { kind: 'done' });
    assert.deepEqual(gh.ran.map((request) => request.args), [pullApproveArgs(PULL, STAND_HEAD)]);
    const refused = new FakeGh().failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Can not approve your own pull request (HTTP 422)\n' });
    const end = await hostWith(refused).approvePull(PULL, STAND_HEAD);
    assert.equal(end.kind === 'failed' && end.reason.includes('approve acme/web#12') && end.reason.includes('Can not approve your own pull request'), true, JSON.stringify(end));
  });

  it('lands through the merge queue where the repository has one, else merges by rebase, each pinned to the head read', async () => {
    const queued = new FakeGh();
    assert.deepEqual(await hostWith(queued).landPull(PULL, STAND), { kind: 'enqueued' });
    assert.deepEqual(queued.ran.map((request) => request.args), [pullEnqueueArgs('PR_kwDOAbc', STAND_HEAD)]);
    const merged = new FakeGh();
    assert.deepEqual(await hostWith(merged).landPull(PULL, { ...STAND, mergeQueue: false }), { kind: 'merged' });
    assert.deepEqual(merged.ran.map((request) => request.args), [pullMergeArgs(PULL, STAND_HEAD)]);
  });

  it("gives gh's own line when the landing is refused, as for a head that moved or a check GitHub still requires", async () => {
    const moved = new FakeGh().failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Head branch was modified. Review and try the merge again. (HTTP 409)\n' });
    const end = await hostWith(moved).landPull(PULL, { ...STAND, mergeQueue: false });
    assert.equal(end.kind === 'failed' && end.reason.includes('merge acme/web#12') && end.reason.includes('Head branch was modified'), true, JSON.stringify(end));
  });
});
