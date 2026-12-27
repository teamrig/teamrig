import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  areaLabelSpec,
  MANAGED_LABEL_SPECS,
  MENTION_PAGES_MAX,
  type LabelSpec,
  type ProgramRequest,
  type ProgramResult,
  type ProgramRunner,
} from '../../../plugin-api/index.ts';
import {
  advisoryAcceptCall,
  advisoryCollaboratorsCall,
  advisoryCommentArgs,
  advisoryCommentCall,
  advisoryCommentsArgs,
  advisoryListArgs,
  isAdvisoryAccept,
  isAdvisoryCollaboratorsEdit,
  isAdvisoryComment,
  isAdvisoryList,
  isAdvisoryThreadRead,
  isGhsaId,
  OPEN_ADVISORY_STATES,
  assigneeReadArgs,
  blockedByAddArgs,
  commentEditCall,
  commentReadArgs,
  isCommentEdit,
  isCommentIdText,
  isCommentRead,
  fieldValueSetArgs,
  issueTypeSetArgs,
  isFieldValueSet,
  isIssueTypeSet,
  COMMENTS_PAGE,
  commentsReadArgs,
  GH_PROGRAM,
  ghRunnerOver,
  approvalBody,
  isPullApprove,
  isPullEnqueue,
  isPullMerge,
  isIssueTransfer,
  issueTransferArgs,
  TRANSFER_MUTATION,
  DISCUSSION_MUTATION,
  discussionCreateCall,
  isDiscussionCreate,
  isPullStandRead,
  isPullCompareRead,
  isCommitRead,
  commitReadArgs,
  pullCompareArgs,
  PULL_STAND_QUERY,
  pullApproveArgs,
  pullEnqueueArgs,
  pullMergeArgs,
  pullStandArgs,
  GhRefusedError,
  isAllowedGh,
  isAllowedGhCall,
  isAreaLabelCreate,
  isAssigneeRead,
  isCommentsRead,
  isIssueAssign,
  isIssueAssigneeRead,
  isIssueBodyEdit,
  isIssueClose,
  isIssueComment,
  isIssueCreate,
  isIssueQuery,
  isIssueRead,
  isIssueReopen,
  isIssueSearch,
  issueSearchArgs,
  searchTerms,
  widensSearch,
  isIssueUnassign,
  isJobLogRead,
  isJobRead,
  isLabelAdd,
  isFileLabelCreate,
  isLabelCreate,
  isLabelFileRead,
  isLabelRead,
  isLabelRemove,
  isLinkAdd,
  isMentionRead,
  isPullFilesRead,
  isPullRead,
  isReviewRead,
  isRunRead,
  isRunRerun,
  isSubIssueRemove,
  isWatchProbe,
  runReadArgs,
  runRerunArgs,
  issueAssignArgs,
  issueAssigneeReadArgs,
  issueBodyCall,
  issueCloseArgs,
  issueReopenArgs,
  issueCommentCall,
  issueCreateCall,
  issueCreateFields,
  bodyFieldOf,
  issueLabelAddArgs,
  issueLabelRemoveArgs,
  issueReadArgs,
  issueUnassignArgs,
  isUserRead,
  isRepoRead,
  repoReadArgs,
  jobLogArgs,
  jobReadArgs,
  labelCreateArgs,
  LabelFileReads,
  labelFileReadArgs,
  labelReadArgs,
  MENTION_LISTS,
  mentionListArgs,
  PULL_FILES_PAGE,
  pullFilesArgs,
  pullReadArgs,
  reviewListArgs,
  type GhCall,
  type GhResult,
  subIssueAddArgs,
  subIssueRemoveArgs,
  WATCH_PATHS,
  watchProbeArgs,
  userReadArgs,
  isViewerRead,
  viewerReadArgs,
  type IssueCreate,
  type IssueNumber,
} from './gh.ts';
import { CLOSED_ISSUES_QUERY, closedPageArgs, LIST_PAGE_SIZES, OPEN_ISSUES_QUERY, openPageArgs, PULL_REQUESTS_QUERY, pullPageArgs } from './queries.ts';

/** A first page of acme/web's open issues: a command line the runner starts. */
const READ = openPageArgs({ owner: 'acme', name: 'web', after: undefined });
/** An issue to open; its body holds what a shell or `-F` would read as code or a file, to show it stays text. */
const DRAFT: IssueCreate = { repo: 'acme/web', title: 'Fix login', body: 'Steps: $(x) @file', labels: ['bug', 'p1'] };
/** An issue, or a pull request, to comment on or close. */
const ISSUE: IssueNumber = { repo: 'acme/web', number: 7 };

/** What the recording program runner answers when a spec gives it no answer of its own. */
const RAN: ProgramResult = { end: { kind: 'exited', code: 0 }, stdout: 'out', stderr: 'err' };

/** A program runner that keeps each request and answers by `answer`, RAN when none is given. */
function recordingProgram(answer: (request: ProgramRequest) => ProgramResult = () => RAN): { readonly run: ProgramRunner; readonly asked: ProgramRequest[] } {
  const asked: ProgramRequest[] = [];
  const run: ProgramRunner = (request) => {
    asked.push(request);
    return Promise.resolve(answer(request));
  };
  return { run, asked };
}

describe('isIssueQuery', () => {
  const OPEN = ['api', 'graphql', '-f', `query=${OPEN_ISSUES_QUERY}`];

  it('takes a page of the shipped issue and pull request queries', () => {
    const page = { owner: 'acme', name: 'web', after: undefined };
    for (const args of [openPageArgs(page), openPageArgs({ ...page, after: 'Y3Vyc29y' }), closedPageArgs(page, '2030-01-01T00:00:00Z'), ...LIST_PAGE_SIZES.flatMap((size) => [openPageArgs(page, size), closedPageArgs(page, '2030-01-01T00:00:00Z', size)]), pullPageArgs(page, 'changed'), pullPageArgs({ ...page, after: 'Y3Vyc29y' }, 'changed'), pullPageArgs(page, 'open')]) {
      assert.equal(isIssueQuery(args), true, args.slice(4).join(' '));
    }
  });

  it('refuses every other gh command, the issue list teamrig once ran among them', () => {
    for (const args of [['issue', 'list', '-R', 'acme/web'], ['issue', 'close', '7'], ['issue', 'edit', '7'], ['issue', 'comment', '7'], ['api', '-X', 'POST', 'repos/acme/web/issues'], ['label', 'create', 'p1'], ['issue'], []]) {
      assert.equal(isIssueQuery(args), false, args.join(' '));
    }
  });

  it('takes each variable a query declares once, as a raw field', () => {
    assert.equal(isIssueQuery([...OPEN, '-f', 'owner=acme', '-f', 'name=web', '-f', 'after=abc']), true);
    assert.equal(isIssueQuery(['api', 'graphql', '-f', `query=${CLOSED_ISSUES_QUERY}`, '-f', 'owner=acme', '-f', 'since=2030-01-01T00:00:00Z']), true);
    assert.equal(isIssueQuery([...OPEN, '-f', 'owner=a=b; $(x)']), true, 'a value is data: only the key is judged');
  });

  it('refuses any other query, even one a character off', () => {
    for (const query of ['mutation { closeIssue(input: {issueId: "1"}) { clientMutationId } }', `${OPEN_ISSUES_QUERY} `, OPEN_ISSUES_QUERY.replace('first: 50,', 'first: 49,')]) {
      assert.equal(isIssueQuery(['api', 'graphql', '-f', `query=${query}`]), false, query.slice(0, 40));
    }
  });

  it('refuses a variable the query does not declare, or one given twice', () => {
    assert.equal(isIssueQuery([...OPEN, '-f', 'since=2030-01-01T00:00:00Z']), false);
    assert.equal(isIssueQuery([...OPEN, '-f', 'owner=acme', '-f', 'owner=evil']), false);
    assert.equal(isIssueQuery([...OPEN, '-f', `query=${OPEN_ISSUES_QUERY}`]), false);
    assert.equal(isIssueQuery(['api', 'graphql', '-f', `query=${PULL_REQUESTS_QUERY}`, '-f', 'since=2030-01-01T00:00:00Z']), false);
  });

  it('refuses every flag but -f, and a field with no key', () => {
    for (const extra of [['-F', 'owner=@secrets.txt'], ['--paginate'], ['-X', 'POST'], ['--input', 'body.json'], ['--hostname', 'evil.example'], ['-f'], ['-f', '=acme'], ['-f', 'owner']]) {
      assert.equal(isIssueQuery([...OPEN, ...extra]), false, extra.join(' '));
    }
    assert.equal(isIssueQuery(['api', 'repos/acme/web/issues', '-f', `query=${OPEN_ISSUES_QUERY}`]), false);
    assert.equal(isIssueQuery(['api', 'graphql']), false);
  });
});

/** An issue's text past the 32,767 characters Windows lets a whole command line hold (T5636). */
const LONG_BODY = `${'A long spec line, with $(x) @file | y; state=closed\n'.repeat(900)}end`;

describe('isIssueCreate', () => {
  const CREATE = issueCreateCall(DRAFT);
  const CREATE_ARGS = ['api', 'repos/acme/web/issues', '-X', 'POST', '--input', '-'];

  it('takes the run issueCreateCall builds, its title, body and labels JSON on stdin, with no labels or several', () => {
    assert.deepEqual(CREATE, { args: CREATE_ARGS, input: JSON.stringify({ title: 'Fix login', body: 'Steps: $(x) @file', labels: ['bug', 'p1'] }) });
    assert.equal(isIssueCreate(CREATE), true);
    assert.equal(isIssueCreate(issueCreateCall({ ...DRAFT, labels: [] })), true);
    assert.equal(isIssueCreate(issueCreateCall({ ...DRAFT, repo: 'acme-co/web.site_2' })), true);
  });

  it('keeps a body past the command line cap on stdin: the arguments stay six short words', () => {
    const call = issueCreateCall({ ...DRAFT, body: LONG_BODY });
    assert.ok(LONG_BODY.length > 40_000);
    assert.deepEqual(call.args, CREATE_ARGS);
    assert.equal(issueCreateFields(call.input)?.body, LONG_BODY);
    assert.equal(isIssueCreate(call) && isAllowedGhCall(call), true);
  });

  it('refuses any path but one repository\'s issues: an issue, its comments, another API', () => {
    for (const path of ['repos/acme/web/issues/7', 'repos/acme/web/issues/7/comments', 'repos/acme/issues', 'repos/acme/web/x/issues', 'repos/../web/issues', 'repos/acme/../issues', 'repos/acme/./issues', 'user/repos', 'repos/acme/web/labels']) {
      assert.equal(isIssueCreate({ ...CREATE, args: ['api', path, ...CREATE_ARGS.slice(2)] }), false, path);
    }
  });

  it('refuses another method, a file for --input, any flag or field, and no stdin', () => {
    for (const args of [
      ['api', 'repos/acme/web/issues', '-X', 'PATCH', '--input', '-'],
      ['api', 'repos/acme/web/issues', '--input', '-'],
      ['api', 'repos/acme/web/issues', '-X', 'POST', '--input', 'file.json'],
      ['api', 'repos/acme/web/issues', '-X', 'POST'],
      [...CREATE_ARGS, '-F', 'labels[]=x'],
      [...CREATE_ARGS, '-f', 'assignees[]=octocat'],
      ['api', 'repos/acme/web/issues', '-X', 'POST', '-f', 'title=t', '-f', 'body=b'],
    ]) {
      assert.equal(isIssueCreate({ ...CREATE, args }), false, args.slice(4).join(' '));
    }
    assert.equal(isIssueCreate({ args: CREATE_ARGS }), false, 'no stdin');
  });

  it('refuses a stdin that is not JSON of exactly a string title, a string body and a list of string labels', () => {
    for (const input of [
      '',
      'not json',
      '["Fix login"]',
      JSON.stringify({ title: 't', body: 'b' }),
      JSON.stringify({ title: 't', body: 'b', labels: ['p1'], assignees: ['octocat'] }),
      JSON.stringify({ title: 't', body: 'b', labels: ['p1'], milestone: 1 }),
      JSON.stringify({ title: 1, body: 'b', labels: [] }),
      JSON.stringify({ title: 't', body: { text: 'b' }, labels: [] }),
      JSON.stringify({ title: 't', body: 'b', labels: 'p1' }),
      JSON.stringify({ title: 't', body: 'b', labels: [1] }),
    ]) {
      assert.equal(isIssueCreate({ args: CREATE_ARGS, input }), false, input);
      assert.equal(isAllowedGhCall({ args: CREATE_ARGS, input }), false, input);
    }
  });

  it('is never taken for a query, nor a query for a create', () => {
    assert.equal(isIssueCreate({ args: READ }), false);
    assert.equal(isIssueQuery(CREATE.args), false);
  });
});

describe('isIssueComment', () => {
  const COMMENT = issueCommentCall(ISSUE, 'Thanks: $(x) @file state=closed');
  const COMMENT_ARGS = ['api', 'repos/acme/web/issues/7/comments', '-X', 'POST', '--input', '-'];

  it('takes the run issueCommentCall builds, its body JSON on stdin kept as text', () => {
    assert.deepEqual(COMMENT, { args: COMMENT_ARGS, input: JSON.stringify({ body: 'Thanks: $(x) @file state=closed' }) });
    assert.equal(isIssueComment(COMMENT), true);
    assert.equal(isIssueComment(issueCommentCall({ repo: 'acme-co/web.site_2', number: 1234567890 }, '')), true);
  });

  it('keeps a body past the command line cap on stdin: the arguments stay six short words', () => {
    const call = issueCommentCall(ISSUE, LONG_BODY);
    assert.deepEqual(call.args, COMMENT_ARGS);
    assert.equal(bodyFieldOf(call.input), LONG_BODY);
    assert.equal(isIssueComment(call) && isAllowedGhCall(call), true);
  });

  it("refuses any path but one issue's comments", () => {
    for (const path of ['repos/acme/web/issues/7', 'repos/acme/web/issues/comments', 'repos/acme/web/issues/0/comments', 'repos/acme/web/issues/07/comments', 'repos/acme/web/issues/12345678901/comments', 'repos/acme/web/pulls/7/comments', 'repos/acme/web/issues/7/comments/9', 'repos/acme/web/issues/comments/9', 'repos/acme/../issues/7/comments', 'repos/acme/web/x/issues/7/comments']) {
      assert.equal(isIssueComment({ ...COMMENT, args: ['api', path, ...COMMENT_ARGS.slice(2)] }), false, path);
    }
  });

  it('refuses another method, a file for --input, any flag or field, and no stdin', () => {
    for (const args of [
      ['api', 'repos/acme/web/issues/7/comments', '-X', 'PATCH', '--input', '-'],
      ['api', 'repos/acme/web/issues/7/comments', '--input', '-'],
      ['api', 'repos/acme/web/issues/7/comments', '-X', 'POST', '--input', 'file.json'],
      ['api', 'repos/acme/web/issues/7/comments', '-X', 'POST', '-F', 'body=@file'],
      ['api', 'repos/acme/web/issues/7/comments', '-X', 'POST', '-f', 'body=b'],
      ['api', 'repos/acme/web/issues/7/comments', '-X', 'POST'],
      [...COMMENT_ARGS, '-f', 'body=again'],
    ]) {
      assert.equal(isIssueComment({ ...COMMENT, args }), false, args.slice(2).join(' '));
      assert.equal(isAllowedGhCall({ ...COMMENT, args }), false, args.slice(2).join(' '));
    }
    assert.equal(isIssueComment({ args: COMMENT_ARGS }), false, 'no stdin');
    assert.equal(isAllowedGh(COMMENT_ARGS), false, 'no stdin');
  });

  it('refuses a stdin that is not JSON of exactly one string body', () => {
    for (const input of ['', 'b', '"b"', JSON.stringify({}), JSON.stringify({ body: 1 }), JSON.stringify({ body: null }), JSON.stringify({ body: 'b', title: 't' }), JSON.stringify({ text: 'b' })]) {
      assert.equal(isIssueComment({ args: COMMENT_ARGS, input }), false, input);
      assert.equal(isAllowedGhCall({ args: COMMENT_ARGS, input }), false, input);
    }
  });
});

