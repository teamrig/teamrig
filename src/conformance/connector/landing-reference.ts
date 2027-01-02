import { outsideText, type HostCommit, type HostEnd, type HostLanding, type HostPullStand, type HostPullWork, type IssueTarget, type PullChecks, type PullStand, type PullState } from '../../plugin-api/index.ts';
import type { CodeHostLandingSubject, CodeHostLandingWorld, LandingCommit } from './landing.ts';

/** The ways a reference landing can be told to lie, each one a mistake a real adapter could make. */
export const LANDING_LIES = [
  'hidesConflicts',
  'failingAsPending',
  'endedAsOpen',
  'issueAsPull',
  'newestFirst',
  'dropsEarlierPath',
  'hidesMerges',
  'unknownHeadAsEmpty',
  'approvalLands',
  'approvesCurrentHead',
  'saysMergedOnly',
  'mergesPastQueue',
  'mergesMovedHead',
  'queuesMovedHead',
] as const;
export type LandingLie = (typeof LANDING_LIES)[number];

/** How a reference landing departs from an honest one. */
export interface LandingOptions {
  /**
   * hidesConflicts: reads every pull request as clean. failingAsPending: reads failed checks as still running.
   * endedAsOpen: reads merged and closed ones as open. issueAsPull: reads a stand for an issue. newestFirst: gives the
   * commits newest first. dropsEarlierPath: reads a rename's new path alone. hidesMerges: counts one parent for every
   * commit. unknownHeadAsEmpty: reads no commit for a head it does not hold. approvalLands: merges what it approves.
   * approvesCurrentHead: approves the head of the moment, not the one given. saysMergedOnly: answers merged where
   * there is no queue, and merges nothing. mergesPastQueue: merges at once where there is a queue. mergesMovedHead,
   * queuesMovedHead: merges, or queues, a head that is not the one read.
   */
  readonly lies?: readonly LandingLie[];
}

const REPO = 'acme/app';
const DEFAULT_BRANCH = 'main';

interface HeldPull {
  state: PullState;
  readonly draft: boolean;
  readonly base: string;
  readonly conflicts: boolean;
  readonly checks: PullChecks;
  readonly commits: HostCommit[];
  readonly approvedAt: string[];
  queued: boolean;
}

/** A commit as the port gives it, from the way a case pushed it; `count` is unlike any other's, so its sha is too. */
function commitFrom(commit: LandingCommit, count: number): HostCommit {
  const files = (commit.files ?? []).map(({ path, previousPath, patch }) => ({
    path,
    previousPath: previousPath ?? null,
    status: previousPath === undefined ? 'modified' : 'renamed',
    patch: outsideText(patch),
    blob: shaOf(count),
  }));
  return { sha: shaOf(count), subject: outsideText(commit.subject), parents: commit.merge === true ? 2 : 1, files };
}

function shaOf(count: number): string {
  return count.toString(16).padStart(40, '0');
}

function headOf(pull: HeldPull): string {
  return pull.commits.at(-1)?.sha ?? '';
}

/**
 * A code host's landing held in memory, doing what the contract asks: what the kit's own spec runs the cases against.
 * Its lies make it wrong one way at a time, so a spec can show which case catches which.
 */
