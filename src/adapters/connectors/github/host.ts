import {
  exitText,
  isLogin,
  isRecord,
  LABEL_FILE,
  MAX_COMMENT,
  openPostText,
  outsideText,
  parseLabelFile,
  plainLine,
  targetText,
  withoutStampFooter,
  withStampFooter,
  type CloseReason,
  type Discussions,
  type Env,
  type FieldValue,
  type HostAssignee,
  type HostComments,
  type HostEnd,
  type HostField,
  type HostFieldRead,
  type HostIssueId,
  type HostIssueLabels,
  type HostJobLog,
  type HostLabel,
  type HostLabelFile,
  type HostLinks,
  type HostList,
  type HostOpen,
  type HostLanding,
  type HostPosts,
  type HostPulls,
  type FoundIssue,
  type HostCommit,
  type HostPullStand,
  type HostPullWork,
  type HostPullFiles,
  type PullFileRead,
  type BranchPullRead,
  type HostBranchPulls,
  type HostReach,
  type HostRepoName,
  type HostRerun,
  type HostSearch,
  type HostThread,
  type HostThreadComments,
  type HostThreadHistory,
  type HostThreadRead,
  type HostUse,
  type HostViewer,
  type HostWatch,
  type IssueComment,
  type IssueDraft,
  type IssueFields,
  type IssueHost,
  type IssueQuery,
  type IssueReopen,
  type CommentEdits,
  type CommentReads,
  type HostPostedComment,
  type IssueSearch,
  type IssueState,
  type IssueTarget,
  type IssueThread,
  type IssueTransfers,
  type LabelPost,
  type LinkEnd,
  type PostMarks,
  type PostText,
  type PullMark,
  type PullStand,
  type RepoRenames,
  type SecretScanner,
  type ThreadHistoryReads,
  type ThreadRead,
  type ThreadReads,
  type WatchMarks,
} from '../../../plugin-api/index.ts';
import {
  assigneeReadArgs,
  blockedByAddArgs,
  commentEditCall,
  commentReadArgs,
  subIssueRemoveArgs,
  commentsReadArgs,
  isCommentIdText,
  fieldValueSetArgs,
  pullFilesArgs,
  issueAssignArgs,
  issueAssigneeReadArgs,
  issueUnassignArgs,
  issueBodyCall,
  issueCloseArgs,
  issueReopenArgs,
  issueCommentCall,
  issueCreateCall,
  issueLabelAddArgs,
  issueLabelRemoveArgs,
  issueReadArgs,
  issueSearchArgs,
  type SearchKind,
  searchTerms,
  widensSearch,
  issueTypeSetArgs,
  jobLogArgs,
  jobReadArgs,
  pullApproveArgs,
  pullEnqueueArgs,
  pullMergeArgs,
  pullReadArgs,
  pullStandArgs,
  reviewListArgs,
  BASE_BRANCH,
  commitReadArgs,
  pullCompareArgs,
  runReadArgs,
  runRerunArgs,
  labelReadArgs,
  labelCreateArgs,
  labelFileReadArgs,
  subIssueAddArgs,
  threadHistoryArgs,
  PULL_FILES_PAGE,
  WATCH_PATHS,
  watchProbeArgs,
  userReadArgs,
  viewerReadArgs,
  isRepoName,
  repoReadArgs,
  type GhCall,
  type GhResult,
  type GhRunner,
  type WatchPath,
  COMMENTS_PAGE,
} from './gh.ts';
import { type ProbeAnswer, probeAnswerOf } from './probe.ts';
import { createdNumber, failureText, ghFailureKind, ISSUE_LIMIT, type IssueList, latestIssues, listIssues, PULL_PATH_MAX, readCommentsIn, readPullFilesIn, type ReadKind, runRead, startFailureText, threadCommentsIn, unreachableText } from './issues.ts';
import { openDiscussionThrough } from './discussion.ts';
import { readFields } from './fields.ts';
import { readBranchPulls } from './branch-pulls.ts';
import { searchIn } from './search.ts';
import { failedLogExcerpt } from './job-log.ts';
import { listLinks } from './links.ts';
import { githubPostMarks } from './post-marks.ts';
import { readPosts } from './posts.ts';
import { pullStandIn } from './pull-stand.ts';
import { threadHistoryIn } from './thread-history.ts';
import { transferThrough, type TransferWrite } from './transfer.ts';
import { COMMIT_FILES_MAX, COMPARE_COMMITS_MAX, commitIn, compareIn } from './pull-work.ts';
import { listPulls, PULL_LIMIT } from './pulls.ts';
import { PULL_PAGE_SIZE } from './queries.ts';
import { isUntakenJob, type RunState, rerunRefusal, runStateOf } from './run-state.ts';
import { NoAccessError, type RepoAccess, type RepoTokens } from './tokens.ts';

/** A failed job's log read, as a failure line words it: the Actions permission lets a token read it. */
const JOB_LOG_READ: ReadKind = { noun: 'failed job logs', permission: 'Actions', command: 'gh run view' };

/** A cancelled job's read before its log, as a failure line words it: the Actions permission lets a token read it. */
const JOB_READ: ReadKind = { noun: 'CI jobs', permission: 'Actions', command: 'gh api' };

/** gh's refusal of a job's log before its run has ended, even when the job itself has (T5091). */
const RUN_IN_PROGRESS = /\b(?:run|job) \d+ is still in progress\b/;

/** A CI run's read before its re-run, as a failure line words it: the Actions permission lets a token read it. */
const RUN_READ: ReadKind = { noun: 'CI runs', permission: 'Actions', command: 'gh api' };

/** What each use does with an access, as its ACCESS line words it. */
const USE_VERB: Readonly<Record<HostUse, string>> = { read: 'read with', open: 'opens issues with', write: 'writes with' };

/**
 * GitHub as an issue host (issues/host.ts): a list is pages of the two shipped issue queries, a links read pages of
 * the third, and each write one gh REST call the runner's allowlist takes (gh.ts), made with the token saved for the
 * repository's owner. An owner with no saved token, or one the store cannot read, is reached by nothing: never the
 * gh login in its place (tokens.ts). gh's own error, any secret shape in it redacted, is the reason a write failed.
 * Each text it posts (an issue's body, a comment, a replaced body) carries the made-with-teamrig footer when `stamp`
 * is on (#1102): this class is the one place every GitHub text write passes, so no command can post unstamped by
 * forgetting it. The footer's hidden marker names `team`, the team the host posts for, when given (#3673).
 */
export class GitHubIssueHost implements IssueHost {
  readonly name = 'GitHub';
  private readonly gh: GhRunner;
  private readonly tokens: RepoTokens;
  private readonly scanner: SecretScanner;
  private readonly stamp: boolean;
  private readonly team: string | undefined;

  constructor(gh: GhRunner, tokens: RepoTokens, scanner: SecretScanner, stamp: boolean, team?: string) {
    this.gh = gh;
    this.tokens = tokens;
    this.scanner = scanner;
    this.stamp = stamp;
    this.team = team;
  }

  /**
   * `body` with one footer (core/stamp.ts replaces an earlier one), or as given when the stamp is off or the footer
   * would take it past the most GitHub holds: the text matters more than the credit.
   */
  private stamped(body: string): string {
    const stamped = this.stamp ? withStampFooter(body, undefined, this.team) : body;
    return stamped.length <= MAX_COMMENT ? stamped : body;
  }

  /**
   * Reached with the repository's own saved key, else its owner's; never the gh login. The scope is what the picked
   * key covers, the repository or its owner, so a command says each key it reads with once.
   */
  async reach(repo: string, use: HostUse): Promise<HostReach> {
    const access = await this.tokens.accessFor(repo);
    if (access instanceof NoAccessError) {
      return { kind: 'unreachable', reason: access.message };
    }
    const verb = USE_VERB[use];
    return {
      kind: 'reached',
      access: `${access.scope}: ${verb} the token saved as ${access.credential}`,
      scope: access.scope,
    };
  }

