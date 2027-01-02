import type { OutsideText } from '../outside-text/outside-text.ts';
import type { PostText } from '../outside-text/post-text.ts';
import type { HostEnd } from './host.ts';

/**
 * Who works on one private security advisory beside the repository's own maintainers: the users by login and the
 * teams by slug, each list whole as the host keeps it. A reporter the host lists among them is one of these users.
 */
export interface AdvisoryCollaborators {
  readonly users: readonly string[];
  readonly teams: readonly string[];
}

/**
 * One security advisory of a repository that is not yet published or closed: a report still in triage, or a draft.
 * Its id is the host's own; its summary is a reporter's text, held as every outside text is. The reporter is the login
 * that opened it, missing when the host names none.
 */
export interface OpenAdvisory {
  readonly id: string;
  readonly summary: OutsideText;
  readonly state: 'triage' | 'draft';
  readonly collaborators: AdvisoryCollaborators;
  readonly reporter?: string;
}

/** One comment in an advisory's private thread: the host's own id of it, and its text, held as every outside text is. */
export interface AdvisoryComment {
  readonly id: number;
  readonly body: OutsideText;
}

/** An advisory's private thread, every comment this access sees; or the read failed, with one plain line saying why. */
export type AdvisoryThread = { readonly kind: 'read'; readonly comments: readonly AdvisoryComment[] } | { readonly kind: 'failed'; readonly reason: string };

/** One comment of an advisory's thread read back; or the read failed, with one plain line saying why. */
export type AdvisoryCommentRead = { readonly kind: 'read'; readonly comment: AdvisoryComment } | { readonly kind: 'failed'; readonly reason: string };

/**
 * How posting an answer ended: posted, with the host's id of the comment; refused, so the thread holds nothing new; or
 * unsure, when the post may have reached the host (stopped, cut off, an answer that names no comment). A comment cannot
 * be unsent, so an unsure end is never read as a refusal to try again after.
 */
export type AnswerEnd =
  | { readonly kind: 'posted'; readonly commentId: number }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'unsure'; readonly reason: string };

/** The open advisories of a repository, oldest first; or the read failed, with one plain line saying why. */
export type HostAdvisories = { readonly kind: 'read'; readonly advisories: readonly OpenAdvisory[] } | { readonly kind: 'failed'; readonly reason: string };

/**
 * A repository's private security advisories (T7373): the open ones read with who collaborates on each, one's
 * collaborators set, a report in triage accepted as a draft (T7616), and an answer posted in one's private thread
 * (T8118). The set replaces both lists whole, so a caller
 * reads them first and sends every user and team the advisory keeps, its reporter among them; the accept changes the
 * state alone, from triage to draft, and nothing else of an advisory (its text, severity or credits) is changed. A port
 * of its own, not a tracker capability: few trackers keep private advisories (owner decision on T7373).
 */
export interface Advisories {
  /** The open advisories of `repo`, with who collaborates on each. */
  openAdvisories(repo: string): Promise<HostAdvisories>;
  /** Sets who collaborates on the advisory `id` of `repo` to `collaborators`, both lists whole. */
  setCollaborators(repo: string, id: string, collaborators: AdvisoryCollaborators): Promise<HostEnd>;
  /** Accepts the report `id` of `repo`, still in triage, as a draft advisory: still private, now the maintainers' to fix and publish. */
  acceptReport(repo: string, id: string): Promise<HostEnd>;
  /**
   * The private thread of the advisory `id` of `repo`. A host may show an access with read rights only an empty thread,
   * so an empty one does not prove that nothing was posted.
   */
  readThread(repo: string, id: string): Promise<AdvisoryThread>;
  /** The comment `commentId` in the private thread of the advisory `id` of `repo`. */
  readAnswer(repo: string, id: string, commentId: number): Promise<AdvisoryCommentRead>;
  /** Posts `text`, which the gate passed, exactly as given, as one comment in the private thread of the advisory `id` of `repo`. */
  postAnswer(repo: string, id: string, text: PostText): Promise<AnswerEnd>;
}
