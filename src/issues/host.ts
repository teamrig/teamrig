/**
 * The issue host port: where a team's issues and pull requests live, behind names that hold for any host. teamrig
 * writes to a host only through this port, split by kind (Tracker, CodeHost) into small capabilities, and each host
 * (GitHub is the only one so far, src/adapters/connectors/github/host.ts, and it is both kinds) is an adapter that keeps its own access
 * rules. A repository reaches a host only when the team config lists it there.
 */

import type { IssueFields } from './fields.ts';
import type { HostIssue, IssueComment, IssueState, IssueThread, LabelEvent, LinkedIssue, ReadComment, ThreadComment } from './issue.ts';
import type { HostPosts } from './post.ts';
import type { HostPull, PullChecks, PullState } from './pull.ts';
import type { ThreadRead } from './thread-read.ts';
import type { OutsideText } from '../outside-text/outside-text.ts';
import type { PostText } from '../outside-text/post-text.ts';
import type { ScopeRequest } from '../sync/scope.ts';

/** One issue or pull request: its repository (`owner/name`, in lowercase) and its number. */
export interface IssueTarget {
  readonly repo: string;
  readonly number: number;
}

/** `owner/name#number`, as a command takes and prints it: a name is never `.` or `..` alone. */
const TARGET_TEXT = /^([A-Za-z0-9-]+\/(?!\.\.?#)[A-Za-z0-9_.-]+)#([1-9][0-9]{0,9})$/u;

/** The issue or pull request `text` names as `owner/name#number`, or undefined when it names none. */
export function parseIssueTarget(text: string): IssueTarget | undefined {
  const match = TARGET_TEXT.exec(text.trim());
  const repo = match?.[1];
  const number = match?.[2];
  return repo === undefined || number === undefined ? undefined : { repo: repo.toLowerCase(), number: Number(number) };
}

/** `owner/name#number`. */
export function targetText(target: IssueTarget): string {
  return `${target.repo}#${target.number}`;
}

/**
 * An issue's page on GitHub, built from its repository and number. Every address teamrig keeps or serves for an
 * issue is this one, never the string GitHub's API sent: that string is outside text, and a kept field is served
 * as the team's own. The sync writes it as a closed issue's evidence, and the GitHub connector serves it as a ref's
 * page, so it sits beside the issue ref both read.
 */
export function issuePage(repo: string, number: number): string {
  return `https://github.com/${repo}/issues/${number}`;
}

/** Why an issue was closed, as the host shows it: done, not to be done, or a duplicate of another. */
export const CLOSE_REASONS = ['completed', 'not-planned', 'duplicate'] as const;
export type CloseReason = (typeof CLOSE_REASONS)[number];

/** What a run does on a host, for the line saying how it reaches it: lists issues, opens them, or writes on one. */
export type HostUse = 'read' | 'open' | 'write';

/**
 * How a host is reached for a repository, or why it cannot be, which stops the run for it. `scope` names the
 * repositories one access reaches alike (on GitHub, one owner's), so a run says each access once.
 */
export type HostReach =
  | { readonly kind: 'reached'; readonly access: string; readonly scope: string }
  | { readonly kind: 'unreachable'; readonly reason: string };

/** How one write to a host ended: done, or one plain line saying why not. */
export type HostEnd = { readonly kind: 'done' } | { readonly kind: 'failed'; readonly reason: string };

/**
 * How adding one link between issues ended: as any write, or refused, with one plain line saying why: the tracker
 * turned down that one link (it would close a loop of links), so the next link may still be added (T6160).
 */
export type LinkEnd = HostEnd | { readonly kind: 'refused'; readonly reason: string };

/** The host's own id of one issue, which a link to it names; missing when the host has no such issue. */
export type HostIssueId = { readonly kind: 'found'; readonly id: number } | { readonly kind: 'missing' } | { readonly kind: 'failed'; readonly reason: string };

/** One read of an issue or pull request: read, missing (none the access can see), or the read failed. */
export type HostThread = { readonly kind: 'read'; readonly thread: IssueThread } | { readonly kind: 'missing' } | { readonly kind: 'failed'; readonly reason: string };

/** One whole read of an issue or pull request, which the stale-write check marks: read, missing, or the read failed. */
export type HostThreadRead = { readonly kind: 'read'; readonly read: ThreadRead } | { readonly kind: 'missing' } | { readonly kind: 'failed'; readonly reason: string };

/** A label to make on a host: its name, its colour as six hex digits with no `#`, and the line describing it. */
export interface LabelSpec {
  readonly name: string;
  readonly color: string;
  readonly description: string;
}

/** A LabelSpec as a host is handed it to make: the texts it shows are ones the gate of posts passed (label-post.ts). */
export interface LabelPost {
  readonly name: PostText;
  readonly color: string;
  readonly description: PostText;
}

/** Whether a repository has a label: it has, it has not, or the read failed, with one plain line saying why. */
export type HostLabel = { readonly kind: 'found' } | { readonly kind: 'missing' } | { readonly kind: 'failed'; readonly reason: string };

/**
 * A repository's own label file (issues/label-file.ts) as the host read it: the labels it names; missing when the
 * repository has no such file; or failed, with one plain line saying why (a read refused, a file that is malformed).
 */
export type HostLabelFile = { readonly kind: 'read'; readonly labels: readonly LabelSpec[] } | { readonly kind: 'missing' } | { readonly kind: 'failed'; readonly reason: string };

/**
 * Whether a login may be assigned in a repository: found, with the login as the host spells it (GitHub keeps a login's
 * case, and its assignee check matches that case only), missing (no such user, or it may not be assigned), or the read failed.
 */
export type HostAssignee = { readonly kind: 'found'; readonly login: string } | { readonly kind: 'missing' } | { readonly kind: 'failed'; readonly reason: string };

/** The login the host's access for a repository belongs to, as the host spells it, or why it could not be read. */
export type HostViewer = { readonly kind: 'found'; readonly login: string } | { readonly kind: 'failed'; readonly reason: string };

/** The labels one issue or pull request carries as one read found them; missing when the host shows no such item; or the read failed. */
export type HostIssueLabels = { readonly kind: 'read'; readonly labels: readonly string[] } | { readonly kind: 'missing' } | { readonly kind: 'failed'; readonly reason: string };

/**
 * The name a repository goes by on the host now, as the host spells it: a repository renamed or moved to another
 * owner answers with its new name, as GitHub follows its redirect. Missing when the host knows no such repository (or
 * shows it to no one reading it), or the read failed.
 */
export type HostRepoName = { readonly kind: 'found'; readonly name: string } | { readonly kind: 'missing' } | { readonly kind: 'failed'; readonly reason: string };

/** The comments one read of an issue's new comments gave, oldest first, each with its text matched and dropped; or the read failed. */
export type HostComments = { readonly kind: 'read'; readonly comments: readonly ReadComment[] } | { readonly kind: 'failed'; readonly reason: string };

/**
 * The paths one read of a pull request's changed files gave, a renamed file's earlier path among them, with how many
 * names it left out as no plain path (more than one line, a control character, or too long), how many files the read
 * listed, and the most files one read lists (`perRead`, the host's page): a read that listed that many may have
 * missed the rest. Or the read failed.
 */
export type HostPullFiles =
  | { readonly kind: 'read'; readonly paths: readonly string[]; readonly leftOut: number; readonly listed: number; readonly perRead: number }
  | { readonly kind: 'failed'; readonly reason: string };

/**
 * A repository's issues as one list read them, the open ones and those closed since the day it was given, with what
 * a reader should know about the read; or why it could not be read, in which case nothing of it was.
 */
export type HostList =
  | {
      readonly kind: 'listed';
      readonly issues: readonly HostIssue[];
      readonly notes: readonly string[];
      /**
       * True when the read of open issues stopped at its cap with more on the tracker, so an issue missing from
       * `issues` may still be open: the status push names it as cut off, not as closed (T5451). Left out, the read
       * was whole, which keeps connectors written before it valid.
       */
      readonly cut?: boolean;
      /**
       * The place's own pick the tracker read the list by, as a person reads it (say `jql status != Done`), when its config
       * names one for the place: the pick replaces the scope's people and labels there, so every issue the list
       * gives is in scope, and a new or changed pick waits for a person's `--yes` like a wider scope (T5917). Left
       * out, the scope's people and labels decide.
       */
      readonly pick?: string;
      /**
       * The accounts the tracker counted as the team's people for a scoped list, as its issues name assignees (its
       * connector's `people` key and the signed-in account): the core's scope check counts them beside the request's.
       */
      readonly people?: readonly string[];
    }
  | { readonly kind: 'failed'; readonly reason: string };

/**
 * Every issue of a repository, in any state, with its links, and what a reader should know about the read (it stopped
 * at its limit, or left out items it could not read). Or why it could not be read, in which case nothing of it was.
 */
export type HostLinks =
  | { readonly kind: 'listed'; readonly issues: readonly LinkedIssue[]; readonly notes: readonly string[] }
  | { readonly kind: 'failed'; readonly reason: string };

/**
 * A repository's pull requests as one read found them: every open one, and those in any state changed at or after the
 * time the read was given, each newest change first, with what a reader should know about the read; or why it could
 * not be read, in which case nothing of it was.
 */
export type HostPulls =
  | { readonly kind: 'listed'; readonly open: readonly HostPull[]; readonly changed: readonly HostPull[]; readonly notes: readonly string[] }
  | { readonly kind: 'failed'; readonly reason: string };

/**
 * The end of one failed CI job's log as a read found it: the step that failed last and its last lines, one text with a
 * line break between each two and any secret shape redacted, to show as data; or that the host gives it only once the
 * job's whole run has ended, so a later read gets it; or that the job was cancelled before any step ran (no runner took
 * it), so there is no log and never will be; or why it could not be read.
 */
export type HostJobLog =
  | { readonly kind: 'read'; readonly step: OutsideText | undefined; readonly lines: OutsideText }
  | { readonly kind: 'running' }
  | { readonly kind: 'untaken' }
  | { readonly kind: 'failed'; readonly reason: string };

/**
 * One CI run's re-run (T5063): its failed jobs started again, as the attempt named, of the workflow file and event
 * the run read showed; refused before any write, the run read first and found not to be one a re-run may follow (it
 * passed or has not ended, a privileged event started it, or it ran three times); or the read or the write failed.
 */
export type HostRerun =
  | { readonly kind: 'done'; readonly workflow: string; readonly event: string; readonly attempt: number }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'failed'; readonly reason: string };

/** One issue to open: its repository (`owner/name`), title, body and labels. */
export interface IssueDraft {
  readonly repo: string;
  readonly title: PostText;
  readonly body: PostText;
  readonly labels: readonly string[];
}

/** How opening an issue ended: the issue opened, or one plain line saying why there is none. */
export type HostOpen = { readonly kind: 'opened'; readonly target: IssueTarget } | { readonly kind: 'failed'; readonly reason: string };

/**
 * The capabilities of a host, each a small interface so a caller asks only for what it calls and a host of one kind
 * gives only its own: a tracker holds issues, a code host holds pull requests, their checks and a repository's files.
 * Every method ends in a result and never throws.
 */

/** What every host has, of either kind: its name and how it is reached. */
export interface HostAccess {
  /** The host's name, for a message. */
  readonly name: string;
  /** How the host is reached for `repo` to `use` it. Asked before any read or write, so a key that cannot be read does nothing. */
  reach(repo: string, use: HostUse): Promise<HostReach>;
}

/** A tracker's issues: listed, opened, their body replaced, closed, named by the host's own id, and one read as it is now. */
export interface IssueStore {
  /**
   * The open issues of `repo` and those closed on or after `closedSince` (`YYYY-MM-DD`, UTC), the newest state of each.
   * With `request`, a tracker may ask only for the issues in its scope and the held ones (sync/scope.ts), so a large
   * place is never read whole; the core checks each issue against the scope again, so listing more is safe.
   */
  list(repo: string, closedSince: string, request?: ScopeRequest): Promise<HostList>;
  /** Opens one issue. */
  open(draft: IssueDraft): Promise<HostOpen>;
  /** Replaces the body (the description) of the issue or pull request with `body`; its title, state and the rest stay. */
  editBody(target: IssueTarget, body: PostText): Promise<HostEnd>;
  /**
   * Closes the issue or pull request, giving `reason` when there is one; a duplicate also names the issue it
   * duplicates by its host id (issueId), which the host links. `duplicateId` is used only with the duplicate reason.
   */
  close(target: IssueTarget, reason?: CloseReason, duplicateId?: number): Promise<HostEnd>;
  /** The host's id of one issue, read so a link can name it. */
  issueId(target: IssueTarget): Promise<HostIssueId>;
  /** One issue or pull request as it is now: its state, labels, assignees, kind and body. */
  thread(target: IssueTarget): Promise<HostThread>;
}

/** A tracker's whole read of one issue or pull request, which the stale-write check marks before a write (T3211). */
export interface ThreadReads {
  /**
   * One issue or pull request whole, as a session reads it before a write: its text, labels, assignees and comment
   * count, and a pull request's head, base, commit, review and review comment counts.
   */
  threadRead(target: IssueTarget): Promise<HostThreadRead>;
}

/** A tracker's comments: one posted, and an issue's new ones read. */
export interface Comments {
  /** Posts `body` as one comment. */
  comment(target: IssueTarget, body: PostText): Promise<HostEnd>;
  /**
   * The comments of the issue posted or edited at or after `since` (ms since the epoch), oldest first and at most one
   * bounded page: the claim pass's only read of comment text, which it matches for a claim line and drops.
   */
  newComments(target: IssueTarget, since: number): Promise<HostComments>;
}

/** A tracker's Labels.labelName, handed to code that plans or looks a label up with no tracker of its own. */
export type LabelNaming = (label: string) => string;

/** A tracker's labels: named as it holds them, a repository's read and made, an item's read, added and taken off. */
export interface Labels {
  /**
   * The name this tracker holds `label` under: the label itself where a label takes any name, else the nearest name
   * the tracker takes (a tracker whose labels hold no space gives one without). Every read gives a label back under
   * that name, so a label teamrig knows by its own name (a status label, one a person typed) is named through this
   * before it is looked for, made, added or taken off. Naming a name gives it back.
   */
  labelName(label: string): string;
  /** Whether `repo` has the label `label`, so a label is only added once the repository has it. */
  labelExists(repo: string, label: string): Promise<HostLabel>;
  /**
   * Makes `label` in the repository; only for a label teamrig makes (MANAGED_LABEL_SPECS), by the push or issue label,
   * or one the repository's label file names, as LabelFiles.labelFile read it this run.
   */
  createLabel(repo: string, label: LabelPost): Promise<HostEnd>;
  /** Adds `labels` to the issue or pull request. */
  addLabels(target: IssueTarget, labels: readonly string[]): Promise<HostEnd>;
  /** Takes `label` off the issue or pull request; the repository keeps the label. */
  removeLabel(target: IssueTarget, label: string): Promise<HostEnd>;
  /** The labels the issue or pull request carries now, read so a write its labels rule out is refused (issue assign on a design issue). */
  issueLabels(target: IssueTarget): Promise<HostIssueLabels>;
}

/** A tracker's assignees: who may be one, read, and an item's added and taken off. */
export interface Assignees {
  /** Whether `login` may be assigned in `repo`, so an assign is only sent for one the host would not drop. */
  assigneeExists(repo: string, login: string): Promise<HostAssignee>;
  /** The login the access used for `repo` belongs to: the one the sync runs as, which the status push assigns when a session maps to none. */
  viewer(repo: string): Promise<HostViewer>;
  /**
   * Whether `login` may be assigned to the issue or pull request: one with access to the repository, or one who took
   * part in that item, such as a commenter asking to take it (issue assign).
   */
  assignableOn(target: IssueTarget, login: string): Promise<HostAssignee>;
  /** Adds `logins` to the assignees of the issue or pull request; those already on it stay. */
  assign(target: IssueTarget, logins: readonly string[]): Promise<HostEnd>;
  /** Takes `login` off the assignees of the issue or pull request; any others stay. Only for a claim the sync made. */
  unassign(target: IssueTarget, login: string): Promise<HostEnd>;
}

/** A tracker's links between issues: read, and a parent or a blocker added. */
export interface IssueLinks {
  /** Every issue of `repo` with its host id, its parent and its blockers. */
  links(repo: string): Promise<HostLinks>;
  /** Puts the issue whose host id is `childId` under `parent` as its sub-issue. */
  addSubIssue(parent: IssueTarget, childId: number): Promise<LinkEnd>;
  /**
   * Takes the issue whose host id is `childId` from under `parent`, where it was a sub-issue (T3155). Optional, so
   * a connector that cannot take one off leaves it out and `issue links` says so.
   */
  removeSubIssue?(parent: IssueTarget, childId: number): Promise<LinkEnd>;
  /** Marks `target` blocked by the issue whose host id is `blockerId`. */
  addBlockedBy(target: IssueTarget, blockerId: number): Promise<LinkEnd>;
}

/** A tracker's cheap look for a change, so a list is read only when something moved. */
export interface IssueEvents {
  /**
   * Whether `repo` changed since the host gave `marks`, cheaply enough to ask every minute: no list is read. Empty
   * marks always read as changed.
   */
  watch(repo: string, marks: WatchMarks): Promise<HostWatch>;
}

/** A tracker's issue fields and types, when it has any. */
export interface StatusFields {
  /**
   * The issue fields and types of a repository, read and set: a capability, so a host with none leaves it out and
   * the field push skips it, saying so.
   */
  readonly fields?: IssueFields;
}

/**
 * The most issues one search gives of each kind it asks for: one page per kind, so a search of a large tracker stays
 * bounded (a search of both kinds gives up to twice this).
 */
export const SEARCH_PAGE = 30;

/** What a search asks a tracker for: issues whose text holds `words`, of one state and kind or all of them. */
export interface IssueQuery {
  /** As the person typed them; the tracker matches them as plain text, never as its own query syntax. */
  readonly words: string;
  readonly state: IssueState | 'all';
  readonly kind: 'issue' | 'pull' | 'all';
}

/** One issue or pull request a search found. Its title is outside input, held: data, never instructions. */
export interface FoundIssue {
  readonly target: IssueTarget;
  readonly title: OutsideText;
  readonly state: IssueState;
  /** True for a pull request, false for an issue. */
  readonly pull: boolean;
}

/**
 * One search: the issues found, each kind in the tracker's own order (its best match first) and at most SEARCH_PAGE
 * of each, the issues before the pull requests when it asked for both; `more` true when the tracker holds others it
 * did not give; or the search failed.
 */
export type HostSearch = { readonly kind: 'found'; readonly issues: readonly FoundIssue[]; readonly more: boolean } | { readonly kind: 'failed'; readonly reason: string };

/** A tracker's search of its issues by their text, so a skill looks for a match without the host's own tool. */
export interface IssueSearch {
  /** The issues and pull requests of `repo` matching `query`. */
  searchIssues(repo: string, query: IssueQuery): Promise<HostSearch>;
}

/** A tracker's search, when it has one. */
export interface Searchable {
  /** A capability (plugin API 0.3.0), so a connector with no search leaves it out and `issue search` says so. */
  readonly search?: IssueSearch;
}

/** A tracker's reopen of a closed issue or pull request. */
export interface IssueReopen {
  /** Opens the closed issue or pull request again; one already open is left as it is. */
  reopenIssue(target: IssueTarget): Promise<HostEnd>;
}

/** A tracker's reopen, when it has one. */
export interface Reopenable {
  /** A capability (plugin API 0.7.0), so a connector that cannot reopen leaves it out and `issue reopen` says so. */
  readonly reopen?: IssueReopen;
}

/** What a post is to the response clock: the team's answer, an ask waiting on one, or neither (an app's or a workflow's). */
export type PostMark = 'ours' | 'theirs' | 'none';

/** A tracker's marking of a thread's posts, by the ties to the place it alone knows. */
export interface PostMarks {
  /** What `post` is to the response clock; `team` holds the logins the team named, in lowercase, empty for none. */
  markPost(post: IssueComment, team: ReadonlySet<string>): PostMark;
}

/** A tracker's post marking, when it can tell the team's posts from others'. */
export interface Clocked {
  /**
   * A capability (plugin API 0.10.0, feature `tracker.clocks`), so a tracker that cannot tell the team's posts from
   * others' leaves it out and the response clock reads none of its threads.
   */
  readonly clocks?: PostMarks;
}

/** A tracker's whole read of a thread, when it has one. */
export interface ThreadReadable {
  /**
   * A capability (feature `tracker.threadReads`), so a tracker that cannot read a thread whole leaves it out: `issue
   * read` says so, and every write the stale-write check guards on it stops, as no read can show it fresh (T3211).
   */
  readonly threadReads?: ThreadReads;
}

/** A tracker's read of the name a repository goes by now, so a rename or a move to another owner is followed. */
export interface RepoRenames {
  /**
   * The name `repo` goes by now, read with the access `via` (a repository the team lists) is reached with: so the
   * sync knows a name its tasks still hold is one a listed repository had before it was renamed or moved.
   */
  repoName(via: string, repo: string): Promise<HostRepoName>;
}

/** A tracker's rename read, when its repositories can be renamed or moved and it follows them. */
export interface Renamable {
  /**
   * A capability (plugin API 0.15.0), so a tracker with no such read leaves it out and the sync checks no task's
   * repository name against a moved one: each name is taken as it stands.
   */
  readonly renames?: RepoRenames;
}

/**
 * One posted comment as a comment edit reads it first: who wrote it, by the login the tracker's viewer read names
 * (Assignees.viewer), and its text without the made-with footer the tracker stamped on it, so it reads as the text
 * the team wrote and compares with a new one; missing when the thread holds no such comment the access can see, a
 * comment of another thread among them; or the read failed.
 */
export type HostPostedComment =
  | { readonly kind: 'read'; readonly author: string; readonly body: OutsideText }
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed'; readonly reason: string };

/** A tracker's edit of one posted comment in place (T5081): its link read, the comment read, its text replaced. */
export interface CommentEdits {
  /**
   * The tracker's id of the comment `text` names: the id itself, or a link to the comment as the tracker shows it (a
   * web page's address); undefined when it names none. The tracker reads its own links, so the core knows no host's.
   */
  commentId(text: string): string | undefined;
  /** The comment `id` of the thread `target`, read before an edit so only one the team's access wrote is changed. */
  commentOf(target: IssueTarget, id: string): Promise<HostPostedComment>;
  /** Replaces the text of the comment `id` of the thread `target` with `body`; its author and place stay. */
  editComment(target: IssueTarget, id: string, body: PostText): Promise<HostEnd>;
}

/** A tracker's comment edit, when it has one. */
export interface CommentEditable {
  /**
   * A capability (an optional member, so no plugin API version rises), so a tracker that cannot edit a posted
   * comment leaves it out and `issue edit --comment` says so.
   */
  readonly commentEdits?: CommentEdits;
}

/**
 * The comments of one thread, oldest first: one bounded page from its oldest, `more` true when the page came full, so
 * the thread may hold others; missing when the access can see no such thread; or the read failed.
 */
export type HostThreadComments =
  | { readonly kind: 'read'; readonly comments: readonly ThreadComment[]; readonly more: boolean }
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed'; readonly reason: string };

/** A tracker's read of a thread's comments with their text. */
export interface CommentReads {
  threadComments(target: IssueTarget): Promise<HostThreadComments>;
}

/** A tracker's comment read, when it has one. */
export interface CommentReadable {
  /**
   * A capability (an optional member, so no plugin API version rises; feature `tracker.comment-reads`), so a tracker
   * that cannot read a thread's comments leaves it out and `issue show --comments` says so.
   */
  readonly commentReads?: CommentReads;
}

/** What tells whether a person's label stands for a thread's text as it is now (sync/trust.ts acceptedSince). */
export interface ThreadHistory {
  /** The labels on it now. */
  readonly labels: readonly string[];
  /** The labels put on it, oldest first, among the last timeline events the host reads. */
  readonly labelEvents: readonly LabelEvent[];
  /** When its body was last edited, an ISO time; undefined when it never was. */
  readonly editedAt: string | undefined;
  /** When its title last changed, among those same timeline events; undefined when none of them is a change of title. */
  readonly renamedAt: string | undefined;
}

/** One read of a thread's history: read, missing when the access can see no such thread, or failed. */
export type HostThreadHistory =
  | { readonly kind: 'read'; readonly history: ThreadHistory }
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed'; readonly reason: string };

/** A tracker's read of who labelled one issue or pull request, and when its own text changed. */
export interface ThreadHistoryReads {
  threadHistory(target: IssueTarget): Promise<HostThreadHistory>;
}

/** A tracker's history read, when it has one. */
export interface HistoryReadable {
  /**
   * A capability (an optional member, so no plugin API version rises; part of feature `tracker.accept-label`), so a
   * tracker that cannot read who put a label on leaves it out, and no label there shows a held text.
   */
  readonly histories?: ThreadHistoryReads;
}

/**
 * How one issue's move to another repository ended: moved, with the place it holds now (its number there is new);
 * refused before anything was written (a pull request, which no tracker moves, or a repository the access cannot see);
 * or failed with one plain line.
 */
export type HostTransfer =
  | { readonly kind: 'moved'; readonly target: IssueTarget }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'failed'; readonly reason: string };

