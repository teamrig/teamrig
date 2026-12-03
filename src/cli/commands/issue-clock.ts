import type { KitConfig } from '../../config/types.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { answererOf, formatClocks, issueThread, pullThread, remindersText, remindWakes, stepClocks, type Clock, type MarkPost, type Thread } from '../../sync/clock.ts';
import { formatAuthors, isActiveContributor, parseAuthors, recordAuthors } from '../../sync/contributors.ts';
import type { Clocked } from '../../issues/host.ts';
import { issueOwner, issueRef, type ImportRules } from '../../sync/map.ts';
import type { OurLogins } from '../../sync/trust.ts';
import { postLine } from '../../inbox/inbox.ts';
import type { HostIssue } from '../../issues/issue.ts';
import type { HostPull } from '../../issues/pull.ts';
import { GITHUB_ACTOR } from '../../register/policy.ts';
import type { Task } from '../../register/fold.ts';
import { fileLockOf } from '../file-locks.ts';
import { teamZone, type Kit } from '../kit.ts';
import type { CliRuntime } from '../runtime.ts';
import { inboxDepsOf } from './inbox.ts';
import { githubState } from '../github-state.ts';
import { readReplies } from '../replies-state.ts';
import { postUrgentLine } from '../urgent-line.ts';

/**
 * The response clock's part of a sync that writes (T3028, sync/clock.ts): from each repository it read, the open
 * threads (issues and pull requests) and who answers each, then the clocks kept in the team's replies file under the sync's lock, and one inbox
 * line to each owner whose thread reached 75% of its answer target, woken for an active contributor's (T5798). GH-LATE at 100% is `check`'s (issue-clock-check.ts).
 */

/** How the response clock reads a tracker's posts: by its marking, or not at all, with the line a writing sync says. */
export type ClockMarking = { readonly kind: 'marks'; readonly mark: MarkPost } | { readonly kind: 'off'; readonly line: string };

/**
 * The response clock's reading of `tracker`'s posts, with the team's logins `ours` bound (issues/host.ts PostMarks).
 * A tracker without `clocks` cannot tell the team's posts from others', so the clock times none of its threads and
 * keeps every clock it holds as it was.
 */
export function clockMarking(tracker: Clocked & { readonly name: string }, ours: OurLogins): ClockMarking {
  const marks = tracker.clocks;
  if (marks === undefined) {
    return { kind: 'off', line: `OFF response clock: ${tracker.name} cannot tell the team's posts from others', so no thread's wait is timed` };
  }
  return { kind: 'marks', mark: (post) => marks.markPost(post, ours) };
}

/**
 * The open issues of one repository of `tracker` read as threads: one a task tracks is held and answered by that task's owner, any
 * other by the import's owner rule. Each post is what `mark`, the tracker's marking (clockMarking), makes it. `refOf`
 * names an issue as the task list does (GitHub's issueRef, another tracker's ref codec); one it cannot name is no thread.
 */
export function repoThreads(tracker: string, issues: readonly HostIssue[], tasks: readonly Task[], rules: ImportRules, mark: MarkPost, refOf: (issue: HostIssue) => string | undefined): Thread[] {
  const holders = new Map<string, string>();
  for (const task of tasks) {
    if (task.ref !== null && !holders.has(task.ref)) {
      holders.set(task.ref, task.owner);
    }
  }
  return issues.flatMap((issue) => {
    const ref = refOf(issue);
    if (ref === undefined) {
      return [];
    }
    const holder = holders.get(ref);
    return issueThread(tracker, issue, ref, holder ?? issueOwner(issue, rules), holder !== undefined, mark) ?? [];
  });
}

/**
 * The open pull requests of one repository of `tracker` read as `pull` threads, each once, answered by whom its news goes to: the
 * owner of the task one of our own branches names, else `watcher` (sync/pull-news.ts pullRecipient). Give it the
 * open read's pull requests: only that read carries their posts (adapters/connectors/github/queries.ts).
 */
export function pullThreads(tracker: string, pulls: readonly HostPull[], recipientOf: (pull: HostPull) => string, mark: MarkPost): Thread[] {
  const seen = new Set<string>();
  return pulls.flatMap((pull) => {
    const ref = issueRef(pull.repo, pull.number);
    if (seen.has(ref)) {
      return [];
    }
    seen.add(ref);
    return pullThread(tracker, pull, ref, recipientOf(pull), mark) ?? [];
  });
}

/** What the active contributor clock reads from one sync: the pull requests it read, and the team's own logins. */
export interface AuthorRead {
  readonly pulls: readonly HostPull[];
  readonly ours: OurLogins;
}

/**
 * Steps the clocks over the repositories in `read` and posts the reminders due now: one line per owner, naming its
 * count and first few when several fall due at once (#1475). The line wakes its owner when one of its clocks runs on
 * the active contributor clock (sync/clock.ts remindWakes) and the team wakes at all, else it is unwoken. The
 * contributors file takes the authors of `authors.pulls` first, under the same lock. Gives one line per owner
 * reminded and per one the inbox refused.
 */
export async function recordClocks(runtime: CliRuntime, kit: Kit, config: KitConfig, read: ReadonlySet<string>, threads: readonly Thread[], authors: AuthorRead): Promise<string[]> {
  const now = runtime.clock.now();
  const state = githubState(kit.paths);
  const remind = await fileLockOf(runtime, state.syncLock, config.lock).run(async (): Promise<readonly Clock[]> => {
    const record = recordAuthors(parseAuthors((await runtime.files.read(state.contributors)) ?? ''), authors.pulls, authors.ours, now, config.replies.activeDays);
    await runtime.files.write(state.contributors, formatAuthors(record));
    const isContributor = (login: string): boolean => isActiveContributor(login, record, config.replies, now);
    const step = stepClocks(await readReplies(runtime.files, kit.paths), read, threads, now, config.replies, isContributor);
    await runtime.files.write(kit.paths.replies, formatClocks(step.clocks));
    return step.remind;
  });
  const inboxes = inboxDepsOf(runtime, kit.paths).inboxes;
  const secrets = new SecretScanner(config.register.secretPatterns);
  const zone = teamZone(config, runtime);
  const lines: string[] = [];
  const byOwner = new Map<string, Clock[]>();
  for (const clock of remind) {
    const answerer = answererOf(clock);
    byOwner.set(answerer, [...(byOwner.get(answerer) ?? []), clock]);
  }
  for (const [owner, clocks] of byOwner) {
    const text = remindersText(clocks, now, zone, config.replies);
    const wakes = config.wake.enabled && clocks.some((clock) => remindWakes(clock, config.replies));
    const line = { to: owner, from: GITHUB_ACTOR, text };
    const problem = wakes ? await postUrgentLine(runtime, kit, config, line) : await postLine(inboxes, secrets, { ...line, now: new Date(now) });
    const what = clocks.length === 1 ? `${clocks[0]?.ref} waits` : `${clocks.length} GitHub threads wait`;
    lines.push(problem === undefined ? `REMINDED ${owner}${wakes ? ' (wakes)' : ''}: ${what} on an answer` : `INBOX ${owner}: not posted: ${problem}`);
  }
  return lines;
}
