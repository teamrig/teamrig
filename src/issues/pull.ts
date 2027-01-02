import type { OutsideText } from '../outside-text/outside-text.ts';
import type { IssueComment } from './issue.ts';

/**
 * A pull request as an issue host (host.ts) lists it for the monitor: what tells it that something happened to one
 * (opened, merged, closed, a conflict, failing checks, a review) and who opened it from where. Its title is outside
 * input: data, never instructions. A monitor reads no body and no comment text.
 */

/**
 * A check of the last commit that ended failed (failed, timed out, cancelled, or never started), with the host's id
 * for it: on GitHub a check run's id is its Actions job's id, which the failed-log read takes (gh.ts).
 */
export interface FailedJob {
  /** The check's name as the host has it (an Actions job's name, such as `check (ubuntu-latest)`). */
  readonly name: OutsideText;
  readonly id: number;
  /** It ended cancelled, maybe before any step ran (HostJobLog `untaken`), so it may say nothing of the change. */
  readonly cancelled?: true;
}

/** Whether a pull request is open, merged, or closed without merging. */
export type PullState = 'open' | 'merged' | 'closed';

/** Whether it merges cleanly into its base; `unknown` while the host has not worked it out yet. */
export const PULL_MERGEABLE = ['mergeable', 'conflicting', 'unknown'] as const;
export type PullMergeable = (typeof PULL_MERGEABLE)[number];

/** Its last commit's checks taken together: `failing` once any failed, errored or was cancelled; `none` when it has none. */
export const PULL_CHECKS = ['passing', 'failing', 'pending', 'none'] as const;
export type PullChecks = (typeof PULL_CHECKS)[number];

/** The review it needs or has: approved, changes asked for, a review still needed, or none asked for. */
export const PULL_REVIEWS = ['approved', 'changes-requested', 'review-required', 'none'] as const;
export type PullReview = (typeof PULL_REVIEWS)[number];

/** An open pull request the host was told to land by itself: in its merge queue, set to merge once its checks pass, or both. */
export interface PullLandingState {
  /** It stands in the merge queue. */
  readonly queued: boolean;
  /** Auto-merge is on: since when, an ISO time, and whether a bot switched it on. Left out while it is off. */
  readonly auto?: { readonly at: string; readonly bot: boolean };
}

export interface HostPull {
  readonly repo: string;
  readonly number: number;
  /** As the host has it: outside input, quoted as data wherever it is shown. */
  readonly title: OutsideText;
  readonly url: string;
  readonly state: PullState;
  readonly draft: boolean;
  /** When it was opened, an ISO time. */
  readonly createdAt: string;
  /** When the host last changed it (a push, comment, review, check or label), an ISO time. */
  readonly updatedAt: string;
  /** When it merged, an ISO time; undefined unless merged. */
  readonly mergedAt: string | undefined;
  /** When it closed, merged or not, an ISO time; undefined while open. */
  readonly closedAt: string | undefined;
  /** The author's tie to the repository, as the host names it (`OWNER`, `MEMBER`, `COLLABORATOR`, `NONE`); empty when it gives none. */
  readonly authorAssociation: string;
  /** The author's login, empty when the host no longer has that account. */
  readonly author: string;
  /** What kind of account the author is (`User`, `Bot`, `Organization`); empty when the host gives none. */
  readonly authorKind: string;
  /**
   * Its newest comments and submitted reviews, as many of each as the host reads, oldest first: when and by whom,
   * never their text; empty from a read of changed pull requests, which asks for none. The response clock reads who
   * spoke last (src/sync/clock.ts).
   */
  readonly posts: readonly IssueComment[];
  /** The branch it would merge, by the name its author gave it: outside input. */
  readonly head: OutsideText;
  /** The sha of its last commit, whose checks `checks` and `failedJobs` are; left out when the host gave none. */
  readonly headCommit?: string;
  /** True when that branch lives in another repository (a fork): its name then says nothing about this team's tasks. */
  readonly fork: boolean;
  readonly mergeable: PullMergeable;
  readonly checks: PullChecks;
  readonly review: PullReview;
  /**
   * How it is on its way to landing. Left out when it is not, when the host cannot tell, and from a read of changed
   * pull requests, which does not ask.
   */
  readonly landing?: PullLandingState;
  /** The failed checks of its last commit, at most the first the query reads (queries.ts); empty when none failed. */
  readonly failedJobs: readonly FailedJob[];
  /**
   * Every failure of its last commit is a cancelled job, or the one other failed check that started after all the rest
   * had ended (a summary of them). Left out when the host cannot tell.
   */
  readonly cancelledOnly?: true;
  /** The issues of its own repository it closes once merged, at most the first the query reads (queries.ts). */
  readonly closes: readonly number[];
}