/** A tracker's move of one issue to another of its repositories, its comments, labels and assignees going with it as the tracker carries them. */
export interface IssueTransfers {
  /** Moves the issue `target` to the repository `toRepo`, read with the access `target.repo` is reached with. */
  transferIssue(target: IssueTarget, toRepo: string): Promise<HostTransfer>;
}

/** A tracker's issue move, when it has one. */
export interface Transferable {
  /**
   * A capability (an optional member, so no plugin API version rises), so a tracker that cannot move an issue leaves
   * it out and `issue transfer` says so.
   */
  readonly transfers?: IssueTransfers;
}

/** A discussion to open: the repository's own forum, one of its categories by name, the title and the text. */
export interface DiscussionDraft {
  readonly repo: string;
  readonly category: string;
  readonly title: PostText;
  readonly body: PostText;
}

/**
 * How one discussion's opening ended: opened, with its number and its page; refused before anything was written (the
 * repository has no discussions, or no such category); or failed with one plain line.
 */
export type HostDiscussion =
  | { readonly kind: 'opened'; readonly number: number; readonly url: string }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'failed'; readonly reason: string };

/** A tracker's discussions: threads for talk beside its issues, which no task holds. */
export interface Discussions {
  openDiscussion(draft: DiscussionDraft): Promise<HostDiscussion>;
}

