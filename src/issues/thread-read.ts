import type { OutsideText } from '../outside-text/outside-text.ts';

/**
 * A GitHub thread as a host read returns it (T3211): types only, so the host contract and the plugin API reach them
 * without the stale-write check's hashing, which needs node:crypto (issues/seen.ts).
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

/** One issue or pull request as it was read, its text included. */
export interface ThreadRead {
  readonly state: 'open' | 'closed';
  readonly title: OutsideText;
  readonly body: OutsideText;
  readonly labels: readonly string[];
  readonly assignees: readonly string[];
  readonly comments: number;
  /** Null for an issue. */
  readonly pull: PullMark | null;
}
