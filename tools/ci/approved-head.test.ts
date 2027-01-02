import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EXIT_CLEAN, EXIT_FINDINGS } from '../lib/exit.ts';
import {
  approvalFault,
  checkApprovedHead,
  ghPullReads,
  headShaOf,
  isNotFound,
  permissionOf,
  queuedPullNumber,
  queueRunFromEnv,
  REVIEWS_PER_PAGE,
  reviewsPageOf,
  standingReviewers,
  type PullReads,
  type QueueRun,
  type Review,
} from './approved-head.ts';
import type { RunGh } from './every-check.ts';

const HEAD = 'a'.repeat(40);
const OLDER = 'b'.repeat(40);
const BASE = 'c'.repeat(40);
const GROUP: QueueRun = { event: 'merge_group', headRef: `refs/heads/gh-readonly-queue/main/pr-4242-${BASE}` };
const WRITERS: ReadonlySet<string> = new Set(['maintainer', 'second']);

function review(state: string, commitId: string | null = HEAD, reviewer = 'maintainer'): Review {
  return { reviewer, state, commitId };
}

/** Reads that serve one pull request's head, its reviews and each reviewer's permission, recording what was read. */
function readsOf(head: string, reviews: readonly Review[], permissions: Readonly<Record<string, string>>): { reads: PullReads; read: string[] } {
  const read: string[] = [];
  return {
    read,
    reads: {
      headSha: (number) => {
        read.push(`head #${number}`);
        return Promise.resolve(head);
      },
      reviews: (number) => {
        read.push(`reviews #${number}`);
        return Promise.resolve(reviews);
      },
      permission: (login) => {
        read.push(`permission ${login}`);
        const permission = permissions[login];
        return permission === undefined ? Promise.reject(new Error(`HTTP 502 for ${login}`)) : Promise.resolve(permission);
      },
    },
  };
}

async function check(run: QueueRun, reviews: readonly Review[], permissions: Readonly<Record<string, string>> = { maintainer: 'admin' }): Promise<{ code: number; lines: string[]; read: string[] }> {
  const lines: string[] = [];
  const { reads, read } = readsOf(HEAD, reviews, permissions);
  const code = await checkApprovedHead(run, reads, (line) => lines.push(line));
  return { code, lines, read };
}

describe('queuedPullNumber', () => {
  it("reads the pull request from a group's branch, with or without refs/heads/, on any base", () => {
    assert.equal(queuedPullNumber(`refs/heads/gh-readonly-queue/main/pr-4242-${BASE}`), 4242);
    assert.equal(queuedPullNumber(`gh-readonly-queue/release/next/pr-7-${BASE}`), 7);
  });

  it('reads no pull request from any other name', () => {
    for (const name of ['', 'main', `gh-readonly-queue/main/pr--${BASE}`, `gh-readonly-queue/main/pr-0-${BASE}`, 'gh-readonly-queue/main/pr-12-abc', `gh-readonly-queue//pr-12-${BASE}`, `refs/heads/other/main/pr-12-${BASE}`, `gh-readonly-queue/main/pr-12-${BASE}x`]) {
      assert.equal(queuedPullNumber(name), undefined, name);
    }
  });
});

describe('standingReviewers', () => {
  it('names each reviewer whose stand a review changes, once, and no deleted account', () => {
    const reviews = [review('APPROVED'), review('COMMENTED', HEAD, 'passer-by'), review('DISMISSED'), review('CHANGES_REQUESTED', HEAD, 'second'), { reviewer: undefined, state: 'APPROVED', commitId: HEAD }];
    assert.deepEqual(standingReviewers(reviews), ['maintainer', 'second']);
  });
});

