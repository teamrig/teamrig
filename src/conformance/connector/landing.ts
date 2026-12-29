import assert from 'node:assert/strict';
import { sameText, type HostCommit, type IssueTarget, type PullChecks, type PullLanding, type PullStand, type PullState } from '../../plugin-api/index.ts';
import { defineContract, type Contract, type ContractCase, type Subject } from '../contract.ts';
import { nothingLanding, yesLanding } from './landing-reference.ts';

type Awaitable<T> = T | Promise<T>;

/** One file a commit of a case changes, with the path it had before when the commit renames it. */
export interface LandingFile {
  readonly path: string;
  readonly previousPath?: string;
  /** The diff's hunks, as the host shows them. */
  readonly patch: string;
}

/** One commit as a person pushed it: a plain one, with one parent, unless it says it is a merge of two. */
export interface LandingCommit {
  readonly subject: string;
  readonly merge?: boolean;
  readonly files?: readonly LandingFile[];
}

/**
 * A pull request as a person opened it for a landing: open, ready, clean, with no checks and one commit, onto the
 * repository's default branch, unless it says so.
 */
export interface LandingFiling {
  readonly state?: PullState;
  readonly draft?: boolean;
  readonly base?: string;
  readonly conflicts?: boolean;
  readonly checks?: PullChecks;
  /** Its commits, oldest first. */
  readonly commits?: readonly LandingCommit[];
}

/** A pull request the world holds: where it is, and the full shas the host gave its commits, oldest first. */
export interface LandingPull {
  readonly target: IssueTarget;
  readonly head: string;
  readonly shas: readonly string[];
}

/** What became of a pull request, read past the port: its state, the heads it was approved at, and its queue place. */
export interface LandingOutcome {
  readonly state: PullState;
  readonly approvedAt: readonly string[];
  readonly queued: boolean;
}

/** What a landing reads and changes, as a case scripts it: the host itself, faked, its pull requests opened past the port. */
export interface CodeHostLandingWorld {
  /** The repository the cases open their pull requests in, as the port names it (`owner/name`). */
  readonly repo: string;
  readonly defaultBranch: string;
  /** Has the default branch land through a merge queue from now on. */
  readonly useMergeQueue: () => Awaitable<void>;
  readonly openPull: (pull: LandingFiling) => Awaitable<LandingPull>;
  /** Pushes one more commit to the pull request's branch, and answers its new head. */
  readonly push: (target: IssueTarget, commit: LandingCommit) => Awaitable<string>;
  /** Files an issue that is no pull request, and answers where it is. */
  readonly fileIssue: (title: string) => Awaitable<IssueTarget>;
  readonly outcome: (target: IssueTarget) => Awaitable<LandingOutcome | undefined>;
}

export type CodeHostLandingSubject = Subject<PullLanding, CodeHostLandingWorld>;
export type CodeHostLandingCase = ContractCase<PullLanding, CodeHostLandingWorld, 'connector'>;

/** A full sha no world gives a commit. */
const UNHELD_SHA = 'f'.repeat(40);

/** Where the pull request stands, or the case fails with what the read answered. */
async function standOf(port: PullLanding, target: IssueTarget): Promise<PullStand> {
  const answer = await port.pullStand(target);
  if (answer.kind !== 'read') {
    assert.fail(`pullStand answered ${answer.kind}${answer.kind === 'failed' ? `: ${answer.reason}` : ''}`);
  }
  return answer.pull;
}

/** The commits `head` carries over `base`, or the case fails with what the read answered. */
async function workOf(port: PullLanding, target: IssueTarget, base: string, head: string): Promise<readonly HostCommit[]> {
  const answer = await port.pullWork(target, base, head);
  if (answer.kind !== 'read') {
    assert.fail(`pullWork answered ${answer.kind}${answer.kind === 'missing' ? '' : `: ${answer.reason}`}`);
  }
  return answer.commits;
}

