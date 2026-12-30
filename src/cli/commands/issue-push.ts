import { SecretScanner } from '../../core/secrets.ts';
import type { RepoFailure } from '../../sync/auto.ts';
import { closedSince } from '../../sync/sync.ts';
import { GITHUB_REPOS_HOST, targetText, type PullRequests, type Tracker } from '../../issues/host.ts';
import { applyPush } from '../../issues/push-apply.ts';
import { planAssigned, viewerOf } from '../../issues/push-assignees.ts';
import type { HostPull } from '../../issues/pull.ts';
import {
  changeLine,
  changeWrites,
  NO_OPEN_PULLS,
  openPullsOf,
  planPush,
  pushAssignees,
  SESSION_PUSH,
  VIEWER_UNREAD,
  type OpenPulls,
  type PushAssignees,
  type PushLimits,
  type PushPlan,
  type SessionLogins,
} from '../../issues/status-push.ts';
import { issueAssigneesOf } from '../../composition/issue-assignees.ts';
import type { PostGate } from '../../outside-text/post-gate.ts';
import type { Task } from '../../register/fold.ts';
import { RegisterPolicy } from '../../register/policy.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { callerOf } from '../inputs.ts';
import { connectorTeamOf, hostsOf, reposOf } from '../issue-hosts.ts';
import { sessionIdOf } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { CONNECTOR_OFF } from '../connector-off.ts';
import { teamPostGate } from '../team-post-gate.ts';
import { githubOffBy } from './issue-sync-auto.ts';
import { fieldRunOf, pushFields, type FieldRun } from './issue-field-push.ts';
import { openTeam } from './register-team.ts';

/** The change rows a repository prints; the rest are counted. */
export const SHOWN_CHANGES = 10;

/**
 * `issue sync --push [--repo <owner/name>] [--yes]` (T2682, T2876): the outbound half of issue sync. For each issue
 * of the team's `github.repos` a task holds, it plans the writes that make the issue show the task's status
 * (issues/status-push.ts) against the issue as the host lists it now, and prints them. Without --yes it writes
 * nothing, the dry run to read before a push; with --yes a session on the team sends each repository's plan
 * (issues/push-apply.ts), at most PUSH_WRITES_PER_RUN writes, a repository stopping at its first failure. `--fields`
 * (T6109) plans the field push even with `github.fields.push` off, every write listed past the run's share, so a team
 * reads the whole first field push before turning it on; it never sends, so it is refused with --yes. Exit 1
 * when a repository could not be read or a write failed, else 0.
 */
export async function issuePush(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  if (args.switches.has('auto')) {
    throw new RefusedError('--auto is the hooks\' sync, which sends the push itself when github.statusPush is on: leave out --push or --auto');
  }
  const send = args.switches.has('yes');
  const fieldsPreview = args.switches.has('fields');
  if (fieldsPreview && send) {
    throw new RefusedError('--fields previews the field push and writes nothing: leave out --yes, or --fields to send');
  }
  const team = await openTeam(runtime, 'read');
  const config = team.config;
  if (send) {
    const notOnTeam = new RegisterPolicy(config, team.above).checkCaller(sessionIdOf(team.roster, callerOf(args.flags, runtime.env)));
    if (notOnTeam !== undefined) {
      throw new RefusedError(notOnTeam);
    }
  }
  const say = (line: string): void => runtime.out.stdout(line);
  const offBy = githubOffBy(runtime.env);
  if (offBy !== undefined) {
    say(`OFF ${offBy}=${CONNECTOR_OFF} turns GitHub off on this machine; nothing was read or written`);
    return EXIT.ok;
  }
  if (config.github.repos.length === 0) {
    say('OFF no repository to push to: list them as "owner/name" under github.repos in the team config; nothing was read or written');
    return EXIT.ok;
  }
  // github.repos is GitHub's list, so every repository it names is GitHub's, which is its tracker and its code host.
  const scanner = new SecretScanner(config.register.secretPatterns);
  const hosts = await hostsOf(GITHUB_REPOS_HOST, runtime, scanner, connectorTeamOf(team.paths.team, config));
  if (fieldsPreview) {
    say(fieldsPreviewLine(config.github.fields.push));
  }
  const totals = await pushRepos(
    {
      host: hosts.tracker,
      pulls: hosts.codeHost,
      gate: teamPostGate(team.roster, config, scanner),
      repos: reposOf(config.github.repos, args.flags.get('repo')),
      since: closedSince(new Date(runtime.clock.now()), config.github.closedDays),
      tasks: async () => (await team.register.snapshot()).state.tasks.values(),
      send,
      limits: SESSION_PUSH,
      ...issueAssigneesOf(config),
      told: new Set(),
      fields: await fieldRunOf(runtime, config, team.paths, team.register, fieldsPreview),
    },
    say,
  );
  say(pushEndLine(send, totals, SESSION_PUSH.writesPerRun));
  return totals.failures.length > 0 ? EXIT.failed : EXIT.ok;
}