describe('approvalFault', () => {
  it('passes an approval at the head', () => {
    assert.equal(approvalFault([review('APPROVED')], HEAD, WRITERS), undefined);
  });

  it('fails an approval of an older commit, as a push after it moved the head', () => {
    assert.equal(approvalFault([review('APPROVED', OLDER)], HEAD, WRITERS), `approved only at ${OLDER}`);
  });

  it('fails a dismissed approval, even one at the head', () => {
    assert.equal(approvalFault([review('APPROVED'), review('DISMISSED')], HEAD, WRITERS), 'no standing approval by a reviewer with write access');
  });

  it('fails a change request after the approval', () => {
    assert.equal(approvalFault([review('APPROVED'), review('CHANGES_REQUESTED')], HEAD, WRITERS), 'changes requested by maintainer');
  });

  it("fails a second writer's change request beside an approval at the head", () => {
    assert.equal(approvalFault([review('APPROVED'), review('CHANGES_REQUESTED', HEAD, 'second')], HEAD, WRITERS), 'changes requested by second');
  });

  it('fails a pull request with no reviews', () => {
    assert.equal(approvalFault([], HEAD, WRITERS), 'no standing approval by a reviewer with write access');
  });

  it('keeps an approval a later comment follows, as GitHub does', () => {
    assert.equal(approvalFault([review('APPROVED'), review('COMMENTED'), review('PENDING')], HEAD, WRITERS), undefined);
  });

  it('passes an approval at the head after an older one was dismissed', () => {
    assert.equal(approvalFault([review('APPROVED', OLDER), review('DISMISSED', OLDER), review('APPROVED')], HEAD, WRITERS), undefined);
  });

  it('counts no review by a reviewer without write access, approval or change request', () => {
    assert.equal(approvalFault([review('APPROVED', OLDER), review('APPROVED', HEAD, 'reader')], HEAD, WRITERS), `approved only at ${OLDER}`);
    assert.equal(approvalFault([review('APPROVED'), review('CHANGES_REQUESTED', HEAD, 'reader')], HEAD, WRITERS), undefined);
    assert.equal(approvalFault([{ reviewer: undefined, state: 'APPROVED', commitId: HEAD }], HEAD, WRITERS), 'no standing approval by a reviewer with write access');
  });

  it('names an approval of a commit GitHub no longer knows', () => {
    assert.equal(approvalFault([review('APPROVED', null)], HEAD, WRITERS), 'approved only at an unknown commit');
  });
});

