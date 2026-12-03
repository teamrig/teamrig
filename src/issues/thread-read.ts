/**
 * A GitHub thread as a host read returns it (T3211): plain types only, so the host contract and the plugin API reach
 * them without the stale-write check's hashing, which needs node:crypto (issues/seen.ts).
 */

/** What a pull request has beyond an issue's fields. */
export interface PullMark {
  /** The head commit's sha: an approve or a merge binds to it. */
  readonly head: string;
  readonly base: string;
  readonly commits: number;
  readonly reviews: number;
  readonly reviewComments: number;
}

/**
 * Who opened a pull request and from which branch (T2705): what tells whether its branch is one of the team's own,
 * naming one of its tasks (sync/pull-news.ts ownBranchTask). Kept apart from {@link PullMark}, the stored stale-write
 * mark, as none of it is a change a session must have read.
 */
export interface PullAuthor {
  /** The branch it would merge. */
  readonly head: string;
  /** True when that branch lives in another repository (a fork). */
  readonly fork: boolean;
  /** The author's login, empty when the host no longer has that account. */
  readonly author: string;
  /** The author's tie to the repository, as the host names it (`OWNER`, `MEMBER`, `COLLABORATOR`, `NONE`); empty when it gives none. */
  readonly authorAssociation: string;
}

/** One issue or pull request as it was read, its text included. */
export interface ThreadRead {
  readonly state: 'open' | 'closed';
  readonly title: string;
  readonly body: string;
  readonly labels: readonly string[];
  readonly assignees: readonly string[];
  readonly comments: number;
  /** Null for an issue. */
  readonly pull: PullMark | null;
}