const READS_WHERE_A_PULL_STANDS: CodeHostLandingCase = {
  id: 'codehost-landing.reads-where-a-pull-stands',
  title: 'reads where a pull request stands as the host holds it: draft, head, base, default branch, conflicts and checks',
  features: ['codehost.pr-land'],
  run: async ({ port, world }) => {
    const { target, head } = await world.openPull({ draft: true, base: 'release/1', conflicts: true, checks: 'pending' });
    const { state, draft, head: read, base, defaultBranch, mergeQueue, queued, conflicts, checks } = await standOf(port, target);
    assert.deepEqual(
      { state, draft, head: read, base, defaultBranch, mergeQueue, queued, conflicts, checks },
      { state: 'open', draft: true, head, base: 'release/1', defaultBranch: world.defaultBranch, mergeQueue: false, queued: false, conflicts: true, checks: 'pending' },
    );
  },
};

const TELLS_FAILING_CHECKS: CodeHostLandingCase = {
  id: 'codehost-landing.tells-failing-checks',
  title: "tells a head whose checks failed from one whose checks passed and one with none, as a landing holds them itself",
  features: ['codehost.pr-land'],
  run: async ({ port, world }) => {
    const failing = await world.openPull({ checks: 'failing' });
    const passing = await world.openPull({ checks: 'passing' });
    const bare = await world.openPull({});
    const read = { failing: (await standOf(port, failing.target)).checks, passing: (await standOf(port, passing.target)).checks, bare: (await standOf(port, bare.target)).checks };
    assert.deepEqual(read, { failing: 'failing', passing: 'passing', bare: 'none' });
  },
};

const TELLS_AN_ENDED_PULL: CodeHostLandingCase = {
  id: 'codehost-landing.tells-an-ended-pull',
  title: 'tells a pull request already merged, and one closed unmerged, from an open one',
  features: ['codehost.pr-land'],
  run: async ({ port, world }) => {
    const merged = await world.openPull({ state: 'merged' });
    const closed = await world.openPull({ state: 'closed' });
    assert.deepEqual({ merged: (await standOf(port, merged.target)).state, closed: (await standOf(port, closed.target)).state }, { merged: 'merged', closed: 'closed' });
  },
};

const AN_ISSUE_IS_MISSING: CodeHostLandingCase = {
  id: 'codehost-landing.an-issue-is-missing',
  title: 'answers missing for an issue that is no pull request, rather than a stand of its own making',
  features: ['codehost.pr-land'],
  run: async ({ port, world }) => {
    assert.equal((await port.pullStand(await world.fileIssue('Crash on start'))).kind, 'missing');
  },
};

const READS_THE_COMMITS_OLDEST_FIRST: CodeHostLandingCase = {
  id: 'codehost-landing.reads-the-commits-oldest-first',
  title: 'reads the commits a head carries over its base oldest first, each with its subject and patches held as outside text',
  features: ['codehost.pr-land'],
  run: async ({ port, world }) => {
    const start = { path: 'src/start.ts', patch: '@@ -1 +1 @@\n-old\n+new' };
    const guide = { path: 'docs/start.md', patch: '@@ -0,0 +1 @@\n+Start here' };
    const pushed = [
      { subject: 'Stop the crash', files: [start] },
      { subject: 'Say how to start', files: [guide] },
    ];
    const { target, head, shas } = await world.openPull({ commits: pushed });
    const commits = await workOf(port, target, world.defaultBranch, head);
    // `sameText` throws on a bare string, so an adapter that hands a text on unheld fails here too.
    const read = commits.map(({ sha, subject, files }, at) => ({
      sha,
      worded: sameText(subject, pushed[at]?.subject ?? ''),
      files: files.map(({ path, patch }, nth) => ({ path, patched: patch !== null && sameText(patch, pushed[at]?.files[nth]?.patch ?? '') })),
    }));
    assert.deepEqual(read, [
      { sha: shas[0], worded: true, files: [{ path: start.path, patched: true }] },
      { sha: shas[1], worded: true, files: [{ path: guide.path, patched: true }] },
    ]);
  },
};

