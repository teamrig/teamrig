import { outsideText, sameText, type HostBranchPulls, type HostJobLog, type HostPull, type HostPullFiles, type HostPulls, type IssueTarget, type PullState } from '../../plugin-api/index.ts';
import type { ChangedFile, CodeHostPullsSubject, CodeHostPullsWorld, FailedCheck, PullFiling } from './pulls.ts';

/** The ways a reference code host's reads can be told to lie, each one a mistake a real adapter could make. */
export const PULLS_LIES = [
  'hidesDraft',
  'missesFork',
  'hidesFailedJobs',
  'endedAsOpen',
  'ignoresSince',
  'unknownRepoAsEmpty',
  'dropsEarlierPath',
  'issueAsPull',
  'openOnly',
  'dropsBareBranch',
  'countsForks',
  'logHead',
  'heldBackAsFailed',
  'unknownJobAsEmpty',
] as const;
export type PullsLie = (typeof PULLS_LIES)[number];

/** How a reference code host's reads depart from honest ones. */
export interface PullsOptions {
  /**
   * hidesDraft: lists every pull request as ready. missesFork: lists none as a fork's. hidesFailedJobs: names no failed
   * job. endedAsOpen: lists merged and closed ones among the open. ignoresSince: gives every one as changed.
   * unknownRepoAsEmpty: lists none for a repository it does not hold. dropsEarlierPath: reads a rename's new path
   * alone. issueAsPull: reads no path for an issue. openOnly: reads a branch's open ones alone where it heads others
   * too. dropsBareBranch: leaves out a branch that heads none. countsForks: counts a fork's branch of the same name.
   * logHead: reads a log's first lines. heldBackAsFailed: fails for a log it holds back until the run has ended.
   * unknownJobAsEmpty: reads an empty log for a job it does not hold.
   */
  readonly lies?: readonly PullsLie[];
}

const REPO = 'acme/app';

/** The lines of a failed step's log the reference keeps. */
const LOG_LINES = 20;

/** The files the reference says one read gives at most; no case changes as many. */
const FILES_PER_READ = 100;

interface HeldPull {
  readonly pull: HostPull;
  readonly files: readonly ChangedFile[];
}

/** A pull request as the port gives it, from the way a case opened it. */
function pullFrom(filing: PullFiling, number: number, failedJobs: HostPull['failedJobs']): HostPull {
  const state = filing.state ?? 'open';
  return {
    repo: REPO,
    number,
    title: outsideText(filing.title),
    url: `https://code.example/${REPO}/pulls/${String(number)}`,
    state,
    draft: filing.draft ?? false,
    createdAt: filing.changedAt,
    updatedAt: filing.changedAt,
    mergedAt: state === 'merged' ? filing.changedAt : undefined,
    closedAt: state === 'open' ? undefined : filing.changedAt,
    authorAssociation: 'MEMBER',
    author: 'ana',
    authorKind: 'User',
    posts: [],
    head: outsideText(filing.head),
    fork: filing.fork ?? false,
    mergeable: filing.mergeable ?? 'mergeable',
    checks: failedJobs.length > 0 ? 'failing' : (filing.checks ?? 'none'),
    review: filing.review ?? 'none',
    failedJobs,
    closes: filing.closes ?? [],
  };
}

/**
 * A code host's pull request reads held in memory, doing what the contract asks: what the kit's own spec runs the
 * cases against. Its lies make it wrong one way at a time, so a spec can show which case catches which.
 */
