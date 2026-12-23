import type { IssueTarget, PullState } from '../plugin-api/index.ts';
import type { CodeHostLandingWorld, LandingCommit, LandingFiling, LandingOutcome, LandingPull } from '../conformance/index.ts';
import { commitReadArgs, pullApproveArgs, pullCompareArgs, pullEnqueueArgs, pullMergeArgs, pullStandArgs, type GhResult } from '../adapters/connectors/github/gh.ts';
import { fieldsOf, NOT_FOUND, ok, valuesOf } from './gh-lines.ts';

/** One commit as GitHub holds it: as it was pushed, with the sha it got. */
interface GitHubCommit {
  readonly sha: string;
  readonly pushed: LandingCommit;
}

/** One pull request as GitHub holds it for a landing: as it was opened, then its commits and what was done to it. */
interface GitHubLanding {
  readonly number: number;
  readonly filing: LandingFiling;
  readonly commits: GitHubCommit[];
  readonly approvedAt: string[];
  state: PullState;
  queued: boolean;
}

const DEFAULT_BRANCH = 'main';

/** GitHub's own words, as its GraphQL API sends them, for the port's. */
const STATE: Readonly<Record<PullState, string>> = { open: 'OPEN', merged: 'MERGED', closed: 'CLOSED' };
const ROLLUP = { passing: 'SUCCESS', failing: 'FAILURE', pending: 'PENDING' } as const;

/** A write this fake turns down. The connector reads gh's exit code alone, so the words are the fake's own. */
function refused(why: string): GhResult {
  return { end: { kind: 'exited', code: 1 }, stdout: '', stderr: `the fake GitHub refuses it: ${why}` };
}

function isLine(args: readonly string[], line: readonly string[]): boolean {
  return args.length === line.length && args.every((arg, at) => arg === line[at]);
}

function shaOf(count: number): string {
  return count.toString(16).padStart(40, '0');
}

function headOf(pull: GitHubLanding): string {
  return pull.commits.at(-1)?.sha ?? '';
}

/** The GraphQL node id of a pull request, in the form gh.ts holds one to. */
function nodeIdOf(number: number): string {
  return `PR_${String(number)}`;
}

/**
 * The pull requests of the fake GitHub repository (github-world.ts) that are landed through `gh`: where one stands, the
 * commits its head carries, and the lines that approve, merge and enqueue it. They are held apart from the ones the
 * news reads (github-pulls-world.ts), and share the repository's numbers with them and its issues. A merge or an
 * enqueue pinned to a sha that is not the head is refused, as is an enqueue where the repository has no queue.
 */
export class GitHubLandingWorld {
  private readonly pulls = new Map<number, GitHubLanding>();
  private readonly repo: string;
  private readonly nextNumber: () => number;
  private pushes = 0;
  private mergeQueue = false;

  constructor(repo: string, nextNumber: () => number) {
    this.repo = repo;
    this.nextNumber = nextNumber;
  }

  /** The code host landing contract's view of the repository, whose issues `fileIssue` files. */
  world(fileIssue: (title: string) => IssueTarget): CodeHostLandingWorld {
    return {
      repo: this.repo,
      defaultBranch: DEFAULT_BRANCH,
      useMergeQueue: () => {
        this.mergeQueue = true;
      },
      openPull: (filing) => this.open(filing),
      push: (target, commit) => this.push(target, commit),
      fileIssue,
      outcome: (target) => this.outcome(target),
    };
  }

  /** What `gh` answers a line that reads or lands a pull request; undefined for any other line, which the repository answers. */
  answer(args: readonly string[]): GhResult | undefined {
    if (args[0] !== 'api') {
      return undefined;
    }
    if (args[1] === 'graphql') {
      return this.graphql(args);
    }
    const [, number, write] = /\/pulls\/(\d+)\/(reviews|merge)$/u.exec(args[1] ?? '') ?? [];
    if (number !== undefined) {
      const target = { repo: this.repo, number: Number(number) };
      return write === 'merge' ? this.merge(args, target) : this.approve(args, target);
    }
    return this.compare(args) ?? this.commit(args);
  }

  private open(filing: LandingFiling): LandingPull {
    const number = this.nextNumber();
    const commits = (filing.commits ?? [{ subject: 'One change' }]).map((commit) => this.hold(commit));
    const pull: GitHubLanding = { number, filing, commits, approvedAt: [], state: filing.state ?? 'open', queued: false };
    this.pulls.set(number, pull);
    return { target: { repo: this.repo, number }, head: headOf(pull), shas: commits.map(({ sha }) => sha) };
  }

  private push(target: IssueTarget, commit: LandingCommit): string {
    const pull = this.at(target);
    if (pull === undefined) {
      throw new Error(`the fake GitHub holds no pull request ${target.repo}#${String(target.number)} to push to`);
    }
    const held = this.hold(commit);
    pull.commits.push(held);
    return held.sha;
  }

  private hold(pushed: LandingCommit): GitHubCommit {
    this.pushes += 1;
    return { sha: shaOf(this.pushes), pushed };
  }

  private at(target: IssueTarget): GitHubLanding | undefined {
    return target.repo === this.repo ? this.pulls.get(target.number) : undefined;
  }

  private outcome(target: IssueTarget): LandingOutcome | undefined {
    const pull = this.at(target);
    return pull === undefined ? undefined : { state: pull.state, approvedAt: [...pull.approvedAt], queued: pull.queued };
  }