/** The line opening a `--fields` preview (T6109): whether the field push is on, and that every write is listed and none sent. */
export function fieldsPreviewLine(pushOn: boolean): string {
  const state = pushOn ? 'github.fields.push is on' : 'github.fields.push is off; planned as if on';
  return `PREVIEW fields: ${state}, every write listed past the run's share, none sent`;
}

/** One push over some repositories: where it reads, what it plans against, whether it sends, and its writes. */
export interface PushRun {
  /** The tracker whose issues the push reads and writes. */
  readonly host: Tracker;
  /**
   * The code host whose open pull requests tell a number the issue list left out from a pull request's, and which
   * issues one closes (readOpenPulls).
   */
  readonly pulls: PullRequests;
  /** What a status label the push makes passes first. */
  readonly gate: PostGate;
  /** Each repository's open pull requests as the caller already read them this run, so the push does not read them again. */
  readonly openPulls?: ReadonlyMap<string, readonly HostPull[]>;
  readonly repos: readonly string[];
  /** The oldest close the host lists, as closedSince gives it. */
  readonly since: string;
  /** The register's tasks, read again before each repository is planned. */
  readonly tasks: () => Promise<Iterable<Task>>;
  /** Without it the run plans and prints, and writes nothing. */
  readonly send: boolean;
  /** The writes the whole run sends at most, over every repository, in their order, and whether it may close. */
  readonly limits: PushLimits;
  /** Each session's GitHub login, so an unassigned issue is assigned (status-push.ts assigneeOf); else the login the sync runs as. */
  readonly logins: SessionLogins;
  /** The logins an open design issue with no assignee is assigned to, the team's design assignees (status-push.ts designAssigneesOf). */
  readonly design: readonly string[];
  /** The scopes whose ACCESS line was already printed, so each is printed once per command. */
  readonly told: Set<string>;
  /** The field push after the labels (T3406); undefined when github.fields.push is off. */
  readonly fields: FieldRun | undefined;
}

/** What a push did: the changes and writes it sent (planned, without send), and each repository that failed. */
export interface PushTotals {
  readonly sent: number;
  readonly writes: number;
  readonly failures: readonly RepoFailure[];
}

/**
 * Plans each repository of `run` against the register's tasks and, with send, sends the plan (issues/push-apply.ts),
 * a repository stopping at its first failed write. The run's writes are shared: each repository's plan is given what
 * the ones before it left, counted by what they planned, so a run never sends more than `limits.writesPerRun`. Each
 * login a plan assigns is read before the plan is kept (issues/push-assignees.ts), so a refused one costs none of them.
 */
