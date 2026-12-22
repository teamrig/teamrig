import { EXIT_CLEAN, EXIT_FINDINGS } from '../lib/exit.ts';
import { isRecord, recordField, stringField } from '../lib/guards.ts';
import type { RunGh } from './every-check.ts';

/**
 * The pull request a merge queue group was built for, from the group's branch, `gh-readonly-queue/<base>/pr-<number>-<sha>`
 * (the event's head_ref spells it with `refs/heads/` before it), or undefined for any other name.
 */
export function queuedPullNumber(headRef: string): number | undefined {
  const number = /^(?:refs\/heads\/)?gh-readonly-queue\/.+\/pr-([1-9]\d*)-[0-9a-f]{40}$/.exec(headRef)?.[1];
  return number === undefined ? undefined : Number(number);
}

/** One review of a pull request, as the reviews API lists it. */
export interface Review {
  /** Undefined for a review by a deleted account, which counts for no one. */
  readonly reviewer: string | undefined;
  /** APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED or PENDING. */
  readonly state: string;
  /** The head the review was given at; null when GitHub no longer knows the commit. */
  readonly commitId: string | null;
}

/** What the check reads of a pull request and its reviewers. */
export interface PullReads {
  headSha(number: number): Promise<string>;
  reviews(number: number): Promise<readonly Review[]>;
  /** The reviewer's permission on the repository: admin, maintain, write, triage, read or none. */
  permission(login: string): Promise<string>;
}

/** The head sha of `GET /repos/{repo}/pulls/{number}`, refusing a body in a shape GitHub never sends. */
export function headShaOf(payload: unknown): string {
  const head = isRecord(payload) ? recordField(payload, 'head') : undefined;
  const sha = head === undefined ? undefined : stringField(head, 'sha');
  if (sha === undefined || !/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error('the pull request has no head sha');
  }
  return sha;
}

/** The reviews of one page of `GET /repos/{repo}/pulls/{number}/reviews`, refusing one in a shape GitHub never sends. */
export function reviewsPageOf(payload: unknown): Review[] {
  if (!Array.isArray(payload)) {
    throw new Error('the reviews page is not a list');
  }
  return payload.map((review: unknown): Review => {
    const state = isRecord(review) ? stringField(review, 'state') : undefined;
    if (!isRecord(review) || state === undefined) {
      throw new Error('a listed review has no state');
    }
    const user = recordField(review, 'user');
    return { reviewer: user === undefined ? undefined : stringField(user, 'login'), state, commitId: stringField(review, 'commit_id') ?? null };
  });
}

/** The permission of `GET /repos/{repo}/collaborators/{login}/permission`, refusing a body in a shape GitHub never sends. */
export function permissionOf(payload: unknown): string {
  const permission = isRecord(payload) ? stringField(payload, 'permission') : undefined;
  if (permission === undefined) {
    throw new Error("the reviewer's permission is not given");
  }
  return permission;
}

/**
 * Whether a gh call failed on GitHub's 404, which gh prints as `(HTTP 404)` on stderr and execFile's error carries in
 * its message. Only the permission read may take this as an answer: anyone may review a public pull request, so a 404
 * for a reviewer who is no collaborator must count as no access, not fail every group of that pull request.
 */
export function isNotFound(error: unknown): boolean {
  return error instanceof Error && /\(HTTP 404\)/.test(error.message);
}

/** The most reviews the API returns on one page. */
export const REVIEWS_PER_PAGE = 100;

/** The reads through the GitHub CLI, which takes the job's token from GH_TOKEN, so no token passes through this code. */
export function ghPullReads(gh: RunGh, repo: string): PullReads {
  const read = async (path: string): Promise<unknown> => JSON.parse(await gh(['api', path]));
  return {
    headSha: async (number) => headShaOf(await read(`repos/${repo}/pulls/${number}`)),
    reviews: async (number) => {
      const reviews: Review[] = [];
      for (let page = 1; ; page += 1) {
        const listed = reviewsPageOf(await read(`repos/${repo}/pulls/${number}/reviews?per_page=${REVIEWS_PER_PAGE}&page=${page}`));
        reviews.push(...listed);
        if (listed.length < REVIEWS_PER_PAGE) {
          return reviews;
        }
      }
    },
    permission: async (login) => {
      try {
        return permissionOf(await read(`repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`));
      } catch (error) {
        // A 404 can only take a reviewer out of the writers, never pass a group; any other failure still rejects.
        if (isNotFound(error)) {
          return 'none';
        }
        throw error;
      }
    },
  };
}