export function referenceLanding(options: LandingOptions = {}): CodeHostLandingSubject {
  const lies = new Set(options.lies ?? []);
  const held = new Map<number, HeldPull>();
  let last = 0;
  let pushed = 0;
  let mergeQueue = false;

  const at = (target: IssueTarget): HeldPull | undefined => (target.repo === REPO ? held.get(target.number) : undefined);
  const commit = (given: LandingCommit): HostCommit => {
    pushed += 1;
    return commitFrom(given, pushed);
  };

  const pullStand = (target: IssueTarget): Promise<HostPullStand> => {
    const pull = at(target);
    if (pull === undefined) {
      return Promise.resolve(lies.has('issueAsPull') ? { kind: 'read', pull: emptyStand() } : { kind: 'missing' });
    }
    const { state, draft, base, conflicts, checks, queued } = pull;
    const stand: PullStand = {
      id: `pull-${String(target.number)}`,
      state: lies.has('endedAsOpen') ? 'open' : state,
      draft,
      head: headOf(pull),
      base,
      defaultBranch: DEFAULT_BRANCH,
      mergeQueue,
      queued,
      conflicts: conflicts && !lies.has('hidesConflicts'),
      checks: checks === 'failing' && lies.has('failingAsPending') ? 'pending' : checks,
    };
    return Promise.resolve({ kind: 'read', pull: stand });
  };

  const told = (one: HostCommit): HostCommit => ({
    ...one,
    parents: lies.has('hidesMerges') ? 1 : one.parents,
    files: lies.has('dropsEarlierPath') ? one.files.map((file) => ({ ...file, previousPath: null })) : one.files,
  });

  const pullWork = (target: IssueTarget, base: string, head: string): Promise<HostPullWork> => {
    const pull = at(target);
    const end = pull === undefined || pull.base !== base ? -1 : pull.commits.findIndex(({ sha }) => sha === head);
    if (pull === undefined || end < 0) {
      return Promise.resolve(lies.has('unknownHeadAsEmpty') ? { kind: 'read', commits: [] } : { kind: 'missing' });
    }
    const commits = pull.commits.slice(0, end + 1).map(told);
    return Promise.resolve({ kind: 'read', commits: lies.has('newestFirst') ? commits.reverse() : commits });
  };

  const approvePull = (target: IssueTarget, head: string): Promise<HostEnd> => {
    const pull = at(target);
    if (pull === undefined || !pull.commits.some(({ sha }) => sha === head)) {
      return Promise.resolve({ kind: 'failed', reason: `no head ${head} to approve` });
    }
    pull.approvedAt.push(lies.has('approvesCurrentHead') ? headOf(pull) : head);
    if (lies.has('approvalLands')) {
      pull.state = 'merged';
    }
    return Promise.resolve({ kind: 'done' });
  };

  const landPull = (target: IssueTarget, stand: PullStand): Promise<HostLanding> => {
    const pull = at(target);
    const moved = pull === undefined || headOf(pull) !== stand.head;
    if (pull === undefined || (moved && !lies.has(stand.mergeQueue ? 'queuesMovedHead' : 'mergesMovedHead'))) {
      return Promise.resolve({ kind: 'failed', reason: `the head is no longer ${stand.head}` });
    }
    if (stand.mergeQueue && !lies.has('mergesPastQueue')) {
      pull.queued = true;
      return Promise.resolve({ kind: 'enqueued' });
    }
    if (stand.mergeQueue || !lies.has('saysMergedOnly')) {
      pull.state = 'merged';
    }
    return Promise.resolve({ kind: 'merged' });
  };

  const world: CodeHostLandingWorld = {
    repo: REPO,
    defaultBranch: DEFAULT_BRANCH,
    useMergeQueue: () => {
      mergeQueue = true;
    },
    openPull: ({ state = 'open', draft = false, base = DEFAULT_BRANCH, conflicts = false, checks = 'none', commits = [{ subject: 'One change' }] }) => {
      last += 1;
      const pull: HeldPull = { state, draft, base, conflicts, checks, commits: commits.map(commit), approvedAt: [], queued: false };
      held.set(last, pull);
      return { target: { repo: REPO, number: last }, head: headOf(pull), shas: pull.commits.map(({ sha }) => sha) };
    },
    push: (target, given) => {
      const added = commit(given);
      at(target)?.commits.push(added);
      return added.sha;
    },
    fileIssue: () => {
      last += 1;
      return { repo: REPO, number: last };
    },
    outcome: (target) => {
      const pull = at(target);
      return pull === undefined ? undefined : { state: pull.state, approvedAt: [...pull.approvedAt], queued: pull.queued };
    },
  };
  return { port: { pullStand, pullWork, approvePull, landPull }, world };
}

/** The stand a liar reads for a pull request it does not hold: open and ready to land, at a head of no commit. */
function emptyStand(): PullStand {
  return { id: 'pull-0', state: 'open', draft: false, head: shaOf(0), base: DEFAULT_BRANCH, defaultBranch: DEFAULT_BRANCH, mergeQueue: false, queued: false, conflicts: false, checks: 'passing' };
}

/** A liar that makes every mistake of a landing at once. */
export function yesLanding(): CodeHostLandingSubject {
  return referenceLanding({ lies: LANDING_LIES });
}

/** A liar that claims a landing and can do none: it reads one empty stand and no commit, and says each write went well. */
export function nothingLanding(): CodeHostLandingSubject {
  return {
    world: referenceLanding().world,
    port: {
      pullStand: () => Promise.resolve({ kind: 'read', pull: emptyStand() }),
      pullWork: () => Promise.resolve({ kind: 'read', commits: [] }),
      approvePull: () => Promise.resolve({ kind: 'done' }),
      landPull: () => Promise.resolve({ kind: 'merged' }),
    },
  };
}