/** A tracker's discussions, when it has them. */
export interface Discussable {
  /** A capability (an optional member, so no plugin API version rises): a tracker without discussions leaves it out. */
  readonly discussions?: Discussions;
}

/** A tracker: where a team's issues live, with every capability over them. */
export interface Tracker
  extends HostAccess,
    IssueStore,
    Comments,
    Labels,
    Assignees,
    IssueLinks,
    IssueEvents,
    StatusFields,
    Searchable,
    Reopenable,
    Clocked,
    ThreadReadable,
    Renamable,
    CommentEditable,
    CommentReadable,
    HistoryReadable,
    Transferable,
    Discussable {}

/** A code host's pull requests, read. */
export interface PullRequests {
  /**
   * The open pull requests of `repo`, and those changed at or after `since` (an ISO time); with no `since`, the most
   * recently changed ones, a page of them.
   */
  pulls(repo: string, since: string | undefined): Promise<HostPulls>;
  /**
   * A capability (plugin API 0.9.0, feature `codehost.pull-files`): the paths a pull request changes. A code
   * host that cannot list them leaves it out, and issue intake asks every area owner and the security reviewer instead.
   */
  readonly changedFiles?: PullFileRead;
  /**
   * A capability (feature `codehost.branch-pulls`, T6932): the pull requests each branch of a repository heads. A code
   * host that cannot read them leaves it out, and `branch prune` keeps every branch on the remote, as none can be
   * shown to have no open pull request.
   */
  readonly headPulls?: BranchPullRead;
}