/**
 * The permissions whose review GitHub's approval rule counts: anyone may review a public pull request, and a read-only
 * collaborator's approval of the moved head must not pass the check where GitHub would not count it.
 */
const WRITERS: ReadonlySet<string> = new Set(['admin', 'maintain', 'write']);

/** The review states that change a reviewer's stand; a comment after an approval leaves the approval standing. */
const STANDING: ReadonlySet<string> = new Set(['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED']);

/** The reviewers, each once, whose stand the reviews change: the only ones whose permission the check reads. */
export function standingReviewers(reviews: readonly Review[]): readonly string[] {
  return [...new Set(reviews.flatMap((review) => (review.reviewer !== undefined && STANDING.has(review.state) ? [review.reviewer] : [])))];
}

/**
 * Why the reviews do not approve `head`, or undefined when they do: the newest standing review of each reviewer with
 * write access (`writers`), in the API's order (oldest first), must hold no change request and at least one approval
 * at `head`. A dismissed approval or one at an older commit approves nothing.
 */
export function approvalFault(reviews: readonly Review[], head: string, writers: ReadonlySet<string>): string | undefined {
  const newest = new Map<string, Review>();
  for (const review of reviews) {
    if (review.reviewer !== undefined && writers.has(review.reviewer) && STANDING.has(review.state)) {
      newest.set(review.reviewer, review);
    }
  }
  const requests = [...newest.values()].filter((review) => review.state === 'CHANGES_REQUESTED');
  if (requests.length > 0) {
    return `changes requested by ${requests.map((review) => review.reviewer).join(', ')}`;
  }
  if ([...newest.values()].some((review) => review.state === 'APPROVED' && review.commitId === head)) {
    return undefined;
  }
  const older = [...newest.values()].filter((review) => review.state === 'APPROVED');
  return older.length > 0 ? `approved only at ${older.map((review) => review.commitId ?? 'an unknown commit').join(', ')}` : 'no standing approval by a reviewer with write access';
}

/** The run the check reads from the environment GitHub Actions sets, and the group branch the workflow passes. */
export interface QueueRun {
  readonly event: string;
  /** The merge group's head_ref; empty on any other event. */
  readonly headRef: string;
}

export function queueRunFromEnv(env: Readonly<Record<string, string | undefined>>): QueueRun {
  return { event: env['GITHUB_EVENT_NAME'] ?? '', headRef: env['HEAD_REF'] ?? '' };
}

/**
 * Fails a merge queue group unless its pull request's current head is approved. The queue reads reviews when the
 * pull request enters it; this runs on each group build, so a group lands only at a head a writer approved, and one
 * whose head moved leaves the queue. A group branch it cannot read fails, and a failed
 * read rejects, so the check never passes on what it could not read.
 */
export async function checkApprovedHead(run: QueueRun, reads: PullReads, out: (line: string) => void): Promise<number> {
  if (run.event !== 'merge_group') {
    out(`approved-head: a ${run.event || 'run with no event'} has no merge queue group to check`);
    return EXIT_CLEAN;
  }
  const number = queuedPullNumber(run.headRef);
  if (number === undefined) {
    out(`approved-head: the group branch "${run.headRef}" names no pull request`);
    return EXIT_FINDINGS;
  }
  const head = await reads.headSha(number);
  const reviews = await reads.reviews(number);
  const writers = new Set<string>();
  for (const reviewer of standingReviewers(reviews)) {
    if (WRITERS.has(await reads.permission(reviewer))) {
      writers.add(reviewer);
    }
  }
  const fault = approvalFault(reviews, head, writers);
  if (fault !== undefined) {
    out(`approved-head: pull request #${number} is not approved at its head ${head}: ${fault}`);
    return EXIT_FINDINGS;
  }
  out(`approved-head: pull request #${number} is approved at its head ${head}`);
  return EXIT_CLEAN;
}