  /**
   * The open issues, then those closed on or after `closedSince`. When either read fails nothing of the repository
   * is given, so its tasks are not judged on half a read.
   */
  async list(repo: string, closedSince: string): Promise<HostList> {
    const access = await this.tokens.accessFor(repo);
    if (access instanceof NoAccessError) {
      return { kind: 'failed', reason: access.message };
    }
    const open = await listIssues(this.gh, access, { repo, state: 'open', limit: ISSUE_LIMIT });
    if (open.kind === 'failed') {
      return open;
    }
    const closed = await listIssues(this.gh, access, { repo, state: 'closed', closedSince, limit: ISSUE_LIMIT });
    if (closed.kind === 'failed') {
      return closed;
    }
    return { kind: 'listed', issues: latestIssues(open.issues, closed.issues), notes: [...listNotes('open', open), ...listNotes('closed', closed)], cut: open.full };
  }

  /**
   * The open pull requests, then those changed since `since`, as the owner's saved token reads them
   * (pulls.ts). With no `since` the second read takes one page, which only dates the next read.
   */
  async pulls(repo: string, since: string | undefined): Promise<HostPulls> {
    const access = await this.tokens.accessFor(repo);
    if (access instanceof NoAccessError) {
      return { kind: 'failed', reason: access.message };
    }
    const open = await listPulls(this.gh, access, { repo, read: 'open', since: undefined, limit: PULL_LIMIT });
    if (open.kind === 'failed') {
      return open;
    }
    const changed = await listPulls(this.gh, access, { repo, read: 'changed', since, limit: since === undefined ? PULL_PAGE_SIZE : PULL_LIMIT });
    if (changed.kind === 'failed') {
      return changed;
    }
    const unreadable = open.unreadable + changed.unreadable;
    const notes = [
      ...(open.full ? [`the open pull request read reached ${PULL_LIMIT}, so it may leave some out`] : []),
      ...(since !== undefined && changed.full ? [`the changed pull request read reached ${PULL_LIMIT}, so it may leave some out`] : []),
      ...(unreadable > 0 ? [`${unreadable} item(s) gh printed did not read as pull requests and were left out`] : []),
    ];
    return { kind: 'listed', open: open.pulls, changed: changed.pulls, notes };
  }

  /**
   * The end of one failed job's log (job-log.ts), as the owner's saved token reads it; each line and
   * a failure's reason have any secret shape redacted. A `cancelled` job is read first, as gh holds back the log of a
   * run still going but not the job itself: one that ran no step is `untaken`, and any other answer goes on to the log.
   */
  async jobLog(repo: string, jobId: number, cancelled = false): Promise<HostJobLog> {
    const access = await this.tokens.accessFor(repo);
    if (access instanceof NoAccessError) {
      return { kind: 'failed', reason: access.message };
    }
    if (cancelled) {
      const job = await runRead(this.gh, access, repo, jobReadArgs(repo, jobId), JOB_READ);
      if (job.kind !== 'failed' && isUntakenJob(job.stdout)) {
        return { kind: 'untaken' };
      }
    }
    const run = await runRead(this.gh, access, repo, jobLogArgs(repo, jobId), JOB_LOG_READ);
    if (run.kind === 'failed') {
      return RUN_IN_PROGRESS.test(run.reason) ? { kind: 'running' } : { kind: 'failed', reason: this.scanner.redact(run.reason) };
    }
    const { step, lines } = failedLogExcerpt(run.stdout, (text) => this.scanner.redact(text));
    return { kind: 'read', step: step === undefined ? undefined : outsideText(step), lines: outsideText(lines.join('\n')) };
  }

  /**
   * Reads the run first (gh.ts isRunRead) and refuses, writing nothing, unless run-state.ts rerunRefusal lets it be
   * re-run: ended failed, cancelled or timed out (a passed release run re-run would publish again), started by a push,
   * pull request, merge queue or schedule, before its third attempt. Then starts its failed jobs again (gh.ts
   * isRunRerun), with the owner's saved token, which needs Actions Read and write. A run stopped by a signal may still
   * have started it, so its line says to look first; GitHub's own refusal (one too old) is the reason, any secret
   * shape redacted.
   */
  async rerunRun(repo: string, runId: number): Promise<HostRerun> {
    const access = await this.tokens.accessFor(repo);
    if (access instanceof NoAccessError) {
      return { kind: 'failed', reason: access.message };
    }
    let read: GhResult;
    try {
      read = await this.gh.run({ args: runReadArgs(repo, runId), env: access.env });
    } catch (error) {
      return { kind: 'failed', reason: startFailureText(error) };
    }
    const readEnd = read.end;
    if (readEnd.kind === 'exited' && readEnd.code !== 0 && ghFailureKind(readEnd.code, read.stderr) === 'not-visible') {
      // A team repository the token reaches answers Not Found for a wrong run id: the line names the id first.
      return { kind: 'failed', reason: this.scanner.redact(rerunFailureText(repo, runId, readEnd.code, read.stderr, access)) };
    }
    if (readEnd.kind !== 'exited' || readEnd.code !== 0) {
      return { kind: 'failed', reason: this.scanner.redact(failureText(repo, read, access, RUN_READ)) };
    }
    const state = runStateOf(read.stdout);
    if (state === undefined) {
      return { kind: 'failed', reason: `the read of run ${String(runId)} of ${repo} printed no status and conclusion; nothing was re-run` };
    }
    const refusal = rerunRefusal(repo, runId, state);
    if (refusal !== undefined) {
      return { kind: 'refused', reason: refusal };
    }
    let result: GhResult;
    try {
      result = await this.gh.run({ args: runRerunArgs(repo, runId), env: access.env });
    } catch (error) {
      return { kind: 'failed', reason: startFailureText(error) };
    }
    if (result.end.kind === 'signal') {
      return { kind: 'failed', reason: `gh was stopped (${result.end.signal}) on its way to re-run run ${String(runId)} of ${repo}: look on GitHub before a rerun` };
    }
    if (result.end.code !== 0) {
      const reason = this.scanner.redact(rerunFailureText(repo, runId, result.end.code, result.stderr, access));
      return ghFailureKind(result.end.code, result.stderr) === undefined ? this.rerunAfterOddFailure(repo, runId, state, access, reason) : { kind: 'failed', reason };
    }
    return { kind: 'done', workflow: state.workflow, event: state.event, attempt: state.attempt + 1 };
  }

  /**
   * gh failed the re-run call with no known refusal, such as `unexpected end of JSON input` when GitHub answers an
   * error with an empty body and gh hides its status (T5610): the run is read again, so a re-run GitHub started all
   * the same is done, and one it did not start says so, safe to run again since the read refuses a second re-run.
   */
  private async rerunAfterOddFailure(repo: string, runId: number, before: RunState, access: RepoAccess, reason: string): Promise<HostRerun> {
    let read: GhResult;
    try {
      read = await this.gh.run({ args: runReadArgs(repo, runId), env: access.env });
    } catch {
      return { kind: 'failed', reason: `${reason}; the run could not be read after it: look on GitHub before a rerun` };
    }
    const after = read.end.kind === 'exited' && read.end.code === 0 ? runStateOf(read.stdout) : undefined;
    if (after === undefined) {
      return { kind: 'failed', reason: `${reason}; the run could not be read after it: look on GitHub before a rerun` };
    }
    if (after.attempt > before.attempt) {
      return { kind: 'done', workflow: after.workflow, event: after.event, attempt: after.attempt };
    }
    return { kind: 'failed', reason: `${reason}; the run reads attempt ${String(after.attempt)} still, so nothing was re-run: run it again` };
  }

