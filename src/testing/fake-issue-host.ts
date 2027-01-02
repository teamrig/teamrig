import { targetText, type CloseReason, type DiscussionDraft, type Discussions, type HostDiscussion, type HostAssignee, type HostComments, type HostRepoName, type RepoRenames, type HostEnd, type HostIssueId, type HostIssueLabels, type HostJobLog, type HostLabel, type HostLabelFile, type HostLinks, type HostList, type HostLanding, type HostOpen, type HostPullFiles, type HostPulls, type HostPullStand, type HostPullWork, type HostReach, type HostRerun, type HostSearch, type HostThread, type HostThreadRead, type HostUse, type HostViewer, type HostWatch, type CommentEdits, type CommentReads, type HostPostedComment, type HostThreadComments, type HostThreadHistory, type ThreadHistory, type ThreadHistoryReads, type IssueDraft, type IssueHost, type IssueQuery, type IssueReopen, type IssueSearch, type IssueTarget, type IssueTransfers, type HostTransfer, type LabelNaming, type ThreadReads, type LabelPost, type LabelSpec, type LinkEnd, type PostMark, type PostMarks, type PullFileRead, type PullStand, type WatchMarks } from '../issues/host.ts';
import type { FieldValue, HostField, HostFieldRead, IssueFields } from '../issues/fields.ts';
import type { HostIssue, IssueComment, IssueThread, LinkedIssue, ThreadComment } from '../issues/issue.ts';
import { outsideText } from '../outside-text/outside-text.ts';
import { openPostText, type PostText } from '../outside-text/post-text.ts';
import { isInsideAuthor, isOurAuthor } from '../sync/trust.ts';
import type { HostPost, HostPosts } from '../issues/post.ts';
import type { HostPull } from '../issues/pull.ts';
import type { ScopeRequest } from '../sync/scope.ts';
import type { PullMark, ThreadRead } from '../issues/thread-read.ts';
import type { WrittenDiscussion, WrittenDraft } from './open-post-gate.ts';

/** The login a fake host's access, and FakeGh's token, belong to until a test says otherwise: the account the sync runs as. */
export const FAKE_VIEWER = 'sync-bot';

/** A thread as a test gives it, its title and body plain; the fake holds them as it is read, as a connector does. */
type GivenThread = Omit<IssueThread, 'title' | 'body'> & { readonly title?: string; readonly body: string };

/** An issue as the fake reads one a test did not give: open, with no labels, assignees or body. */
const BLANK_THREAD: GivenThread = { state: 'open', labels: [], assignees: [], pull: false, body: '' };

function heldThread({ title, body, ...rest }: GivenThread): IssueThread {
  return { ...rest, body: outsideText(body), ...(title === undefined ? {} : { title: outsideText(title) }) };
}

/** A whole read as a test gives it, its title and body plain; the fake holds them as it is read. */
export type GivenRead = Omit<ThreadRead, 'title' | 'body'> & { readonly title: string; readonly body: string };

/** `given` as a connector hands it on: its title and body held. */
export function heldRead(given: GivenRead): ThreadRead {
  return { ...given, title: outsideText(given.title), body: outsideText(given.body) };
}

/** A comment as a test gives it, its text plain; the fake holds it as it is read. */
export type GivenComment = Omit<ThreadComment, 'body'> & { readonly body: string };

/** A pull request as the fake reads one whole that a test gave no head: one commit on main, nothing reviewed. */
export const BLANK_PULL: PullMark = { head: 'a'.repeat(40), base: 'main', commits: 1, reviews: 0, reviewComments: 0 };

/** What each use does, as the fake's access line words it. */
const USE_VERB: Readonly<Record<HostUse, string>> = { read: 'reads', open: 'opens issues', write: 'writes' };

/** `draft` with its title and body as text, for a spec to compare: two checked texts are equal to a deepEqual whatever they say. */
export function writtenDraft(draft: IssueDraft): WrittenDraft {
  return { ...draft, title: openPostText(draft.title), body: openPostText(draft.body) };
}

/** `draft` with its title and body as text, as `writtenDraft` gives an issue's. */
export function writtenDiscussion(draft: DiscussionDraft): WrittenDiscussion {
  return { ...draft, title: openPostText(draft.title), body: openPostText(draft.body) };
}

/** One write a FakeIssueHost took. */
export type HostCall =
  | { readonly kind: 'open'; readonly draft: WrittenDraft }
  | { readonly kind: 'comment'; readonly target: IssueTarget; readonly body: string }
  | { readonly kind: 'body'; readonly target: IssueTarget; readonly body: string }
  | { readonly kind: 'close'; readonly target: IssueTarget; readonly reason?: CloseReason; readonly duplicateId?: number }
  | { readonly kind: 'reopen'; readonly target: IssueTarget }
  | { readonly kind: 'transfer'; readonly target: IssueTarget; readonly toRepo: string }
  | { readonly kind: 'discussion'; readonly draft: WrittenDiscussion }
  | { readonly kind: 'label-add'; readonly target: IssueTarget; readonly labels: readonly string[] }
  | { readonly kind: 'label-remove'; readonly target: IssueTarget; readonly label: string }
  | { readonly kind: 'label-create'; readonly repo: string; readonly label: LabelSpec }
  | { readonly kind: 'sub-issue'; readonly parent: IssueTarget; readonly childId: number }
  | { readonly kind: 'sub-issue-remove'; readonly parent: IssueTarget; readonly childId: number }
  | { readonly kind: 'blocked-by'; readonly target: IssueTarget; readonly blockerId: number }
  | { readonly kind: 'assign'; readonly target: IssueTarget; readonly logins: readonly string[] }
  | { readonly kind: 'unassign'; readonly target: IssueTarget; readonly login: string }
  | { readonly kind: 'field'; readonly target: IssueTarget; readonly field: string; readonly value: FieldValue }
  | { readonly kind: 'type'; readonly target: IssueTarget; readonly type: string }
  | { readonly kind: 'approve'; readonly target: IssueTarget; readonly head: string }
  | { readonly kind: 'land'; readonly target: IssueTarget; readonly pull: PullStand }
  | { readonly kind: 'rerun'; readonly repo: string; readonly runId: number }
  | { readonly kind: 'comment-edit'; readonly target: IssueTarget; readonly id: string; readonly body: string };

