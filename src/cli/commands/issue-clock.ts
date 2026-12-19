import type { KitConfig } from '../../config/types.ts';
import { writableObject } from '../../core/jsonl.ts';
import { SecretScanner } from '../../core/secrets.ts';
import {
  answererOf,
  CLOCK_STATE_FORMAT,
  firstToldOf,
  formatClocks,
  issueThread,
  ownerFirstOf,
  pullThread,
  remindersText,
  remindWakes,
  stepClocks,
  toldsText,
  type Clock,
  type ClockStep,
  type MarkPost,
  type OwnerFirst,
  type Thread,
} from '../../sync/clock.ts';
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
import { inboxDepsOf } from '../inbox-deps.ts';
import { githubState } from '../github-state.ts';
import { readReplies } from '../replies-state.ts';
import { postUrgentLine } from '../urgent-line.ts';

/**
 * The response clock's part of a sync that writes (T3028, sync/clock.ts): from each repository it read, the open
 * threads (issues and pull requests) and who answers each, then the clocks kept in the team's replies file under the sync's lock, and one inbox
 * line to each owner whose thread reached 75% of its answer target, woken for an active contributor's, and one GH-LATE line at 100%
 * to the session told before the lead (sync/clock.ts firstToldOf): the one the wait is assigned to, else its owner. The lead's GH-LATE is `check`'s, read from the same replies file.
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

/** Whose threads' owners are told GH-LATE before the lead: the team's sessions but the lead (sync/clock.ts). */
export function teamOwnerFirst(config: KitConfig): OwnerFirst {
  return ownerFirstOf(config.sessions, config.roles.lead);
}

/**
 * Steps the clocks over the repositories in `read` and posts the reminders and the owners' GH-LATE lines due now: one
 * line of each per owner, naming its count and first few when several fall due at once (#1475). Either line wakes its
 * owner when one of its clocks runs on the active contributor clock (sync/clock.ts remindWakes) and the team wakes at
 * all, else it is unwoken: a GH-LATE line told at the target stands in for a reminder a wait first read past it never
 * got. The contributors file takes the authors of `authors.pulls` first, under the same lock. Gives one line per owner
 * reminded or told and per one the inbox refused. A replies file a newer teamrig wrote is refused before the write
 * (`NewerDataError`), so its fields are never dropped.
 */
export async function recordClocks(runtime: CliRuntime, kit: Kit, config: KitConfig, read: ReadonlySet<string>, threads: readonly Thread[], authors: AuthorRead): Promise<string[]> {
  const now = runtime.clock.now();
  const state = githubState(kit.paths);
  const ownerFirst = teamOwnerFirst(config);
  const file = kit.paths.replies;
  const step = await fileLockOf(runtime, state.syncLock, config.lock).run(async (): Promise<ClockStep> => {
    writableObject(file, await runtime.files.read(file), CLOCK_STATE_FORMAT);
    const record = recordAuthors(parseAuthors((await runtime.files.read(state.contributors)) ?? ''), authors.pulls, authors.ours, now, config.replies.activeDays);
    await runtime.files.write(state.contributors, formatAuthors(record));
    const isContributor = (login: string): boolean => isActiveContributor(login, record, config.replies, now);
    const next = stepClocks(await readReplies(runtime.files, kit.paths), read, threads, now, config.replies, ownerFirst, isContributor);
    await runtime.files.write(file, formatClocks(next.clocks));
    return next;
  });
  const inboxes = inboxDepsOf(runtime, kit.paths).inboxes;
  const secrets = new SecretScanner(config.register.secretPatterns);
  const zone = teamZone(config, runtime);
  const lines: string[] = [];
  const post = async (owner: string, clocks: readonly Clock[], text: string): Promise<{ problem: string | undefined; wakes: boolean }> => {
    const wakes = config.wake.enabled && clocks.some((clock) => remindWakes(clock, config.replies));
    const line = { to: owner, from: GITHUB_ACTOR, text };
    return { problem: wakes ? await postUrgentLine(runtime, kit, config, line) : await postLine(inboxes, secrets, { ...line, now: new Date(now) }), wakes };
  };
  for (const [owner, clocks] of bySession(step.remind, answererOf)) {
    const { problem, wakes } = await post(owner, clocks, remindersText(clocks, now, zone, config.replies, ownerFirst));
    const what = clocks.length === 1 ? `${clocks[0]?.ref} waits` : `${clocks.length} threads wait`;
    lines.push(problem === undefined ? `REMINDED ${owner}${wakes ? ' (wakes)' : ''}: ${what} on an answer` : `INBOX ${owner}: not posted: ${problem}`);
  }
  // A told clock has a session told first (sync/clock.ts stepClocks); the owner stands in only to keep the type whole.
  for (const [owner, clocks] of bySession(step.tell, (clock) => firstToldOf(clock, ownerFirst) ?? clock.owner)) {
    const { problem, wakes } = await post(owner, clocks, toldsText(clocks, now, zone, config.replies, ownerFirst));
    const what = clocks.length === 1 ? `${clocks[0]?.ref} is past its` : `${clocks.length} threads are past their`;
    lines.push(problem === undefined ? `TOLD ${owner}${wakes ? ' (wakes)' : ''}: ${what} answer target` : `INBOX ${owner}: not posted: ${problem}`);
  }
  return lines;
}

/** Clocks by the session `of` names for each, in the order each session first comes. */
function bySession(clocks: readonly Clock[], of: (clock: Clock) => string): Map<string, Clock[]> {
  const sessions = new Map<string, Clock[]>();
  for (const clock of clocks) {
    const session = of(clock);
    sessions.set(session, [...(sessions.get(session) ?? []), clock]);
  }
  return sessions;
}