describe('checkApprovedHead', () => {
  it("passes a group whose pull request a writer approved at its head, reading that pull request and the reviewer's permission", async () => {
    const { code, lines, read } = await check(GROUP, [review('APPROVED')]);
    assert.equal(code, EXIT_CLEAN);
    assert.deepEqual(read, ['head #4242', 'reviews #4242', 'permission maintainer']);
    assert.deepEqual(lines, [`approved-head: pull request #4242 is approved at its head ${HEAD}`]);
  });

  it('passes an approval at the head by a writer, a maintainer or an admin', async () => {
    for (const permission of ['write', 'maintain', 'admin']) {
      assert.equal((await check(GROUP, [review('APPROVED')], { maintainer: permission })).code, EXIT_CLEAN, permission);
    }
  });

  it('fails an approval at the head by a read-only collaborator, or one with triage or no access', async () => {
    for (const permission of ['read', 'triage', 'none']) {
      const { code, lines } = await check(GROUP, [review('APPROVED', OLDER), review('APPROVED', HEAD, 'reader')], { maintainer: 'admin', reader: permission });
      assert.equal(code, EXIT_FINDINGS, permission);
      assert.deepEqual(lines, [`approved-head: pull request #4242 is not approved at its head ${HEAD}: approved only at ${OLDER}`]);
    }
  });

  it('fails a group whose head moved after the approval', async () => {
    const { code, lines } = await check(GROUP, [review('APPROVED', OLDER)]);
    assert.equal(code, EXIT_FINDINGS);
    assert.deepEqual(lines, [`approved-head: pull request #4242 is not approved at its head ${HEAD}: approved only at ${OLDER}`]);
  });

  it('fails a group with a dismissed approval, a change request after it, or no review', async () => {
    for (const reviews of [[review('APPROVED'), review('DISMISSED')], [review('APPROVED'), review('CHANGES_REQUESTED')], []]) {
      assert.equal((await check(GROUP, reviews)).code, EXIT_FINDINGS);
    }
  });

  it('fails, reading nothing, a group whose branch names no pull request', async () => {
    const { code, lines, read } = await check({ event: 'merge_group', headRef: 'gh-readonly-queue/main/odd' }, [review('APPROVED')]);
    assert.equal(code, EXIT_FINDINGS);
    assert.deepEqual(read, []);
    assert.deepEqual(lines, ['approved-head: the group branch "gh-readonly-queue/main/odd" names no pull request']);
  });

  it('passes, reading nothing, any other event, which has no group to check', async () => {
    for (const event of ['pull_request', 'push', 'workflow_dispatch']) {
      const { code, lines, read } = await check({ event, headRef: '' }, []);
      assert.equal(code, EXIT_CLEAN);
      assert.deepEqual(read, []);
      assert.deepEqual(lines, [`approved-head: a ${event} has no merge queue group to check`]);
    }
    assert.deepEqual((await check({ event: '', headRef: '' }, [])).lines, ['approved-head: a run with no event has no merge queue group to check']);
  });

  it("fails, never passes, when the head or a reviewer's permission cannot be read", async () => {
    const reads: PullReads = { headSha: () => Promise.reject(new Error('HTTP 502')), reviews: () => Promise.resolve([review('APPROVED')]), permission: () => Promise.resolve('admin') };
    await assert.rejects(checkApprovedHead(GROUP, reads, () => undefined), /HTTP 502/);
    const { reads: unknownReviewer } = readsOf(HEAD, [review('APPROVED')], {});
    await assert.rejects(checkApprovedHead(GROUP, unknownReviewer, () => undefined), /HTTP 502 for maintainer/);
  });

  it("passes a writer's approval at the head beside a review by someone GitHub answers 404 for, as no access", async () => {
    const bodies: Readonly<Record<string, unknown>> = {
      'repos/acme/web/pulls/4242': { head: { sha: HEAD } },
      'repos/acme/web/pulls/4242/reviews?per_page=100&page=1': [
        { user: { login: 'maintainer' }, state: 'APPROVED', commit_id: HEAD },
        { user: { login: 'passer-by' }, state: 'CHANGES_REQUESTED', commit_id: HEAD },
      ],
      'repos/acme/web/collaborators/maintainer/permission': { permission: 'admin' },
    };
    const gh: RunGh = ([, path]) => {
      const body = path === undefined ? undefined : bodies[path];
      return body === undefined ? Promise.reject(new Error(`Command failed: gh api ${path ?? ''}\ngh: Not Found (HTTP 404)\n`)) : Promise.resolve(JSON.stringify(body));
    };
    const lines: string[] = [];
    assert.equal(await checkApprovedHead(GROUP, ghPullReads(gh, 'acme/web'), (line) => lines.push(line)), EXIT_CLEAN);
    assert.deepEqual(lines, [`approved-head: pull request #4242 is approved at its head ${HEAD}`]);
  });
});

describe('queueRunFromEnv', () => {
  it('reads the event and the group branch the workflow passes', () => {
    assert.deepEqual(queueRunFromEnv({ GITHUB_EVENT_NAME: 'merge_group', HEAD_REF: GROUP.headRef }), GROUP);
    assert.deepEqual(queueRunFromEnv({}), { event: '', headRef: '' });
  });
});

describe('headShaOf, reviewsPageOf and permissionOf', () => {
  it('read the head sha, each review and the permission', () => {
    assert.equal(headShaOf({ number: 4242, head: { sha: HEAD, ref: 'topic' } }), HEAD);
    assert.deepEqual(reviewsPageOf([{ id: 1, user: { login: 'maintainer' }, state: 'APPROVED', commit_id: HEAD }, { id: 2, user: null, state: 'COMMENTED' }]), [
      review('APPROVED'),
      { reviewer: undefined, state: 'COMMENTED', commitId: null },
    ]);
    assert.equal(permissionOf({ permission: 'write', role_name: 'maintain', user: { login: 'maintainer' } }), 'write');
  });

  it('refuse a body in a shape GitHub never sends', () => {
    for (const body of [null, [], { head: null }, { head: { sha: 'abc' } }]) {
      assert.throws(() => headShaOf(body), /no head sha/);
    }
    assert.throws(() => reviewsPageOf({ reviews: [] }), /not a list/);
    assert.throws(() => reviewsPageOf(['APPROVED']), /no state/);
    assert.throws(() => reviewsPageOf([{ commit_id: HEAD }]), /no state/);
    for (const body of [null, [], {}, { permission: 2 }]) {
      assert.throws(() => permissionOf(body), /permission is not given/);
    }
  });
});