  private graphql(args: readonly string[]): GhResult | undefined {
    const fields = fieldsOf(args.slice(2), undefined) ?? [];
    const [number, id = '', head = ''] = ['number', 'id', 'head'].map((key) => valuesOf(fields, key)[0]);
    if (isLine(args, pullStandArgs({ repo: this.repo, number: Number(number) }))) {
      return this.stand(this.pulls.get(Number(number)));
    }
    return isLine(args, pullEnqueueArgs(id, head)) ? this.enqueue(id, head) : undefined;
  }

  /** The stand read's answer: the repository's landing rules, and the pull request, null for a number that is none. */
  private stand(pull: GitHubLanding | undefined): GhResult {
    const mergeQueue = this.mergeQueue ? { id: 'MQ_1' } : null;
    return ok({ data: { repository: { defaultBranchRef: { name: DEFAULT_BRANCH }, mergeQueue, pullRequest: pull === undefined ? null : standNode(pull) } } });
  }

  private enqueue(id: string, head: string): GhResult {
    const pull = [...this.pulls.values()].find(({ number }) => nodeIdOf(number) === id);
    if (pull === undefined || !this.mergeQueue) {
      return refused(pull === undefined ? `no pull request ${id}` : 'the repository has no merge queue');
    }
    return this.landAt(pull, head, () => {
      pull.queued = true;
    });
  }

  private merge(args: readonly string[], target: IssueTarget): GhResult | undefined {
    const [head = ''] = valuesOf(fieldsOf(args.slice(4), undefined) ?? [], 'sha');
    if (!isLine(args, pullMergeArgs(target, head))) {
      return undefined;
    }
    const pull = this.at(target);
    return pull === undefined
      ? NOT_FOUND
      : this.landAt(pull, head, () => {
          pull.state = 'merged';
        });
  }

  /** Lands an open pull request the way `land` does, when `head` is still its head. */
  private landAt(pull: GitHubLanding, head: string, land: () => void): GhResult {
    if (pull.state !== 'open' || headOf(pull) !== head) {
      return refused(pull.state === 'open' ? `the head is no longer ${head}` : `the pull request is ${pull.state}`);
    }
    land();
    return ok();
  }

  /** One approval, kept at the commit it names, which may be an older one of the same pull request. */
  private approve(args: readonly string[], target: IssueTarget): GhResult | undefined {
    const [head = ''] = valuesOf(fieldsOf(args.slice(4), undefined) ?? [], 'commit_id');
    if (!isLine(args, pullApproveArgs(target, head))) {
      return undefined;
    }
    const pull = this.at(target);
    if (pull === undefined) {
      return NOT_FOUND;
    }
    if (!pull.commits.some(({ sha }) => sha === head)) {
      return refused(`the pull request has no commit ${head}`);
    }
    pull.approvedAt.push(head);
    return ok();
  }

  /** The commits a sha carries over a base branch, oldest first: those of the pull request onto that base, up to the sha. */
  private compare(args: readonly string[]): GhResult | undefined {
    const [, base = '', head = ''] = /\/compare\/(.+)\.\.\.([^.]+)$/u.exec(args[1] ?? '') ?? [];
    if (!isLine(args, pullCompareArgs(this.repo, base, head))) {
      return undefined;
    }
    for (const { filing, commits } of this.pulls.values()) {
      const end = commits.findIndex(({ sha }) => sha === head);
      if (end >= 0 && (filing.base ?? DEFAULT_BRANCH) === base) {
        return ok({ total_commits: end + 1, commits: commits.slice(0, end + 1).map(({ sha }) => ({ sha })) });
      }
    }
    return NOT_FOUND;
  }

  private commit(args: readonly string[]): GhResult | undefined {
    const [, asked = ''] = /\/commits\/([^/]+)$/u.exec(args[1] ?? '') ?? [];
    if (!isLine(args, commitReadArgs(this.repo, asked))) {
      return undefined;
    }
    const held = [...this.pulls.values()].flatMap(({ commits }) => commits).find(({ sha }) => sha === asked);
    return held === undefined ? NOT_FOUND : ok(commitNode(held));
  }
}

/** One pull request as the stand read's fields name it (gh.ts PULL_STAND_QUERY). */
function standNode(pull: GitHubLanding): Record<string, unknown> {
  const { draft = false, base = DEFAULT_BRANCH, conflicts = false, checks = 'none' } = pull.filing;
  // GitHub gives a commit with no check a null rollup, and the connector then counts its check suites.
  const statusCheckRollup = checks === 'none' ? null : { state: ROLLUP[checks] };
  return {
    id: nodeIdOf(pull.number),
    state: STATE[pull.state],
    isDraft: draft,
    headRefOid: headOf(pull),
    baseRefName: base,
    mergeable: conflicts ? 'CONFLICTING' : 'MERGEABLE',
    mergeQueueEntry: pull.queued ? { state: 'QUEUED' } : null,
    commits: { nodes: [{ commit: { statusCheckRollup, checkSuites: { totalCount: 0, nodes: [] } } }] },
  };
}

/** One commit as GitHub's REST API gives it, a merge with two parents. */
function commitNode({ sha, pushed }: GitHubCommit): Record<string, unknown> {
  const parents = pushed.merge === true ? ['a', 'b'] : ['a'];
  return {
    sha,
    commit: { message: `${pushed.subject}\n\nWhy it was needed.` },
    parents: parents.map((digit) => ({ sha: digit.repeat(40) })),
    files: (pushed.files ?? []).map(({ path, previousPath, patch }) => ({
      filename: path,
      ...(previousPath === undefined ? {} : { previous_filename: previousPath }),
      status: previousPath === undefined ? 'modified' : 'renamed',
      patch,
      sha: 'c'.repeat(40),
    })),
  };
}