export function referencePulls(options: PullsOptions = {}): CodeHostPullsSubject {
  const lies = new Set(options.lies ?? []);
  const held = new Map<number, HeldPull>();
  const jobs = new Map<number, FailedCheck>();
  let last = 0;

  const told = (pull: HostPull): HostPull => ({
    ...pull,
    draft: pull.draft && !lies.has('hidesDraft'),
    fork: pull.fork && !lies.has('missesFork'),
    failedJobs: lies.has('hidesFailedJobs') ? [] : pull.failedJobs,
  });

  const pulls = (repo: string, since: string | undefined): Promise<HostPulls> => {
    if (repo !== REPO) {
      return Promise.resolve(lies.has('unknownRepoAsEmpty') ? { kind: 'listed', open: [], changed: [], notes: [] } : { kind: 'failed', reason: `no repository ${repo}` });
    }
    const all = [...held.values()].map(({ pull }) => pull);
    return Promise.resolve({
      kind: 'listed',
      open: all.filter((pull) => lies.has('endedAsOpen') || pull.state === 'open').map(told),
      changed: all.filter((pull) => lies.has('ignoresSince') || since === undefined || Date.parse(pull.updatedAt) >= Date.parse(since)).map(told),
      notes: [],
    });
  };

  const pullFiles = (target: IssueTarget): Promise<HostPullFiles> => {
    const files = target.repo === REPO ? held.get(target.number)?.files : undefined;
    if (files === undefined && !lies.has('issueAsPull')) {
      return Promise.resolve({ kind: 'failed', reason: `${target.repo}#${String(target.number)} is no pull request` });
    }
    const paths = (files ?? []).flatMap(({ path, previousPath }) => (previousPath === undefined || lies.has('dropsEarlierPath') ? [path] : [path, previousPath]));
    return Promise.resolve({ kind: 'read', paths, leftOut: 0, listed: files?.length ?? 0, perRead: FILES_PER_READ });
  };

  const headedBy = (branch: string): readonly PullState[] => {
    const states = [...held.values()].filter(({ pull }) => sameText(pull.head, branch) && (lies.has('countsForks') || !pull.fork)).map(({ pull }) => pull.state);
    return lies.has('openOnly') && states.includes('open') ? ['open'] : states;
  };

  const branchPulls = (repo: string, branches: readonly string[]): Promise<HostBranchPulls> => {
    if (repo !== REPO) {
      return Promise.resolve({ kind: 'failed', reason: `no repository ${repo}` });
    }
    const states = branches.map((branch) => [branch, headedBy(branch)] as const);
    return Promise.resolve({ kind: 'read', states: new Map(states.filter(([, found]) => found.length > 0 || !lies.has('dropsBareBranch'))) });
  };

  const jobLog = (repo: string, jobId: number): Promise<HostJobLog> => {
    const job = repo === REPO ? jobs.get(jobId) : undefined;
    if (job === undefined) {
      return Promise.resolve(lies.has('unknownJobAsEmpty') ? { kind: 'read', step: undefined, lines: outsideText('') } : { kind: 'failed', reason: `no job ${String(jobId)}` });
    }
    if (job.runGoesOn === true) {
      return Promise.resolve(lies.has('heldBackAsFailed') ? { kind: 'failed', reason: `the run of job ${String(jobId)} still goes` } : { kind: 'running' });
    }
    const lines = lies.has('logHead') ? job.log.slice(0, LOG_LINES) : job.log.slice(-LOG_LINES);
    return Promise.resolve({ kind: 'read', step: outsideText(job.step), lines: outsideText(lines.join('\n')) });
  };

  const world: CodeHostPullsWorld = {
    repo: REPO,
    openPull: (filing) => {
      last += 1;
      const failedJobs = filing.failed === undefined ? [] : [{ name: outsideText(filing.failed.name), id: 1000 + last }];
      if (filing.failed !== undefined) {
        jobs.set(1000 + last, filing.failed);
      }
      held.set(last, { pull: pullFrom(filing, last, failedJobs), files: filing.files ?? [] });
      return { target: { repo: REPO, number: last }, failedJobs };
    },
    fileIssue: () => {
      last += 1;
      return { repo: REPO, number: last };
    },
  };
  return { port: { pulls, jobLog, changedFiles: { pullFiles }, headPulls: { branchPulls } }, world };
}

/** A liar that makes every mistake of the reads at once. */
export function yesPulls(): CodeHostPullsSubject {
  return referencePulls({ lies: PULLS_LIES });
}

/** A liar that claims every read and can do none: it lists no pull request, no path, no branch and no log. */
export function nothingPulls(): CodeHostPullsSubject {
  return {
    world: referencePulls().world,
    port: {
      pulls: () => Promise.resolve({ kind: 'listed', open: [], changed: [], notes: [] }),
      jobLog: () => Promise.resolve({ kind: 'read', step: undefined, lines: outsideText('') }),
      changedFiles: { pullFiles: () => Promise.resolve({ kind: 'read', paths: [], leftOut: 0, listed: 0, perRead: FILES_PER_READ }) },
      headPulls: { branchPulls: () => Promise.resolve({ kind: 'read', states: new Map() }) },
    },
  };
}