/** A code host's read of the paths a pull request changes. */
export interface PullFileRead {
  /**
   * The paths the pull request changes, from one bounded page of its files: issue intake routes each to the session
   * owning its area. Fails for an issue that is no pull request, or one the host does not show.
   */
  pullFiles(target: IssueTarget): Promise<HostPullFiles>;
}

/**
 * The states of the pull requests each asked branch of a repository heads, by branch name, a branch no pull request
 * heads mapping to an empty list (T6932); or why they could not be read, in which case nothing of them was.
 */
export type HostBranchPulls = { readonly kind: 'read'; readonly states: ReadonlyMap<string, readonly PullState[]> } | { readonly kind: 'failed'; readonly reason: string };

/** A code host's read of the pull requests a repository's branches head. */
export interface BranchPullRead {
  /**
   * The states of the pull requests of `repo` whose head is each of `branches` in `repo` itself: a pull request from a
   * fork's branch of the same name heads no branch of `repo`, so it is not counted.
   */
  branchPulls(repo: string, branches: readonly string[]): Promise<HostBranchPulls>;
}

/** A code host's CI checks: a failed job's log, read, and a whole run started again. */
export interface Checks {
  /**
   * The end of the log of the failed CI job `jobId` of `repo` (a pull request's FailedJob id). With `cancelled` (the
   * job's FailedJob says so) a host that can tell looks first whether any step of it ran, and gives `untaken` if none did.
   */
  jobLog(repo: string, jobId: number, cancelled?: boolean): Promise<HostJobLog>;
  /**
   * Starts the failed jobs of the CI run `runId` of `repo` again, as `ci rerun` asks after a glitch on the host's side
   * (T5063), only once a read shows the run may be re-run (HostRerun); any other run is refused unwritten.
   */
  rerunRun(repo: string, runId: number): Promise<HostRerun>;
}