describe('ghPullReads', () => {
  /** A gh that answers each call with the next body, recording the arguments. */
  function ghServing(bodies: readonly unknown[]): { gh: RunGh; calls: string[][] } {
    const calls: string[][] = [];
    const gh: RunGh = (args) => {
      calls.push([...args]);
      const next = bodies[calls.length - 1];
      return next === undefined ? Promise.reject(new Error('no more pages')) : Promise.resolve(JSON.stringify(next));
    };
    return { gh, calls };
  }

  it('reads the head of the pull request', async () => {
    const { gh, calls } = ghServing([{ head: { sha: HEAD } }]);
    assert.equal(await ghPullReads(gh, 'acme/web').headSha(12), HEAD);
    assert.deepEqual(calls, [['api', 'repos/acme/web/pulls/12']]);
  });

  it('reads the reviews page after page until a page that is not full', async () => {
    const full = Array.from({ length: REVIEWS_PER_PAGE }, () => ({ user: { login: 'maintainer' }, state: 'COMMENTED', commit_id: OLDER }));
    const { gh, calls } = ghServing([full, [{ user: { login: 'maintainer' }, state: 'APPROVED', commit_id: HEAD }]]);
    const reviews = await ghPullReads(gh, 'acme/web').reviews(12);
    assert.equal(reviews.length, REVIEWS_PER_PAGE + 1);
    assert.deepEqual(reviews.at(-1), review('APPROVED'));
    assert.deepEqual(calls, [
      ['api', 'repos/acme/web/pulls/12/reviews?per_page=100&page=1'],
      ['api', 'repos/acme/web/pulls/12/reviews?per_page=100&page=2'],
    ]);
  });

  it("reads a reviewer's permission on the repository", async () => {
    const { gh, calls } = ghServing([{ permission: 'read', role_name: 'read' }]);
    assert.equal(await ghPullReads(gh, 'acme/web').permission('dana-example'), 'read');
    assert.deepEqual(calls, [['api', 'repos/acme/web/collaborators/dana-example/permission']]);
  });

  it('reads a 404 for the reviewer as no access, and rejects on any other failure', async () => {
    const failing = (message: string): RunGh => () => Promise.reject(new Error(message));
    assert.equal(await ghPullReads(failing('Command failed: gh api x\ngh: Not Found (HTTP 404)\n'), 'acme/web').permission('passer-by'), 'none');
    for (const message of ['Command failed: gh api x\ngh: Resource not accessible by integration (HTTP 403)\n', 'Command failed: gh api x\ngh: Server Error (HTTP 502)\n', 'spawn gh ENOENT']) {
      await assert.rejects(ghPullReads(failing(message), 'acme/web').permission('passer-by'), { message }, message);
    }
  });

  it('reads no 404 into the head or the reviews, which still reject', async () => {
    const notFound: RunGh = () => Promise.reject(new Error('Command failed: gh api x\ngh: Not Found (HTTP 404)\n'));
    await assert.rejects(ghPullReads(notFound, 'acme/web').headSha(12), /HTTP 404/);
    await assert.rejects(ghPullReads(notFound, 'acme/web').reviews(12), /HTTP 404/);
  });
});

describe('isNotFound', () => {
  it("names gh's 404 only, in an error", () => {
    assert.equal(isNotFound(new Error('Command failed: gh api x\ngh: Not Found (HTTP 404)\n')), true);
    for (const error of [new Error('gh: Forbidden (HTTP 403)'), new Error('HTTP 4040'), new Error('spawn gh ENOENT'), '(HTTP 404)', undefined]) {
      assert.equal(isNotFound(error), false, String(error));
    }
  });
});