export async function pushRepos(run: PushRun, say: (line: string) => void): Promise<PushTotals> {
  const failures: RepoFailure[] = [];
  let left = run.limits.writesPerRun;
  let writes = 0;
  let sent = 0;
  // The login each access scope runs as, read at most once a run and only when a plan wants it: the assignee of an
  // issue whose session maps to none, and one of the team's logins when a close is left for outside ones.
  const viewers = new Map<string, Promise<string | undefined>>();
  if (run.fields !== undefined && run.host.fields === undefined && run.repos.length > 0) {
    say(`SKIPPED fields: ${run.host.name} has no issue fields or types, so the push writes none`);
  }
  for (const repo of run.repos) {
    const reach = await run.host.reach(repo, run.send ? 'write' : 'read');
    if (reach.kind === 'unreachable') {
      say(`FAILED ${repo}: ${reach.reason}; nothing planned for it`);
      failures.push({ repo, reason: reach.reason });
      continue;
    }
    if (!run.told.has(reach.scope)) {
      run.told.add(reach.scope);
      say(`ACCESS ${reach.access}`);
    }
    const read = await run.host.list(repo, run.since);
    if (read.kind === 'failed') {
      say(`FAILED ${repo}: ${read.reason}; nothing planned for it`);
      failures.push({ repo, reason: read.reason });
      continue;
    }
    read.notes.forEach((note) => say(`NOTE ${repo}: ${note}`));
    // Held as a list: the label plan (twice when a number is left out) and the field plan each go over every task.
    const tasks = [...(await run.tasks())];
    const limits = { writesPerRun: left, closes: run.limits.closes };
    const readViewer = (): Promise<string | undefined> => {
      const known = viewers.get(reach.scope);
      if (known !== undefined) {
        return known;
      }
      const reading = viewerOf(run.host, repo, say);
      viewers.set(reach.scope, reading);
      return reading;
    };
    const openPulls = await readOpenPulls(run, repo, say);
    // Each status label is planned under the name the tracker holds it by, as the list above gave the issues' labels.
    const planFor = (who: PushAssignees): PushPlan => planPush(repo, read.issues, tasks, limits, who, openPulls, (label) => run.host.labelName(label));
    const assigned = await planAssigned(run.host, repo, planFor, pushAssignees(run.logins, VIEWER_UNREAD, run.design), readViewer, say);
    if (assigned.kind === 'failed') {
      failures.push({ repo, reason: assigned.reason });
      continue;
    }
    const { plan } = assigned;
    planLines(plan, read.cut === true).forEach(say);
    const planned = plan.changes.reduce((sum, change) => sum + changeWrites(change), 0);
    left -= planned;
    let failed: string | undefined;
    if (run.send) {
      const outcome = await applyPush(run.host, run.gate, plan, say);
      writes += outcome.writes;
      sent += outcome.sent;
      failed = outcome.failed;
    } else {
      writes += planned;
    }
    // After the labels, in the run's writes they left; a repository whose label push failed sends no field.
    if (failed === undefined && run.fields !== undefined) {
      const fielded = await pushFields({ host: run.host, run: run.fields, repo, issues: read.issues, tasks, writes: left, send: run.send }, say);
      left -= fielded.planned;
      writes += fielded.writes;
      sent += fielded.sent;
      failed = fielded.failed;
    }
    if (failed !== undefined) {
      failures.push({ repo, reason: failed });
    }
  }
  return { sent, writes, failures };
}

/** The line ending a push: what it sent, or, without send, that it wrote nothing and what it would send. */
export function pushEndLine(send: boolean, totals: PushTotals, writesPerRun: number): string {
  return send
    ? `PUSHED ${totals.sent} change(s), ${totals.writes} write(s); at most ${writesPerRun} a run, the rest planned again on the next`
    : `PREVIEW nothing was written; a push would send ${totals.writes} write(s) now, at most ${writesPerRun} a run, and plan the rest again on the next`;
}

/**
 * `repo`'s open pull requests: the run's own read when the caller gave one, else one read now. Their numbers tell a
 * number the issue list left out from a pull request's, since the list holds issues alone (#1451), and the issues they
 * close show in review (T3171), so every plan needs them. A read that fails is said, and leaves every such number
 * unlisted and each issue at its task's own status.
 */