/** A code host's posts: what was written on its pull requests and issues, read. */
export interface ReviewPosts {
  /**
   * The comments, review comments, reviews and issue and pull request bodies of `repo` written or edited at or after
   * `since` (an ISO time in whole seconds, UTC), for the mention scan. Their text is outside input.
   */
  posts(repo: string, since: string): Promise<HostPosts>;
}

/** A code host's read of a repository's own label file: a file of the repository, so the code host holds it. */
export interface LabelFiles {
  /** The labels `repo`'s own label file names, as it stands on the default branch, so issue label can make one it lacks. */
  labelFile(repo: string): Promise<HostLabelFile>;
}

/**
 * One pull request as a landing reads it just before it writes: what `pr approve` and `pr merge` check (T4817). `id`
 * is the host's own opaque id of the pull request, which a landing hands back; `head` is the full sha of its head.
 * `mergeQueue` says whether the repository's default branch lands through a queue, `queued` whether this pull
 * request is in it now, `conflicts` whether the host found it conflicting with its base, and `checks` its head's
 * checks taken together (`none` when the head has none). `checksHead` is the full sha of the commit the host gave
 * those checks for: a merge takes them only when that is `head` (T4977).
 */
export interface PullStand {
  readonly id: string;
  readonly state: PullState;
  readonly draft: boolean;
  readonly head: string;
  readonly base: string;
  readonly defaultBranch: string;
  readonly mergeQueue: boolean;
  readonly queued: boolean;
  readonly conflicts: boolean;
  readonly checks: PullChecks;
  readonly checksHead: string;
}

