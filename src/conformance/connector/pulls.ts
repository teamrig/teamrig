import assert from 'node:assert/strict';
import { sameText, type CodeHost, type FailedJob, type HostPull, type HostPulls, type IssueTarget, type OutsideText, type PullMergeable, type PullReview, type PullState } from '../../plugin-api/index.ts';
import { defineContract, type Contract, type ContractCase, type Subject } from '../contract.ts';
import { nothingPulls, yesPulls } from './pulls-reference.ts';

type Awaitable<T> = T | Promise<T>;

/**
 * The part of a code host this contract holds: what it reads of a repository's pull requests. The changed paths and
 * the pull requests a branch heads are capabilities a code host may lack (`PullRequests.changedFiles`, `headPulls`);
 * an adapter that binds this contract has them.
 */
export type CodeHostPullsPort = Pick<CodeHost, 'pulls' | 'jobLog'> & {
  readonly changedFiles: NonNullable<CodeHost['changedFiles']>;
  readonly headPulls: NonNullable<CodeHost['headPulls']>;
};

/** A CI job that failed on a pull request's last commit: its name, the step that failed and what that step printed. */
export interface FailedCheck {
  readonly name: string;
  readonly step: string;
  readonly log: readonly string[];
  /** True while the rest of its CI run still goes: a host may hold the job's log back until that ends. */
  readonly runGoesOn?: boolean;
}

/** One file a pull request changes, with the path it had before when the pull request renames it. */
export interface ChangedFile {
  readonly path: string;
  readonly previousPath?: string;
}

/**
 * A pull request as a person opened it on the code host: open, ready, from a branch of the repository itself, clean to
 * merge, with no checks, review or files, unless it says so.
 */
export interface PullFiling {
  readonly title: string;
  /** The branch it would merge. */
  readonly head: string;
  /** When the host last changed it, an ISO time in whole seconds; when it merged or closed, too, if it did. */
  readonly changedAt: string;
  readonly state?: PullState;
  readonly draft?: boolean;
  /** True when its branch lives in a fork. */
  readonly fork?: boolean;
  readonly mergeable?: PullMergeable;
  readonly review?: PullReview;
  /** What its last commit's checks came to when none failed; `failed` stands in for it when one did. */
  readonly checks?: 'passing' | 'pending';
  readonly failed?: FailedCheck;
  /** The numbers of the issues of the same repository it closes once merged. */
  readonly closes?: readonly number[];
  readonly files?: readonly ChangedFile[];
}

/** A pull request the world holds: where it is, and its failed job by the id the host gave it. */
export interface FiledPull {
  readonly target: IssueTarget;
  readonly failedJobs: readonly FailedJob[];
}

/**
 * What a code host's reads see, as a case scripts it: the host itself, faked. A case opens its pull
 * requests here, past the port, and holds the port's answers to what it opened.
 */
export interface CodeHostPullsWorld {
  /** The repository the cases open their pull requests in, as the port names it (`owner/name`). */
  readonly repo: string;
  readonly openPull: (pull: PullFiling) => Awaitable<FiledPull>;
  /** Files an issue that is no pull request, and answers where it is. */
  readonly fileIssue: (title: string) => Awaitable<IssueTarget>;
}

export type CodeHostPullsSubject = Subject<CodeHostPullsPort, CodeHostPullsWorld>;
export type CodeHostPullsCase = ContractCase<CodeHostPullsPort, CodeHostPullsWorld, 'connector'>;

/** The time a case reads the changes from, with one time before it and one after. */
const BEFORE = '2026-01-10T08:00:00Z';
const SINCE = '2026-01-10T12:00:00Z';
const AFTER = '2026-01-10T16:00:00Z';

/** An id no world gives a job or an issue. */
const UNHELD = 999_999;

/** The pull requests a read listed, or the case fails with why it listed none. */
function listed(answer: HostPulls): { readonly open: readonly HostPull[]; readonly changed: readonly HostPull[] } {
  if (answer.kind !== 'listed') {
    assert.fail(`pulls answered failed: ${answer.reason}`);
  }
  return { open: answer.open, changed: answer.changed };
}

/** The one pull request of `pulls` with the number of `target`, or the case fails. */
function pullAt(pulls: readonly HostPull[], target: IssueTarget): HostPull {
  const [pull, ...rest] = pulls.filter(({ number }) => number === target.number);
  if (pull === undefined || rest.length > 0) {
    assert.fail(`pull request ${String(target.number)} is listed ${String(pull === undefined ? 0 : rest.length + 1)} times, not once`);
  }
  return pull;
}

function numbersOf(pulls: readonly HostPull[]): readonly number[] {
  return pulls.map(({ number }) => number).sort((a, b) => a - b);
}