  /** The posts of `repo` changed since `since` (posts.ts), as the owner's saved token reads them. */
  async posts(repo: string, since: string): Promise<HostPosts> {
    const access = await this.tokens.accessFor(repo);
    if (access instanceof NoAccessError) {
      return { kind: 'failed', reason: access.message };
    }
    const read = await readPosts(this.gh, access, repo, since);
    if (read.kind === 'failed') {
      return { kind: 'failed', reason: this.scanner.redact(read.reason) };
    }
    const notes = read.unreadable > 0 ? [`${read.unreadable} item(s) gh printed did not read as comments, reviews or bodies and were left out`] : [];
    return { kind: 'read', posts: read.posts, cutAt: read.cutAt, notes };
  }

  /**
   * Opens one issue. A failure is one plain line with gh's own first error line, any secret shape in it redacted; a
   * run stopped by a signal, or one that printed no issue number, may still have opened it, so its line says to
   * look before a rerun.
   */
  async open(draft: IssueDraft): Promise<HostOpen> {
    const access = await this.tokens.accessFor(draft.repo);
    if (access instanceof NoAccessError) {
      return { kind: 'failed', reason: access.message };
    }
    // Built before the try: a text no gate passed throws here, and is not taken for gh failing to start.
    const call = issueCreateCall({ repo: draft.repo, title: openPostText(draft.title), body: this.stamped(openPostText(draft.body)), labels: draft.labels });
    let result: GhResult;
    try {
      result = await this.gh.run({ ...call, env: access.env });
    } catch (error) {
      return { kind: 'failed', reason: startFailureText(error) };
    }
    const look = `look for it on ${draft.repo} before a rerun, and set the task's ref if it is there`;
    if (result.end.kind === 'signal') {
      return { kind: 'failed', reason: `gh was stopped (${result.end.signal}) while opening the issue: ${look}` };
    }
    if (result.end.code !== 0) {
      return { kind: 'failed', reason: this.scanner.redact(plainLine(`gh api for an issue of ${draft.repo} ${exitText(result.end.code, result.stderr)}`)) };
    }
    const number = createdNumber(result.stdout);
    return number === undefined ? { kind: 'failed', reason: `gh printed no issue number: ${look}` } : { kind: 'opened', target: { repo: draft.repo, number } };
  }

  comment(target: IssueTarget, body: PostText): Promise<HostEnd> {
    return this.write(target, issueCommentCall(target, this.stamped(openPostText(body))), 'comment on');
  }

  editBody(target: IssueTarget, body: PostText): Promise<HostEnd> {
    return this.write(target, issueBodyCall(target, this.stamped(openPostText(body))), 'edit the body of');
  }

  close(target: IssueTarget, reason?: CloseReason, duplicateId?: number): Promise<HostEnd> {
    return this.write(target, { args: issueCloseArgs(target, reason, duplicateId) }, 'close');
  }

  /** The reopen of one closed issue or pull request, through its allowlisted line (gh.ts isIssueReopen). */
  readonly reopen: IssueReopen = {
    reopenIssue: (target: IssueTarget): Promise<HostEnd> => this.write(target, { args: issueReopenArgs(target) }, 'reopen'),
  };

  /**
   * A posted comment's edit (T5081), through its allowlisted lines (gh.ts isCommentRead, isCommentEdit): its id read
   * from digits or a comment's link, the comment read and kept to the thread named, its text replaced, stamped as a
   * comment is.
   */
  readonly commentEdits: CommentEdits = {
    commentId: githubCommentId,
    commentOf: (target: IssueTarget, id: string): Promise<HostPostedComment> => this.postedComment(target, id),
    editComment: (target: IssueTarget, id: string, body: PostText): Promise<HostEnd> =>
      this.write(target, commentEditCall(target.repo, id, this.stamped(openPostText(body))), `edit the comment ${id} of`, `GitHub shows no comment ${id} the access can see`),
  };

  private async postedComment(target: IssueTarget, id: string): Promise<HostPostedComment> {
    if (!isCommentIdText(id)) {
      return { kind: 'missing' };
    }
    const read = await this.read(target.repo, commentReadArgs(target.repo, id), `the comment ${id} of ${targetText(target)}`);
    if (read.kind !== 'found') {
      return read;
    }
    const posted = postedCommentIn(read.stdout, target.number);
    if (posted === 'elsewhere') {
      return { kind: 'missing' };
    }
    return posted === undefined ? { kind: 'failed', reason: `gh printed no author and text for the comment ${id}` } : { kind: 'read', author: posted.author, body: outsideText(withoutStampFooter(posted.body)) };
  }

  /**
   * Reads the one issue for its `id`: found with it, missing when GitHub answers Not Found (no such issue, or one the
   * access cannot see), else failed with gh's own line, or when the answer holds no id.
   */
  async issueId(target: IssueTarget): Promise<HostIssueId> {
    const shown = targetText(target);
    const access = await this.tokens.accessFor(target.repo);
    if (access instanceof NoAccessError) {
      return { kind: 'failed', reason: access.message };
    }
    let result: GhResult;
    try {
      result = await this.gh.run({ args: issueReadArgs(target), env: access.env });
    } catch (error) {
      return { kind: 'failed', reason: startFailureText(error) };
    }
    if (result.end.kind === 'signal') {
      return { kind: 'failed', reason: `gh was stopped (${result.end.signal}) while reading ${shown}` };
    }
    if (result.end.code !== 0) {
      return ghFailureKind(result.end.code, result.stderr) === 'not-visible'
        ? { kind: 'missing' }
        : { kind: 'failed', reason: this.scanner.redact(plainLine(`gh api to read ${shown} ${exitText(result.end.code, result.stderr)}`)) };
    }
    const id = issueIdIn(result.stdout);
    return id === undefined ? { kind: 'failed', reason: `gh printed no id for ${shown}` } : { kind: 'found', id };
  }

  /** A label here takes any name, a space too, so each is held as it is. */
  labelName(label: string): string {
    return label;
  }

  /**
   * Reads one issue or pull request through the same REST read as its id (an issue's path serves a pull request too):
   * read with its state, labels, assignees, kind and body; missing on Not Found; else failed with gh's own line, or
   * when the answer has no issue's shape.
   */
  async thread(target: IssueTarget): Promise<HostThread> {
    const shown = targetText(target);
    const read = await this.read(target.repo, issueReadArgs(target), shown);
    if (read.kind !== 'found') {
      return read;
    }
    const thread = threadIn(read.stdout);
    return thread === undefined ? { kind: 'failed', reason: `gh printed no issue for ${shown}` } : { kind: 'read', thread };
  }

  /** The whole read of a thread the stale-write check marks (T3211). */
  readonly threadReads: ThreadReads = { threadRead: (target) => this.wholeRead(target) };

  /** The name a repository goes by now: GitHub answers a read of a renamed or moved one under its new name (#1496). */
  readonly renames: RepoRenames = { repoName: (via, repo) => this.repoNameRead(via, repo) };

  /**
   * The move of one issue to another repository of its owner (transfer.ts, T7571): its reads, then the one allowlisted
   * mutation (gh.ts isIssueTransfer), whose answer names the issue's new number.
   */
  readonly transfers: IssueTransfers = {
    transferIssue: (target, toRepo) =>
      transferThrough({ read: (repo, args, what) => this.read(repo, args, what), write: (issue, args, what) => this.writeOut(issue, { args }, what) }, target, toRepo),
  };

  /**
   * One discussion opened (discussion.ts): the read of the repository's categories, then the one allowlisted mutation
   * (gh.ts isDiscussionCreate), its text stamped as an issue's is.
   */
  readonly discussions: Discussions = {
    openDiscussion: (draft) =>
      openDiscussionThrough(
        {
          read: (repo, args, what) => this.read(repo, args, what),
          write: (repo, call) => this.discussionWrite(repo, call),
          stamped: (body) => this.stamped(body),
        },
        draft,
      ),
  };