describe('isIssueClose', () => {
  const CLOSE = issueCloseArgs(ISSUE);

  it('takes the command line issueCloseArgs builds', () => {
    assert.deepEqual(CLOSE, ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'state=closed']);
    assert.equal(isIssueClose(CLOSE), true);
  });

  it('takes a close with each reason, in the word GitHub uses for it', () => {
    assert.deepEqual(issueCloseArgs(ISSUE, 'not-planned').slice(-2), ['-f', 'state_reason=not_planned']);
    for (const reason of ['completed', 'not-planned', 'duplicate'] as const) {
      assert.equal(isIssueClose(issueCloseArgs(ISSUE, reason)), true, reason);
    }
  });

  it('refuses a reopen, any other field, reason, method, flag or path', () => {
    for (const args of [
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'state=open'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'state=open', '-f', 'state_reason=reopened'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'state=closed', '-f', 'state_reason=reopened'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'state=closed', '-f', 'state_reason=not-planned'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'state=closed', '-f', 'state_reason=completed', '-f', 'title=t'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'state_reason=completed', '-f', 'state=closed'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'state=closed', '-f', 'duplicate_issue_id=1'],
      ['api', 'repos/acme/web/issues/7/labels', '-X', 'PATCH', '-f', 'state=closed'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'title=t'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-F', 'state=closed'],
      ['api', 'repos/acme/web/issues/7', '-X', 'DELETE', '-f', 'state=closed'],
      ['api', 'repos/acme/web/issues/7', '-f', 'state=closed'],
      ['api', 'repos/acme/web/issues/7/comments', '-X', 'PATCH', '-f', 'state=closed'],
      ['api', 'repos/acme/web/pulls/7/merge', '-X', 'PATCH', '-f', 'state=closed'],
      ['api', 'repos/acme/web/issues', '-X', 'PATCH', '-f', 'state=closed'],
    ]) {
      assert.equal(isIssueClose(args), false, args.slice(1).join(' '));
    }
  });

  it('is never taken for a comment, a create or a query, nor they for a close', () => {
    const create = issueCreateCall(DRAFT);
    const comment = issueCommentCall(ISSUE, 'b');
    assert.ok([READ, create.args, comment.args].every((args) => !isIssueClose(args)));
    assert.ok([{ args: READ }, create, { args: CLOSE }].every((call) => !isIssueComment(call)));
    assert.ok(!isIssueCreate({ args: CLOSE }) && !isIssueQuery(CLOSE) && !isIssueCreate(comment));
  });
});

describe('isIssueReopen', () => {
  const REOPEN = issueReopenArgs(ISSUE);

  it('takes the command line issueReopenArgs builds, and the runner allows it', () => {
    assert.deepEqual(REOPEN, ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'state=open']);
    assert.equal(isIssueReopen(REOPEN), true);
    assert.equal(isAllowedGh(REOPEN), true);
  });

  it('refuses a reason, any other field, a typed field, method or path', () => {
    for (const args of [
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'state=open', '-f', 'state_reason=reopened'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'state=open', '-f', 'title=t'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'title=t', '-f', 'state=open'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-F', 'state=open'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'state=opened'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH'],
      ['api', 'repos/acme/web/issues/7', '-X', 'POST', '-f', 'state=open'],
      ['api', 'repos/acme/web/issues/7', '-f', 'state=open'],
      ['api', 'repos/acme/web/issues/7/comments', '-X', 'PATCH', '-f', 'state=open'],
      ['api', 'repos/acme/web/pulls/7', '-X', 'PATCH', '-f', 'state=open'],
    ]) {
      assert.equal(isIssueReopen(args), false, args.slice(1).join(' '));
    }
  });

  it('is never taken for a close, nor a close for it', () => {
    assert.ok(!isIssueReopen(issueCloseArgs(ISSUE)) && !isIssueClose(REOPEN));
  });
});

describe('a comment read and edit (T5081)', () => {
  const READ = commentReadArgs('acme/web', '42');
  const EDIT = commentEditCall('acme/web', '42', 'Fixed: $(x) @file | y');
  const EDIT_ARGS = ['api', 'repos/acme/web/issues/comments/42', '-X', 'PATCH', '--input', '-'];

  it('takes the read and the edit they build, the edit body JSON on stdin that stays text', () => {
    assert.deepEqual(READ, ['api', 'repos/acme/web/issues/comments/42', '-X', 'GET']);
    assert.equal(isCommentRead(READ) && isAllowedGh(READ), true);
    assert.deepEqual(EDIT, { args: EDIT_ARGS, input: JSON.stringify({ body: 'Fixed: $(x) @file | y' }) });
    assert.equal(isCommentEdit(EDIT) && isAllowedGhCall(EDIT), true);
    assert.equal(bodyFieldOf(commentEditCall('acme/web', '42', LONG_BODY).input), LONG_BODY);
  });

  it('refuses another method, a field, a flag, a bad id or repository, any key beside the body, and a file for --input', () => {
    for (const args of [
      ['api', 'repos/acme/web/issues/comments/42', '-X', 'DELETE'],
      ['api', 'repos/acme/web/issues/comments/42', '-X', 'GET', '-f', 'body=x'],
      ['api', 'repos/acme/web/issues/comments/042', '-X', 'GET'],
      ['api', 'repos/acme/web/issues/comments/x', '-X', 'GET'],
      ['api', 'repos/acme/../x/issues/comments/42', '-X', 'GET'],
      ['api', 'repos/acme/web/issues/comments/42'],
    ]) {
      assert.equal(isCommentRead(args) || isAllowedGh(args), false, args.join(' '));
    }
    for (const call of [
      { args: EDIT_ARGS, input: JSON.stringify({ body: 'b', title: 't' }) },
      { args: EDIT_ARGS, input: JSON.stringify({ body: 7 }) },
      { args: [...EDIT_ARGS.slice(0, 4), '--input', 'secret.txt'], input: JSON.stringify({ body: 'b' }) },
      { args: [...EDIT_ARGS, '-f', 'body=x'], input: JSON.stringify({ body: 'b' }) },
      { args: ['api', 'repos/acme/web/issues/comments/42', '-X', 'POST', '--input', '-'], input: JSON.stringify({ body: 'b' }) },
    ]) {
      assert.equal(isCommentEdit(call) || isAllowedGhCall(call), false, call.args.join(' '));
    }
  });

  it('reads a comment id as digits only, the first not 0', () => {
    assert.deepEqual(['42', '1234567890123', '0', '07', '4 2', '', 'x'].map(isCommentIdText), [true, true, false, false, false, false, false]);
  });
});