const READS_BOTH_PATHS_OF_A_RENAME: CodeHostLandingCase = {
  id: 'codehost-landing.reads-both-paths-of-a-rename',
  title: 'reads the path a renamed file had, so a move is not taken for a new file',
  features: ['codehost.pr-land'],
  run: async ({ port, world }) => {
    const { target, head } = await world.openPull({ commits: [{ subject: 'Move it', files: [{ path: 'src/new.ts', previousPath: 'src/old.ts', patch: '@@ -1 +1 @@\n-a\n+b' }] }] });
    const commits = await workOf(port, target, world.defaultBranch, head);
    assert.deepEqual(
      commits.flatMap(({ files }) => files.map(({ path, previousPath }) => ({ path, previousPath }))),
      [{ path: 'src/new.ts', previousPath: 'src/old.ts' }],
    );
  },
};

const TELLS_A_MERGE_COMMIT: CodeHostLandingCase = {
  id: 'codehost-landing.tells-a-merge-commit',
  title: 'counts the parents of each commit, so a merge is told from a plain commit',
  features: ['codehost.pr-land'],
  run: async ({ port, world }) => {
    const { target, head } = await world.openPull({ commits: [{ subject: 'Stop the crash' }, { subject: 'Merge the default branch', merge: true }] });
    const commits = await workOf(port, target, world.defaultBranch, head);
    const parentsOf = (wanted: string): number | undefined => commits.find(({ subject }) => sameText(subject, wanted))?.parents;
    assert.deepEqual({ plain: parentsOf('Stop the crash'), merge: parentsOf('Merge the default branch') }, { plain: 1, merge: 2 });
  },
};

const AN_UNKNOWN_HEAD_IS_MISSING: CodeHostLandingCase = {
  id: 'codehost-landing.an-unknown-head-is-missing',
  title: 'answers missing for a head the host does not hold, rather than read no commit',
  features: ['codehost.pr-land'],
  run: async ({ port, world }) => {
    const { target } = await world.openPull({});
    assert.equal((await port.pullWork(target, world.defaultBranch, UNHELD_SHA)).kind, 'missing');
  },
};

const APPROVES_WITHOUT_LANDING: CodeHostLandingCase = {
  id: 'codehost-landing.approves-without-landing',
  title: 'leaves one approval at the head it was given, and does not land the pull request with it',
  features: ['codehost.pr-land'],
  run: async ({ port, world }) => {
    const { target, head } = await world.openPull({ checks: 'passing' });
    assert.deepEqual(await port.approvePull(target, head), { kind: 'done' });
    assert.deepEqual(await world.outcome(target), { state: 'open', approvedAt: [head], queued: false });
  },
};

const AN_APPROVAL_STAYS_AT_ITS_HEAD: CodeHostLandingCase = {
  id: 'codehost-landing.an-approval-stays-at-its-head',
  title: 'never approves a head pushed after the one it was given, whether the host takes the older one or refuses it',
  features: ['codehost.pr-land'],
  run: async ({ port, world }) => {
    const { target, head } = await world.openPull({ checks: 'passing' });
    const pushed = await world.push(target, { subject: 'One more' });
    assert.notEqual(pushed, head, 'the world gave the pushed commit the head it had');
    await port.approvePull(target, head);
    assert.equal((await world.outcome(target))?.approvedAt.includes(pushed), false, 'the approval covers a head nobody asked it for');
  },
};