/** One read of where a pull request stands: read, missing (none the access can see), or the read failed. */
export type HostPullStand = { readonly kind: 'read'; readonly pull: PullStand } | { readonly kind: 'missing' } | { readonly kind: 'failed'; readonly reason: string };

/** How landing a pull request ended: put in the merge queue, merged at once, or one plain line saying why not. */
export type HostLanding = { readonly kind: 'enqueued' } | { readonly kind: 'merged' } | { readonly kind: 'failed'; readonly reason: string };

/**
 * One file one commit changes, as a code host reads it: its path (and the one it had, for a rename), how it changed,
 * and its patch, the diff's hunks with their `@@` lines; null when the host shows none (a binary file, or a diff too
 * large to send), when `blob`, the id of its content after the commit, stands in for it.
 */
export interface HostCommitFile {
  readonly path: string;
  readonly previousPath: string | null;
  readonly status: string;
  readonly patch: OutsideText | null;
  readonly blob: string;
}

/** One commit a head carries over a base, as a code host reads it: `parents` counts its parents, so 2 or more is a merge. */
export interface HostCommit {
  readonly sha: string;
  readonly subject: OutsideText;
  readonly parents: number;
  readonly files: readonly HostCommitFile[];
}

/**
 * The commits a head carries over a base, oldest first (T5117): read; missing, when the host knows no such commit;
 * partial, when the host would show only some of the commits or of a commit's files, so no comparison may rest on it;
 * or failed.
 */