/** The paths a pull request changes, sorted: a host gives them in an order of its own. */
async function pathsOf(port: CodeHostPullsPort, target: IssueTarget): Promise<readonly string[]> {
  const answer = await port.changedFiles.pullFiles(target);
  if (answer.kind !== 'read') {
    assert.fail(`pullFiles answered failed: ${answer.reason}`);
  }
  return [...answer.paths].sort();
}

/** The states each branch's pull requests are in, sorted, a branch the answer leaves out as undefined. */
async function statesOf(port: CodeHostPullsPort, repo: string, branches: readonly string[]): Promise<readonly (readonly PullState[] | undefined)[]> {
  const answer = await port.headPulls.branchPulls(repo, branches);
  if (answer.kind !== 'read') {
    assert.fail(`branchPulls answered failed: ${answer.reason}`);
  }
  return branches.map((branch) => answer.states.get(branch)?.toSorted());
}

const LISTS_AN_OPEN_PULL: CodeHostPullsCase = {
  id: 'codehost-pulls.lists-an-open-pull',
  title: 'lists an open pull request as the host holds it: its title and branch, each held as outside text, draft, conflict, checks, review and the issues it closes',
  features: ['codehost.pull-news'],
  run: async ({ port, world }) => {
    const issue = await world.fileIssue('Crash on start');
    const { target } = await world.openPull({
      title: 'Stop the crash',
      head: 'fix/crash',
      changedAt: AFTER,
      draft: true,
      mergeable: 'conflicting',
      review: 'changes-requested',
      checks: 'passing',
      closes: [issue.number],
    });
    const { repo, title, state, draft, head, mergeable, checks, review, failedJobs, closes } = pullAt(listed(await port.pulls(world.repo, SINCE)).open, target);
    // `sameText` throws on a bare string, so an adapter that hands a text on unheld fails here too.
    assert.deepEqual(
      { repo, titled: sameText(title, 'Stop the crash'), state, draft, headed: sameText(head, 'fix/crash'), mergeable, checks, review, failedJobs, closes },
      {
        repo: world.repo,
        titled: true,
        state: 'open',
        draft: true,
        headed: true,
        mergeable: 'conflicting',
        checks: 'passing',
        review: 'changes-requested',
        failedJobs: [],
        closes: [issue.number],
      },
    );
  },
};

const TELLS_A_FORK: CodeHostPullsCase = {
  id: 'codehost-pulls.tells-a-fork',
  title: 'tells a pull request from a fork from one of the repository itself',
  features: ['codehost.pull-news'],
  run: async ({ port, world }) => {
    const own = await world.openPull({ title: 'Ours', head: 'fix/ours', changedAt: AFTER });
    const outside = await world.openPull({ title: 'Theirs', head: 'fix/theirs', changedAt: AFTER, fork: true });
    const { open } = listed(await port.pulls(world.repo, SINCE));
    assert.deepEqual({ own: pullAt(open, own.target).fork, outside: pullAt(open, outside.target).fork }, { own: false, outside: true });
  },
};

const NAMES_A_FAILED_JOB: CodeHostPullsCase = {
  id: 'codehost-pulls.names-a-failed-job',
  title: 'names the job that failed on a pull request, its name held as outside text, by the id its log is read with',
  features: ['codehost.pull-news'],
  run: async ({ port, world }) => {
    const { target, failedJobs } = await world.openPull({ title: 'Red', head: 'fix/red', changedAt: AFTER, failed: { name: 'check', step: 'Run the tests', log: ['1 failed'] } });
    assert.equal(failedJobs.length, 1, 'the world gave the failed job no id');
    const pull = pullAt(listed(await port.pulls(world.repo, SINCE)).open, target);
    // `sameText` throws on a bare string, so an adapter that hands the name on unheld fails here too.
    const named = pull.failedJobs.map(({ name, id }) => ({ id, named: sameText(name, 'check') }));
    assert.deepEqual({ checks: pull.checks, named }, { checks: 'failing', named: failedJobs.map(({ id }) => ({ id, named: true })) });
  },
};

const GIVES_WHAT_ENDED_SINCE: CodeHostPullsCase = {
  id: 'codehost-pulls.gives-what-ended-since',
  title: 'gives a pull request merged or closed since the time asked among the changed ones, and not among the open ones',
  features: ['codehost.pull-news'],
  run: async ({ port, world }) => {
    const merged = await world.openPull({ title: 'Landed', head: 'fix/landed', changedAt: AFTER, state: 'merged' });
    const closed = await world.openPull({ title: 'Given up', head: 'fix/given-up', changedAt: AFTER, state: 'closed' });
    const { open, changed } = listed(await port.pulls(world.repo, SINCE));
    assert.deepEqual({ merged: pullAt(changed, merged.target).state, closed: pullAt(changed, closed.target).state, open: numbersOf(open) }, { merged: 'merged', closed: 'closed', open: [] });
  },
};