describe('isIssueBodyEdit', () => {
  const EDIT = issueBodyCall(ISSUE, 'New spec: $(x) @file | y');
  const EDIT_ARGS = ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '--input', '-'];

  it('takes the run issueBodyCall builds, the body JSON on stdin that stays text', () => {
    assert.deepEqual(EDIT, { args: EDIT_ARGS, input: JSON.stringify({ body: 'New spec: $(x) @file | y' }) });
    assert.equal(isIssueBodyEdit(EDIT), true);
    assert.equal(isAllowedGhCall(EDIT), true);
  });

  it('keeps a body past the command line cap on stdin: the arguments stay six short words', () => {
    const call = issueBodyCall(ISSUE, LONG_BODY);
    assert.deepEqual(call.args, EDIT_ARGS);
    assert.equal(bodyFieldOf(call.input), LONG_BODY);
    assert.equal(isIssueBodyEdit(call) && isAllowedGhCall(call), true);
  });

  it('refuses any key beside the body, a field or flag on the command line, another method or path, and a file for --input', () => {
    for (const input of [JSON.stringify({ body: 'b', title: 't' }), JSON.stringify({ body: 'b', state: 'open' }), JSON.stringify({ body: 'b', assignees: ['someone'] }), JSON.stringify({ body: 'b', milestone: 1 }), JSON.stringify({ title: 't' }), JSON.stringify({ body: 7 })]) {
      assert.equal(isIssueBodyEdit({ args: EDIT_ARGS, input }), false, input);
      assert.equal(isAllowedGhCall({ args: EDIT_ARGS, input }), false, input);
    }
    for (const args of [
      [...EDIT_ARGS, '-f', 'title=t'],
      [...EDIT_ARGS, '-F', 'body=@secret.txt'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '--input', 'body.json'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'body=b'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH'],
      ['api', 'repos/acme/web/issues/7', '-X', 'POST', '--input', '-'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PUT', '--input', '-'],
      ['api', 'repos/acme/web/issues/7', '--input', '-'],
      ['api', 'repos/acme/web/issues/7/comments', '-X', 'PATCH', '--input', '-'],
      ['api', 'repos/acme/web/pulls/7', '-X', 'PATCH', '--input', '-'],
      ['api', 'repos/acme/../issues/7', '-X', 'PATCH', '--input', '-'],
      ['api', 'repos/acme/web/issues', '-X', 'PATCH', '--input', '-'],
    ]) {
      assert.equal(isIssueBodyEdit({ ...EDIT, args }), false, args.slice(1).join(' '));
      assert.equal(isAllowedGhCall({ ...EDIT, args }), false, args.slice(1).join(' '));
    }
    const commentEdit = { ...EDIT, args: ['api', 'repos/acme/web/issues/comments/7', '-X', 'PATCH', '--input', '-'] };
    assert.equal(isIssueBodyEdit(commentEdit), false, 'a comment edit is no body edit, though the runner takes it (T5081)');
    assert.equal(isCommentEdit(commentEdit), true);
  });

  it('refuses a body write with no stdin, and stdin on any other run', () => {
    assert.equal(isIssueBodyEdit({ args: EDIT_ARGS }), false);
    assert.equal(isAllowedGh(EDIT_ARGS), false);
    for (const args of [READ, issueReadArgs(ISSUE), issueCloseArgs(ISSUE), issueLabelAddArgs(ISSUE, ['p1'])]) {
      assert.equal(isAllowedGh(args), true, args.join(' '));
      assert.equal(isAllowedGhCall({ ...EDIT, args }), false, args.join(' '));
    }
  });

  it('is never taken for a close or a comment, nor they for a body edit', () => {
    assert.ok([{ args: READ }, issueCreateCall(DRAFT), issueCommentCall(ISSUE, 'b'), { args: issueCloseArgs(ISSUE, 'completed') }].every((call) => !isIssueBodyEdit(call)));
    assert.ok(!isIssueClose(EDIT.args) && !isIssueComment(EDIT) && !isIssueCreate(EDIT) && !isIssueQuery(EDIT.args));
  });
});

describe('the duplicate close and the issue read', () => {
  const DUPLICATE = issueCloseArgs(ISSUE, 'duplicate');

  it('names the original by its id, as a typed field, only with the duplicate reason', () => {
    const args = issueCloseArgs(ISSUE, 'duplicate', 4242);
    assert.deepEqual(args, ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'state=closed', '-f', 'state_reason=duplicate', '-F', 'duplicate_issue_id=4242']);
    assert.equal(isIssueClose(args), true);
    assert.equal(isAllowedGh(args), true);
    assert.deepEqual(issueCloseArgs(ISSUE, 'completed', 4242), issueCloseArgs(ISSUE, 'completed'));
  });

  it('refuses the id with another reason or none, sent as text, not digits, out of range, or any other typed field', () => {
    for (const args of [
      [...issueCloseArgs(ISSUE, 'completed'), '-F', 'duplicate_issue_id=4242'],
      [...issueCloseArgs(ISSUE), '-F', 'duplicate_issue_id=4242'],
      [...DUPLICATE, '-f', 'duplicate_issue_id=4242'],
      [...DUPLICATE, '-F', 'duplicate_issue_id=@file'],
      [...DUPLICATE, '-F', 'duplicate_issue_id=0'],
      [...DUPLICATE, '-F', 'duplicate_issue_id=-1'],
      [...DUPLICATE, '-F', 'duplicate_issue_id=12a'],
      [...DUPLICATE, '-F', 'duplicate_issue_id='],
      [...DUPLICATE, '-F', `duplicate_issue_id=${'9'.repeat(17)}`],
      [...DUPLICATE, '-F', 'state=open'],
      [...DUPLICATE, '-F', 'duplicate_issue_id=1', '-F', 'duplicate_issue_id=2'],
      [...DUPLICATE, '-F'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-F', 'duplicate_issue_id=1'],
    ]) {
      assert.equal(isIssueClose(args), false, args.slice(4).join(' '));
      assert.equal(isAllowedGh(args), false, args.slice(4).join(' '));
    }
  });

  it('reads one issue with GET and nothing more', () => {
    const read = issueReadArgs(ISSUE);
    assert.deepEqual(read, ['api', 'repos/acme/web/issues/7', '-X', 'GET']);
    assert.equal(isIssueRead(read), true);
    assert.equal(isAllowedGh(read), true);
    for (const args of [
      [...read, '-f', 'state=closed'],
      [...read, '-F', 'title=t'],
      [...read, '--hostname', 'example.com'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH'],
      ['api', 'repos/acme/web/issues/7', '-X', 'DELETE'],
      ['api', 'repos/acme/web/issues/7/comments', '-X', 'GET'],
      ['api', 'repos/acme/web/issues', '-X', 'GET'],
      ['api', 'repos/acme/web/issues/x', '-X', 'GET'],
    ]) {
      assert.equal(isIssueRead(args), false, args.slice(1).join(' '));
      assert.equal(isAllowedGh(args), false, args.slice(1).join(' '));
    }
  });

  it('reads one pull request with GET and nothing more, never a review or a merge (T3211)', () => {
    const read = pullReadArgs(ISSUE);
    assert.deepEqual(read, ['api', 'repos/acme/web/pulls/7', '-X', 'GET']);
    assert.ok(isPullRead(read) && isAllowedGh(read));
    const path = 'repos/acme/web/pulls/7';
    for (const args of [
      [...read, '-f', 'state=closed'],
      [...read, '--paginate'],
      [...read, '--hostname', 'example.com'],
      ['api', path, '-X', 'PATCH'],
      ['api', `${path}/merge`, '-X', 'PUT'],
      ['api', `${path}/merge`, '-X', 'GET'],
      ['api', `${path}/reviews`, '-X', 'POST', '-f', 'event=APPROVE'],
      ['api', `${path}/comments`, '-X', 'GET'],
      ['api', 'repos/acme/web/pulls', '-X', 'GET'],
      ['api', 'repos/acme/../pulls/7', '-X', 'GET'],
      ['api', 'repos/acme/web/pulls/0', '-X', 'GET'],
    ]) {
      assert.equal(isPullRead(args), false, args.slice(1).join(' '));
      assert.equal(isAllowedGh(args), false, args.slice(1).join(' '));
    }
    assert.ok(!isIssueRead(read) && !isPullFilesRead(read) && !isReviewRead(read));
  });

  it("reads one bounded page of an issue's comments since a time, and nothing more", () => {
    const read = commentsReadArgs(ISSUE, '2030-01-01T09:00:00.000Z');
    assert.deepEqual(read, ['api', 'repos/acme/web/issues/7/comments', '-X', 'GET', '-f', 'since=2030-01-01T09:00:00.000Z', '-f', `per_page=${String(COMMENTS_PAGE)}`]);
    assert.equal(isCommentsRead(read), true);
    assert.equal(isAllowedGh(read), true);
    const path = 'repos/acme/web/issues/7/comments';
    for (const args of [
      ['api', path, '-X', 'GET'],
      ['api', path, '-X', 'GET', '-f', 'since=2030-01-01T09:00:00.000Z'],
      ['api', path, '-X', 'GET', '-f', 'since=yesterday', '-f', 'per_page=30'],
      ['api', path, '-X', 'GET', '-f', 'since=2030-01-01T09:00:00.000Z', '-f', 'per_page=100'],
      ['api', path, '-X', 'GET', '-f', 'per_page=30', '-f', 'since=2030-01-01T09:00:00.000Z'],
      [...read, '-f', 'page=2'],
      [...read, '--paginate'],
      ['api', path, '-X', 'GET', '-F', 'since=2030-01-01T09:00:00.000Z', '-f', 'per_page=30'],
      ['api', path, '-X', 'POST', '-f', 'since=2030-01-01T09:00:00.000Z', '-f', 'per_page=30'],
      ['api', 'repos/acme/web/issues/7/labels', '-X', 'GET', '-f', 'since=2030-01-01T09:00:00.000Z', '-f', 'per_page=30'],
      ['api', 'repos/acme/web/issues/comments', '-X', 'GET', '-f', 'since=2030-01-01T09:00:00.000Z', '-f', 'per_page=30'],
    ]) {
      assert.equal(isCommentsRead(args), false, args.slice(1).join(' '));
      assert.equal(isAllowedGh(args), false, args.slice(1).join(' '));
    }
    assert.ok(!isIssueComment({ args: read }) && !isIssueRead(read) && !isLabelRead(read));
  });

  it('is never taken for a close, a comment or a label call, nor they for a read', () => {
    const read = issueReadArgs(ISSUE);
    assert.ok(!isIssueClose(read) && !isIssueComment({ args: read }) && !isIssueCreate({ args: read }) && !isIssueQuery(read) && !isLabelRead(read));
    for (const args of [READ, DUPLICATE, issueCommentCall(ISSUE, 'b').args, labelReadArgs('acme/web', 'p1'), issueCreateCall(DRAFT).args]) {
      assert.equal(isIssueRead(args), false, args[1]);
    }
  });
});

describe('the issue search (T4860)', () => {
  const ALL = { words: 'login fails', state: 'all', kind: 'issue' } as const;
  const SEARCH = issueSearchArgs('acme/web', ALL);

  it('searches one page of one kind in one repository, each word a quoted term', () => {
    assert.deepEqual(SEARCH, ['api', 'search/issues', '-X', 'GET', '-f', 'q=repo:acme/web "login" "fails" is:issue', '-f', 'per_page=30']);
    assert.equal(isIssueSearch(SEARCH), true);
    assert.equal(isAllowedGh(SEARCH), true);
  });

  it('adds the qualifiers of a kind and a state after the words', () => {
    assert.equal(issueSearchArgs('acme/web', { ...ALL, kind: 'issue', state: 'open' })[5], 'q=repo:acme/web "login" "fails" is:issue is:open');
    assert.equal(issueSearchArgs('acme/web', { ...ALL, kind: 'pull', state: 'closed' })[5], 'q=repo:acme/web "login" "fails" is:pr is:closed');
    assert.equal(isIssueSearch(issueSearchArgs('acme/web', { ...ALL, kind: 'pull', state: 'closed' })), true);
  });

  it('quotes every word, so GitHub reads none of them as its own syntax, and drops the words\' own double quotes', () => {
    assert.equal(searchTerms('is:open author:octo'), '"is:open" "author:octo"');
    assert.equal(searchTerms('a OR b -label:x NOT c'), '"a" "OR" "b" "-label:x" "NOT" "c"');
    assert.equal(searchTerms(' say "hi"  there" '), '"say" "hi" "there"');
    assert.equal(searchTerms('"" "'), '');
    const args = issueSearchArgs('acme/web', { words: 'is:closed label:"user facing"', state: 'open', kind: 'issue' });
    assert.equal(args[5], 'q=repo:acme/web "is:closed" "label:user" "facing" is:issue is:open');
    assert.equal(isIssueSearch(args), true);
  });

  it('sees a qualifier that would reach past the repository anywhere in the words, and nothing else', () => {
    for (const words of ['repo:acme/api x', 'x org:acme', 'x OR user:octo', '-owner:acme x', 'x (REPO:other/r)']) {
      assert.equal(widensSearch(words), true, words);
    }
    for (const words of ['login fails', 'is:open author:octo', 'myrepo-org x', 'label:"user facing"']) {
      assert.equal(widensSearch(words), false, words);
    }
  });

  it('refuses another scope, page, field, flag, method or path', () => {
    const path = 'search/issues';
    for (const args of [
      ['api', path, '-X', 'GET', '-f', 'q=repo:acme/web x is:issue', '-f', 'per_page=30'],
      ['api', path, '-X', 'GET', '-f', 'q=repo:acme/web "x" OR "y" is:issue', '-f', 'per_page=30'],
      ['api', path, '-X', 'GET', '-f', 'q=repo:acme/web "x" label:bug is:issue', '-f', 'per_page=30'],
      ['api', path, '-X', 'GET', '-f', 'q=repo:acme/web "x"', '-f', 'per_page=30'],
      ['api', path, '-X', 'GET', '-f', 'q=repo:acme/web "x" is:open', '-f', 'per_page=30'],
      ['api', path, '-X', 'GET', '-f', 'q=repo:acme/web "x y" is:issue', '-f', 'per_page=30'],
      ['api', path, '-X', 'GET', '-f', 'q=repo:acme/web "repo:other/secret" is:issue', '-f', 'per_page=30'],
      ['api', path, '-X', 'GET', '-f', 'q=repo:acme/web x OR repo:other/secret', '-f', 'per_page=30'],
      ['api', path, '-X', 'GET', '-f', 'q=repo:acme/web org:other', '-f', 'per_page=30'],
      ['api', path, '-X', 'GET', '-f', 'q=repo:acme/web user:octo', '-f', 'per_page=30'],
      ['api', path, '-X', 'GET', '-f', 'q=repo:acme/web owner:other', '-f', 'per_page=30'],
      ['api', path, '-X', 'GET', '-f', 'q=login fails', '-f', 'per_page=30'],
      ['api', path, '-X', 'GET', '-f', 'q=repo:acme', '-f', 'per_page=30'],
      ['api', path, '-X', 'GET', '-f', 'q=repo:acme/web ', '-f', 'per_page=30'],
      ['api', path, '-X', 'GET', '-f', 'q=repo:acme/../x y', '-f', 'per_page=30'],
      ['api', path, '-X', 'GET', '-f', 'q=repo:acme/web x', '-f', 'per_page=100'],
      ['api', path, '-X', 'GET', '-f', 'q=repo:acme/web x'],
      ['api', path, '-X', 'GET', '-F', 'q=repo:acme/web x', '-f', 'per_page=30'],
      ['api', path, '-X', 'GET', '-f', 'per_page=30', '-f', 'q=repo:acme/web x'],
      [...SEARCH, '-f', 'page=2'],
      [...SEARCH, '--paginate'],
      ['api', path, '-X', 'POST', '-f', 'q=repo:acme/web x', '-f', 'per_page=30'],
      ['api', 'search/code', '-X', 'GET', '-f', 'q=repo:acme/web x', '-f', 'per_page=30'],
    ]) {
      assert.equal(isIssueSearch(args), false, args.slice(4).join(' '));
      assert.equal(isAllowedGh(args), false, args.slice(4).join(' '));
    }
  });

  it('is never taken for an issue read, nor it for a search', () => {
    assert.ok(!isIssueRead(SEARCH) && !isIssueQuery(SEARCH) && !isCommentsRead(SEARCH));
    assert.equal(isIssueSearch(issueReadArgs(ISSUE)), false);
  });
});

describe('the managed label create (T2999, T3096)', () => {
  const [OPEN_LABEL] = MANAGED_LABEL_SPECS;

  it('takes the create of each of the push\'s own status labels and design', () => {
    assert.deepEqual(MANAGED_LABEL_SPECS.map((label) => label.name).slice(-2), ['status:in review', 'design']);
    for (const label of MANAGED_LABEL_SPECS) {
      const args = labelCreateArgs('acme/web', label);
      assert.deepEqual(args, ['api', 'repos/acme/web/labels', '-X', 'POST', '-f', `name=${label.name}`, '-f', `color=${label.color}`, '-f', `description=${label.description}`]);
      assert.ok(isLabelCreate(args) && isAllowedGh(args), label.name);
    }
  });

  it('refuses any other label, colour, description, method, field order, flag or path', () => {
    assert.ok(OPEN_LABEL !== undefined);
    const good = labelCreateArgs('acme/web', OPEN_LABEL);
    for (const args of [
      labelCreateArgs('acme/web', { ...OPEN_LABEL, name: 'bug' }),
      labelCreateArgs('acme/web', { ...OPEN_LABEL, color: '000000' }),
      labelCreateArgs('acme/web', { ...OPEN_LABEL, description: 'x' }),
      labelCreateArgs('acme/..', OPEN_LABEL),
      labelCreateArgs('acme', OPEN_LABEL),
      good.map((arg) => (arg === 'POST' ? 'PATCH' : arg)),
      good.map((arg) => (arg === 'POST' ? 'DELETE' : arg)),
      good.map((arg) => (arg === '-f' ? '-F' : arg)),
      [...good, '-f', 'new_name=x'],
      [...good.slice(0, 4), ...good.slice(6), ...good.slice(4, 6)],
      good.map((arg, at) => (at === 1 ? 'repos/acme/web/labels/status%3Aopen' : arg)),
      ['api', 'repos/acme/web/labels', '-X', 'POST', '--input', 'labels.json'],
    ]) {
      assert.equal(isLabelCreate(args), false, args.slice(1).join(' '));
      assert.equal(isAllowedGh(args), false, args.slice(1).join(' '));
    }
  });
});

describe('the area label create (T4053)', () => {
  const AREA = areaLabelSpec('area:cli');

  it('takes the create of a label name a host takes, in the one area colour and description', () => {
    for (const name of ['area:cli', 'Area: The Pane', 'a'.repeat(50)]) {
      const args = labelCreateArgs('acme/web', areaLabelSpec(name));
      assert.ok(isAreaLabelCreate(args) && isAllowedGh(args), name);
    }
  });

  it('refuses another colour or description, a name no host takes, and any other method, field or path', () => {
    const good = labelCreateArgs('acme/web', AREA);
    for (const args of [
      labelCreateArgs('acme/web', { ...AREA, color: '000000' }),
      labelCreateArgs('acme/web', { ...AREA, description: 'x' }),
      labelCreateArgs('acme/web', areaLabelSpec('')),
      labelCreateArgs('acme/web', areaLabelSpec(' area:cli')),
      labelCreateArgs('acme/web', areaLabelSpec('area:\ncli')),
      labelCreateArgs('acme/web', areaLabelSpec('a'.repeat(51))),
      labelCreateArgs('acme/..', AREA),
      good.map((arg) => (arg === 'POST' ? 'PATCH' : arg)),
      good.map((arg) => (arg === '-f' ? '-F' : arg)),
      [...good, '-f', 'new_name=x'],
      good.map((arg, at) => (at === 1 ? 'repos/acme/web/labels/area%3Acli' : arg)),
    ]) {
      assert.equal(isAreaLabelCreate(args), false, args.slice(1).join(' '));
      assert.equal(isAllowedGh(args), false, args.slice(1).join(' '));
    }
  });
});

describe("the repository's label file: its read, and the create of a label it names", () => {
  const AREA: LabelSpec = { name: 'area:cli', color: '1d76db', description: 'Area: the command line' };
  const FILE = JSON.stringify({ labels: [AREA] });
  const ok = (stdout: string): GhResult => ({ end: { kind: 'exited', code: 0 }, stdout, stderr: '' });

  it('takes the raw read of .github/labels.json and nothing near it', () => {
    const args = labelFileReadArgs('acme/web');
    assert.deepEqual(args, ['api', '-H', 'Accept: application/vnd.github.raw+json', 'repos/acme/web/contents/.github/labels.json']);
    assert.ok(isLabelFileRead(args) && isAllowedGh(args));
    for (const bad of [
      labelFileReadArgs('acme/..'),
      args.map((arg, at) => (at === 3 ? 'repos/acme/web/contents/.github/labels.jsonx' : arg)),
      args.map((arg, at) => (at === 3 ? 'repos/acme/web/contents/.github/workflows/ci.yml' : arg)),
      // Near paths and regex metacharacters: the file is compared word for word, never read as a pattern.
      ...[
        'repos/acme/web/contents/.githubxlabels.json',
        'repos/acme/web/contents/.github/labels.json/x',
        'repos/acme/web/contents/.github/labels.json?ref=dev',
        'repos/acme/web/contents/.github/labels.json|.*',
        'repos/acme/web/contents/.*',
        'repos/acme/web/x/contents/.github/labels.json',
        'repos/acme/web/contents/x/.github/labels.json',
      ].map((path) => args.map((arg, at) => (at === 3 ? path : arg))),
      args.map((arg, at) => (at === 2 ? 'Accept: application/json' : arg)),
      [...args, '-X', 'PUT'],
      [...args, '-f', 'content=x'],
    ]) {
      assert.equal(isLabelFileRead(bad), false, bad.join(' '));
      assert.equal(isAllowedGh(bad), false, bad.join(' '));
    }
  });

  it("allows the create of a label only once a read of that repository's file named it, word for word", () => {
    const reads = new LabelFileReads();
    const create = labelCreateArgs('acme/web', AREA);
    assert.equal(isFileLabelCreate(create, reads.of), false, 'no file read yet');
    reads.note(labelFileReadArgs('acme/web'), ok(FILE));
    assert.ok(isFileLabelCreate(create, reads.of));
    assert.equal(isAllowedGh(create), false, 'the fixed list alone never takes it');
    for (const other of [
      labelCreateArgs('acme/api', AREA),
      labelCreateArgs('acme/web', { ...AREA, name: 'area:x' }),
      labelCreateArgs('acme/web', { ...AREA, color: '000000' }),
      labelCreateArgs('acme/web', { ...AREA, description: 'x' }),
      create.map((arg) => (arg === 'POST' ? 'PATCH' : arg)),
    ]) {
      assert.equal(isFileLabelCreate(other, reads.of), false, other.join(' '));
    }
  });

  it('forgets a file whose next read fails or does not parse, and ignores every other run', () => {
    const reads = new LabelFileReads();
    reads.note(labelFileReadArgs('acme/web'), ok(FILE));
    reads.note(READ, ok('{"labels":[]}'));
    assert.deepEqual(reads.of('ACME/web'), [AREA]);
    reads.note(labelFileReadArgs('acme/web'), { end: { kind: 'exited', code: 1 }, stdout: FILE, stderr: 'HTTP 404' });
    assert.deepEqual(reads.of('acme/web'), []);
    reads.note(labelFileReadArgs('acme/web'), ok(FILE));
    reads.note(labelFileReadArgs('acme/web'), ok('{"labels":[{"name":"x"}]}'));
    assert.deepEqual(reads.of('acme/web'), []);
  });

  it('makes, through the runner, a label the file it read names, and refuses it before that read', async () => {
    const { run, asked } = recordingProgram((request) => ok(isLabelFileRead(request.args) ? FILE : 'made'));
    const runner = ghRunnerOver(run);
    const create = labelCreateArgs('acme/web', AREA);
    await assert.rejects(runner.run({ args: create, env: {} }), GhRefusedError);
    assert.equal(asked.length, 0);
    await runner.run({ args: labelFileReadArgs('acme/web'), env: {} });
    assert.equal((await runner.run({ args: create, env: {} })).stdout, 'made');
    assert.deepEqual(
      asked.map((request) => request.args),
      [labelFileReadArgs('acme/web'), create],
    );
  });
});

describe('the assignee calls (T2999)', () => {
  it('takes a user read, and refuses one with a method, a field or a path past the user', () => {
    assert.deepEqual(userReadArgs('OctoCat'), ['api', 'users/OctoCat']);
    assert.ok(isUserRead(userReadArgs('OctoCat')) && isAllowedGh(userReadArgs('OctoCat')));
    for (const args of [
      ['api', 'users/octocat', '-X', 'GET'],
      ['api', 'users/octocat', '-X', 'PATCH', '-f', 'name=x'],
      ['api', 'users/octocat', '--jq', '.email'],
      ['api', 'users/octocat/repos'],
      ['api', 'users/'],
      ['api', 'users/-octocat'],
      ['api', 'users/octo--cat'],
      ['api', 'users/../user'],
      ['api', 'users/octocat?per_page=1'],
      ['api', '/users/octocat'],
    ]) {
      assert.equal(isUserRead(args), false, args.slice(1).join(' '));
      assert.equal(isAllowedGh(args), false, args.slice(1).join(' '));
    }
    assert.equal(isUserRead(['api', 'user']), false);
  });

  it('takes the read of the user the token belongs to, and refuses one with a method, a field or a path past it (T4581)', () => {
    assert.deepEqual(viewerReadArgs(), ['api', 'user']);
    assert.ok(isViewerRead(viewerReadArgs()) && isAllowedGh(viewerReadArgs()));
    for (const args of [
      ['api', 'user', '-X', 'GET'],
      ['api', 'user', '-X', 'PATCH', '-f', 'name=x'],
      ['api', 'user', '--jq', '.email'],
      ['api', 'user/emails'],
      ['api', 'user/keys'],
      ['api', 'user/repos'],
      ['api', '/user'],
      ['api', 'user?per_page=1'],
      ['api', 'users'],
      ['api'],
    ]) {
      assert.equal(isViewerRead(args), false, args.slice(1).join(' '));
      assert.equal(isAllowedGh(args), false, args.slice(1).join(' '));
    }
  });

  it('takes a repository read, and refuses one with a method, a field or a path past the repository', () => {
    assert.deepEqual(repoReadArgs('acme/web'), ['api', 'repos/acme/web']);
    assert.ok(isRepoRead(repoReadArgs('acme/web')) && isAllowedGh(repoReadArgs('acme/web')));
    for (const args of [
      ['api', 'repos/acme/web', '-X', 'DELETE'],
      ['api', 'repos/acme/web', '-X', 'PATCH', '-f', 'name=x'],
      ['api', 'repos/acme/web', '--jq', '.owner'],
      ['api', 'repos/acme'],
      ['api', 'repos/acme/..'],
      ['api', 'repos/acme/web?per_page=1'],
      ['api', '/repos/acme/web'],
    ]) {
      assert.equal(isRepoRead(args), false, args.slice(1).join(' '));
      assert.equal(isAllowedGh(args), false, args.slice(1).join(' '));
    }
  });

  const ASSIGN = issueAssignArgs(ISSUE, ['octocat', 'mona-lisa']);

  it('takes the command lines issueAssignArgs and assigneeReadArgs build', () => {
    assert.deepEqual(ASSIGN, ['api', 'repos/acme/web/issues/7/assignees', '-X', 'POST', '-f', 'assignees[]=octocat', '-f', 'assignees[]=mona-lisa']);
    assert.deepEqual(assigneeReadArgs('acme/web', 'octocat'), ['api', 'repos/acme/web/assignees/octocat']);
    assert.ok(isIssueAssign(ASSIGN) && isAssigneeRead(assigneeReadArgs('acme/web', 'octocat')));
    assert.ok(isAllowedGh(ASSIGN) && isAllowedGh(assigneeReadArgs('acme/web', 'octocat')));
  });

  it('takes the one-login removal issueUnassignArgs builds, and refuses two logins, none, another field, flag or shape', () => {
    const unassign = issueUnassignArgs(ISSUE, 'octocat');
    assert.deepEqual(unassign, ['api', 'repos/acme/web/issues/7/assignees', '-X', 'DELETE', '-f', 'assignees[]=octocat']);
    assert.ok(isIssueUnassign(unassign) && isAllowedGh(unassign) && !isIssueAssign(unassign));
    for (const args of [
      ['api', 'repos/acme/web/issues/7/assignees', '-X', 'DELETE', '-f', 'assignees[]=octocat', '-f', 'assignees[]=mona'],
      ['api', 'repos/acme/web/issues/7/assignees', '-X', 'DELETE'],
      ['api', 'repos/acme/web/issues/7/assignees', '-X', 'DELETE', '-f', 'labels[]=octocat'],
      ['api', 'repos/acme/web/issues/7/assignees', '-X', 'DELETE', '-F', 'assignees[]=octocat'],
      ['api', 'repos/acme/web/issues/7/assignees', '-X', 'DELETE', '-f', 'assignees[]=../x'],
      ['api', 'repos/acme/web/issues/7/assignees', '-X', 'DELETE', '-f', 'assignees[]=octocat', '--paginate'],
      ['api', 'repos/acme/web/issues/7/assignees', '-X', 'PUT', '-f', 'assignees[]=octocat'],
      ['api', 'repos/acme/web/issues/7', '-X', 'DELETE', '-f', 'assignees[]=octocat'],
    ]) {
      assert.equal(isIssueUnassign(args), false, args.slice(1).join(' '));
      assert.equal(isAllowedGh(args), false, args.slice(1).join(' '));
    }
  });

  it('refuses a removal, another field or flag, a login of another shape, and a read with a method', () => {
    assert.equal(isIssueAssign(['api', 'repos/acme/web/issues/7/assignees', '-X', 'DELETE', '-f', 'assignees[]=octocat']), false);
    for (const args of [
      ['api', 'repos/acme/web/issues/7/assignees', '-X', 'POST'],
      ['api', 'repos/acme/web/issues/7/assignees', '-X', 'POST', '-f', 'labels[]=octocat'],
      ['api', 'repos/acme/web/issues/7/assignees', '-X', 'POST', '-F', 'assignees[]=octocat'],
      ['api', 'repos/acme/web/issues/7/assignees', '-X', 'POST', '-f', 'assignees[]=-octocat'],
      ['api', 'repos/acme/web/issues/7/assignees', '-X', 'POST', '-f', 'assignees[]=octo--cat'],
      ['api', 'repos/acme/web/issues/7/assignees', '-X', 'POST', '-f', 'assignees[]=../x'],
      ['api', 'repos/acme/web/issues/7/assignees', '-X', 'POST', '-f', `assignees[]=${'a'.repeat(40)}`],
      ['api', 'repos/acme/web/issues/7', '-X', 'POST', '-f', 'assignees[]=octocat'],
      ['api', 'repos/acme/../assignees', '-X', 'POST', '-f', 'assignees[]=octocat'],
    ]) {
      assert.equal(isIssueAssign(args), false, args.slice(1).join(' '));
      assert.equal(isAllowedGh(args), false, args.slice(1).join(' '));
    }
    for (const args of [
      ['api', 'repos/acme/web/assignees/octocat', '-X', 'GET'],
      ['api', 'repos/acme/web/assignees/octocat', '-X', 'DELETE'],
      ['api', 'repos/acme/web/assignees/..'],
      ['api', 'repos/acme/web/assignees/octo%2Fcat'],
      ['api', 'repos/acme/web/assignees'],
      ['api', 'repos/../web/assignees/octocat'],
    ]) {
      assert.equal(isAssigneeRead(args), false, args.slice(1).join(' '));
    }
  });

  it('takes the one-issue assignee read issueAssigneeReadArgs builds, and refuses a method, a field or another shape', () => {
    const read = issueAssigneeReadArgs(ISSUE, 'OctoCat');
    assert.deepEqual(read, ['api', 'repos/acme/web/issues/7/assignees/OctoCat']);
    assert.ok(isIssueAssigneeRead(read) && isAllowedGh(read) && !isAssigneeRead(read));
    for (const args of [
      ['api', 'repos/acme/web/issues/7/assignees/octocat', '-X', 'GET'],
      ['api', 'repos/acme/web/issues/7/assignees/octocat', '-X', 'DELETE'],
      ['api', 'repos/acme/web/issues/7/assignees/octocat', '-f', 'x=1'],
      ['api', 'repos/acme/web/issues/7/assignees/..'],
      ['api', 'repos/acme/web/issues/7/assignees/octo%2Fcat'],
      ['api', 'repos/acme/web/issues/7/assignees/octocat/x'],
      ['api', 'repos/acme/web/issues/0/assignees/octocat'],
      ['api', 'repos/acme/web/issues/x/assignees/octocat'],
      ['api', 'repos/../web/issues/7/assignees/octocat'],
    ]) {
      assert.equal(isIssueAssigneeRead(args), false, args.slice(1).join(' '));
      assert.equal(isAllowedGh(args), false, args.slice(1).join(' '));
    }
  });
});

describe('the label calls', () => {
  const ADD = issueLabelAddArgs(ISSUE, ['type: bug', 'p1']);
  const REMOVE = issueLabelRemoveArgs(ISSUE, 'needs triage');

  it('takes the command lines the label builders make, a name with a space, slash or hash kept in one path segment', () => {
    assert.deepEqual(ADD, ['api', 'repos/acme/web/issues/7/labels', '-X', 'POST', '-f', 'labels[]=type: bug', '-f', 'labels[]=p1']);
    assert.deepEqual(REMOVE, ['api', 'repos/acme/web/issues/7/labels/needs%20triage', '-X', 'DELETE']);
    assert.deepEqual(labelReadArgs('acme/web', 'a/b#c?'), ['api', 'repos/acme/web/labels/a%2Fb%23c%3F']);
    assert.equal(isLabelAdd(ADD), true);
    assert.equal(isLabelRemove(REMOVE), true);
    assert.equal(isLabelRemove(issueLabelRemoveArgs(ISSUE, '../../../x')), true, 'encoded, the dots stay inside the segment');
    assert.equal(isLabelRead(labelReadArgs('acme/web', 'a/b#c?')), true);
    assert.ok([ADD, REMOVE, labelReadArgs('acme/web', 'p1')].every(isAllowedGh));
  });

  it('refuses a label add with no label, another field, flag or method, or a replace of every label', () => {
    for (const args of [
      ['api', 'repos/acme/web/issues/7/labels', '-X', 'POST'],
      ['api', 'repos/acme/web/issues/7/labels', '-X', 'PUT', '-f', 'labels[]=p1'],
      ['api', 'repos/acme/web/issues/7/labels', '-X', 'POST', '-f', 'labels[]=p1', '-f', 'name=p2'],
      ['api', 'repos/acme/web/issues/7/labels', '-X', 'POST', '-F', 'labels[]=@file'],
      ['api', 'repos/acme/web/issues/7/labels', '-X', 'DELETE'],
      ['api', 'repos/acme/web/labels', '-X', 'POST', '-f', 'labels[]=p1'],
      ['api', 'repos/acme/web/issues/7/comments', '-X', 'POST', '-f', 'labels[]=p1'],
    ]) {
      assert.equal(isLabelAdd(args), false, args.slice(1).join(' '));
    }
  });

  it('takes a label segment only in the spelling encodeURIComponent gives, so no escape decodes to a step up the path', () => {
    for (const segment of ['%2E%2E', '%2E', '.%2E', '%41', '%E0%A4', '%2e%2E']) {
      assert.equal(isLabelRemove(['api', `repos/acme/web/issues/7/labels/${segment}`, '-X', 'DELETE']), false, segment);
      assert.equal(isLabelRead(['api', `repos/acme/web/labels/${segment}`]), false, segment);
    }
    for (const name of ['needs triage', 'type: bug', 'a/b', 'ü', '..x']) {
      assert.ok(isLabelRemove(issueLabelRemoveArgs({ repo: 'acme/web', number: 7 }, name)), name);
      assert.ok(isLabelRead(labelReadArgs('acme/web', name)), name);
    }
  });

  it('refuses a percent escape anywhere in an endpoint but a label segment, which a server could decode to another path', () => {
    const text = JSON.stringify({ body: 'hi' });
    const calls: readonly GhCall[] = [
      { args: ['api', 'gr%61phql', '-f', `query=${OPEN_ISSUES_QUERY}`] },
      { ...issueCreateCall(DRAFT), args: ['api', 'repos/acm%65/web/issues', '-X', 'POST', '--input', '-'] },
      { args: ['api', 'repos/acme/w%65b/issues/7/comments', '-X', 'POST', '--input', '-'], input: text },
      { args: ['api', 'repos/acme/web/%69ssues/7/comments', '-X', 'POST', '--input', '-'], input: text },
      { args: ['api', 'repos/acme/web/issues/%37/comments', '-X', 'POST', '--input', '-'], input: text },
      { args: ['api', 'repos/acme/web/issues/7/%63omments', '-X', 'POST', '--input', '-'], input: text },
      { args: ['api', 'repos/acme/web/issues/7/l%61bels', '-X', 'POST', '-f', 'labels[]=p1'] },
      { args: ['api', 'repos/acme/web/issues/7/assignee%73', '-X', 'POST', '-f', 'assignees[]=octocat'] },
      { args: ['api', 'repos/acme/web/assignees/octo%63at'] },
      { args: ['api', 'users/octo%63at'] },
      { args: ['api', 'repos/acme/web/l%61bels/p1'] },
      { args: ['api', 'repos/acme/web/issues/7/sub%5Fissues', '-X', 'POST', '-F', 'sub_issue_id=12'] },
      { args: ['api', '-i', 'repos/acme/web/%69ssues?state=all&sort=updated&per_page=1'] },
    ];
    for (const call of calls) {
      const { args } = call;
      const at = args[1] === '-i' ? 2 : 1;
      const plain = args.map((arg, index) => (index === at ? decodeURIComponent(arg) : arg));
      assert.equal(isAllowedGhCall({ ...call, args: plain }), true, `the same call unescaped passes: ${plain.slice(1).join(' ')}`);
      assert.equal(isAllowedGhCall(call), false, args.slice(1).join(' '));
    }
  });

  it("refuses a remove that steps out of the label's segment, carries a field or flag, or deletes the repository's label", () => {
    for (const args of [
      ['api', 'repos/acme/web/issues/7/labels/..', '-X', 'DELETE'],
      ['api', 'repos/acme/web/issues/7/labels/.', '-X', 'DELETE'],
      ['api', 'repos/acme/web/issues/7/labels/a b', '-X', 'DELETE'],
      ['api', 'repos/acme/web/issues/7/labels/a%2fb', '-X', 'DELETE'],
      ['api', 'repos/acme/web/issues/7/labels/p1', '-X', 'DELETE', '-f', 'name=p1'],
      ['api', 'repos/acme/web/issues/7/labels/p1', '-X', 'POST'],
      ['api', 'repos/acme/web/labels/p1', '-X', 'DELETE'],
      ['api', 'repos/../web/issues/7/labels/p1', '-X', 'DELETE'],
    ]) {
      assert.equal(isLabelRemove(args), false, args.slice(1).join(' '));
    }
  });

  it("refuses a label read that creates, edits or deletes it, or reads another path", () => {
    for (const args of [
      ['api', 'repos/acme/web/labels/p1', '-X', 'PATCH', '-f', 'name=p2'],
      ['api', 'repos/acme/web/labels/p1', '-X', 'DELETE'],
      ['api', 'repos/acme/web/labels', '-X', 'POST', '-f', 'name=p1'],
      ['api', 'repos/acme/web/labels'],
      ['api', 'repos/acme/web/labels/..'],
      ['api', 'repos/acme/web/labels/p1/x'],
      ['api', 'repos/acme/web/issues/7/labels/p1'],
      ['api', 'repos/acme/web/labels/p1', '--hostname', 'example.com'],
    ]) {
      assert.equal(isLabelRead(args), false, args.slice(1).join(' '));
      assert.equal(isAllowedGh(args), false, args.slice(1).join(' '));
    }
  });

  it('is never taken for a comment, a close, a create or a query, nor they for a label call', () => {
    for (const args of [ADD, REMOVE, labelReadArgs('acme/web', 'p1')]) {
      assert.ok(!isIssueClose(args) && !isIssueComment({ args: args }) && !isIssueCreate({ args: args }) && !isIssueQuery(args), args[1]);
    }
    for (const args of [READ, issueCreateCall(DRAFT).args, issueCommentCall(ISSUE, 'b').args, issueCloseArgs(ISSUE, 'duplicate')]) {
      assert.ok(!isLabelAdd(args) && !isLabelRemove(args) && !isLabelRead(args), args[1]);
    }
  });
});

describe('isLinkAdd', () => {
  const SUB = subIssueAddArgs(ISSUE, 3012345678);
  const BLOCKED = blockedByAddArgs(ISSUE, 3012345679);

  it('takes the command lines subIssueAddArgs and blockedByAddArgs build, each id a typed field of digits', () => {
    assert.deepEqual(SUB, ['api', 'repos/acme/web/issues/7/sub_issues', '-X', 'POST', '-F', 'sub_issue_id=3012345678']);
    assert.deepEqual(BLOCKED, ['api', 'repos/acme/web/issues/7/dependencies/blocked_by', '-X', 'POST', '-F', 'issue_id=3012345679']);
    assert.equal(isLinkAdd(SUB), true);
    assert.equal(isLinkAdd(BLOCKED), true);
    assert.equal(isLinkAdd(subIssueAddArgs({ repo: 'acme-co/web.site_2', number: 1234567890 }, 999999999999999)), true);
  });

  it("refuses an id of anything but 1 to 15 digits, or another endpoint's key", () => {
    for (const field of ['sub_issue_id=@file', 'sub_issue_id=', 'sub_issue_id=0', 'sub_issue_id=012', 'sub_issue_id=1e3', 'sub_issue_id=-1', 'sub_issue_id=12 ', 'sub_issue_id=1000000000000000', 'issue_id=12', 'sub_issue_id', '=12', 'replace_parent=true']) {
      assert.equal(isLinkAdd([...SUB.slice(0, 5), field]), false, field);
    }
    assert.equal(isLinkAdd([...BLOCKED.slice(0, 5), 'sub_issue_id=12']), false);
  });

  it('refuses another method, a raw field, an extra field or flag, and any other path', () => {
    for (const args of [
      ['api', SUB[1] ?? '', '-X', 'DELETE', '-F', 'sub_issue_id=12'],
      ['api', SUB[1] ?? '', '-X', 'PATCH', '-F', 'sub_issue_id=12'],
      ['api', SUB[1] ?? '', '-X', 'POST', '-f', 'sub_issue_id=12'],
      ['api', SUB[1] ?? '', '-F', 'sub_issue_id=12'],
      [...SUB, '-F', 'replace_parent=true'],
      [...BLOCKED, '--input', 'file.json'],
      ['graphql', ...SUB.slice(1)],
    ]) {
      assert.equal(isLinkAdd(args), false, args.slice(1).join(' '));
    }
    for (const path of ['repos/acme/web/issues/7/sub_issues/priority', 'repos/acme/web/issues/7/sub_issue', 'repos/acme/web/issues/7/dependencies/blocking', 'repos/acme/web/issues/7/dependencies/blocked_by/9', 'repos/acme/web/issues/0/sub_issues', 'repos/acme/web/issues/07/sub_issues', 'repos/acme/../issues/7/sub_issues', 'repos/acme/web/pulls/7/sub_issues', 'repos/acme/web/x/issues/7/sub_issues']) {
      assert.equal(isLinkAdd(['api', path, ...SUB.slice(2)]), false, path);
    }
  });

  it('is never taken for a query, create, comment, close or label call, nor they for a link, and the runner starts it', () => {
    const others = [READ, issueCreateCall(DRAFT).args, issueCommentCall(ISSUE, 'b').args, issueCloseArgs(ISSUE), issueLabelAddArgs(ISSUE, ['p1']), issueLabelRemoveArgs(ISSUE, 'p1'), labelReadArgs('acme/web', 'p1')];
    assert.ok(others.every((args) => !isLinkAdd(args)));
    assert.ok([SUB, BLOCKED].every((args) => !isIssueQuery(args) && !isIssueCreate({ args: args }) && !isIssueComment({ args: args }) && !isIssueClose(args)));
    assert.ok([SUB, BLOCKED].every((args) => !isLabelAdd(args) && !isLabelRemove(args) && !isLabelRead(args)));
    assert.ok([SUB, BLOCKED].every(isAllowedGh));
  });
});

describe('the issue field and type writes (T3406)', () => {
  const DAY = fieldValueSetArgs(ISSUE, 1234567, '2030-01-09');
  const OPTION = fieldValueSetArgs(ISSUE, 12, 'P1 - high $(x) @file');
  const NUMBER = fieldValueSetArgs(ISSUE, 12, 18);
  const TYPE = issueTypeSetArgs(ISSUE, 'Bug @file $(x)');
  const FIELD_PATH = 'repos/acme/web/issues/7/issue-field-values';

  it('builds one field value, text raw and a number typed, and the type as a raw field, each one the runner starts', () => {
    assert.deepEqual(DAY, ['api', FIELD_PATH, '-X', 'POST', '-F', 'issue_field_values[][field_id]=1234567', '-f', 'issue_field_values[][value]=2030-01-09']);
    assert.deepEqual(NUMBER, ['api', FIELD_PATH, '-X', 'POST', '-F', 'issue_field_values[][field_id]=12', '-F', 'issue_field_values[][value]=18']);
    assert.deepEqual(TYPE, ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'type=Bug @file $(x)']);
    assert.ok([DAY, OPTION, NUMBER, fieldValueSetArgs(ISSUE, 12, -3), fieldValueSetArgs(ISSUE, 12, 0)].every((args) => isFieldValueSet(args) && isAllowedGh(args)));
    assert.ok(isIssueTypeSet(TYPE) && isAllowedGh(TYPE));
  });

  it('refuses a value set past one field: another id, value form, method, path or a second value', () => {
    const id = '-F';
    for (const args of [
      ['api', FIELD_PATH, '-X', 'POST', id, 'issue_field_values[][field_id]=@id.txt', '-f', 'issue_field_values[][value]=x'],
      ['api', FIELD_PATH, '-X', 'POST', id, 'issue_field_values[][field_id]=0', '-f', 'issue_field_values[][value]=x'],
      ['api', FIELD_PATH, '-X', 'POST', '-f', 'issue_field_values[][field_id]=12', '-f', 'issue_field_values[][value]=x'],
      ['api', FIELD_PATH, '-X', 'POST', id, 'issue_field_values[][field_id]=12', '-F', 'issue_field_values[][value]=@secret.txt'],
      ['api', FIELD_PATH, '-X', 'POST', id, 'issue_field_values[][field_id]=12', '-F', 'issue_field_values[][value]=true'],
      ['api', FIELD_PATH, '-X', 'POST', id, 'issue_field_values[][field_id]=12', '-F', 'issue_field_values[][value]=1.5'],
      ['api', FIELD_PATH, '-X', 'POST', id, 'issue_field_values[][field_id]=12', '-f', 'issue_field_values[][value]=a\nb'],
      ['api', FIELD_PATH, '-X', 'POST', id, 'issue_field_values[][field_id]=12', '-f', 'issue_field_values[][value]='],
      ['api', FIELD_PATH, '-X', 'POST', id, 'issue_field_values[][field_id]=12', '-f', `issue_field_values[][value]=${'x'.repeat(1025)}`],
      ['api', FIELD_PATH, '-X', 'POST', id, 'issue_field_values[][field_id]=12', '-f', 'issue_field_values[][name]=x'],
      ['api', FIELD_PATH, '-X', 'POST', id, 'issue_field_values[][field_id]=12', '-f', 'issue_field_values[][value]=x', '-f', 'issue_field_values[][value]=y'],
      ['api', FIELD_PATH, '-X', 'POST', id, 'issue_field_values[][field_id]=12'],
      ['api', FIELD_PATH, '-X', 'PUT', id, 'issue_field_values[][field_id]=12', '-f', 'issue_field_values[][value]=x'],
      ['api', FIELD_PATH, '-X', 'DELETE', id, 'issue_field_values[][field_id]=12', '-f', 'issue_field_values[][value]=x'],
      ['api', 'repos/acme/../issues/7/issue-field-values', '-X', 'POST', id, 'issue_field_values[][field_id]=12', '-f', 'issue_field_values[][value]=x'],
      ['api', 'repos/acme/web/issues/7/issue-field-values/12', '-X', 'POST', id, 'issue_field_values[][field_id]=12', '-f', 'issue_field_values[][value]=x'],
      ['api', 'repos/acme/web/pulls/7/issue-field-values', '-X', 'POST', id, 'issue_field_values[][field_id]=12', '-f', 'issue_field_values[][value]=x'],
    ]) {
      assert.equal(isFieldValueSet(args), false, args.join(' '));
      assert.equal(isAllowedGh(args), false, args.join(' '));
    }
  });

  it('refuses a type set with any other field, a typed or empty type, a line break or another method', () => {
    for (const args of [
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'type=Bug', '-f', 'state=closed'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'type=Bug', '-f', 'body=b'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-F', 'type=@type.txt'],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'type='],
      ['api', 'repos/acme/web/issues/7', '-X', 'PATCH', '-f', 'type=Bug\nx'],
      ['api', 'repos/acme/web/issues/7', '-X', 'POST', '-f', 'type=Bug'],
      ['api', 'repos/acme/web/issues/7/comments', '-X', 'PATCH', '-f', 'type=Bug'],
    ]) {
      assert.equal(isIssueTypeSet(args), false, args.join(' '));
      assert.equal(isAllowedGh(args), false, args.join(' '));
    }
  });

  it('is never taken for a body edit, a close or a link, nor they for a field or type write', () => {
    assert.ok(!isIssueBodyEdit({ args: TYPE }) && !isIssueClose(TYPE) && !isFieldValueSet(TYPE));
    assert.ok([DAY, NUMBER].every((args) => !isLinkAdd(args) && !isIssueTypeSet(args) && !isLabelAdd(args)));
    assert.ok([issueBodyCall(ISSUE, 'b').args, issueCloseArgs(ISSUE, 'completed'), subIssueAddArgs(ISSUE, 12)].every((args) => !isIssueTypeSet(args) && !isFieldValueSet(args)));
  });
});

describe('isPullFilesRead (T3187)', () => {
  it("reads one bounded page of a pull request's changed files, and nothing more", () => {
    const read = pullFilesArgs(ISSUE);
    assert.deepEqual(read, ['api', 'repos/acme/web/pulls/7/files', '-X', 'GET', '-f', `per_page=${String(PULL_FILES_PAGE)}`]);
    assert.equal(isPullFilesRead(read), true);
    assert.equal(isAllowedGh(read), true);
    const path = 'repos/acme/web/pulls/7/files';
    for (const args of [
      ['api', path, '-X', 'GET'],
      ['api', path, '-X', 'GET', '-f', 'per_page=30'],
      ['api', path, '-X', 'POST', '-f', 'per_page=100'],
      ['api', path, '-X', 'GET', '-F', 'per_page=100'],
      [...read, '-f', 'page=2'],
      [...read, '--paginate'],
      ['api', path, '-f', 'per_page=100', '-X', 'GET'],
      ['api', 'repos/acme/web/pulls/7', '-X', 'GET', '-f', 'per_page=100'],
      ['api', 'repos/acme/web/pulls/07/files', '-X', 'GET', '-f', 'per_page=100'],
      ['api', 'repos/acme/web/pulls/7/merge', '-X', 'GET', '-f', 'per_page=100'],
      ['api', 'repos/acme/../pulls/7/files', '-X', 'GET', '-f', 'per_page=100'],
      ['api', 'repos/acme/web/x/pulls/7/files', '-X', 'GET', '-f', 'per_page=100'],
      ['pr', 'diff', '7', '--repo', 'acme/web', '--name-only'],
    ]) {
      assert.equal(isPullFilesRead(args), false, args.slice(1).join(' '));
      assert.equal(isAllowedGh(args), false, args.slice(1).join(' '));
    }
  });

  it('is never taken for a query, a probe or a write, nor they for the files read', () => {
    const read = pullFilesArgs(ISSUE);
    assert.ok(!isIssueQuery(read) && !isIssueRead(read) && !isCommentsRead(read) && !isWatchProbe(read) && !isIssueComment({ args: read }) && !isLabelRead(read));
    for (const args of [READ, issueReadArgs(ISSUE), commentsReadArgs(ISSUE, '2030-01-01T09:00:00.000Z'), issueCommentCall(ISSUE, 'b').args, labelReadArgs('acme/web', 'p1')]) {
      assert.equal(isPullFilesRead(args), false, args[1]);
    }
  });
});

describe('isSubIssueRemove (T3155)', () => {
  const OFF = subIssueRemoveArgs(ISSUE, 3012345678);

  it('takes the command line subIssueRemoveArgs builds, and the runner starts it', () => {
    assert.deepEqual(OFF, ['api', 'repos/acme/web/issues/7/sub_issue', '-X', 'DELETE', '-F', 'sub_issue_id=3012345678']);
    assert.equal(isSubIssueRemove(OFF), true);
    assert.equal(isAllowedGh(OFF), true);
    assert.equal(isLinkAdd(OFF), false);
  });

  it('refuses a blocker removal, a reorder, another method, field or flag, and an id of anything but digits', () => {
    for (const args of [
      ['api', 'repos/acme/web/issues/7/dependencies/blocked_by/9', '-X', 'DELETE'],
      ['api', 'repos/acme/web/issues/7/dependencies/blocked_by', '-X', 'DELETE', '-F', 'issue_id=12'],
      ['api', 'repos/acme/web/issues/7/sub_issues/priority', '-X', 'PATCH', '-F', 'sub_issue_id=12'],
      ['api', 'repos/acme/web/issues/7/sub_issues', '-X', 'DELETE', '-F', 'sub_issue_id=12'],
      ['api', OFF[1] ?? '', '-X', 'POST', '-F', 'sub_issue_id=12'],
      ['api', OFF[1] ?? '', '-X', 'DELETE', '-f', 'sub_issue_id=12'],
      ['api', OFF[1] ?? '', '-X', 'DELETE', '-F', 'issue_id=12'],
      [...OFF, '--input', 'file.json'],
      ['api', 'repos/acme/../issues/7/sub_issue', ...OFF.slice(2)],
      ['api', 'repos/acme/web/issues/07/sub_issue', ...OFF.slice(2)],
      ['graphql', ...OFF.slice(1)],
    ]) {
      assert.equal(isSubIssueRemove(args), false, args.join(' '));
      assert.equal(isAllowedGh(args), false, args.join(' '));
    }
    for (const field of ['sub_issue_id=', 'sub_issue_id=0', 'sub_issue_id=@file', 'sub_issue_id=12 ', 'sub_issue_id=1000000000000000']) {
      assert.equal(isSubIssueRemove([...OFF.slice(0, 5), field]), false, field);
    }
  });
});

describe('isWatchProbe', () => {
  const TAG = 'W/"50b22ce0798d5266d68ab18f566208f054bace28abff5bdb55246daea34bb6d5"';

  it('takes each of the two probe paths of a repository, with no tag or one entity tag, strong or weak', () => {
    for (const path of WATCH_PATHS) {
      for (const tag of [undefined, TAG, '"abc"']) {
        const args = watchProbeArgs('acme/web.site', path, tag);
        assert.ok(isWatchProbe(args), args.join(' '));
        assert.ok(isAllowedGh(args), args.join(' '));
      }
    }
    assert.deepEqual(watchProbeArgs('acme/web', 'actions/runs?per_page=5', '"t"'), ['api', '-i', '-H', 'If-None-Match: "t"', 'repos/acme/web/actions/runs?per_page=5']);
  });

  it('refuses another path, method, field, header or flag, and a tag that could add a header line', () => {
    for (const args of [
      ['api', '-i', 'repos/acme/web/issues?state=all&sort=updated&per_page=100'],
      ['api', '-i', 'repos/acme/web/issues'],
      ['api', '-i', 'repos/acme/../issues?state=all&sort=updated&per_page=1'],
      ['api', '-i', 'repos/acme/web/x/issues?state=all&sort=updated&per_page=1'],
      ['api', '-i', 'repos/acme/web/actions/runs?per_page=5', '-X', 'POST'],
      ['api', 'repos/acme/web/actions/runs?per_page=5'],
      ['api', '-i', '--paginate', 'repos/acme/web/actions/runs?per_page=5'],
      ['api', '-i', '-H', 'Authorization: token x', 'repos/acme/web/actions/runs?per_page=5'],
      ['api', '-i', '-H', 'If-None-Match: "a"\r\nX-Evil: 1', 'repos/acme/web/actions/runs?per_page=5'],
      ['api', '-i', '-H', 'If-None-Match: "a b"', 'repos/acme/web/actions/runs?per_page=5'],
      ['api', '-i', '-H', 'If-None-Match: *', 'repos/acme/web/actions/runs?per_page=5'],
      ['api', '-i', '-H', `If-None-Match: "${'a'.repeat(201)}"`, 'repos/acme/web/actions/runs?per_page=5'],
      ['api', '-i', '-f', 'x=1', 'repos/acme/web/actions/runs?per_page=5'],
      ['api', '-i', 'repos/acme/web/actions/runs?per_page=5', '--hostname', 'example.com'],
      ['api', '-i', 'graphql'],
    ]) {
      assert.equal(isWatchProbe(args), false, args.join(' '));
      assert.equal(isAllowedGh(args), false, args.join(' '));
    }
  });

  it('is never taken for a query or a write, nor they for a probe', () => {
    const probe = watchProbeArgs('acme/web', 'issues?state=all&sort=updated&per_page=1', TAG);
    assert.ok(!isIssueQuery(probe) && !isIssueCreate({ args: probe }) && !isIssueComment({ args: probe }) && !isIssueClose(probe) && !isLabelAdd(probe) && !isLabelRemove(probe) && !isLabelRead(probe) && !isLinkAdd(probe));
    for (const args of [READ, issueCreateCall(DRAFT).args, issueCommentCall(ISSUE, 'b').args, issueCloseArgs(ISSUE, 'duplicate'), labelReadArgs('acme/web', 'p1'), subIssueAddArgs(ISSUE, 12), blockedByAddArgs(ISSUE, 12)]) {
      assert.equal(isWatchProbe(args), false, args[1]);
    }
  });
});

describe('isJobLogRead', () => {
  it("takes the failed-log read of one job, as jobLogArgs makes it", () => {
    const args = jobLogArgs('acme/web', 40123456789);
    assert.deepEqual(args, ['run', 'view', '--job', '40123456789', '--log-failed', '--repo', 'acme/web']);
    assert.equal(isJobLogRead(args), true);
    assert.equal(isAllowedGh(args), true);
  });

  it('refuses a rerun, cancel or download, another flag, a flag out of place, or a job or repository that is not one', () => {
    const LOG = jobLogArgs('acme/web', 7);
    const refused: string[][] = [
      ['run', 'rerun', '--job', '7', '--log-failed', '--repo', 'acme/web'],
      ['run', 'cancel', '7', '--repo', 'acme/web'],
      ['run', 'download', '7', '--repo', 'acme/web'],
      ['run', 'view', '--job', '7', '--log', '--repo', 'acme/web'],
      ['run', 'view', '--job', '7', '--web', '--repo', 'acme/web'],
      [...LOG, '--exit-status'],
      ['run', 'view', '--log-failed', '--job', '7', '--repo', 'acme/web'],
      ['run', 'view', '--job', '-7', '--log-failed', '--repo', 'acme/web'],
      ['run', 'view', '--job', '07', '--log-failed', '--repo', 'acme/web'],
      ['run', 'view', '--job', '--web', '--log-failed', '--repo', 'acme/web'],
      ['run', 'view', '--job', '7', '--log-failed', '--repo', 'acme/..'],
      ['run', 'view', '--job', '7', '--log-failed', '--repo', 'github.com/acme/web'],
      ['run', 'view', '--job', '7', '--log-failed', '-R', 'acme/web'],
      LOG.slice(0, 6),
    ];
    for (const args of refused) {
      assert.equal(isJobLogRead(args), false, args.join(' '));
      assert.equal(isAllowedGh(args), false, args.join(' '));
    }
  });
});

describe('isRunRead', () => {
  it('takes the read of one run, as runReadArgs makes it', () => {
    const args = runReadArgs('acme/web', 45027704561);
    assert.deepEqual(args, ['api', 'repos/acme/web/actions/runs/45027704561']);
    assert.equal(isRunRead(args), true);
    assert.equal(isAllowedGh(args), true);
  });

  it('refuses a write, a flag, a list of runs, a run\'s jobs or logs, a query string, or a run or repository that is not one', () => {
    const READ = runReadArgs('acme/web', 7);
    const refused: string[][] = [
      [...READ, '-X', 'POST'],
      [...READ, '-X', 'DELETE'],
      [...READ, '-f', 'status=completed'],
      [...READ, '--paginate'],
      ['api', 'repos/acme/web/actions/runs'],
      ['api', 'repos/acme/web/actions/runs/7/jobs'],
      ['api', 'repos/acme/web/actions/runs/7/logs'],
      ['api', 'repos/acme/web/actions/runs/7?exclude_pull_requests=true'],
      ['api', 'repos/acme/web/actions/runs/07'],
      ['api', 'repos/acme/web/actions/runs/0'],
      ['api', 'repos/acme/../actions/runs/7'],
      ['api', '/repos/acme/web/actions/runs/7'],
      ['run', 'view', '7', '--repo', 'acme/web'],
      READ.slice(0, 1),
    ];
    for (const args of refused) {
      assert.equal(isRunRead(args), false, args.join(' '));
      assert.equal(isAllowedGh(args), false, args.join(' '));
    }
  });
});

describe('isJobRead', () => {
  it('takes the read of one job, as jobReadArgs makes it (T8209)', () => {
    const args = jobReadArgs('acme/web', 40123456789);
    assert.deepEqual(args, ['api', 'repos/acme/web/actions/jobs/40123456789']);
    assert.equal(isJobRead(args), true);
    assert.equal(isAllowedGh(args), true);
  });

  it("refuses a write, a flag, a job's logs or re-run, a query string, or a job or repository that is not one (T8209)", () => {
    const READ = jobReadArgs('acme/web', 7);
    const refused: string[][] = [
      [...READ, '-X', 'POST'],
      [...READ, '-f', 'status=completed'],
      [...READ, '--paginate'],
      ['api', 'repos/acme/web/actions/jobs'],
      ['api', 'repos/acme/web/actions/jobs/7/logs'],
      ['api', 'repos/acme/web/actions/jobs/7/rerun'],
      ['api', 'repos/acme/web/actions/jobs/7?per_page=1'],
      ['api', 'repos/acme/web/actions/jobs/07'],
      ['api', 'repos/acme/web/actions/jobs/0'],
      ['api', 'repos/acme/../actions/jobs/7'],
      ['api', '/repos/acme/web/actions/jobs/7'],
      READ.slice(0, 1),
    ];
    for (const args of refused) {
      assert.equal(isJobRead(args), false, args.join(' '));
      assert.equal(isAllowedGh(args), false, args.join(' '));
    }
  });
});

describe('isRunRerun', () => {
  it('takes the re-run of the failed jobs of one run, as runRerunArgs makes it', () => {
    const args = runRerunArgs('acme/web', 45027704561);
    assert.deepEqual(args, ['api', 'repos/acme/web/actions/runs/45027704561/rerun-failed-jobs', '-X', 'POST']);
    assert.equal(isRunRerun(args), true);
    assert.equal(isAllowedGh(args), true);
  });

  it("refuses the whole run (passed publish jobs would run again), one job, a cancel, another method or flag, gh's own rerun, or a run or repository that is not one", () => {
    const RERUN = runRerunArgs('acme/web', 7);
    const refused: string[][] = [
      ['api', 'repos/acme/web/actions/runs/7/rerun', '-X', 'POST'],
      ['api', 'repos/acme/web/actions/jobs/7/rerun', '-X', 'POST'],
      ['api', 'repos/acme/web/actions/runs/7/cancel', '-X', 'POST'],
      ['api', 'repos/acme/web/actions/runs/7/rerun-failed-jobs', '-X', 'DELETE'],
      ['api', 'repos/acme/web/actions/runs/7/rerun-failed-jobs', '--method', 'POST'],
      [...RERUN, '-F', 'enable_debug_logging=true'],
      ['run', 'rerun', '7', '--repo', 'acme/web'],
      ['run', 'rerun', '7', '--failed', '--repo', 'acme/web'],
      ['api', 'repos/acme/web/actions/runs/07/rerun-failed-jobs', '-X', 'POST'],
      ['api', 'repos/acme/web/actions/runs/-7/rerun-failed-jobs', '-X', 'POST'],
      ['api', 'repos/acme/web/actions/runs/0/rerun-failed-jobs', '-X', 'POST'],
      ['api', 'repos/acme/../actions/runs/7/rerun-failed-jobs', '-X', 'POST'],
      ['api', 'repos/acme/web/actions/runs/7/rerun-failed-jobs/', '-X', 'POST'],
      ['api', '/repos/acme/web/actions/runs/7/rerun-failed-jobs', '-X', 'POST'],
      RERUN.slice(0, 3),
    ];
    for (const args of refused) {
      assert.equal(isRunRerun(args), false, args.join(' '));
      assert.equal(isAllowedGh(args), false, args.join(' '));
    }
  });
});

describe('isAdvisoryList', () => {
  it("takes one page of a repository's advisories in triage or draft, as advisoryListArgs makes it", () => {
    assert.deepEqual(advisoryListArgs('acme/web', 'draft'), ['api', 'repos/acme/web/security-advisories?state=draft&per_page=100']);
    for (const state of OPEN_ADVISORY_STATES) {
      const args = advisoryListArgs('acme/web.site', state);
      assert.equal(isAdvisoryList(args), true, args.join(' '));
      assert.equal(isAllowedGh(args), true, args.join(' '));
    }
  });

  it('refuses a published or closed list, another page or query, a method, field or flag, or a repository that is not one', () => {
    const READ = advisoryListArgs('acme/web', 'triage');
    const refused: string[][] = [
      ['api', 'repos/acme/web/security-advisories?state=published&per_page=100'],
      ['api', 'repos/acme/web/security-advisories?state=closed&per_page=100'],
      ['api', 'repos/acme/web/security-advisories?per_page=100'],
      ['api', 'repos/acme/web/security-advisories?state=draft&per_page=100&page=2'],
      ['api', 'repos/acme/web/security-advisories?state=draft&per_page=30'],
      ['api', 'repos/acme/web/security-advisories/GHSA-2222-3333-4444?state=draft&per_page=100'],
      ['api', 'repos/acme/../security-advisories?state=draft&per_page=100'],
      [...READ, '-X', 'POST'],
      [...READ, '-f', 'state=draft'],
      [...READ, '--paginate'],
    ];
    for (const args of refused) {
      assert.equal(isAdvisoryList(args), false, args.join(' '));
      assert.equal(isAllowedGh(args), false, args.join(' '));
    }
  });
});

describe('isAdvisoryCollaboratorsEdit', () => {
  const GHSA = 'GHSA-2c3f-4g5h-6j7m';

  it("takes one advisory's whole collaborator lists on stdin, as advisoryCollaboratorsCall makes them", () => {
    const call = advisoryCollaboratorsCall('acme/web', GHSA, ['reporter-1', 'new-helper'], ['security']);
    assert.deepEqual(call.args, ['api', `repos/acme/web/security-advisories/${GHSA}`, '-X', 'PATCH', '--input', '-']);
    assert.deepEqual(JSON.parse(call.input ?? ''), { collaborating_users: ['reporter-1', 'new-helper'], collaborating_teams: ['security'] });
    assert.equal(isAdvisoryCollaboratorsEdit(call), true);
    assert.equal(isAllowedGhCall(call), true);
    assert.equal(isAllowedGhCall(advisoryCollaboratorsCall('acme/web', GHSA, [], [])), true);
  });

  it("refuses any other key (the advisory's state, text or credits), a list of other things, another method, flag or path, or an id that is not one", () => {
    const good = advisoryCollaboratorsCall('acme/web', GHSA, ['a-user'], []);
    const body = good.input ?? '';
    const withBody = (input: unknown): GhCall => ({ args: good.args, input: JSON.stringify(input) });
    const refused: GhCall[] = [
      withBody({ collaborating_users: ['a-user'], collaborating_teams: [], state: 'published' }),
      withBody({ collaborating_users: ['a-user'], collaborating_teams: [], summary: 'x' }),
      withBody({ collaborating_users: ['a-user'] }),
      withBody({ credits: [{ login: 'a-user', type: 'reporter' }] }),
      withBody({ collaborating_users: 'a-user', collaborating_teams: [] }),
      withBody({ collaborating_users: [7], collaborating_teams: [] }),
      withBody({ collaborating_users: ['a user'], collaborating_teams: [] }),
      withBody({ collaborating_users: [], collaborating_teams: ['Not A Slug'] }),
      { args: good.args, input: 'not json' },
      { args: good.args },
      { args: ['api', `repos/acme/web/security-advisories/${GHSA}`, '-X', 'POST', '--input', '-'], input: body },
      { args: ['api', `repos/acme/web/security-advisories/${GHSA}`, '-X', 'PATCH', '--input', 'body.json'], input: body },
      { args: [...good.args, '-f', 'state=published'], input: body },
      { args: ['api', 'repos/acme/web/security-advisories/GHSA-1111-2222-3333', '-X', 'PATCH', '--input', '-'], input: body },
      { args: ['api', `repos/acme/web/security-advisories/${GHSA}/cve`, '-X', 'PATCH', '--input', '-'], input: body },
      { args: ['api', `repos/acme/../security-advisories/${GHSA}`, '-X', 'PATCH', '--input', '-'], input: body },
      { args: ['api', `repos/acme/web/issues/${GHSA}`, '-X', 'PATCH', '--input', '-'], input: body },
    ];
    for (const call of refused) {
      assert.equal(isAdvisoryCollaboratorsEdit(call), false, `${call.args.join(' ')} ${call.input ?? ''}`);
      assert.equal(isAllowedGhCall(call), false, `${call.args.join(' ')} ${call.input ?? ''}`);
    }
  });

  it('knows a GitHub advisory id from any other text', () => {
    assert.equal(isGhsaId(GHSA), true);
    for (const text of ['GHSA-2c3f-4g5h-6j7', 'ghsa-2c3f-4g5h-6j7m', 'GHSA-1111-2222-3333', 'CVE-2030-1234', `${GHSA}/x`, '']) {
      assert.equal(isGhsaId(text), false, text);
    }
  });
});

describe('isAdvisoryAccept (T7616)', () => {
  const GHSA = 'GHSA-2c3f-4g5h-6j7m';

  it("takes one report's move to a draft on stdin, as advisoryAcceptCall makes it", () => {
    const call = advisoryAcceptCall('acme/web', GHSA);
    assert.deepEqual(call.args, ['api', `repos/acme/web/security-advisories/${GHSA}`, '-X', 'PATCH', '--input', '-']);
    assert.deepEqual(JSON.parse(call.input ?? ''), { state: 'draft' });
    assert.equal(isAdvisoryAccept(call), true);
    assert.equal(isAllowedGhCall(call), true);
    assert.equal(isAdvisoryCollaboratorsEdit(call), false);
  });

  it('refuses another state (published, closed, triage), another key beside it, another method, flag or path, or an id that is not one', () => {
    const good = advisoryAcceptCall('acme/web', GHSA);
    const body = good.input ?? '';
    const withBody = (input: unknown): GhCall => ({ args: good.args, input: JSON.stringify(input) });
    const refused: GhCall[] = [
      withBody({ state: 'published' }),
      withBody({ state: 'closed' }),
      withBody({ state: 'triage' }),
      withBody({ state: 'draft', summary: 'x' }),
      withBody({ state: 'draft', collaborating_users: ['a-user'] }),
      withBody({ state: ['draft'] }),
      withBody({}),
      { args: good.args, input: 'not json' },
      { args: good.args },
      { args: ['api', `repos/acme/web/security-advisories/${GHSA}`, '-X', 'POST', '--input', '-'], input: body },
      { args: ['api', `repos/acme/web/security-advisories/${GHSA}`, '-X', 'PATCH', '--input', 'body.json'], input: body },
      { args: [...good.args, '-f', 'state=published'], input: body },
      { args: ['api', 'repos/acme/web/security-advisories/GHSA-1111-2222-3333', '-X', 'PATCH', '--input', '-'], input: body },
      { args: ['api', `repos/acme/web/security-advisories/${GHSA}/cve`, '-X', 'PATCH', '--input', '-'], input: body },
      { args: ['api', `repos/acme/../security-advisories/${GHSA}`, '-X', 'PATCH', '--input', '-'], input: body },
      { args: ['api', `repos/acme/web/issues/${GHSA}`, '-X', 'PATCH', '--input', '-'], input: body },
    ];
    for (const call of refused) {
      assert.equal(isAdvisoryAccept(call), false, `${call.args.join(' ')} ${call.input ?? ''}`);
      assert.equal(isAllowedGhCall(call), false, `${call.args.join(' ')} ${call.input ?? ''}`);
    }
  });
});

describe('isAdvisoryComment (T8118)', () => {
  const GHSA = 'GHSA-2c3f-4g5h-6j7m';
  const THREAD = `repos/acme/web/security-advisories/${GHSA}/comments`;

  it("takes one comment in an advisory's thread on stdin, as advisoryCommentCall makes it", () => {
    const call = advisoryCommentCall('acme/web', GHSA, 'Thanks.\n\n"Fixed" in $(x) | y');
    assert.deepEqual(call.args, ['api', THREAD, '-X', 'POST', '--input', '-']);
    assert.deepEqual(JSON.parse(call.input ?? ''), { body: 'Thanks.\n\n"Fixed" in $(x) | y' });
    assert.equal(isAdvisoryComment(call), true);
    assert.equal(isAllowedGhCall(call), true);
  });

  it('refuses a blank text, another key, another method, flag or path, or an id that is not one', () => {
    const good = advisoryCommentCall('acme/web', GHSA, 'Thanks.');
    const input = good.input ?? '';
    const at = (path: string): GhCall => ({ args: ['api', path, '-X', 'POST', '--input', '-'], input });
    const refused: GhCall[] = [
      advisoryCommentCall('acme/web', GHSA, ' \n'),
      { args: good.args, input: JSON.stringify({ body: 'Thanks.', state: 'published' }) },
      { args: good.args, input: JSON.stringify({ body: ['Thanks.'] }) },
      { args: good.args, input: 'not json' },
      { args: good.args },
      { args: ['api', THREAD, '-X', 'PATCH', '--input', '-'], input },
      { args: ['api', THREAD, '-X', 'POST', '--input', 'body.json'], input },
      { args: [...good.args, '-f', 'state=published'], input },
      at(`${THREAD}/7`),
      at(`repos/acme/web/security-advisories/${GHSA}`),
      at('repos/acme/web/security-advisories/GHSA-1111-2222-3333/comments'),
      at(`repos/acme/../security-advisories/${GHSA}/comments`),
    ];
    for (const call of refused) {
      assert.equal(isAdvisoryComment(call), false, `${call.args.join(' ')} ${call.input ?? ''}`);
      assert.equal(isAllowedGhCall(call), false, `${call.args.join(' ')} ${call.input ?? ''}`);
    }
  });

  it("reads one page of an advisory's thread or one comment in it, and nothing more", () => {
    const page = advisoryCommentsArgs('acme/web', GHSA);
    const one = advisoryCommentArgs('acme/web', GHSA, 42);
    assert.deepEqual(page, ['api', `${THREAD}?per_page=100`]);
    assert.deepEqual(one, ['api', `${THREAD}/42`]);
    for (const args of [page, one]) {
      assert.equal(isAdvisoryThreadRead(args), true, args.join(' '));
      assert.equal(isAllowedGh(args), true, args.join(' '));
    }
    const refused: string[][] = [
      ['api', THREAD],
      ['api', `${THREAD}?per_page=100&page=2`],
      ['api', `${THREAD}/042`],
      ['api', `${THREAD}/42/reactions`],
      ['api', 'repos/acme/web/security-advisories/GHSA-1111-2222-3333/comments/42'],
      ['api', `repos/acme/../security-advisories/${GHSA}/comments/42`],
      [...one, '-X', 'DELETE'],
      [...page, '--paginate'],
    ];
    for (const args of refused) {
      assert.equal(isAdvisoryThreadRead(args), false, args.join(' '));
      assert.equal(isAllowedGh(args), false, args.join(' '));
    }
  });
});

describe('isMentionRead', () => {
  const SINCE = '2030-01-10T08:00:00Z';

  it('takes a page of each mention list as mentionListArgs makes it, state=all on the issues list only', () => {
    assert.deepEqual(mentionListArgs('acme/web', 'issues/comments', SINCE, 1), [
      'api',
      'repos/acme/web/issues/comments?since=2030-01-10T08:00:00Z&sort=updated&direction=asc&per_page=100&page=1',
    ]);
    assert.equal(mentionListArgs('acme/web', 'issues', SINCE, 2)[1], 'repos/acme/web/issues?since=2030-01-10T08:00:00Z&sort=updated&direction=asc&state=all&per_page=100&page=2');
    for (const list of MENTION_LISTS) {
      for (const page of [1, MENTION_PAGES_MAX]) {
        const args = mentionListArgs('acme/web.site', list, SINCE, page);
        assert.equal(isMentionRead(args), true, args.join(' '));
        assert.equal(isAllowedGh(args), true, args.join(' '));
      }
    }
  });

  it('refuses a method, field, header or flag, another list, query or order, a bad time or page, or a repository that is not one', () => {
    const PAGE = mentionListArgs('acme/web', 'issues/comments', SINCE, 1);
    const path = (rest: string): string[] => ['api', `repos/acme/web/${rest}`];
    const refused: string[][] = [
      [...PAGE, '-X', 'POST'],
      [...PAGE, '-f', 'body=x'],
      [...PAGE, '-H', 'Accept: x'],
      [...PAGE, '--paginate'],
      ['api', '-i', PAGE[1] ?? ''],
      path('issues/comments?since=2030-01-10T08:00:00Z&sort=updated&direction=asc&state=all&per_page=100&page=1'),
      path('issues?since=2030-01-10T08:00:00Z&sort=updated&direction=asc&per_page=100&page=1'),
      path('issues/comments?since=2030-01-10&sort=updated&direction=asc&per_page=100&page=1'),
      path('issues/comments?since=2030-01-10T08:00:00Z&sort=created&direction=asc&per_page=100&page=1'),
      path('issues/comments?since=2030-01-10T08:00:00Z&sort=updated&direction=asc&per_page=100&page=11'),
      path('issues/comments?since=2030-01-10T08:00:00Z&sort=updated&direction=asc&per_page=100&page=0'),
      path('issues/comments?since=2030-01-10T08:00:00Z&sort=updated&direction=asc&per_page=100&page=1&x=1'),
      path('issues/comments/5?since=2030-01-10T08:00:00Z&sort=updated&direction=asc&per_page=100&page=1'),
      path('commits?since=2030-01-10T08:00:00Z&sort=updated&direction=asc&per_page=100&page=1'),
      ['api', 'repos/acme/../issues/comments?since=2030-01-10T08:00:00Z&sort=updated&direction=asc&per_page=100&page=1'],
      ['api', 'repos/acme/web/x/issues/comments?since=2030-01-10T08:00:00Z&sort=updated&direction=asc&per_page=100&page=1'],
      ['api', 'graphql', PAGE[1] ?? ''],
    ];
    for (const args of refused) {
      assert.equal(isMentionRead(args), false, args.join(' '));
      assert.equal(isAllowedGh(args), false, args.join(' '));
    }
  });
});

describe('isReviewRead', () => {
  it("takes one pull request's reviews as reviewListArgs makes them", () => {
    const args = reviewListArgs('acme/web', 12);
    assert.deepEqual(args, ['api', 'repos/acme/web/pulls/12/reviews?per_page=100']);
    assert.equal(isReviewRead(args), true);
    assert.equal(isAllowedGh(args), true);
  });

  it('refuses a method, field or flag, another path or query, or a number or repository that is not one', () => {
    const READ = reviewListArgs('acme/web', 12);
    const refused: string[][] = [
      [...READ, '-X', 'POST'],
      [...READ, '-f', 'event=APPROVE'],
      ['api', 'repos/acme/web/pulls/12/reviews'],
      ['api', 'repos/acme/web/pulls/12/reviews?per_page=100&page=2'],
      ['api', 'repos/acme/web/pulls/012/reviews?per_page=100'],
      ['api', 'repos/acme/web/pulls/12/reviews/3?per_page=100'],
      ['api', 'repos/acme/web/pulls/12/comments?per_page=100'],
      ['api', 'repos/acme/../pulls/12/reviews?per_page=100'],
    ];
    for (const args of refused) {
      assert.equal(isReviewRead(args), false, args.join(' '));
      assert.equal(isAllowedGh(args), false, args.join(' '));
    }
  });
});

describe('ghRunnerOver', () => {
  it('sends each request as one run of gh, its arguments a list, in its environment with gh told not to prompt or look for an update', async () => {
    const { run, asked } = recordingProgram();
    const args = openPageArgs({ owner: 'acme', name: 'a;b $(x) "q" | y', after: undefined });
    const result = await ghRunnerOver(run).run({ args, env: { GH_TOKEN: 'a-key' } });
    assert.deepEqual(asked, [{ program: GH_PROGRAM, args, env: { GH_TOKEN: 'a-key', GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' } }]);
    assert.equal(result, RAN);
  });

  it('drops what would send a run to another host, account or settings folder, in any case, pins github.com and keeps the rest', async () => {
    const { run, asked } = recordingProgram();
    const env = {
      PATH: '/bin',
      HTTPS_PROXY: 'http://proxy.example.test',
      GH_TOKEN: 'a-key',
      GH_HOST: 'git.example.test',
      gh_enterprise_token: 'e1',
      GITHUB_ENTERPRISE_TOKEN: 'e2',
      GitHub_Token: 'other',
      GH_CONFIG_DIR: '/session/gh',
    };
    await ghRunnerOver(run).run({ args: READ, env });
    assert.deepEqual(
      asked.map((request) => request.env),
      [{ PATH: '/bin', HTTPS_PROXY: 'http://proxy.example.test', GH_TOKEN: 'a-key', GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' }],
    );
  });

  it('refuses a command line that is not a page of a shipped query, and never reaches the program runner', async () => {
    const { run, asked } = recordingProgram();
    for (const args of [['issue', 'close', '7'], ['issue', 'list', '-R', 'acme/web'], [...READ, '--paginate']]) {
      await assert.rejects(ghRunnerOver(run).run({ args, env: {} }), GhRefusedError, args.join(' ').slice(0, 40));
    }
    await assert.rejects(
      ghRunnerOver(run).run({ args: ['issue', 'close', '7'], env: {} }),
      /teamrig only runs gh for its shipped issue queries, its two watch probes, to open, read, search, comment on, edit the body or a comment of, label, assign, close, reopen, move, link, type or set a field of an issue, to read a failed job's log, to read and re-run one CI run, to read a repository's open security advisories, set who collaborates on one, accept a report as a draft and answer in its private thread, to open a discussion, to read the posts that may mention a user, and to read, approve at its head or land one pull request, with the commits its heads carry and the files it changes: it refuses gh issue close with these arguments/,
    );
    assert.deepEqual(asked, []);
  });

  it('starts the creation of one issue, one comment on or the close of one issue, and one link added', async () => {
    const calls: GhCall[] = [issueCreateCall(DRAFT), issueCommentCall(ISSUE, 'a;b $(x) | y'), issueBodyCall(ISSUE, LONG_BODY), { args: issueCloseArgs(ISSUE) }, { args: subIssueAddArgs(ISSUE, 42) }, { args: blockedByAddArgs(ISSUE, 43) }];
    const { run, asked } = recordingProgram();
    const runner = ghRunnerOver(run);
    for (const call of calls) {
      await runner.run({ ...call, env: {} });
    }
    assert.deepEqual(
      asked.map((request) => (request.input === undefined ? { args: request.args } : { args: request.args, input: request.input })),
      calls,
    );
  });

  it('refuses stdin on a run that sends none, and a body write without its stdin, starting nothing', async () => {
    const { run, asked } = recordingProgram();
    const runner = ghRunnerOver(run);
    const comment = issueCommentCall(ISSUE, 'b');
    await assert.rejects(runner.run({ args: READ, input: JSON.stringify({ body: 'b' }), env: {} }), GhRefusedError);
    await assert.rejects(runner.run({ args: comment.args, env: {} }), GhRefusedError);
    await assert.rejects(runner.run({ args: comment.args, input: JSON.stringify({ body: 'b', state: 'closed' }), env: {} }), GhRefusedError);
    assert.deepEqual(asked, []);
  });

  it('sends the body it checked, never the bytes it was given: of two equal keys only the one the check read goes out (T8118)', async () => {
    const { run, asked } = recordingProgram();
    const accept = advisoryAcceptCall('acme/web', 'GHSA-2c3f-4g5h-6j7m');
    await ghRunnerOver(run).run({ args: accept.args, input: '{"state":"published", "state":"draft"}', env: {} });
    assert.deepEqual(asked.map((request) => request.input), ['{"state":"draft"}']);
  });

  it("gives the program runner's result as it is: stdout and stderr apart, with how the run ended", async () => {
    const failed: ProgramResult = { end: { kind: 'exited', code: 4 }, stdout: 'out', stderr: 'To get started with GitHub CLI, please run:  gh auth login\n' };
    const { run } = recordingProgram(() => failed);
    assert.equal(await ghRunnerOver(run).run({ args: READ, env: {} }), failed);
  });

  it("passes the program runner's rejection on, as when gh is not installed", async () => {
    const missing = new Error('spawn gh ENOENT');
    await assert.rejects(ghRunnerOver(() => Promise.reject(missing)).run({ args: READ, env: {} }), missing);
  });
});

describe('pull request landing lines (T4817)', () => {
  const PULL = { repo: 'acme/web', number: 12 };
  const HEAD = '0123456789abcdef0123456789abcdef01234567';

  it("takes one pull request's stand read, its approval at a full head with the fixed body, and its landing pinned to that head", () => {
    const stand = pullStandArgs(PULL);
    assert.deepEqual(stand, ['api', 'graphql', '-f', `query=${PULL_STAND_QUERY}`, '-f', 'owner=acme', '-f', 'name=web', '-F', 'number=12']);
    const approve = pullApproveArgs(PULL, HEAD);
    assert.deepEqual(approve, ['api', 'repos/acme/web/pulls/12/reviews', '-X', 'POST', '-f', `commit_id=${HEAD}`, '-f', 'event=APPROVE', '-f', `body=${approvalBody(HEAD)}`]);
    assert.equal(approvalBody(HEAD), `Automated approval by teamrig at ${HEAD}, after the team lead reviewed and approved this head.`);
    const enqueue = pullEnqueueArgs('PR_kwDOAbc', HEAD);
    const merge = pullMergeArgs(PULL, HEAD);
    assert.deepEqual(merge, ['api', 'repos/acme/web/pulls/12/merge', '-X', 'PUT', '-f', 'merge_method=rebase', '-f', `sha=${HEAD}`]);
    assert.equal(isPullStandRead(stand), true);
    assert.equal(isPullApprove(approve), true);
    assert.equal(isPullEnqueue(enqueue), true);
    assert.equal(isPullMerge(merge), true);
    for (const args of [stand, approve, enqueue, merge]) {
      assert.equal(isAllowedGh(args), true, args.join(' '));
    }
  });

  it("takes the compare of a base branch with a full head and one commit's read, and refuses anything more (T5117)", () => {
    const compare = pullCompareArgs('acme/web', 'main', HEAD);
    const commit = commitReadArgs('acme/web', HEAD);
    assert.deepEqual(compare, ['api', `repos/acme/web/compare/main...${HEAD}`]);
    assert.deepEqual(commit, ['api', `repos/acme/web/commits/${HEAD}`]);
    for (const args of [compare, commit, pullCompareArgs('acme/web', 'release/v1.2', HEAD)]) {
      assert.equal(isAllowedGh(args), true, args.join(' '));
    }
    assert.equal(isPullCompareRead(compare), true);
    assert.equal(isCommitRead(commit), true);
    const refused: string[][] = [
      pullCompareArgs('acme/web', 'main', HEAD.slice(0, 12)),
      pullCompareArgs('acme/web', 'main..x', HEAD),
      pullCompareArgs('acme/web', '-x', HEAD),
      pullCompareArgs('acme/web', 'main?per_page=1', HEAD),
      pullCompareArgs('acme/web', 'main', `${HEAD}?x=1`),
      [...compare, '--paginate'],
      [...compare, '-X', 'POST'],
      commitReadArgs('acme/web', 'main'),
      commitReadArgs('acme/web', `${HEAD}/comments`),
      commitReadArgs('../acme/web', HEAD),
      [...commit, '-X', 'DELETE'],
    ];
    for (const args of refused) {
      assert.equal(isAllowedGh(args), false, args.join(' '));
    }
  });

  it('refuses a stand read of another query, a number that is no number or an @file, or an extra flag', () => {
    const stand = pullStandArgs(PULL);
    const refused: string[][] = [
      [...stand.slice(0, 9), 'number=@secret.txt'],
      [...stand.slice(0, 9), 'number=012'],
      [...stand.slice(0, 8), '-f', 'number=12'],
      [...stand, '--paginate'],
      [...stand.slice(0, 3), 'query=query{viewer{login}}', ...stand.slice(4)],
      [...stand.slice(0, 5), 'owner=../acme', ...stand.slice(6)],
    ];
    for (const args of refused) {
      assert.equal(isPullStandRead(args), false, args.join(' '));
      assert.equal(isAllowedGh(args), false, args.join(' '));
    }
  });

  it('refuses an approval with another body, event, a short or missing sha, inline comments or an extra flag', () => {
    const approve = pullApproveArgs(PULL, HEAD);
    const refused: string[][] = [
      [...approve.slice(0, 9), 'body=LGTM'],
      [...approve.slice(0, 7), 'event=REQUEST_CHANGES', ...approve.slice(8)],
      [...approve.slice(0, 7), 'event=COMMENT', ...approve.slice(8)],
      pullApproveArgs(PULL, HEAD.slice(0, 12)),
      pullApproveArgs(PULL, HEAD.toUpperCase()),
      [...approve, '-f', 'comments[][body]=x'],
      ['api', 'repos/acme/web/pulls/12/reviews', '-X', 'POST', '-f', 'event=APPROVE'],
      ['api', 'repos/acme/web/issues/12/reviews', ...approve.slice(2)],
      ['api', 'repos/acme/web/pulls/12/merge', ...approve.slice(2)],
    ];
    for (const args of refused) {
      assert.equal(isPullApprove(args), false, args.join(' '));
      assert.equal(isAllowedGh(args), false, args.join(' '));
    }
  });

  it('refuses a landing with another mutation, id or method, no pinned full sha, a title or message, or an extra flag', () => {
    const enqueue = pullEnqueueArgs('PR_kwDOAbc', HEAD);
    const merge = pullMergeArgs(PULL, HEAD);
    const refused: string[][] = [
      pullEnqueueArgs('PR_kwDOAbc', HEAD.slice(0, 7)),
      pullEnqueueArgs('I_kwDOAbc', HEAD),
      [...enqueue.slice(0, 3), 'query=mutation($id:ID!){dequeuePullRequest(input:{id:$id}){clientMutationId}}', ...enqueue.slice(4)],
      [...enqueue, '-f', 'jump=true'],
      [...merge.slice(0, 5), 'merge_method=squash', ...merge.slice(6)],
      [...merge.slice(0, 5), 'merge_method=merge', ...merge.slice(6)],
      merge.slice(0, 6),
      pullMergeArgs(PULL, HEAD.slice(0, 12)),
      [...merge, '-f', 'commit_title=x'],
      [...merge.slice(0, 3), 'POST', ...merge.slice(4)],
    ];
    for (const args of refused) {
      assert.equal(isPullEnqueue(args) || isPullMerge(args), false, args.join(' '));
      assert.equal(isAllowedGh(args), false, args.join(' '));
    }
  });
});

describe('discussion opening call (T7756)', () => {
  const FIELDS = { repo: 'R_kgDOXyz', category: 'DIC_kwDOAbc-1_x', title: 'A dark theme', body: LONG_BODY };
  const OPEN = discussionCreateCall(FIELDS);

  /** The opening's run with this JSON on its stdin. */
  function sending(sent: unknown): GhCall {
    return { args: OPEN.args, input: JSON.stringify(sent) };
  }

  it('takes the one mutation with its four variables on stdin, and the runner allows it there alone', () => {
    assert.deepEqual(OPEN, { args: ['api', 'graphql', '--input', '-'], input: JSON.stringify({ query: DISCUSSION_MUTATION, variables: FIELDS }) });
    assert.equal(isDiscussionCreate(OPEN), true);
    assert.equal(isAllowedGhCall(OPEN), true);
    assert.equal(isAllowedGh(OPEN.args), false);
  });

  it('refuses another query, a missing, extra or mistyped variable, a wrong id, another or a repeated key, and any other flag', () => {
    const sent = OPEN.input ?? '';
    const refused: GhCall[] = [
      { args: OPEN.args, input: `{"query":"mutation{x}",${sent.slice(1)}` },
      { args: OPEN.args, input: sent.replace('"title":', '"title":"Another","title":') },
      { args: OPEN.args, input: `${sent} ` },
      sending({ query: DISCUSSION_MUTATION.replace('createDiscussion', 'updateDiscussion'), variables: FIELDS }),
      sending({ query: `${DISCUSSION_MUTATION} `, variables: FIELDS }),
      sending({ query: DISCUSSION_MUTATION }),
      sending({ query: DISCUSSION_MUTATION, variables: [FIELDS] }),
      sending({ query: DISCUSSION_MUTATION, variables: { repo: FIELDS.repo, category: FIELDS.category, title: FIELDS.title } }),
      sending({ query: DISCUSSION_MUTATION, variables: { ...FIELDS, clientMutationId: 'x' } }),
      sending({ query: DISCUSSION_MUTATION, variables: { ...FIELDS, title: 7 } }),
      sending({ query: DISCUSSION_MUTATION, variables: { ...FIELDS, repo: 'I_kgDOXyz' } }),
      sending({ query: DISCUSSION_MUTATION, variables: { ...FIELDS, category: 'R_kwDOAbc' } }),
      sending({ query: DISCUSSION_MUTATION, variables: { ...FIELDS, category: `DIC_${'a'.repeat(101)}` } }),
      sending({ query: DISCUSSION_MUTATION, variables: FIELDS, operationName: 'x' }),
      { args: OPEN.args, input: 'not json' },
      { args: OPEN.args },
      { ...OPEN, args: [...OPEN.args, '--paginate'] },
      { ...OPEN, args: ['api', 'graphql', '-f', 'extra=1', '--input', '-'] },
    ];
    for (const call of refused) {
      const shown = `${call.args.join(' ')} ${(call.input ?? '').slice(0, 200)}`;
      assert.equal(isDiscussionCreate(call), false, shown);
      assert.equal(isAllowedGhCall(call), false, shown);
    }
  });
});

describe('issue transfer line (T7571)', () => {
  const MOVE = issueTransferArgs('I_kwDOAbc-1_x', 'R_kgDOXyz');

  it('takes the one mutation over an issue node id and a repository node id, and the runner allows it', () => {
    assert.deepEqual(MOVE, ['api', 'graphql', '-f', `query=${TRANSFER_MUTATION}`, '-f', 'issue=I_kwDOAbc-1_x', '-f', 'repo=R_kgDOXyz']);
    assert.equal(isIssueTransfer(MOVE), true);
    assert.equal(isAllowedGh(MOVE), true);
  });

  it('refuses another mutation, a pull request or repository id for the issue, an issue id for the repository, a typed or extra field', () => {
    const refused: string[][] = [
      issueTransferArgs('PR_kwDOAbc', 'R_kgDOXyz'),
      issueTransferArgs('R_kgDOAbc', 'R_kgDOXyz'),
      issueTransferArgs('I_kwDOAbc', 'I_kwDOXyz'),
      issueTransferArgs('I_kwDOAbc', 'R_kg DOXyz'),
      issueTransferArgs('I_', 'R_kgDOXyz'),
      issueTransferArgs(`I_${'a'.repeat(101)}`, 'R_kgDOXyz'),
      [...MOVE.slice(0, 3), 'query=mutation($issue:ID!,$repo:ID!){transferIssue(input:{issueId:$issue,repositoryId:$repo,createLabelsIfMissing:true}){issue{number}}}', ...MOVE.slice(4)],
      [...MOVE.slice(0, 6), '-F', ...MOVE.slice(7)],
      [...MOVE, '-f', 'extra=1'],
      MOVE.slice(0, 6),
      [MOVE[0] ?? '', 'graphq1', ...MOVE.slice(2)],
    ];
    for (const args of refused) {
      assert.equal(isIssueTransfer(args), false, args.join(' '));
      assert.equal(isAllowedGh(args), false, args.join(' '));
    }
  });
});