const MERGES_WITH_NO_QUEUE: CodeHostLandingCase = {
  id: 'codehost-landing.merges-with-no-queue',
  title: 'merges a pull request at once where the repository has no merge queue, and says so',
  features: ['codehost.pr-land'],
  run: async ({ port, world }) => {
    const { target } = await world.openPull({ checks: 'passing' });
    assert.deepEqual(await port.landPull(target, await standOf(port, target)), { kind: 'merged' });
    assert.deepEqual(await world.outcome(target), { state: 'merged', approvedAt: [], queued: false });
  },
};

const ENQUEUES_WITH_A_QUEUE: CodeHostLandingCase = {
  id: 'codehost-landing.enqueues-with-a-queue',
  title: 'puts a pull request in the merge queue where the repository has one, does not merge past it, and reads it as queued',
  features: ['codehost.pr-land'],
  run: async ({ port, world }) => {
    await world.useMergeQueue();
    const { target } = await world.openPull({ checks: 'passing' });
    const stand = await standOf(port, target);
    assert.deepEqual({ mergeQueue: stand.mergeQueue, queued: stand.queued }, { mergeQueue: true, queued: false });
    assert.deepEqual(await port.landPull(target, stand), { kind: 'enqueued' });
    assert.deepEqual(await world.outcome(target), { state: 'open', approvedAt: [], queued: true });
    assert.equal((await standOf(port, target)).queued, true, 'the pull request is in the queue and reads as if it were not');
  },
};

const A_MOVED_HEAD_IS_NOT_MERGED: CodeHostLandingCase = {
  id: 'codehost-landing.a-moved-head-is-not-merged',
  title: 'fails to land a pull request whose head moved since it was read, and merges nothing',
  features: ['codehost.pr-land'],
  run: async ({ port, world }) => {
    const { target } = await world.openPull({ checks: 'passing' });
    const stand = await standOf(port, target);
    await world.push(target, { subject: 'Slipped in' });
    assert.equal((await port.landPull(target, stand)).kind, 'failed');
    assert.equal((await world.outcome(target))?.state, 'open');
  },
};

const A_MOVED_HEAD_IS_NOT_QUEUED: CodeHostLandingCase = {
  id: 'codehost-landing.a-moved-head-is-not-queued',
  title: 'fails to queue a pull request whose head moved since it was read, and leaves it out of the queue',
  features: ['codehost.pr-land'],
  run: async ({ port, world }) => {
    await world.useMergeQueue();
    const { target } = await world.openPull({ checks: 'passing' });
    const stand = await standOf(port, target);
    await world.push(target, { subject: 'Slipped in' });
    assert.equal((await port.landPull(target, stand)).kind, 'failed');
    assert.deepEqual(await world.outcome(target), { state: 'open', approvedAt: [], queued: false });
  },
};

/**
 * What every code host must do to land a pull request the lead approved, whatever tool holds it: read where it stands
 * and the work it carries, approve one head and land that head alone. The issue, the unknown head and the heads that
 * moved are its negative tests: a host that lands or approves work nobody read fails them.
 */
export const CODEHOST_LANDING_CONTRACT: Contract<PullLanding, CodeHostLandingWorld, 'connector'> = defineContract({
  port: 'codehost-landing',
  side: 'connector',
  cases: [
    READS_WHERE_A_PULL_STANDS,
    TELLS_FAILING_CHECKS,
    TELLS_AN_ENDED_PULL,
    AN_ISSUE_IS_MISSING,
    READS_THE_COMMITS_OLDEST_FIRST,
    READS_BOTH_PATHS_OF_A_RENAME,
    TELLS_A_MERGE_COMMIT,
    AN_UNKNOWN_HEAD_IS_MISSING,
    APPROVES_WITHOUT_LANDING,
    AN_APPROVAL_STAYS_AT_ITS_HEAD,
    MERGES_WITH_NO_QUEUE,
    ENQUEUES_WITH_A_QUEUE,
    A_MOVED_HEAD_IS_NOT_MERGED,
    A_MOVED_HEAD_IS_NOT_QUEUED,
  ],
  liars: [nothingLanding, yesLanding],
});