  /** The opening's write: a run stopped by a signal may still have opened it, so its line says to look before a rerun. */
  private async discussionWrite(repo: string, call: GhCall): Promise<TransferWrite> {
    const run = await this.runWriteIn(repo, call, `open a discussion in ${repo}`);
    return run.kind === 'exited' ? { kind: 'failed', reason: this.scanner.redact(discussionFailureText(repo, run.code, run.stderr, run.access)) } : run;
  }

  private async repoNameRead(via: string, repo: string): Promise<HostRepoName> {
    const read = await this.read(via, repoReadArgs(repo), `the repository ${repo}`);
    if (read.kind !== 'found') {
      return read;
    }
    const name = fullNameIn(read.stdout);
    return name === undefined ? { kind: 'failed', reason: `gh printed no repository name for ${repo}` } : { kind: 'found', name };
  }

  /**
   * Reads one issue or pull request whole (T3211): the issue read, then for a pull request its own read and one page
   * of its reviews. Missing on Not Found of the issue; a pull request whose own reads end any other way than found,
   * or have no shape, fails, as a mark without its head would let a push go unseen.
   */
  private async wholeRead(target: IssueTarget): Promise<HostThreadRead> {
    const shown = targetText(target);
    const issue = await this.read(target.repo, issueReadArgs(target), shown);
    if (issue.kind !== 'found') {
      return issue;
    }
    const fields = threadReadIn(issue.stdout);
    if (fields === undefined) {
      return { kind: 'failed', reason: `gh printed no issue for ${shown}` };
    }
    if (!fields.pull) {
      return { kind: 'read', read: { ...fields.read, pull: null } };
    }
    const pull = await this.found(target.repo, pullReadArgs(target), `pull request ${shown}`);
    if (pull.kind === 'failed') {
      return pull;
    }
    const reviews = await this.found(target.repo, reviewListArgs(target.repo, target.number), `reviews of ${shown}`);
    if (reviews.kind === 'failed') {
      return reviews;
    }
    const mark = pullMarkIn(pull.stdout, reviews.stdout);
    return mark === undefined ? { kind: 'failed', reason: `gh printed no pull request for ${shown}` } : { kind: 'read', read: { ...fields.read, pull: mark } };
  }

  /** A read that must find what it reads: Not Found is a failure too, naming `what`. */
  private async found(repo: string, args: readonly string[], what: string): Promise<{ readonly kind: 'found'; readonly stdout: string } | { readonly kind: 'failed'; readonly reason: string }> {
    const read = await this.read(repo, args, what);
    return read.kind === 'missing' ? { kind: 'failed', reason: `gh found no ${what}` } : read;
  }

  /**
   * Reads the one label: found when gh ends well, missing when GitHub answers Not Found (no such label, or a
   * repository the access cannot see, which the add would fail on anyway), else failed with gh's own line.
   */
  async labelExists(repo: string, label: string): Promise<HostLabel> {
    const read = await this.read(repo, labelReadArgs(repo, label), `the label ${JSON.stringify(label)} of ${repo}`);
    return read.kind === 'found' ? { kind: 'found' } : read;
  }

  /**
   * Reads the repository's label file raw, as it stands on the default branch: read with the labels it names; missing
   * on Not Found (no such file, or a repository the access cannot see); failed with gh's line, or with what is wrong in
   * the file. The runner allows the create of a label this read named, and of no other beside teamrig's own (gh.ts).
   */
  async labelFile(repo: string): Promise<HostLabelFile> {
    const what = `${LABEL_FILE} of ${repo}`;
    const read = await this.read(repo, labelFileReadArgs(repo), what);
    if (read.kind !== 'found') {
      return read;
    }
    try {
      return { kind: 'read', labels: parseLabelFile(read.stdout) };
    } catch (error) {
      return { kind: 'failed', reason: plainLine(`the ${what} does not parse: ${error instanceof Error ? error.message : String(error)}`) };
    }
  }

  /**
   * Reads one page of the issue's comments updated at or after `since`, oldest first (gh.ts commentsReadArgs), each
   * with its text matched for a claim line and dropped. An issue GitHub no longer shows fails the read.
   */
  async newComments(target: IssueTarget, since: number): Promise<HostComments> {
    const shown = `the new comments of ${targetText(target)}`;
    const read = await this.read(target.repo, commentsReadArgs(target, new Date(since).toISOString()), shown);
    if (read.kind === 'missing') {
      return { kind: 'failed', reason: `GitHub shows no ${targetText(target)} to read ${shown} of` };
    }
    if (read.kind === 'failed') {
      return read;
    }
    const comments = readCommentsIn(read.stdout);
    return comments === undefined ? { kind: 'failed', reason: `gh printed no comment list for ${shown}` } : { kind: 'read', comments };
  }

  /** The comments of a thread with their text (tracker.comment-reads), read as threadComments reads them. */
  readonly commentReads: CommentReads = { threadComments: (target) => this.threadComments(target) };

  /**
   * Reads the thread's first page of comments, oldest first: the claim pass's own command line, from the first moment
   * a comment can have, so no new line is allowed to gh. A full page says the thread may hold more.
   */
  private async threadComments(target: IssueTarget): Promise<HostThreadComments> {
    const shown = `the comments of ${targetText(target)}`;
    const read = await this.read(target.repo, commentsReadArgs(target, new Date(0).toISOString()), shown);
    if (read.kind !== 'found') {
      return read;
    }
    const got = threadCommentsIn(read.stdout);
    return got === undefined
      ? { kind: 'failed', reason: `gh printed no comment list for ${shown}` }
      : { kind: 'read', comments: got.comments, more: got.listed >= COMMENTS_PAGE };
  }

  /** Who labelled a thread and when its own text changed (tracker.accept-label), for a held text a label clears. */
  readonly histories: ThreadHistoryReads = { threadHistory: (target) => this.threadHistory(target) };

  /**
   * Reads a thread's label history (thread-history.ts): read, missing when GitHub answers Not Found or null, else failed
   * with gh's own line or when the answer is off its shape, so a text stays held on any answer but a whole one.
   */
  private async threadHistory(target: IssueTarget): Promise<HostThreadHistory> {
    const shown = targetText(target);
    const read = await this.read(target.repo, threadHistoryArgs(target), `who labelled ${shown}`);
    if (read.kind !== 'found') {
      return read;
    }
    const answer = threadHistoryIn(read.stdout);
    return answer.kind === 'unreadable' ? { kind: 'failed', reason: `gh printed no label history for ${shown}` } : answer;
  }

  /** Its posts marked for the response clock (tracker.clocks): the team's by its logins or the tie to the repository. */
  readonly clocks: PostMarks = githubPostMarks;

  /** The pull requests a repository's branches head (codehost.branch-pulls), read as branch-pulls.ts reads them with the access of `repo`. */
  readonly headPulls: BranchPullRead = { branchPulls: (repo, branches) => this.branchPulls(repo, branches) };

  private async branchPulls(repo: string, branches: readonly string[]): Promise<HostBranchPulls> {
    const access = await this.tokens.accessFor(repo);
    return access instanceof NoAccessError ? { kind: 'failed', reason: access.message } : readBranchPulls(this.gh, access, repo, branches);
  }

  /** The changed files of a pull request (codehost.pull-files), read as pullFiles reads them. */
  readonly changedFiles: PullFileRead = { pullFiles: (target) => this.pullFiles(target) };