const LEAVES_OUT_WHAT_CHANGED_BEFORE: CodeHostPullsCase = {
  id: 'codehost-pulls.leaves-out-what-changed-before',
  title: 'leaves a pull request last changed before the time asked out of the changed ones, and still lists it as open',
  features: ['codehost.pull-news'],
  run: async ({ port, world }) => {
    const quiet = await world.openPull({ title: 'Quiet', head: 'fix/quiet', changedAt: BEFORE });
    const busy = await world.openPull({ title: 'Busy', head: 'fix/busy', changedAt: AFTER });
    const { open, changed } = listed(await port.pulls(world.repo, SINCE));
    assert.deepEqual({ open: numbersOf(open), changed: numbersOf(changed) }, { open: [quiet.target.number, busy.target.number].sort((a, b) => a - b), changed: [busy.target.number] });
  },
};

const AN_UNKNOWN_REPOSITORY_FAILS: CodeHostPullsCase = {
  id: 'codehost-pulls.an-unknown-repository-fails',
  title: 'fails for a repository the host does not hold, rather than list no pull request',
  features: ['codehost.pull-news'],
  run: async ({ port, world }) => {
    assert.equal((await port.pulls(`${world.repo}-missing`, SINCE)).kind, 'failed');
  },
};

const READS_THE_CHANGED_PATHS: CodeHostPullsCase = {
  id: 'codehost-pulls.reads-the-changed-paths',
  title: 'reads the path of every file a pull request changes',
  features: ['codehost.pull-files'],
  run: async ({ port, world }) => {
    const { target } = await world.openPull({ title: 'Two files', head: 'fix/two', changedAt: AFTER, files: [{ path: 'src/start.ts' }, { path: 'docs/start.md' }] });
    assert.deepEqual(await pathsOf(port, target), ['docs/start.md', 'src/start.ts']);
  },
};

const READS_BOTH_PATHS_OF_A_RENAME: CodeHostPullsCase = {
  id: 'codehost-pulls.reads-both-paths-of-a-rename',
  title: 'reads the path a renamed file had, too, as the move changes the folder it left',
  features: ['codehost.pull-files'],
  run: async ({ port, world }) => {
    const { target } = await world.openPull({ title: 'A move', head: 'fix/move', changedAt: AFTER, files: [{ path: 'src/new/start.ts', previousPath: 'src/old/start.ts' }] });
    assert.deepEqual(await pathsOf(port, target), ['src/new/start.ts', 'src/old/start.ts']);
  },
};

const FILES_OF_AN_ISSUE_FAIL: CodeHostPullsCase = {
  id: 'codehost-pulls.files-of-an-issue-fail',
  title: 'fails for an issue that is no pull request, rather than read no path',
  features: ['codehost.pull-files'],
  run: async ({ port, world }) => {
    assert.equal((await port.changedFiles.pullFiles(await world.fileIssue('Crash on start'))).kind, 'failed');
  },
};

const READS_THE_PULLS_OF_EACH_BRANCH: CodeHostPullsCase = {
  id: 'codehost-pulls.reads-the-pulls-of-each-branch',
  title: 'reads the state of every pull request each branch heads',
  features: ['codehost.branch-pulls'],
  run: async ({ port, world }) => {
    await world.openPull({ title: 'First try', head: 'fix/twice', changedAt: BEFORE, state: 'closed' });
    await world.openPull({ title: 'Second try', head: 'fix/twice', changedAt: AFTER });
    await world.openPull({ title: 'Landed', head: 'fix/landed', changedAt: AFTER, state: 'merged' });
    assert.deepEqual(await statesOf(port, world.repo, ['fix/twice', 'fix/landed']), [['closed', 'open'], ['merged']]);
  },
};

const A_BRANCH_WITH_NO_PULL_IS_EMPTY: CodeHostPullsCase = {
  id: 'codehost-pulls.a-branch-with-no-pull-is-empty',
  title: 'answers an empty list for a branch that heads no pull request, so a caller can tell it was read',
  features: ['codehost.branch-pulls'],
  run: async ({ port, world }) => {
    await world.openPull({ title: 'Another', head: 'fix/another', changedAt: AFTER });
    assert.deepEqual(await statesOf(port, world.repo, ['fix/bare']), [[]]);
  },
};

const A_FORKS_BRANCH_IS_NOT_COUNTED: CodeHostPullsCase = {
  id: 'codehost-pulls.a-forks-branch-is-not-counted',
  title: "leaves out a pull request from a fork's branch of the same name",
  features: ['codehost.branch-pulls'],
  run: async ({ port, world }) => {
    await world.openPull({ title: 'Ours', head: 'fix/same', changedAt: BEFORE, state: 'merged' });
    await world.openPull({ title: 'Theirs', head: 'fix/same', changedAt: AFTER, fork: true });
    assert.deepEqual(await statesOf(port, world.repo, ['fix/same']), [['merged']]);
  },
};