async function readOpenPulls(run: PushRun, repo: string, say: (line: string) => void): Promise<OpenPulls> {
  const given = run.openPulls?.get(repo);
  if (given !== undefined) {
    return openPullsOf(given);
  }
  const read = await run.pulls.pulls(repo, undefined);
  if (read.kind === 'failed') {
    say(`NOTE ${repo}: its pull requests could not be read (${read.reason}), so a number below may be one, and no issue shows in review for one`);
    return NO_OPEN_PULLS;
  }
  return openPullsOf(read.open);
}

/**
 * A repository's plan: its counts, the changes this run sends, then each issue the push leaves as it is and why. With
 * `cut`, the open list stopped at its cap, so an unlisted issue may be open past it, not closed (T5451).
 */
export function planLines(plan: PushPlan, cut = false): string[] {
  const unlistedWhy = cut
    ? 'not on the open list, which stopped at its cap (NOTE above), so it may be open past it, or it closed before github.closedDays, or is gone'
    : 'not open on the host (closed before github.closedDays, or gone)';
  const counts = [
    `${plan.changes.length} to change`,
    `${plan.unchanged} unchanged`,
    ...(plan.deferred.length === 0 ? [] : [`${plan.deferred.length} left for the next run`]),
    ...(plan.heldCloses.length === 0 ? [] : [`${plan.heldCloses.length} close(s) held for a session's push`]),
    ...(plan.closedActive.length === 0 ? [] : [`${plan.closedActive.length} closed on the host while the task is active`]),
    ...(plan.keptOpen.length === 0 ? [] : [`${plan.keptOpen.length} left open: not the finished task's to close`]),
    ...(plan.openPulls.length === 0 ? [] : [`${plan.openPulls.length} on an open pull request`]),
    ...(plan.unlisted.length === 0 ? [] : [`${plan.unlisted.length} not listed`]),
    ...(plan.shared.length === 0 ? [] : [`${plan.shared.length} held by two or more tasks`]),
  ];
  const changes = plan.changes.map(changeLine);
  const more = changes.length - SHOWN_CHANGES;
  return [
    `PUSH ${plan.repo}: ${counts.join(', ')}`,
    ...(more > 0 ? [...changes.slice(0, SHOWN_CHANGES), `... and ${more} more`] : changes),
    ...plan.heldCloses.map(
      (held) => `${changeLine(held).replace(/^CLOSE/u, 'HELD')}; the automatic push never closes: a session's teamrig issue sync --push --yes sends the close`,
    ),
    ...plan.closedActive.map(
      (closed) =>
        `KEPT ${targetText(closed.target)} ${closed.task} ${closed.status}: closed on the host${closed.stateReason === '' ? '' : ` (${closed.stateReason.toLowerCase()})`} while the task is active; the push never reopens an issue, so set the task to match or reopen the issue`,
    ),
    ...plan.keptOpen.map(
      (kept) =>
        `OPEN ${targetText(kept.target)} ${kept.task} ${kept.status}: ${kept.why.kind === 'design' ? 'a design issue, which ends by its maintainers\' Agreed' : `taken by ${kept.why.assignees.join(', ')}, outside the team`}; the push leaves it open, for its taker or a person to close`,
    ),
    ...plan.openPulls.map((held) => `PULL ${targetText(held.target)} ${held.task} ${held.status}: an open pull request, not an issue; the push writes only issues`),
    ...plan.unlisted.map((held) => `UNLISTED ${targetText(held.target)} ${held.task} ${held.status}: ${unlistedWhy} while the task is active; the push never reopens an issue`),
    ...plan.shared.map(
      (shared) => `SHARED ${targetText(shared.target)} ${shared.tasks.join(', ')}: two or more team tasks hold it, so the push writes nothing; give the ref to one of them`,
    ),
  ];
}