  /**
   * Reads one page of the pull request's changed files (gh.ts pullFilesArgs) and keeps their paths. An issue that is
   * no pull request, or one GitHub does not show, fails the read.
   */
  private async pullFiles(target: IssueTarget): Promise<HostPullFiles> {
    const shown = `the changed files of ${targetText(target)}`;
    const read = await this.read(target.repo, pullFilesArgs(target), shown);
    if (read.kind === 'missing') {
      return { kind: 'failed', reason: `GitHub shows no pull request ${targetText(target)}: it is an issue, or one this access cannot see` };
    }
    if (read.kind === 'failed') {
      return read;
    }
    const files = readPullFilesIn(read.stdout);
    return files === undefined ? { kind: 'failed', reason: `gh printed no file list for ${shown}` } : { kind: 'read', ...files, perRead: PULL_FILES_PAGE };
  }

  /**
   * Reads whether the login may be assigned, as GitHub spells it. GitHub's assignee check matches a login's case
   * exactly (`octocat` is Not Found where `OctoCat` is the user), while teamrig keeps logins in lowercase, so the user
   * is read first for its login as GitHub keeps it. Found with that login when gh ends well; missing when GitHub answers
   * Not Found (no such user, not a person with access, an organisation, or a repository the access cannot see); else
   * failed with gh's own line.
   */
  async assigneeExists(repo: string, login: string): Promise<HostAssignee> {
    const user = await this.spelledLogin(repo, login);
    if (user.kind !== 'found') {
      return user;
    }
    const read = await this.read(repo, assigneeReadArgs(repo, user.login), `whether ${user.login} may be assigned in ${repo}`);
    return read.kind === 'found' ? user : read;
  }

  /**
   * Reads the user the token for `repo` belongs to (`gh api user`), for its login as GitHub spells it; failed with
   * gh's own line, as for a token that is no user's (an app's), or when the answer holds no login. Only the login is kept.
   */
  async viewer(repo: string): Promise<HostViewer> {
    const what = 'the GitHub user the token belongs to';
    const read = await this.read(repo, viewerReadArgs(), what);
    if (read.kind === 'missing') {
      return { kind: 'failed', reason: 'GitHub shows no user the token belongs to' };
    }
    if (read.kind === 'failed') {
      return read;
    }
    const login = loginIn(read.stdout);
    return login === undefined ? { kind: 'failed', reason: `gh printed no login for ${what}` } : { kind: 'found', login };
  }

  /**
   * Reads whether the login may be assigned to the one issue or pull request, as GitHub spells it (as assigneeExists
   * does): GitHub takes one with access to the repository, and also one who took part in the item. Found with that
   * login when gh ends well; missing when GitHub answers Not Found; else failed with gh's own line.
   */
  async assignableOn(target: IssueTarget, login: string): Promise<HostAssignee> {
    const user = await this.spelledLogin(target.repo, login);
    if (user.kind !== 'found') {
      return user;
    }
    const read = await this.read(target.repo, issueAssigneeReadArgs(target, user.login), `whether ${user.login} may be assigned to ${targetText(target)}`);
    return read.kind === 'found' ? user : read;
  }

  /**
   * Reads the one issue or pull request for the names of its labels: read with them, missing when GitHub answers Not
   * Found, else failed with gh's own line, or when the answer holds no label list.
   */
  async issueLabels(target: IssueTarget): Promise<HostIssueLabels> {
    const shown = targetText(target);
    const read = await this.read(target.repo, issueReadArgs(target), `the labels of ${shown}`);
    if (read.kind !== 'found') {
      return read;
    }
    const labels = labelNamesIn(read.stdout);
    return labels === undefined ? { kind: 'failed', reason: `gh printed no label list for ${shown}` } : { kind: 'read', labels };
  }

  /**
   * The user `login` names, with the login as GitHub keeps its case: GitHub's assignee checks match that case only,
   * while teamrig keeps logins in lowercase. Missing when GitHub has no such user.
   */
  private async spelledLogin(repo: string, login: string): Promise<HostAssignee> {
    if (!isLogin(login)) {
      return { kind: 'failed', reason: `${JSON.stringify(login)} is no GitHub login` };
    }
    const user = await this.read(repo, userReadArgs(login), `the GitHub user ${login}`);
    if (user.kind !== 'found') {
      return user;
    }
    const spelled = loginIn(user.stdout);
    if (spelled === undefined || spelled.toLowerCase() !== login.toLowerCase()) {
      return { kind: 'failed', reason: `gh printed no login ${login} for the GitHub user ${login}` };
    }
    return { kind: 'found', login: spelled };
  }

  /** One read of `what` in `repo`: found with what gh printed when it ends well, missing on Not Found, else failed with gh's own line. */
  private async read(repo: string, args: readonly string[], what: string): Promise<HostRead> {
    const access = await this.tokens.accessFor(repo);
    if (access instanceof NoAccessError) {
      return { kind: 'failed', reason: access.message };
    }
    let result: GhResult;
    try {
      result = await this.gh.run({ args, env: access.env });
    } catch (error) {
      return { kind: 'failed', reason: startFailureText(error) };
    }
    if (result.end.kind === 'signal') {
      return { kind: 'failed', reason: `gh was stopped (${result.end.signal}) while reading ${what}` };
    }
    if (result.end.code === 0) {
      return { kind: 'found', stdout: result.stdout };
    }
    if (ghFailureKind(result.end.code, result.stderr) === 'not-visible') {
      return { kind: 'missing' };
    }
    return { kind: 'failed', reason: this.scanner.redact(plainLine(`gh api to read ${what} ${exitText(result.end.code, result.stderr)}`)) };
  }

  /**
   * Makes the label in the repository. A run stopped by a signal may still have made it, which the next run's read
   * finds; a refused access says how to give it the write.
   */
  async createLabel(repo: string, label: LabelPost): Promise<HostEnd> {
    const spec = { name: openPostText(label.name), color: label.color, description: openPostText(label.description) };
    const shown = `the label ${JSON.stringify(spec.name)} in ${repo}`;
    const access = await this.tokens.accessFor(repo);
    if (access instanceof NoAccessError) {
      return { kind: 'failed', reason: access.message };
    }
    let result: GhResult;
    try {
      result = await this.gh.run({ args: labelCreateArgs(repo, spec), env: access.env });
    } catch (error) {
      return { kind: 'failed', reason: startFailureText(error) };
    }
    if (result.end.kind === 'signal') {
      return { kind: 'failed', reason: `gh was stopped (${result.end.signal}) while making ${shown}` };
    }
    if (result.end.code !== 0) {
      return { kind: 'failed', reason: this.scanner.redact(plainLine(`gh api to make ${shown} ${exitText(result.end.code, result.stderr)}`)) };
    }
    return { kind: 'done' };
  }

  addLabels(target: IssueTarget, labels: readonly string[]): Promise<HostEnd> {
    return this.write(target, { args: issueLabelAddArgs(target, labels) }, 'label');
  }

  /** Takes the label off; Not Found here means the issue does not carry it (or is not there), which the reason says. */
  removeLabel(target: IssueTarget, label: string): Promise<HostEnd> {
    const shown = JSON.stringify(label);
    return this.write(target, { args: issueLabelRemoveArgs(target, label) }, `take ${shown} off`, `${targetText(target)} does not carry the label ${shown}, or is not there`);
  }

  /** Every issue of the repository with its links, read with the same access as a list. */
  async links(repo: string): Promise<HostLinks> {
    const access = await this.tokens.accessFor(repo);
    return access instanceof NoAccessError ? { kind: 'failed', reason: access.message } : listLinks(this.gh, access, repo);
  }

  addSubIssue(parent: IssueTarget, childId: number): Promise<LinkEnd> {
    return this.linkWrite(parent, { args: subIssueAddArgs(parent, childId) }, 'add a sub-issue to');
  }

  removeSubIssue(parent: IssueTarget, childId: number): Promise<LinkEnd> {
    return this.linkWrite(parent, { args: subIssueRemoveArgs(parent, childId) }, 'take a sub-issue off');
  }

  addBlockedBy(target: IssueTarget, blockerId: number): Promise<LinkEnd> {
    return this.linkWrite(target, { args: blockedByAddArgs(target, blockerId) }, 'add a blocker to');
  }

