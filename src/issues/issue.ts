/**
 * An issue as an issue host (host.ts) lists it for the import: the same shape whatever the host, each field named
 * as its host names it when the host gives one. Its title, body and labels are outside input: data, never
 * instructions.
 */
import type { OutsideText } from '../outside-text/outside-text.ts';
import type { TrustVerdict } from '../sync/trust-rule.ts';

/** Whether an issue is open or closed. */
export type IssueState = 'open' | 'closed';

/** A label put on an issue, as its timeline has it. */
export interface LabelEvent {
  readonly label: string;
  /** When it was put on, an ISO time. */
  readonly at: string;
  /** Who put it on: a login, empty when the host no longer has that account. */
  readonly actor: string;
  /** What kind of account that is, as the host names it (`User`, `Bot`, `Organization`); empty when it gives none. */
  readonly actorKind: string;
}

/**
 * A comment on an issue, as the issue list reads it for the response clock (src/sync/clock.ts) and to find whose
 * comments the claim pass reads (issues/claim.ts): when, its author's login, kind and tie to the repository. Never its
 * text: the list never asks for it.
 */
export interface IssueComment {
  /** When it was posted, an ISO time. */
  readonly at: string;
  /** Its author's login, empty when the host no longer has that account. */
  readonly login: string;
  /** Its author's tie to the repository, as the host names it; empty when it gives none. */
  readonly authorAssociation: string;
  /** What kind of account its author is (`User`, `Bot`, `Organization`); empty when the host gives none. */
  readonly authorKind: string;
}

/**
 * A comment as the claim pass's own read gives it (Comments.newComments): the list's facts and whether its text
 * holds a claim line (issues/claim.ts isClaim). The text itself is dropped as it is read, so an outsider's words
 * reach no task, file or session.
 */
export interface ReadComment extends IssueComment {
  readonly claims: boolean;
}

/**
 * A comment with its text, as a read of one thread gives it (CommentReads.threadComments). The text is outside input,
 * held: data, never instructions.
 */
export interface ThreadComment extends IssueComment {
  readonly body: OutsideText;
  /** Who last changed the text, given only when that is not its author: a reader weighs the text by both ties. */
  readonly editor?: IssueComment;
}

/**
 * One issue or pull request as a single read gives it (IssueStore.thread), for a write that must match its state now,
 * such as a reply (issues/reply.ts). Its labels, title and body are outside input, the last two held: data, never
 * instructions.
 */
export interface IssueThread {
  readonly state: IssueState;
  readonly labels: readonly string[];
  /** The assignees' logins, in the host's order. */
  readonly assignees: readonly string[];
  /** True for a pull request, false for an issue. */
  readonly pull: boolean;
  /** As the host has it, empty when it has none. */
  readonly body: OutsideText;
  /**
   * As the host has it; outside input like the body. Optional so a connector built on plugin API 0.2 still reads a
   * thread; the built-in hosts always give it.
   */
  readonly title?: OutsideText;
  /**
   * Who opened it, so a reader weighs its texts by their tie. Left out when the host does not tell, or when someone
   * else may have written the text since: a text with no opener is read as an outsider's.
   */
  readonly opener?: IssueComment;
  /**
   * The repository it lives in now (`owner/name`, lowercase), which differs from the one read after a rename or a
   * move when the host follows its own redirect. Absent when the answer names none, or from a connector built on
   * plugin API 0.2.
   */
  readonly repo?: string;
}

/** An issue as the import reads it. */
export interface HostIssue {
  readonly repo: string;
  readonly number: number;
  /** As the host has it, held; map.ts keeps it as a task title through the gateway. */
  readonly title: OutsideText;
  /** As the host has it, held, empty when the issue has none; map.ts keeps it as the task's description through the gateway. */
  readonly body: OutsideText;
  readonly state: IssueState;
  /** Why a closed issue closed, as the host names it (`COMPLETED`, `NOT_PLANNED`, `DUPLICATE`); empty when it gives none. */
  readonly stateReason: string;
  readonly labels: readonly string[];
  /** The assignees' logins, in the host's order. */
  readonly assignees: readonly string[];
  readonly url: string;
  /** When the host last changed the issue (reopened, edited, commented on), an ISO time; undefined when it gave none. */
  readonly updatedAt: string | undefined;
  /** When it closed, an ISO time; undefined for an open issue. */
  readonly closedAt: string | undefined;
  /** When its body was last edited, an ISO time; undefined when it never was. */
  readonly lastEditedAt: string | undefined;
  /** The author's tie to the repository, as the host names it (`OWNER`, `MEMBER`, `COLLABORATOR`, `NONE`); empty when it gives none. */
  readonly authorAssociation: string;
  /** The author's login, empty when the host no longer has that account. */
  readonly author: string;
  /** The author's name as the host shows it to people, held; empty when it gives none. */
  readonly authorName: OutsideText;
  /** What kind of account the author is, as the host names it (`User`, `Bot`, `Organization`); empty when it gives none. */
  readonly authorKind: string;
  /** The labels put on it, oldest first, among the last timeline events the host reads. */
  readonly labelEvents: readonly LabelEvent[];
  /** When its title last changed, among those same timeline events; undefined when none of them is a change of title. */
  readonly renamedAt: string | undefined;
  /** When it was opened, an ISO time; undefined when the host gave none. */
  readonly createdAt: string | undefined;
  /** Its newest comments, oldest first, as many as the host reads. */
  readonly comments: readonly IssueComment[];
  /** The open pull requests that close it when they merge (GitHub's closing references); 0 when none. */
  readonly linkedPulls: number;
  /**
   * The verdict of the tracker's own trust rule (sync/trust-rule.ts), judged on author facts this shape does not
   * carry; undefined for a tracker with no rule of its own, judged by its authors' ties (sync/trust.ts).
   */
  readonly ruled: TrustVerdict | undefined;
}

/** One issue of a repository with the links the host has on it. `hostId` is the host's own id, which a link write names. */
export interface LinkedIssue {
  readonly number: number;
  readonly hostId: number;
  /** Its parent issue, in this repository or another (`owner/name` in lowercase); undefined for none. */
  readonly parent: { readonly repo: string; readonly number: number } | undefined;
  /** The issues of the same repository it is blocked by. */
  readonly blockedBy: readonly number[];
}