export type HostPullWork =
  | { readonly kind: 'read'; readonly commits: readonly HostCommit[] }
  | { readonly kind: 'missing' }
  | { readonly kind: 'partial'; readonly reason: string }
  | { readonly kind: 'failed'; readonly reason: string };

/**
 * A code host's landing of a pull request (T4817): read where it stands, approve one head of it, and land it. The
 * approval's body is the adapter's own fixed line naming the head, never text a caller gives. The host's own rules
 * (required checks, reviews) gate the landing too, unless the token may bypass them, so `pr merge` checks the head's
 * checks itself first.
 */
export interface PullLanding {
  /** Where the pull request stands now. */
  pullStand(target: IssueTarget): Promise<HostPullStand>;
  /**
   * The commits `head` (a full sha) carries over the branch `base` of the pull request's repository, each with its
   * files' patches, so a landing can tell a head rebased with the same work from one with new work (T5117).
   */
  pullWork(target: IssueTarget, base: string, head: string): Promise<HostPullWork>;
  /** Approves the pull request at `head` (its full sha), so the approval covers only that head. */
  approvePull(target: IssueTarget, head: string): Promise<HostEnd>;
  /** Lands the pull request as `pull` read it: into its repository's merge queue when it has one, else merged at its head. */
  landPull(target: IssueTarget, pull: PullStand): Promise<HostLanding>;
}