  assign(target: IssueTarget, logins: readonly string[]): Promise<HostEnd> {
    return this.write(target, { args: issueAssignArgs(target, logins) }, 'assign');
  }

  /**
   * Probes each of WATCH_PATHS with the tag `marks` holds for it (gh.ts isWatchProbe), each mark keyed by its path.
   * Changed when any answer changed, the new tags in the marks it gives (a path that failed keeps its old tag, so it
   * reads as changed again later); failed when none changed and one failed, with that line, any secret shape
   * redacted; else unchanged. GitHub answers an unchanged probe 304, which does not count against the rate limit.
   */
  /**
   * Issue fields and types: a read of the shipped fields query with the same access as a list, and each write one
   * field's value or the type of one issue (gh.ts isFieldValueSet, isIssueTypeSet).
   */
  readonly fields: IssueFields = {
    read: async (repo: string): Promise<HostFieldRead> => {
      const access = await this.tokens.accessFor(repo);
      return access instanceof NoAccessError ? { kind: 'failed', reason: access.message } : readFields(this.gh, access, repo);
    },
    setField: (target: IssueTarget, field: HostField, value: FieldValue): Promise<HostEnd> =>
      this.write(target, { args: fieldValueSetArgs(target, field.id, value) }, `set the field ${JSON.stringify(field.name)} of`),
    setType: (target: IssueTarget, type: string): Promise<HostEnd> => this.write(target, { args: issueTypeSetArgs(target, type) }, 'set the type of'),
  };

  /**
   * A search of one repository: one page of GitHub's issue search per kind through its allowlisted read (gh.ts
   * isIssueSearch), with the repository's own access. GitHub searches one kind at a time, so both kinds are the
   * issues' page then the pull requests', and the first failure fails the whole. The words go as quoted terms
   * (gh.ts searchTerms), so GitHub reads none as its own syntax; words naming another repository, owner or user, or
   * holding nothing but double quotes, are refused unsent.
   */
  readonly search: IssueSearch = {
    searchIssues: async (repo: string, query: IssueQuery): Promise<HostSearch> => {
      if (widensSearch(query.words)) {
        return { kind: 'failed', reason: 'a search stays in its repository: its words may not name a repo:, org:, user: or owner: qualifier' };
      }
      if (searchTerms(query.words) === '') {
        return { kind: 'failed', reason: 'the words hold nothing to look for once their double quotes are dropped' };
      }
      const kinds: readonly SearchKind[] = query.kind === 'all' ? ['issue', 'pull'] : [query.kind];
      const issues: FoundIssue[] = [];
      let more = false;
      for (const kind of kinds) {
        const page = await this.searchPage(repo, { ...query, kind });
        if (page.kind === 'failed') {
          return page;
        }
        issues.push(...page.issues);
        more ||= page.more;
      }
      return { kind: 'found', issues, more };
    },
  };

  /** One page of one kind's search of `repo` (search). */
  private async searchPage(repo: string, query: Omit<IssueQuery, 'kind'> & { readonly kind: SearchKind }): Promise<HostSearch> {
    const read = await this.read(repo, issueSearchArgs(repo, query), `the issues of ${repo}`);
    if (read.kind !== 'found') {
      return read.kind === 'missing' ? { kind: 'failed', reason: `GitHub shows no repository ${repo} to search, or the access may not see it` } : read;
    }
    const page = searchIn(repo, read.stdout);
    return page === undefined ? { kind: 'failed', reason: `gh printed no search answer for ${repo}` } : { kind: 'found', ...page };
  }

  async watch(repo: string, marks: WatchMarks): Promise<HostWatch> {
    const access = await this.tokens.accessFor(repo);
    if (access instanceof NoAccessError) {
      return { kind: 'failed', reason: access.message };
    }
    const next = new Map(marks);
    let changed = false;
    let failure: string | undefined;
    for (const path of WATCH_PATHS) {
      const answer = await this.probe(repo, path, marks.get(path), access.env);
      if (answer.kind === 'changed') {
        changed = true;
        if (answer.tag === undefined) {
          next.delete(path);
        } else {
          next.set(path, answer.tag);
        }
      } else if (answer.kind === 'failed') {
        failure ??= `${repo} ${path.slice(0, path.indexOf('?'))}: ${answer.reason}`;
      }
    }
    if (changed) {
      return { kind: 'changed', marks: next };
    }
    return failure === undefined ? { kind: 'unchanged' } : { kind: 'failed', reason: this.scanner.redact(failure) };
  }

  private async probe(repo: string, path: WatchPath, tag: string | undefined, env: Env): Promise<ProbeAnswer> {
    try {
      return probeAnswerOf(await this.gh.run({ args: watchProbeArgs(repo, path, tag), env }));
    } catch (error) {
      return { kind: 'failed', reason: startFailureText(error) };
    }
  }

  unassign(target: IssueTarget, login: string): Promise<HostEnd> {
    return this.write(target, { args: issueUnassignArgs(target, login) }, `take ${login} off the assignees of`);
  }

  /**
   * Reads where one pull request stands (pull-stand.ts), for `pr approve` and `pr merge` (T4817): read, missing when
   * GitHub answers Not Found or null, else failed with gh's own line or when the answer has no pull request's shape.
   */
  async pullStand(target: IssueTarget): Promise<HostPullStand> {
    const shown = targetText(target);
    const read = await this.read(target.repo, pullStandArgs(target), `where ${shown} stands`);
    if (read.kind !== 'found') {
      return read;
    }
    const answer = pullStandIn(read.stdout);
    return answer.kind === 'unreadable' ? { kind: 'failed', reason: `gh printed no pull request for ${shown}` } : answer;
  }

  /**
   * The commits `head` carries over `base` (T5117): the compare's list, then each commit read for its files' patches.
   * Partial when GitHub lists fewer commits than the head carries, more than COMPARE_COMMITS_MAX, or a commit at
   * COMMIT_FILES_MAX files; missing on Not Found; failed on any other end or an answer off its shape.
   */
  async pullWork(target: IssueTarget, base: string, head: string): Promise<HostPullWork> {
    const shown = `${head.slice(0, 9)} over ${base} in ${target.repo}`;
    if (!BASE_BRANCH.test(base)) {
      return { kind: 'partial', reason: `the branch name ${base} is not one a compare read takes` };
    }
    const read = await this.read(target.repo, pullCompareArgs(target.repo, base, head), `the commits of ${shown}`);
    if (read.kind !== 'found') {
      return read;
    }
    const compare = compareIn(read.stdout);
    if (compare === undefined) {
      return { kind: 'failed', reason: `gh printed no compare for ${shown}` };
    }
    if (compare.total > compare.shas.length || compare.total > COMPARE_COMMITS_MAX) {
      return { kind: 'partial', reason: `${shown} carries ${String(compare.total)} commits, more than one landing compares (${String(Math.min(compare.shas.length, COMPARE_COMMITS_MAX))})` };
    }
    const commits: HostCommit[] = [];
    for (const sha of compare.shas) {
      const one = await this.read(target.repo, commitReadArgs(target.repo, sha), `the commit ${sha.slice(0, 9)} of ${target.repo}`);
      if (one.kind !== 'found') {
        return one.kind === 'missing' ? { kind: 'failed', reason: `GitHub listed the commit ${sha.slice(0, 9)} of ${shown} but no longer shows it` } : one;
      }
      const answer = commitIn(one.stdout);
      if (answer.kind === 'unreadable') {
        return { kind: 'failed', reason: `gh printed no commit ${sha.slice(0, 9)} of ${target.repo}` };
      }
      if (answer.kind === 'odd-path') {
        return { kind: 'partial', reason: `the commit ${sha.slice(0, 9)} names a file by a path with a control or format character, or longer than ${String(PULL_PATH_MAX)} characters` };
      }
      const { commit } = answer;
      if (commit.files.length >= COMMIT_FILES_MAX) {
        return { kind: 'partial', reason: `the commit ${sha.slice(0, 9)} changes ${String(COMMIT_FILES_MAX)} files or more, more than GitHub lists in one read` };
      }
      commits.push(commit);
    }
    return { kind: 'read', commits };
  }