/** A posted comment's key in the fake: its thread and id. */
function postedKey(target: IssueTarget, id: string): string {
  return `${targetText(target)} ${id}`;
}

/** A comment's id as the fake reads one: its digits, or a link ending `#issuecomment-<digits>`. */
function fakeCommentId(text: string): string | undefined {
  return /^(?:\d+|\S*#issuecomment-\d+)$/u.test(text.trim()) ? /(\d+)$/u.exec(text.trim())?.[1] : undefined;
}

/**
 * An issue host that reaches nothing: a list gives the issues a test gave it, none until then, a pull request read gives what a test set,
 * each write is recorded, and ends done unless a test set it to fail; opened issues are numbered from 1. Its
 * repositories have the labels a test gave it, and every issue a test did not make missing, with the id 1000 + its
 * number; its links read gives the issues a test gave it, by repository. It is reached as `<owner>: writes as the
 * test` (or reads, or opens issues), scoped to the owner, unless a test made it unreachable.
 */
export class FakeIssueHost implements IssueHost {
  readonly name = 'the test host';
  readonly calls: HostCall[] = [];
  private unreachableFor: string | undefined;
  private opened = 0;
  private openFailure: string | undefined;
  private commentEnd: HostEnd = { kind: 'done' };
  private closeEnd: HostEnd = { kind: 'done' };
  private bodyEnd: HostEnd = { kind: 'done' };
  private labelEnd: HostEnd = { kind: 'done' };
  private labelCreateEnd: HostEnd = { kind: 'done' };
  private readonly removeEnds = new Map<string, HostEnd>();
  private labelReadFailure: string | undefined;
  private listed: readonly HostIssue[] = [];
  private listCut = false;
  private listPick: string | undefined;
  /** The scope request of each list, in order, undefined for a list asked with none. */
  readonly listRequests: (ScopeRequest | undefined)[] = [];
  private readonly labels = new Set<string>();
  /** How it names a label; as it is, until a test says otherwise. */
  private naming: LabelNaming = (label) => label;
  private readonly labelFiles = new Map<string, HostLabelFile>();
  /** The repositories whose label file was read, in order. */
  readonly labelFileReads: string[] = [];
  private linkEnd: LinkEnd = { kind: 'done' };
  private readonly linked = new Map<string, HostLinks>();
  private idRead: HostIssueId | undefined;
  private readonly unassignable = new Set<string>();
  private readonly spellings = new Map<string, string>();
  private assigneeRead: HostAssignee | undefined;
  /** Whom the access belongs to; the sync's own account, FAKE_VIEWER, until a test says otherwise. */
  private viewerRead: HostViewer = { kind: 'found', login: FAKE_VIEWER };
  /** How many times who the access belongs to was read. */
  viewerReads = 0;
  private assignEnd: HostEnd = { kind: 'done' };
  private readonly itemLabels = new Map<string, readonly string[]>();
  private issueLabelsRead: HostIssueLabels | undefined;
  private readonly participants = new Set<string>();
  /** Each item a labels read was asked for, in order. */
  readonly labelReads: IssueTarget[] = [];
  private readonly moves = new Map<string, string>();
  private unassignEnd: HostEnd = { kind: 'done' };
  /** No fields capability until a test gives one, as a tracker without issue fields has none. */
  fields?: IssueFields;
  /** No search capability until a test gives one, as a connector built before plugin API 0.3.0 has none. */
  search?: IssueSearch;
  /** Each search asked, with its repository, in order. */
  readonly searches: Array<{ readonly repo: string; readonly query: IssueQuery }> = [];
  private reopenEnd: HostEnd = { kind: 'done' };
  /** A reopen, recorded and ending done unless a test made it fail, until a test takes it away (withoutReopen). */
  reopen?: IssueReopen = {
    reopenIssue: (target: IssueTarget) => {
      this.calls.push({ kind: 'reopen', target });
      return Promise.resolve(this.reopenEnd);
    },
  };

  /**
   * Its posts marked as GitHub marks them (a bot's none; the team's logins, else an inside tie, ours), until a test
   * takes them away (withoutClocks).
   */
  clocks?: PostMarks = {
    markPost: (post: IssueComment, team: ReadonlySet<string>): PostMark => {
      if (post.authorKind === 'Bot') {
        return 'none';
      }
      return (team.size === 0 ? isInsideAuthor(post.authorAssociation) : isOurAuthor(post.authorAssociation, post.login, team)) ? 'ours' : 'theirs';
    },
  };

  /** From now on, it marks no post, as a tracker that cannot tell the team's posts from others' (or one built before plugin API 0.10.0). */
  withoutClocks(): this {
    delete this.clocks;
    return this;
  }

  private readonly postedComments = new Map<string, { readonly author: string; readonly body: string }>();
  private commentReadFailure: string | undefined;
  private commentEditEnd: HostEnd = { kind: 'done' };
  /**
   * A comment edit (T5081): a read gives the comment a test posted on that thread (holdsComment), missing otherwise;
   * an edit is recorded, ends done unless a test made it fail, and a done one changes the held text; until a test
   * takes it away (withoutCommentEdits).
   */
  commentEdits?: CommentEdits = {
    commentId: fakeCommentId,
    commentOf: (target: IssueTarget, id: string): Promise<HostPostedComment> => {
      if (this.commentReadFailure !== undefined) {
        return Promise.resolve({ kind: 'failed', reason: this.commentReadFailure });
      }
      const held = this.postedComments.get(postedKey(target, id));
      return Promise.resolve(held === undefined ? { kind: 'missing' } : { kind: 'read', author: held.author, body: outsideText(held.body) });
    },
    editComment: (target: IssueTarget, id: string, body: PostText) => {
      const text = openPostText(body);
      this.calls.push({ kind: 'comment-edit', target, id, body: text });
      const held = this.postedComments.get(postedKey(target, id));
      if (this.commentEditEnd.kind === 'done' && held !== undefined) {
        this.postedComments.set(postedKey(target, id), { ...held, body: text });
      }
      return Promise.resolve(this.commentEditEnd);
    },
  };

  /** From now on, the thread `target` holds the comment `id`, written by `author` and saying `body`. */
  holdsComment(target: IssueTarget, id: string, author: string, body: string): this {
    this.postedComments.set(postedKey(target, id), { author, body });
    return this;
  }

  /** The text the comment `id` of `target` holds now, after any edit the fake took. */
  commentText(target: IssueTarget, id: string): string | undefined {
    return this.postedComments.get(postedKey(target, id))?.body;
  }

  /** From now on, reading a posted comment fails for `reason`. */
  failsCommentRead(reason: string): this {
    this.commentReadFailure = reason;
    return this;
  }

  /** From now on, a comment edit fails for `reason`. */
  failsCommentEdit(reason: string): this {
    this.commentEditEnd = { kind: 'failed', reason };
    return this;
  }

  /** From now on, it cannot edit a posted comment, as a tracker without tracker.commentEdits. */
  withoutCommentEdits(): this {
    delete this.commentEdits;
    return this;
  }

  /** A sub-issue take-off, recorded and ending as the links do, until a test takes it away (withoutSubIssueRemove). */
  removeSubIssue?: (parent: IssueTarget, childId: number) => Promise<LinkEnd> = (parent, childId) => {
    this.calls.push({ kind: 'sub-issue-remove', parent, childId });
    return Promise.resolve(this.linkEnd);
  };

  /** From now on, it cannot take a sub-issue off, as a tracker without IssueLinks.removeSubIssue. */
  withoutSubIssueRemove(): this {
    delete this.removeSubIssue;
    return this;
  }

  private transferEnd: HostTransfer | undefined;
  /**
   * A move, recorded and ending moved to the number the issue had plus 100 in the repository asked, unless a test
   * made it end otherwise (failsTransfer), until a test takes it away (withoutTransfer).
   */
  transfers?: IssueTransfers = {
    transferIssue: (target: IssueTarget, toRepo: string): Promise<HostTransfer> => {
      this.calls.push({ kind: 'transfer', target, toRepo });
      return Promise.resolve(this.transferEnd ?? { kind: 'moved', target: { repo: toRepo, number: target.number + 100 } });
    },
  };

  /** From now on, it cannot move an issue, as a tracker without the transfers capability. */
  withoutTransfer(): this {
    delete this.transfers;
    return this;
  }

  /** From now on, a move ends as `end`: refused or failed. */
  failsTransfer(end: Exclude<HostTransfer, { readonly kind: 'moved' }>): this {
    this.transferEnd = end;
    return this;
  }

  private discussionEnd: HostDiscussion | undefined;
  /** A discussion, recorded and opened as number 1, unless a test made it end otherwise (failsDiscussion) or took it away (withoutDiscussions). */
  discussions?: Discussions = {
    openDiscussion: (draft: DiscussionDraft): Promise<HostDiscussion> => {
      this.calls.push({ kind: 'discussion', draft: writtenDiscussion(draft) });
      return Promise.resolve(this.discussionEnd ?? { kind: 'opened', number: 1, url: `https://host.example/${draft.repo}/discussions/1` });
    },
  };

  /** From now on, it has no discussions, as a tracker without the capability. */
  withoutDiscussions(): this {
    delete this.discussions;
    return this;
  }

  /** From now on, a discussion's opening ends as `end`: refused or failed. */
  failsDiscussion(end: Exclude<HostDiscussion, { readonly kind: 'opened' }>): this {
    this.discussionEnd = end;
    return this;
  }

  /** From now on, it has no reopen, as a connector built before plugin API 0.4.0 has none. */
  withoutReopen(): this {
    delete this.reopen;
    return this;
  }

  /** From now on, a reopen fails for `reason`. */
  failsReopen(reason: string): this {
    this.reopenEnd = { kind: 'failed', reason };
    return this;
  }

  /** From now on, it has a search: each one is recorded and ends as `end`. */
  hasSearch(end: HostSearch): this {
    this.search = {
      searchIssues: (repo: string, query: IssueQuery) => {
        this.searches.push({ repo, query });
        return Promise.resolve(end);
      },
    };
    return this;
  }

  /**
   * From now on, it has issue fields: a read of any repository gives `read`, and each field or type write is recorded
   * and ends with `end`.
   */
  hasFields(read: HostFieldRead, end: HostEnd = { kind: 'done' }): this {
    this.fields = {
      read: (_repo: string) => Promise.resolve(read),
      setField: (target: IssueTarget, field: HostField, value: FieldValue) => {
        this.calls.push({ kind: 'field', target, field: field.name, value });
        return Promise.resolve(end);
      },
      setType: (target: IssueTarget, type: string) => {
        this.calls.push({ kind: 'type', target, type });
        return Promise.resolve(end);
      },
    };
    return this;
  }
  private readonly threads = new Map<number, GivenThread>();
  private readonly changedAfterRead = new Map<number, Partial<GivenThread>>();
  private threadEnd: HostThread | undefined;
  private readonly wholeReads = new Map<number, GivenRead>();
  private wholeEnd: HostThreadRead | undefined;
  private readonly threadTalk = new Map<number, { readonly comments: readonly GivenComment[]; readonly more: boolean }>();
  private talkEnd: HostThreadComments | undefined;
  private readonly heldHistories = new Map<number, ThreadHistory>();
  private historyEnd: HostThreadHistory | undefined;
  /** The threads whose history was read, in order. */
  readonly historiesRead: IssueTarget[] = [];

  private readonly files = new Map<string, HostPullFiles>();
  /**
   * No changed-files capability until a test gives a pull request's files (`changes`, `failsFiles`), as a code host
   * built before plugin API 0.9.0 has none; from then on a read gives those files, else fails as GitHub shows no such
   * pull request.
   */
  changedFiles?: PullFileRead;

  private listsFiles(): void {
    this.changedFiles = {
      pullFiles: (target: IssueTarget): Promise<HostPullFiles> => {
        const key = `${target.repo}#${String(target.number)}`;
        return Promise.resolve(this.files.get(key) ?? { kind: 'failed', reason: `GitHub shows no pull request ${key}` });
      },
    };
  }

  /**
   * From now on, a read of the pull request `<repo>#<number>`'s changed files gives these paths (as many left out),
   * one file each, by a host whose one read lists at most `perRead` files.
   */
  changes(pull: string, paths: readonly string[], leftOut = 0, perRead = 100): this {
    this.files.set(pull, { kind: 'read', paths, leftOut, listed: paths.length + leftOut, perRead });
    this.listsFiles();
    return this;
  }

  /** From now on, a read of the pull request `<repo>#<number>`'s changed files fails for `reason`. */
  failsFiles(pull: string, reason: string): this {
    this.files.set(pull, { kind: 'failed', reason });
    this.listsFiles();
    return this;
  }

  /** From now on, taking an assignee off fails for `reason`. */
  failsUnassign(reason: string): this {
    this.unassignEnd = { kind: 'failed', reason };
    return this;
  }

  /** From now on, these logins may not be assigned in any repository; every other login may. */
  cannotAssign(...logins: string[]): this {
    logins.forEach((login) => this.unassignable.add(login));
    return this;
  }

  /** From now on, the host spells each of these logins as given, whatever case a read names it in. */
  spells(...logins: string[]): this {
    logins.forEach((login) => this.spellings.set(login.toLowerCase(), login));
    return this;
  }

  /** From now on, every read of whom the access belongs to ends as `viewer`: found with a login, or failed. */
  runsAs(viewer: HostViewer): this {
    this.viewerRead = viewer;
    return this;
  }

  /** From now on, every read of whether a login may be assigned ends as `end`. */
  readsAssignee(end: HostAssignee): this {
    this.assigneeRead = end;
    return this;
  }

  /** From now on, the repository `from` goes by the name `to`, as one renamed or moved. */
  moved(from: string, to: string): this {
    this.moves.set(from.toLowerCase(), to);
    return this;
  }

  /** From now on, an assign fails for `reason`. */
  failsAssign(reason: string): this {
    this.assignEnd = { kind: 'failed', reason };
    return this;
  }

  /** From now on, the issue or pull request `target` carries these labels; every other one carries none. */
  labelsItem(target: IssueTarget, ...labels: string[]): this {
    this.itemLabels.set(targetText(target), labels);
    return this;
  }

  /** From now on, every read of an item's labels ends as `end`. */
  readsIssueLabels(end: HostIssueLabels): this {
    this.issueLabelsRead = end;
    return this;
  }

  /** From now on, these logins may be assigned only to the items they took part in: never in a repository-wide read. */
  tookPart(...logins: string[]): this {
    logins.forEach((login) => this.participants.add(login));
    return this;
  }

  /** From now on, every repository has these labels. */
  hasLabels(...labels: string[]): this {
    labels.forEach((label) => this.labels.add(label));
    return this;
  }

  /** From now on, it holds each label under the name `naming` gives it, as a tracker whose labels take fewer names does. */
  namesLabels(naming: LabelNaming): this {
    this.naming = naming;
    return this;
  }

  /** From now on, a read of `repo`'s label file gives `file`; a repository a test gave none has no label file. */
  holdsLabelFile(repo: string, file: HostLabelFile): this {
    this.labelFiles.set(repo, file);
    return this;
  }

  /** From now on, making a label fails for `reason`. */
  failsLabelCreate(reason: string): this {
    this.labelCreateEnd = { kind: 'failed', reason };
    return this;
  }

  /** From now on, a label add or remove fails for `reason`. */
  failsLabel(reason: string): this {
    this.labelEnd = { kind: 'failed', reason };
    return this;
  }

  /** From now on, taking `label` off fails for `reason`, while other labels come off. */
  failsRemove(label: string, reason: string): this {
    this.removeEnds.set(label, { kind: 'failed', reason });
    return this;
  }

  /** From now on, a read of whether a repository has a label fails for `reason`. */
  failsLabelRead(reason: string): this {
    this.labelReadFailure = reason;
    return this;
  }
  /** Each pull request read asked, in order. */
  readonly pullReads: { readonly repo: string; readonly since: string | undefined }[] = [];
  private readonly pullsOf = new Map<string, readonly HostPull[]>();
  private pullsFailure: string | undefined;
  /** Each failed job's log read asked, in order. */
  readonly jobLogReads: { readonly repo: string; readonly jobId: number; readonly cancelled?: true }[] = [];
  private readonly jobLogs = new Map<number, HostJobLog>();
  /** Each posts read asked, in order. */
  readonly postReads: { readonly repo: string; readonly since: string }[] = [];
  private readonly postsOf = new Map<string, readonly HostPost[]>();
  private postsFailure: string | undefined;

  /** From now on, a links read of `repo` gives `issues`, with `notes` about the read. */
  withLinks(repo: string, issues: readonly LinkedIssue[], notes: readonly string[] = []): this {
    this.linked.set(repo, { kind: 'listed', issues, notes });
    return this;
  }

  /** From now on, a links read of `repo` fails for `reason`. */
  failsLinks(repo: string, reason: string): this {
    this.linked.set(repo, { kind: 'failed', reason });
    return this;
  }

  /** From now on, each link write fails for `reason`. */
  failsLinkWrite(reason: string): this {
    this.linkEnd = { kind: 'failed', reason };
    return this;
  }

  /** From now on, a read of any issue's id ends as given: missing, or failed with its reason. */
  readsId(end: HostIssueId): this {
    this.idRead = end;
    return this;
  }

  /** From now on, the host cannot be reached, for `reason`. */
  unreachable(reason: string): this {
    this.unreachableFor = reason;
    return this;
  }

  /** From now on, a comment fails for `reason`. */
  failsComment(reason: string): this {
    this.commentEnd = { kind: 'failed', reason };
    return this;
  }

  /** From now on, a body edit fails for `reason`. */
  failsBody(reason: string): this {
    this.bodyEnd = { kind: 'failed', reason };
    return this;
  }

  /** From now on, opening an issue fails for `reason` and opens nothing. */
  failsOpen(reason: string): this {
    this.openFailure = reason;
    return this;
  }

  /** From now on, a close fails for `reason`. */
  failsClose(reason: string): this {
    this.closeEnd = { kind: 'failed', reason };
    return this;
  }

  reach(repo: string, use: HostUse): Promise<HostReach> {
    const owner = repo.split('/')[0] ?? repo;
    return Promise.resolve(
      this.unreachableFor === undefined ? { kind: 'reached', access: `${owner}: ${USE_VERB[use]} as the test`, scope: owner } : { kind: 'unreachable', reason: this.unreachableFor },
    );
  }

  /** From now on, a list gives those of `issues` that are the asked repository's. */
  lists(...issues: HostIssue[]): this {
    this.listed = issues;
    return this;
  }

  /** From now on, a list says it stopped at its cap with more on the tracker (HostList.cut). */
  cutsLists(): this {
    this.listCut = true;
    return this;
  }

  /** From now on, a list says it read the place by its own pick `pick` (HostList.pick); undefined, by the scope. */
  picksLists(pick: string | undefined): this {
    this.listPick = pick;
    return this;
  }

  list(repo: string, _closedSince: string, request?: ScopeRequest): Promise<HostList> {
    this.listRequests.push(request);
    const issues = this.listed.filter((issue) => issue.repo === repo);
    return Promise.resolve({ kind: 'listed', issues, notes: [], cut: this.listCut, ...(this.listPick === undefined ? {} : { pick: this.listPick }) });
  }

  /** From now on, a pull request read of `repo` gives the open ones of `pulls`, and those changed at or after its time. */
  holdsPulls(repo: string, pulls: readonly HostPull[]): this {
    this.pullsOf.set(repo, pulls);
    return this;
  }

  /** From now on, a pull request read fails for `reason`. */
  failsPulls(reason: string): this {
    this.pullsFailure = reason;
    return this;
  }

  /** From now on, a log read of job `jobId` gives `log`; a job with none set reads as a log with no line. */
  holdsJobLog(jobId: number, log: HostJobLog): this {
    this.jobLogs.set(jobId, log);
    return this;
  }

  /** From now on, a posts read of `repo` gives these, those changed at or after its time; a repository with none set has none. */
  holdsPosts(repo: string, posts: readonly HostPost[]): this {
    this.postsOf.set(repo, posts);
    return this;
  }

  /** From now on, a posts read fails for `reason`. */
  failsPosts(reason: string): this {
    this.postsFailure = reason;
    return this;
  }

  posts(repo: string, since: string): Promise<HostPosts> {
    this.postReads.push({ repo, since });
    if (this.postsFailure !== undefined) {
      return Promise.resolve({ kind: 'failed', reason: this.postsFailure });
    }
    const posts = (this.postsOf.get(repo) ?? []).filter((post) => Date.parse(post.updatedAt) >= Date.parse(since));
    return Promise.resolve({ kind: 'read', posts, cutAt: undefined, notes: [] });
  }

  private readonly stands = new Map<string, HostPullStand>();
  /** Work reads by `<target> <base>...<head>`. */
  private readonly works = new Map<string, HostPullWork>();
  private approveEnd: HostEnd = { kind: 'done' };
  private landing: HostLanding | undefined;

  /** From now on, a read of where `target` stands gives `stand`; a pull request a test gave none reads as missing. */
  standsAt(target: IssueTarget, stand: HostPullStand): this {
    this.stands.set(targetText(target), stand);
    return this;
  }

  /** From now on, a read of the commits `head` carries over `base` in `target`'s repository gives `work`; one a test gave none reads as missing. */
  carries(target: IssueTarget, base: string, head: string, work: HostPullWork): this {
    this.works.set(`${targetText(target)} ${base}...${head}`, work);
    return this;
  }

  /** From now on, an approval fails for `reason`. */
  failsApprove(reason: string): this {
    this.approveEnd = { kind: 'failed', reason };
    return this;
  }

  /** From now on, a landing ends as `end`; until then it is enqueued in a repository with a queue, else merged. */
  landsAs(end: HostLanding): this {
    this.landing = end;
    return this;
  }

  pullStand(target: IssueTarget): Promise<HostPullStand> {
    return Promise.resolve(this.stands.get(targetText(target)) ?? { kind: 'missing' });
  }

  pullWork(target: IssueTarget, base: string, head: string): Promise<HostPullWork> {
    return Promise.resolve(this.works.get(`${targetText(target)} ${base}...${head}`) ?? { kind: 'missing' });
  }

  approvePull(target: IssueTarget, head: string): Promise<HostEnd> {
    this.calls.push({ kind: 'approve', target, head });
    return Promise.resolve(this.approveEnd);
  }

  landPull(target: IssueTarget, pull: PullStand): Promise<HostLanding> {
    this.calls.push({ kind: 'land', target, pull });
    return Promise.resolve(this.landing ?? { kind: pull.mergeQueue ? 'enqueued' : 'merged' });
  }

  jobLog(repo: string, jobId: number, cancelled = false): Promise<HostJobLog> {
    this.jobLogReads.push({ repo, jobId, ...(cancelled ? { cancelled: true } : {}) });
    return Promise.resolve(this.jobLogs.get(jobId) ?? { kind: 'read', step: undefined, lines: outsideText('') });
  }

  private rerunEnd: HostRerun = { kind: 'done', workflow: 'ci.yml', event: 'push', attempt: 2 };

  /** From now on, a run's re-run fails for `reason`. */
  failsRerun(reason: string): this {
    this.rerunEnd = { kind: 'failed', reason };
    return this;
  }

  /** From now on, a run's re-run is refused for `reason`, as a run that did not end failed is. */
  refusesRerun(reason: string): this {
    this.rerunEnd = { kind: 'refused', reason };
    return this;
  }

  rerunRun(repo: string, runId: number): Promise<HostRerun> {
    this.calls.push({ kind: 'rerun', repo, runId });
    return Promise.resolve(this.rerunEnd);
  }

  pulls(repo: string, since: string | undefined): Promise<HostPulls> {
    this.pullReads.push({ repo, since });
    if (this.pullsFailure !== undefined) {
      return Promise.resolve({ kind: 'failed', reason: this.pullsFailure });
    }
    const held = this.pullsOf.get(repo) ?? [];
    const changed = since === undefined ? held : held.filter((pull) => Date.parse(pull.updatedAt) >= Date.parse(since));
    return Promise.resolve({ kind: 'listed', open: held.filter((pull) => pull.state === 'open'), changed, notes: [] });
  }

  open(draft: IssueDraft): Promise<HostOpen> {
    this.calls.push({ kind: 'open', draft: writtenDraft(draft) });
    if (this.openFailure !== undefined) {
      return Promise.resolve({ kind: 'failed', reason: this.openFailure });
    }
    this.opened += 1;
    return Promise.resolve({ kind: 'opened', target: { repo: draft.repo, number: this.opened } });
  }

  comment(target: IssueTarget, body: PostText): Promise<HostEnd> {
    this.calls.push({ kind: 'comment', target, body: openPostText(body) });
    return Promise.resolve(this.took(this.commentEnd, target.number, (read) => ({ ...read, comments: read.comments + 1 })));
  }

  editBody(target: IssueTarget, post: PostText): Promise<HostEnd> {
    const body = openPostText(post);
    this.calls.push({ kind: 'body', target, body });
    return Promise.resolve(this.took(this.bodyEnd, target.number, (read) => ({ ...read, body })));
  }

  close(target: IssueTarget, reason?: CloseReason, duplicateId?: number): Promise<HostEnd> {
    this.calls.push({ kind: 'close', target, ...(reason === undefined ? {} : { reason }), ...(duplicateId === undefined ? {} : { duplicateId }) });
    return Promise.resolve(this.took(this.closeEnd, target.number, (read) => ({ ...read, state: 'closed' })));
  }

  issueId(target: IssueTarget): Promise<HostIssueId> {
    return Promise.resolve(this.idRead ?? { kind: 'found', id: 1000 + target.number });
  }

  /** From now on, a read of `number` in any repository gives `thread`. */
  holdsThread(number: number, thread: Partial<GivenThread>): this {
    this.threads.set(number, { ...BLANK_THREAD, ...thread });
    return this;
  }

  /** From now on, every read of an issue or pull request ends as `end`. */
  readsThread(end: HostThread): this {
    this.threadEnd = end;
    return this;
  }

  /**
   * From now on, a whole read of `number` in any repository gives `read`, its other fields those of an open issue
   * with no title, text or comment. Call it again to show a change someone else made.
   */
  holdsRead(number: number, read: Partial<GivenRead>): this {
    this.wholeReads.set(number, { state: 'open', title: '', body: '', labels: [], assignees: [], comments: 0, pull: null, ...read });
    return this;
  }

  /** From now on, every whole read ends as `end`. */
  readsWhole(end: HostThreadRead): this {
    this.wholeEnd = end;
    return this;
  }

  /**
   * The whole read a test gave the number, with each write the fake took on it since, as GitHub's next read would
   * show it; else the thread a test gave it, read whole with no title or comment (a pull request at BLANK_PULL).
   */
  threadReads?: ThreadReads = {
    threadRead: (target: IssueTarget): Promise<HostThreadRead> => Promise.resolve(this.wholeEnd ?? { kind: 'read', read: heldRead(this.wholeOf(target.number)) }),
  };

  /** From now on, it has no whole read of a thread, as a tracker without tracker.threadReads has none. */
  withoutThreadReads(): this {
    delete this.threadReads;
    return this;
  }

  /** From now on, a read of the comments of `number` in any repository gives `comments`, and whether it may hold more. */
  holdsComments(number: number, comments: readonly GivenComment[], more = false): this {
    this.threadTalk.set(number, { comments, more });
    return this;
  }

  /** From now on, every read of a thread's comments ends as `end`. */
  readsComments(end: HostThreadComments): this {
    this.talkEnd = end;
    return this;
  }

  /** The comments a test gave the thread (holdsComments), each text held; none for any other thread. */
  commentReads?: CommentReads = {
    threadComments: (target: IssueTarget): Promise<HostThreadComments> => {
      const { comments, more } = this.threadTalk.get(target.number) ?? { comments: [], more: false };
      const held = comments.map((comment): ThreadComment => ({ ...comment, body: outsideText(comment.body) }));
      return Promise.resolve(this.talkEnd ?? { kind: 'read', comments: held, more });
    },
  };

  /** From now on, it cannot read a thread's comments, as a tracker without tracker.comment-reads. */
  withoutCommentReads(): this {
    delete this.commentReads;
    return this;
  }

  /** From now on, a read of the history of `number` in any repository gives `history`. */
  holdsHistory(number: number, history: ThreadHistory): this {
    this.heldHistories.set(number, history);
    return this;
  }

  /** From now on, every read of a thread's history ends as `end`. */
  readsHistory(end: HostThreadHistory): this {
    this.historyEnd = end;
    return this;
  }

  /** The history a test gave the thread (holdsHistory); no label and no change for any other thread. */
  histories?: ThreadHistoryReads = {
    threadHistory: (target: IssueTarget): Promise<HostThreadHistory> => {
      this.historiesRead.push(target);
      const history = this.heldHistories.get(target.number) ?? { labels: [], labelEvents: [], editedAt: undefined, renamedAt: undefined };
      return Promise.resolve(this.historyEnd ?? { kind: 'read', history });
    },
  };

  /** From now on, it cannot read who labelled a thread, as a tracker without that part of tracker.accept-label. */
  withoutHistories(): this {
    delete this.histories;
    return this;
  }

  private wholeOf(number: number): GivenRead {
    const held = this.wholeReads.get(number);
    if (held !== undefined) {
      return held;
    }
    const { state, labels, assignees, body, pull } = this.threads.get(number) ?? BLANK_THREAD;
    return { state, title: '', body, labels, assignees, comments: 0, pull: pull ? BLANK_PULL : null };
  }

  /** Keeps a done write in the number's later whole reads; a failed one changes nothing. */
  private took(end: HostEnd, number: number, change: (read: GivenRead) => GivenRead): HostEnd {
    if (end.kind === 'done') {
      this.wholeReads.set(number, change(this.wholeOf(number)));
    }
    return end;
  }

  /** The next read of `number` gives what it holds now, every later one that with `change`: someone edits it in between. */
  changesAfterRead(number: number, change: Partial<GivenThread>): this {
    this.changedAfterRead.set(number, change);
    return this;
  }

  /** The thread a test gave the number, else an open issue with no labels, assignees or body. */
  thread(target: IssueTarget): Promise<HostThread> {
    const held = this.threads.get(target.number) ?? BLANK_THREAD;
    const change = this.changedAfterRead.get(target.number);
    if (change !== undefined) {
      this.changedAfterRead.delete(target.number);
      this.threads.set(target.number, { ...held, ...change });
    }
    return Promise.resolve(this.threadEnd ?? { kind: 'read', thread: heldThread(held) });
  }

  labelName(label: string): string {
    return this.naming(label);
  }

  labelExists(_repo: string, label: string): Promise<HostLabel> {
    if (this.labelReadFailure !== undefined) {
      return Promise.resolve({ kind: 'failed', reason: this.labelReadFailure });
    }
    return Promise.resolve({ kind: this.labels.has(label) ? 'found' : 'missing' });
  }

  labelFile(repo: string): Promise<HostLabelFile> {
    this.labelFileReads.push(repo);
    return Promise.resolve(this.labelFiles.get(repo) ?? { kind: 'missing' });
  }

  /** Records the make; once it is done, every repository has the label. */
  createLabel(repo: string, post: LabelPost): Promise<HostEnd> {
    const label: LabelSpec = { name: openPostText(post.name), color: post.color, description: openPostText(post.description) };
    this.calls.push({ kind: 'label-create', repo, label });
    if (this.labelCreateEnd.kind === 'done') {
      this.labels.add(label.name);
    }
    return Promise.resolve(this.labelCreateEnd);
  }

  addLabels(target: IssueTarget, labels: readonly string[]): Promise<HostEnd> {
    this.calls.push({ kind: 'label-add', target, labels });
    return Promise.resolve(this.took(this.labelEnd, target.number, (read) => ({ ...read, labels: withNames(read.labels, labels) })));
  }

  removeLabel(target: IssueTarget, label: string): Promise<HostEnd> {
    this.calls.push({ kind: 'label-remove', target, label });
    return Promise.resolve(this.took(this.removeEnds.get(label) ?? this.labelEnd, target.number, (read) => ({ ...read, labels: withoutName(read.labels, label) })));
  }

  links(repo: string): Promise<HostLinks> {
    return Promise.resolve(this.linked.get(repo) ?? { kind: 'listed', issues: [], notes: [] });
  }

  addSubIssue(parent: IssueTarget, childId: number): Promise<LinkEnd> {
    this.calls.push({ kind: 'sub-issue', parent, childId });
    return Promise.resolve(this.linkEnd);
  }

  addBlockedBy(target: IssueTarget, blockerId: number): Promise<LinkEnd> {
    this.calls.push({ kind: 'blocked-by', target, blockerId });
    return Promise.resolve(this.linkEnd);
  }

  assigneeExists(_repo: string, login: string): Promise<HostAssignee> {
    return Promise.resolve(this.assigneeRead ?? (this.participants.has(login) ? { kind: 'missing' } : this.assignee(login)));
  }

  viewer(_repo: string): Promise<HostViewer> {
    this.viewerReads += 1;
    return Promise.resolve(this.viewerRead);
  }

  /** As assigneeExists, but a login that took part in an item may be assigned to it too. */
  assignableOn(_target: IssueTarget, login: string): Promise<HostAssignee> {
    return Promise.resolve(this.assigneeRead ?? this.assignee(login));
  }

  /** Missing for a login set unassignable, else found as the host spells it. */
  private assignee(login: string): HostAssignee {
    return this.unassignable.has(login) ? { kind: 'missing' } : { kind: 'found', login: this.spellings.get(login.toLowerCase()) ?? login };
  }

  issueLabels(target: IssueTarget): Promise<HostIssueLabels> {
    this.labelReads.push(target);
    return Promise.resolve(this.issueLabelsRead ?? { kind: 'read', labels: this.itemLabels.get(targetText(target)) ?? [] });
  }

  assign(target: IssueTarget, logins: readonly string[]): Promise<HostEnd> {
    this.calls.push({ kind: 'assign', target, logins });
    return Promise.resolve(this.took(this.assignEnd, target.number, (read) => ({ ...read, assignees: withNames(read.assignees, logins) })));
  }

  /** The name a test moved the repository to, else missing: the fake holds no repository of its own. */
  renames?: RepoRenames = {
    repoName: (_via: string, repo: string): Promise<HostRepoName> => {
      const name = this.moves.get(repo.toLowerCase());
      return Promise.resolve(name === undefined ? { kind: 'missing' } : { kind: 'found', name });
    },
  };

  /** From now on, it reads no repository's name now, as a tracker without the renames capability has none. */
  withoutRenames(): this {
    delete this.renames;
    return this;
  }

  /** Each repository changed when no marks are given (it holds no issue to change later), else unchanged. */
  watch(_repo: string, marks: WatchMarks): Promise<HostWatch> {
    return Promise.resolve(marks.size === 0 ? { kind: 'changed', marks: new Map([['all', 'seen']]) } : { kind: 'unchanged' });
  }

  unassign(target: IssueTarget, login: string): Promise<HostEnd> {
    this.calls.push({ kind: 'unassign', target, login });
    return Promise.resolve(this.took(this.unassignEnd, target.number, (read) => ({ ...read, assignees: withoutName(read.assignees, login) })));
  }

  /** Its issues have no new comments. */
  newComments(_target: IssueTarget, _since: number): Promise<HostComments> {
    return Promise.resolve({ kind: 'read', comments: [] });
  }


}

/** `names` added to `list`, each only when no name on it matches whatever the case: GitHub matches labels and logins so. */
function withNames(list: readonly string[], names: readonly string[]): string[] {
  return names.reduce<string[]>((out, name) => (out.some((one) => one.toLowerCase() === name.toLowerCase()) ? out : [...out, name]), [...list]);
}

function withoutName(list: readonly string[], name: string): string[] {
  return list.filter((one) => one.toLowerCase() !== name.toLowerCase());
}