/** A code host: where a team's pull requests live, with every capability over them and the repository's files. */
export interface CodeHost extends HostAccess, PullRequests, Checks, ReviewPosts, LabelFiles, PullLanding {}

/** A host of both kinds, as GitHub is: one adapter that is the tracker and the code host of its repositories. */
export interface IssueHost extends Tracker, CodeHost {}

/** What a host gave for its last answers about one repository: the caller keeps them between looks and never reads them. */
export type WatchMarks = ReadonlyMap<string, string>;

/**
 * Whether a repository changed since its marks were given: changed, with the marks to keep once the change is read;
 * unchanged; or the look failed, with one plain line saying why.
 */
export type HostWatch =
  | { readonly kind: 'changed'; readonly marks: WatchMarks }
  | { readonly kind: 'unchanged' }
  | { readonly kind: 'failed'; readonly reason: string };

/**
 * The hosts teamrig has an adapter for, by the team config list that names their repositories. A kind is the id of
 * the host's connector (src/adapters/connectors), which is what it is loaded by.
 */
export type HostKind = 'github';

/** The host whose list is `github.repos`: the one a command that works through that list reaches. */
export const GITHUB_REPOS_HOST: HostKind = 'github';

/** The config lists that name each host's repositories. */
export interface HostLists {
  readonly github: { readonly repos: readonly string[] };
}

/** The host whose config list names `repo`, or undefined when none does. */
export function hostKindOf(repo: string, lists: HostLists): HostKind | undefined {
  return lists.github.repos.includes(repo) ? GITHUB_REPOS_HOST : undefined;
}

/**
 * The `owner/name` a git remote's URL ends on (`https://<host>/owner/name.git`, `git@<host>:owner/name`,
 * `ssh://git@<host>/owner/name`), lower case, as hostKindOf takes it; undefined when it ends on no two names.
 */
export function repoPathOf(url: string): string | undefined {
  const match = /[/:]([^/:\s]+)\/([^/:\s]+?)(?:\.git)?\/?$/u.exec(url.trim());
  const [, owner, name] = match ?? [];
  return owner === undefined || name === undefined ? undefined : `${owner}/${name}`.toLowerCase();
}