/**
 * Holds `lines` to be the last ones of `log`, one at least: how many a host keeps is its own choice. They are held, so
 * each end of the log is compared with them whole; `sameText` throws on a bare string, so an unheld log fails too.
 */
function assertEndOf(log: readonly string[], lines: OutsideText): void {
  const ends = log.map((_, at) => log.slice(at).join('\n'));
  assert.ok(
    ends.some((end) => sameText(lines, end)),
    'the log came back as something else than its last lines, one at least',
  );
}

const READS_THE_END_OF_A_FAILED_LOG: CodeHostPullsCase = {
  id: 'codehost-pulls.reads-the-end-of-a-failed-log',
  title: "reads the failed step's name and the last lines it printed, not its first ones, each held as outside text",
  features: ['codehost.ci-excerpt'],
  run: async ({ port, world }) => {
    const log = Array.from({ length: 300 }, (_, at) => `line ${String(at + 1)}`);
    const { failedJobs } = await world.openPull({ title: 'Red', head: 'fix/red', changedAt: AFTER, failed: { name: 'check', step: 'Run the tests', log } });
    const [job] = failedJobs;
    const answer = await port.jobLog(world.repo, job?.id ?? UNHELD);
    if (answer.kind !== 'read') {
      assert.fail(`jobLog answered ${answer.kind === 'failed' ? `failed: ${answer.reason}` : 'running, for a run that has ended'}`);
    }
    assert.ok(answer.step !== undefined && sameText(answer.step, 'Run the tests'), 'the failed step came back under another name, or none');
    assertEndOf(log, answer.lines);
  },
};

const A_LOG_HELD_BACK_IS_NO_FAILURE: CodeHostPullsCase = {
  id: 'codehost-pulls.a-log-held-back-is-no-failure',
  title: "says the run still goes when the host holds a failed job's log back until it ends, or reads the log where the host gives it at once",
  features: ['codehost.ci-excerpt'],
  run: async ({ port, world }) => {
    const log = ['compiling', 'one spec failed'];
    const { failedJobs } = await world.openPull({ title: 'Red early', head: 'fix/early', changedAt: AFTER, failed: { name: 'check', step: 'Run the tests', log, runGoesOn: true } });
    const [job] = failedJobs;
    const answer = await port.jobLog(world.repo, job?.id ?? UNHELD);
    if (answer.kind === 'failed') {
      assert.fail(`jobLog answered failed, so no later read would be owed: ${answer.reason}`);
    }
    if (answer.kind === 'read') {
      assertEndOf(log, answer.lines);
    }
  },
};

const THE_LOG_OF_AN_UNKNOWN_JOB_FAILS: CodeHostPullsCase = {
  id: 'codehost-pulls.the-log-of-an-unknown-job-fails',
  title: 'fails for a job the host does not hold, rather than read an empty log',
  features: ['codehost.ci-excerpt'],
  run: async ({ port, world }) => {
    assert.equal((await port.jobLog(world.repo, UNHELD)).kind, 'failed');
  },
};

/**
 * What every code host must read of a repository's pull requests, whatever tool holds them. It is a port of its own,
 * apart from a landing's writes, so a code host can bind its reads first. The unknown repository, the issue that is no
 * pull request, the bare branch and the unknown job are its negative tests: a host that makes up an answer fails them.
 */
export const CODEHOST_PULLS_CONTRACT: Contract<CodeHostPullsPort, CodeHostPullsWorld, 'connector'> = defineContract({
  port: 'codehost-pulls',
  side: 'connector',
  cases: [
    LISTS_AN_OPEN_PULL,
    TELLS_A_FORK,
    NAMES_A_FAILED_JOB,
    GIVES_WHAT_ENDED_SINCE,
    LEAVES_OUT_WHAT_CHANGED_BEFORE,
    AN_UNKNOWN_REPOSITORY_FAILS,
    READS_THE_CHANGED_PATHS,
    READS_BOTH_PATHS_OF_A_RENAME,
    FILES_OF_AN_ISSUE_FAIL,
    READS_THE_PULLS_OF_EACH_BRANCH,
    A_BRANCH_WITH_NO_PULL_IS_EMPTY,
    A_FORKS_BRANCH_IS_NOT_COUNTED,
    READS_THE_END_OF_A_FAILED_LOG,
    A_LOG_HELD_BACK_IS_NO_FAILURE,
    THE_LOG_OF_AN_UNKNOWN_JOB_FAILS,
  ],
  liars: [nothingPulls, yesPulls],
});