  /** Approves the pull request at `head` (a full sha), with gh.ts approvalBody as the review's text. */
  approvePull(target: IssueTarget, head: string): Promise<HostEnd> {
    return this.write(target, { args: pullApproveArgs(target, head) }, 'approve');
  }

  /**
   * Lands the pull request as `pull` read it, pinned to its head: enqueued where the repository has a merge queue,
   * else merged by rebase. GitHub refuses either when the head moved since the read, and keeps its own required checks.
   */
  async landPull(target: IssueTarget, pull: PullStand): Promise<HostLanding> {
    const queue = pull.mergeQueue;
    const args = queue ? pullEnqueueArgs(pull.id, pull.head) : pullMergeArgs(target, pull.head);
    const end = await this.write(target, { args }, queue ? 'add to the merge queue' : 'merge');
    return end.kind === 'failed' ? end : { kind: queue ? 'enqueued' : 'merged' };
  }

  /** One write; `missing`, when given, says what a Not Found means for it in place of the issue not being there. */
  private async write(target: IssueTarget, call: GhCall, what: string, missing?: string): Promise<HostEnd> {
    const run = await this.runWrite(target, call, what);
    if (run.kind === 'done') {
      return { kind: 'done' };
    }
    if (run.kind === 'failed') {
      return run;
    }
    const notThere = missing !== undefined && ghFailureKind(run.code, run.stderr) === 'not-visible';
    return { kind: 'failed', reason: notThere ? missing : this.scanner.redact(writeFailureText(target, what, run.code, run.stderr, run.access)) };
  }

  /** One link added: refused when GitHub turns down that link alone as a cycle, so the run may add the next one (T6160). */
  private async linkWrite(target: IssueTarget, call: GhCall, what: string): Promise<LinkEnd> {
    const run = await this.runWrite(target, call, what);
    if (run.kind === 'done') {
      return { kind: 'done' };
    }
    if (run.kind === 'failed') {
      return run;
    }
    return LINK_CYCLE.test(run.stderr)
      ? { kind: 'refused', reason: 'GitHub refuses it as a cycle: the issues are already linked the other way round, directly or through others' }
      : { kind: 'failed', reason: this.scanner.redact(writeFailureText(target, what, run.code, run.stderr, run.access)) };
  }

  /** One write that keeps what gh printed on success, for a write whose answer the caller reads. */
  private async writeOut(target: IssueTarget, call: GhCall, what: string): Promise<TransferWrite> {
    const run = await this.runWrite(target, call, what);
    if (run.kind === 'exited') {
      return { kind: 'failed', reason: this.scanner.redact(writeFailureText(target, what, run.code, run.stderr, run.access)) };
    }
    return run;
  }

  /** One write's gh run: done with what gh printed, failed before or while gh ran, or exited non-zero with what it printed, for the caller to read. */
  private runWrite(target: IssueTarget, call: GhCall, what: string): Promise<WriteRun> {
    return this.runWriteIn(target.repo, call, `${what} ${targetText(target)}`);
  }

  /** One write's gh run in `repo`; `doing` words the whole act, for a run stopped on its way. */
  private async runWriteIn(repo: string, call: GhCall, doing: string): Promise<WriteRun> {
    const access = await this.tokens.accessFor(repo);
    if (access instanceof NoAccessError) {
      return { kind: 'failed', reason: access.message };
    }
    let result: GhResult;
    try {
      result = await this.gh.run({ ...call, env: access.env });
    } catch (error) {
      return { kind: 'failed', reason: startFailureText(error) };
    }
    if (result.end.kind === 'signal') {
      return { kind: 'failed', reason: `gh was stopped (${result.end.signal}) on its way to ${doing}: look on GitHub before a rerun` };
    }
    return result.end.code === 0 ? { kind: 'done', stdout: result.stdout } : { kind: 'exited', code: result.end.code, stderr: result.stderr, access };
  }
}

/** A write's gh run as `runWrite` ends it: done with its stdout, failed, or exited non-zero with its stderr and the access it ran with. */
type WriteRun = TransferWrite | { readonly kind: 'exited'; readonly code: number; readonly stderr: string; readonly access: RepoAccess };

/**
 * GitHub's answer (HTTP 422) to a blocked-by or sub-issue link that would close a loop, as gh prints it: "this
 * dependency would create a cycle where the target is already blocked by the source".
 */
const LINK_CYCLE = /would create a cycle/iu;

/**
 * What a reader of the sync should know about one list: it may be cut short, hold issues with no history, or gh printed
 * items it could not read.
 */
function listNotes(state: IssueState, list: Extract<IssueList, { kind: 'listed' }>): string[] {
  return [
    ...(list.full ? [`the ${state} list reached ${ISSUE_LIMIT} issues, so it may leave some out`] : []),
    ...(list.historyCut > 0 ? [`GitHub gave only part of the label and title history of ${list.historyCut} ${state} issue(s), so they were read as ones with none`] : []),
    ...(list.unreadable > 0 ? [`${list.unreadable} ${state} item(s) gh printed did not read as issues and were left out`] : []),
  ];
}

/** Why a write failed, with the fix when it is a known one: a refused token, a missing permission, an issue not there. */
export function writeFailureText(target: IssueTarget, what: string, code: number, stderr: string, access: RepoAccess): string {
  const shown = targetText(target);
  const token = `the token saved as ${access.credential}`;
  switch (ghFailureKind(code, stderr)) {
    case 'unreachable':
      return unreachableText(token);
    case 'no-login':
      return `GitHub refused ${token} (expired or revoked?): create a new one and save it again with: ${access.save}`;
    case 'no-permission':
      return `${token} may not ${what} ${shown}: on GitHub, edit that token and set Issues and Pull requests to Read and write; its text stays the same, so nothing needs saving again`;
    case 'not-visible':
      return `${shown} is not there for ${token}: check the number, and that the token reaches ${target.repo}`;
    case undefined:
      return plainLine(`gh api to ${what} ${shown} ${exitText(code, stderr)}`);
  }
}

/** Why a discussion's opening failed, with the fix when it is a known one: a refused token, a missing Discussions write, no such repository. */
export function discussionFailureText(repo: string, code: number, stderr: string, access: RepoAccess): string {
  const token = `the token saved as ${access.credential}`;
  switch (ghFailureKind(code, stderr)) {
    case 'unreachable':
      return unreachableText(token);
    case 'no-login':
      return `GitHub refused ${token} (expired or revoked?): create a new one and save it again with: ${access.save}`;
    case 'no-permission':
      return `${token} may not open a discussion in ${repo}: on GitHub, edit that token and set Discussions to Read and write; its text stays the same, so nothing needs saving again`;
    case 'not-visible':
      return `${repo} is not there for ${token}: check its name, and that the token reaches it`;
    case undefined:
      return plainLine(`gh api to open a discussion in ${repo} ${exitText(code, stderr)}`);
  }
}

/** Why a run's re-run failed, with the fix when it is a known one: a refused token, a missing Actions write, no such run. */
export function rerunFailureText(repo: string, runId: number, code: number, stderr: string, access: RepoAccess): string {
  const shown = `run ${String(runId)} of ${repo}`;
  const token = `the token saved as ${access.credential}`;
  switch (ghFailureKind(code, stderr)) {
    case 'unreachable':
      return unreachableText(token);
    case 'no-login':
      return `GitHub refused ${token} (expired or revoked?): create a new one and save it again with: ${access.save}`;
    case 'no-permission':
      return `${token} may not re-run ${shown}: on GitHub, edit that token and set Actions to Read and write; its text stays the same, so nothing needs saving again`;
    case 'not-visible':
      return `${shown} is not there for ${token}: check the run id (the number after /runs/ in its address), and that the token reaches ${repo}`;
    case undefined:
      return plainLine(`gh api to re-run ${shown} ${exitText(code, stderr)}`);
  }
}

