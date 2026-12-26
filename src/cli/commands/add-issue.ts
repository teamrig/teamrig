import type { SecretScanner } from '../../core/secrets.ts';
import { issueRef } from '../../sync/map.ts';
import type { AddIssueAsk } from '../../sync/issue-at-add.ts';
import { GITHUB_REPOS_HOST, type HostAccess, type IssueDraft, type IssueStore, type Tracker } from '../../issues/host.ts';
import type { TaskFields } from '../../register/events.ts';
import type { AddInput, Verdict } from '../../register/policy.ts';
import type { WriteResult } from '../../register/register.ts';
import type { Flags } from '../args.ts';
import { hostsOf, type ConnectorTeam } from '../issue-hosts.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { CONNECTOR_OFF } from '../connector-off.ts';
import { githubOffBy } from './issue-sync-auto.ts';

/** The flags of `add` that ask about the new task's issue (sync/issue-at-add.ts). */
export const ADD_ISSUE_FLAGS = ['issue', 'issue-body', 'issue-repo', 'local', 'issue-later'] as const;

/** What an add asked about its issue: its issue flags, with the task's own ref, type and priority. */
export function addIssueAskOf(flags: Flags, input: AddInput): AddIssueAsk {
  return {
    title: flags.get('issue'),
    body: flags.get('issue-body'),
    repo: flags.get('issue-repo'),
    local: flags.get('local'),
    later: flags.get('issue-later'),
    ref: input.ref,
    type: input.type,
    priority: input.priority,
  };
}

/** The register's two steps an add with its issue takes: judged before the issue opens, written after. */
export interface IssueAddRegister {
  judgeAdd(caller: string, input: AddInput): Promise<Verdict<TaskFields>>;
  add(caller: string, input: AddInput): Promise<Verdict<WriteResult>>;
}

/** How an add with its issue ended: stopped with nothing written, or the register's answer to the task with its ref. */
export type IssueAddEnd = { readonly kind: 'stopped'; readonly code: ExitCode } | { readonly kind: 'written'; readonly verdict: Verdict<WriteResult>; readonly ref: string };

/** A tracker turned off on this machine: the environment variable that does it, for the refusal to name. */
export interface TrackerOff {
  readonly offBy: string;
}

/**
 * The tracker a new task's issue opens on: GitHub's (the issue's repository is one of github.repos), with the token
 * saved for the repository's owner, or the switch that turns GitHub off here. stamp is the team's github.stamp: whether the
 * issue's body ends with the made-with-teamrig footer; sections is the team's connectors map, of which the tracker's
 * connector reads its own section.
 */
export async function addIssueHost(runtime: CliRuntime, scanner: SecretScanner, team: ConnectorTeam): Promise<Tracker | TrackerOff> {
  const offBy = githubOffBy(runtime.env);
  return offBy === undefined ? (await hostsOf(GITHUB_REPOS_HOST, runtime, scanner, team)).tracker : { offBy };
}

/**
 * Adds a task with its issue, all or nothing: the add is judged, the issue opened, then the task written with its ref
 * pointing at it, so the sync adds no second task for it. A refused add, GitHub off here or a GitHub failure writes
 * nothing and opens nothing. A write the register refuses after the issue opened (a task written between the two)
 * closes the issue as not planned, or says to close it by hand when that fails; the caller reports the refusal.
 */
export async function addWithIssue(
  say: (line: string) => void,
  register: IssueAddRegister,
  host: (HostAccess & IssueStore) | TrackerOff,
  by: string,
  input: AddInput,
  draft: IssueDraft,
): Promise<IssueAddEnd> {
  const judged = await register.judgeAdd(by, input);
  if (!judged.ok) {
    throw new RefusedError(judged.error);
  }
  if ('offBy' in host) {
    throw new RefusedError(`${host.offBy}=${CONNECTOR_OFF} turns GitHub off on this machine, so the new task's issue cannot open and nothing is written: turn GitHub on, or add the task with --local <reason>`);
  }
  const end = await openForRef(say, host, draft, (ref) => register.add(by, { ...input, ref }), NEW_TASK_WORDS);
  return end.kind === 'failed' ? { kind: 'stopped', code: EXIT.failed } : end;
}

/** How the lines of an issue opened for a task's ref name the task. */
export interface OpenForWords {
  /** Whose issue it is, such as `the new task's issue`. */
  readonly issue: string;
  /** What a failed open left as it was. */
  readonly unchanged: string;
  /** Why an issue opened is closed again. */
  readonly refused: string;
}

const NEW_TASK_WORDS: OpenForWords = { issue: "the new task's issue", unchanged: 'nothing is written', refused: 'the task it opened for was refused' };

/** How opening an issue for a task's ref ended: nothing opened, or the register's answer to the write of its ref. */
export type OpenForEnd = { readonly kind: 'failed' } | { readonly kind: 'written'; readonly verdict: Verdict<WriteResult>; readonly ref: string };

/**
 * Opens `draft` on `host`, then gives its ref to `write`, the register's step. A write the register refuses closes the
 * issue as not planned, or says to close it by hand when that fails, so no issue stays open that no task names; the
 * caller reports the refusal.
 */
export async function openForRef(
  say: (line: string) => void,
  host: HostAccess & IssueStore,
  draft: IssueDraft,
  write: (ref: string) => Promise<Verdict<WriteResult>>,
  words: OpenForWords,
): Promise<OpenForEnd> {
  const reach = await host.reach(draft.repo, 'open');
  const opened = reach.kind === 'unreachable' ? { kind: 'failed' as const, reason: reach.reason } : await host.open(draft);
  if (opened.kind === 'failed') {
    say(`FAILED ${words.issue}: ${opened.reason}; ${words.unchanged}`);
    return { kind: 'failed' };
  }
  const ref = issueRef(opened.target.repo, opened.target.number);
  const verdict = await write(ref);
  if (!verdict.ok) {
    const closed = await host.close(opened.target, 'not-planned');
    say(closed.kind === 'done' ? `CLOSED ${ref} as not planned: ${words.refused}` : `FAILED to close ${ref}: ${closed.reason}; close it by hand, ${words.refused}`);
  }
  return { kind: 'written', verdict, ref };
}