/** What one read gave: found with what gh printed, missing on Not Found, or failed with the reason. */
type HostRead = { readonly kind: 'found'; readonly stdout: string } | { readonly kind: 'missing' } | { readonly kind: 'failed'; readonly reason: string };

/** A comment's link as GitHub shows one: an issue's or a pull request's page, ending `#issuecomment-<id>`. */
const COMMENT_LINK = /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/(?:issues|pull)\/[1-9][0-9]*#issuecomment-([1-9][0-9]{0,18})$/u;

/** The comment id `text` names: its digits, or a GitHub comment link; undefined for anything else. */
export function githubCommentId(text: string): string | undefined {
  const trimmed = text.trim();
  return isCommentIdText(trimmed) ? trimmed : COMMENT_LINK.exec(trimmed)?.[1];
}

/**
 * The author and text of a comment as `gh api repos/<o>/<n>/issues/comments/<id>` prints it; `elsewhere` when its
 * `issue_url` is no thread numbered `number` (a comment of another issue), else undefined when it lacks one of them.
 */
export function postedCommentIn(stdout: string, number: number): { readonly author: string; readonly body: string } | 'elsewhere' | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) {
    return undefined;
  }
  const { body, user } = parsed;
  const issueUrl = parsed['issue_url'];
  const login = isRecord(user) ? user['login'] : undefined;
  if (typeof body !== 'string' || typeof issueUrl !== 'string' || typeof login !== 'string' || !isLogin(login)) {
    return undefined;
  }
  return issueUrl.endsWith(`/issues/${number}`) ? { author: login, body } : 'elsewhere';
}

/** The `login` of a user as `gh api users/<login>` prints it, when it has a login's shape; else undefined. */
export function loginIn(stdout: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || !('login' in parsed)) {
    return undefined;
  }
  const { login } = parsed;
  return typeof login === 'string' && isLogin(login) ? login : undefined;
}

/** An issue or pull request as GitHub prints it, its texts not yet held. */
type PrintedThread = Omit<IssueThread, 'title' | 'body'> & { readonly title?: string; readonly body: string };

/** Who opened a printed issue; undefined when any part is missing, so half an answer never reads as one of the team. */
function openerIn(printed: Readonly<Record<string, unknown>>): IssueComment | undefined {
  const { user, author_association: authorAssociation, created_at: at } = printed;
  if (!isRecord(user) || typeof authorAssociation !== 'string' || typeof at !== 'string') {
    return undefined;
  }
  const { login, type } = user;
  return typeof login === 'string' && typeof type === 'string' ? { at, login, authorAssociation, authorKind: type } : undefined;
}

/**
 * An issue or pull request as GitHub's REST API prints it (`state` open or closed, `labels` of names, `assignees` of
 * logins, a `pull_request` field on a pull request only, `body` null when empty, its `title` and its opener), else
 * undefined.
 */
function printedThreadIn(stdout: string): PrintedThread | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) {
    return undefined;
  }
  const { state, labels, assignees, body, title } = parsed;
  const names = namesIn(labels, 'name');
  const logins = namesIn(assignees, 'login');
  if ((state !== 'open' && state !== 'closed') || names === undefined || logins === undefined || (body !== null && body !== undefined && typeof body !== 'string')) {
    return undefined;
  }
  const pull = parsed['pull_request'];
  const opener = openerIn(parsed);
  return {
    state,
    labels: names,
    assignees: logins,
    pull: pull !== undefined && pull !== null,
    body: body ?? '',
    ...(typeof title === 'string' ? { title } : {}),
    ...(opener === undefined ? {} : { opener }),
  };
}

/** What printedThreadIn reads, its title and body held as the outside texts they are. */
export function threadIn(stdout: string): IssueThread | undefined {
  const printed = printedThreadIn(stdout);
  if (printed === undefined) {
    return undefined;
  }
  const { title, body, ...rest } = printed;
  return { ...rest, body: outsideText(body), ...(title === undefined ? {} : { title: outsideText(title) }) };
}

/**
 * An issue or pull request as GitHub's REST API prints it, with what printedThreadIn reads and its `title` and `comments`
 * (the count), its texts held, for the stale-write check's mark; `pull` says whether the pull request's own reads must follow.
 */
export function threadReadIn(stdout: string): { readonly read: Omit<ThreadRead, 'pull'>; readonly pull: boolean } | undefined {
  const thread = printedThreadIn(stdout);
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (thread === undefined || !isRecord(parsed)) {
    return undefined;
  }
  const { title, comments } = parsed;
  if (typeof title !== 'string' || !isCount(comments)) {
    return undefined;
  }
  const { state, labels, assignees, body, pull } = thread;
  return { read: { state, title: outsideText(title), body: outsideText(body), labels, assignees, comments }, pull };
}

/**
 * A pull request's mark from its REST read (`head.sha`, `base.ref`, `commits`, `review_comments`) and one page of
 * its reviews (a list, counted; past one page the count stays at the page, while the head and comment counts still
 * move), else undefined.
 */
export function pullMarkIn(pullStdout: string, reviewsStdout: string): PullMark | undefined {
  let pull: unknown;
  let reviews: unknown;
  try {
    pull = JSON.parse(pullStdout);
    reviews = JSON.parse(reviewsStdout);
  } catch {
    return undefined;
  }
  if (!isRecord(pull) || !Array.isArray(reviews)) {
    return undefined;
  }
  const { head, base, commits } = pull;
  const reviewComments = pull['review_comments'];
  const sha: unknown = isRecord(head) ? head['sha'] : undefined;
  const ref: unknown = isRecord(base) ? base['ref'] : undefined;
  if (typeof sha !== 'string' || typeof ref !== 'string' || !isCount(commits) || !isCount(reviewComments)) {
    return undefined;
  }
  return { head: sha, base: ref, commits, reviews: reviews.length, reviewComments };
}

/** A count GitHub prints: a whole number, zero or more. */
function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** The string `key` of each record of a REST list, or undefined when it is no list or one item has none. */
function namesIn(list: unknown, key: string): string[] | undefined {
  if (!Array.isArray(list)) {
    return undefined;
  }
  const names: string[] = [];
  for (const item of list) {
    const name: unknown = isRecord(item) ? item[key] : undefined;
    if (typeof name !== 'string') {
      return undefined;
    }
    names.push(name);
  }
  return names;
}

/** The `full_name` of a repository as GitHub's REST API prints it, when it is a repository name, else undefined. */
export function fullNameIn(stdout: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) {
    return undefined;
  }
  const name = parsed['full_name'];
  return typeof name === 'string' && isRepoName(name) ? name : undefined;
}

/** The `id` of an issue as GitHub's REST API prints it: a positive safe integer, else undefined. */
export function issueIdIn(stdout: string): number | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || !('id' in parsed)) {
    return undefined;
  }
  const { id } = parsed;
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/**
 * The names of the labels of an issue as GitHub's REST API prints it: its `labels` list, each an object with a
 * `name` string. Undefined when the answer holds no such list.
 */
export function labelNamesIn(stdout: string): string[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || !('labels' in parsed)) {
    return undefined;
  }
  const list: unknown = parsed.labels;
  if (!Array.isArray(list)) {
    return undefined;
  }
  const items: readonly unknown[] = list;
  const names: string[] = [];
  for (const label of items) {
    if (typeof label !== 'object' || label === null || !('name' in label) || typeof label.name !== 'string') {
      return undefined;
    }
    names.push(label.name);
  }
  return names;
}
