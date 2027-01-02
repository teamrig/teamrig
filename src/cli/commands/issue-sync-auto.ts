import type { KitConfig } from '../../config/types.ts';
import { ENV, type Env } from '../../core/home.ts';
import { writableObject } from '../../core/jsonl.ts';
import type { FileLock } from '../../core/lock.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { activityLine, routesBySession } from '../../sync/activity.ts';
import {
  addedLines,
  failureNews,
  finishState,
  formatSyncState,
  leftOutNews,
  parseSyncState,
  SYNC_STATE_FORMAT,
  type SyncRun,
  type SyncState,
} from '../../sync/auto.ts';
import { issueChangeLine, issueRoutesBySession } from '../../sync/issue-marks.ts';
import { issueRef } from '../../sync/map.ts';
import { mentionCutLine, mentionLine, wakeRoutes } from '../../sync/mention-route.ts';
import { pullNewsText, untoldNews } from '../../sync/pull-news.ts';
import { ourLogins } from '../../sync/trust.ts';
import { capAlerts, overCapLine, overCapPageText, securityLine, securityPageText, unpagedIssues, unpagedLine } from '../../sync/security-alert.ts';
import { errorMessage } from '../../core/guards.ts';
import { GITHUB_REPOS_HOST as SYNC_HOST } from '../../issues/host.ts';
import { connectorOffBy } from '../connector-off.ts';
import { olderOffSwitchesOf } from '../../composition/connector-switches.ts';
import { raiseChatPage } from '../chat-raise.ts';
import { sendOwnerPage } from '../login-page.ts';
import { postLine } from '../../inbox/inbox.ts';
import { GITHUB_ACTOR } from '../../register/policy.ts';
import type { Kit } from '../kit.ts';
import type { CliRuntime } from '../runtime.ts';
import { postUrgentLine } from '../urgent-line.ts';
import { inboxDepsOf } from '../inbox-deps.ts';
import { fileLockOf } from '../file-locks.ts';
import { githubWatcher } from '../../sync/watcher.ts';
import { githubState } from '../github-state.ts';
import { duplicateLine } from '../../sync/duplicates.ts';
import { failedRunPage, isUrgent, runNewsLine, unpagedRunLine, untoldRuns } from '../../sync/failed-runs.ts';

/**
 * The automatic GitHub sync's report: `issue watch` (issue-watch.ts) runs `issue sync --auto` when GitHub changed,
 * and that run tells each owner's inbox the tasks it added, the lead's when the failing repositories change or an
 * outsider's issue is newly left out, and each session the pull request news of its share (pull-news.ts).
 */

/**
 * The variable that turns the import off on this machine, whatever the team config says, for an OFF line to name, or
 * undefined while it is on: a switch its declaration names as older, or the one every connector has (connector-off.ts).
 */
export function githubOffBy(env: Env): string | undefined {
  return connectorOffBy(env, SYNC_HOST, olderOffSwitchesOf(SYNC_HOST));
}

/** The lock around the sync state file, held while a finishing sync records its end. */
function stateLock(runtime: CliRuntime, kit: Kit, config: KitConfig, waitMs: number): FileLock {
  return fileLockOf(runtime, githubState(kit.paths).syncLock, { ...config.lock, waitMs });
}

/** The last sync's state, read without the lock: what a sync compares its pull request reads with. */
export async function readSyncState(runtime: CliRuntime, kit: Kit): Promise<SyncState | undefined> {
  return parseSyncState((await runtime.files.read(githubState(kit.paths).sync)) ?? '');
}

/**
 * The state before a write, under the lock. A file a newer teamrig wrote is refused (`NewerDataError`), so an older
 * teamrig still running in some tab never drops its fields: its hook starts no sync, its `issue sync --auto` fails.
 */
async function writableState(runtime: CliRuntime, kit: Kit): Promise<SyncState | undefined> {
  const text = await runtime.files.read(githubState(kit.paths).sync);
  writableObject(githubState(kit.paths).sync, text, SYNC_STATE_FORMAT);
  return parseSyncState(text ?? '');
}

/**
 * What `issue sync --auto` does once it has written: records its finish, failing repositories and left-out issues,
 * then posts one inbox line to each owner naming the tasks added for it, one to the lead when the failing
 * repositories changed (`failureNews`) and one when an outsider's issue was left out that was not before
 * (`leftOutNews`), and one to each session with pull request news (`pullNewsText`), which also wakes it when
 * the news needs a hand soon and the team has wake on, and one to the routed session for each mention of one of ours
 * (mention-route.ts), which wakes it at most once per item every MENTION_WAKE_GAP_MINUTES, one to each session told
 * the activity on a task's or a followed item (activity.ts), which wakes it for a question within the same gap, one to
 * each session told a watched issue's close, reopen or labels (issue-marks.ts), never woken, and one to the watcher for a
 * repository whose posts it could not read through, and one to the watcher naming the new issues that may be
 * duplicates (duplicates.ts), never woken, and one to each session the failed-run watch tells (the lead when it names none)
 * for a watched workflow that turned (failed-runs.ts): a failure wakes it and pages the owner, a pass again is quiet. It gives a line for each inbox line that was refused, such as an
 * issue title that matches a secret pattern.
 */
export async function reportAutoSync(runtime: CliRuntime, kit: Kit, config: KitConfig, run: SyncRun): Promise<string[]> {
  const now = runtime.clock.now();
  const questions = run.activityRoutes.filter((route) => route.wake);
  const { before, after, wakes } = await stateLock(runtime, kit, config, config.lock.waitMs).run(async () => {
    const state = await writableState(runtime, kit);
    // A question and a mention on the same item share its wake gap, so a busy thread wakes its owner once.
    const woken = wakeRoutes([...run.mentionRoutes, ...questions], state?.mentionWakes ?? new Map(), now);
    const finished = finishState(state, now, run, woken.lastWoken);
    await runtime.files.write(githubState(kit.paths).sync, formatSyncState(finished));
    return { before: state, after: finished, wakes: woken.wakes };
  });
  const posts = [...addedLines(run.added)].map(([to, text]) => ({ to, text, wake: false }));
  const news = [failureNews(before?.failing ?? [], run.failures), leftOutNews(before?.leftOut ?? new Map(), after.leftOut, config.github.acceptLabel)];
  for (const text of [...news, ...run.scopeHolds]) {
    if (text !== undefined) {
      posts.push({ to: config.roles.lead, text, wake: false });
    }
  }
  const ours = ourLogins(config.github);
  // A watch and a sync by hand can read side by side: what the other told meanwhile is in the state read under the lock.
  for (const [to, events] of untoldNews(run.pullNews, before?.pulls ?? new Map())) {
    posts.push({ to, ...pullNewsText(events, ours) });
  }
  // A mention is an ask addressed to one of ours, so it wakes; wakeRoutes holds a busy item to one wake per gap.
  run.mentionRoutes.forEach((route, index) => posts.push({ to: route.to, text: mentionLine(route), wake: wakes[index] ?? false }));
  const wokenQuestions = new Set(questions.filter((_, index) => wakes[run.mentionRoutes.length + index] ?? false));
  for (const [to, routes] of routesBySession(run.activityRoutes)) {
    posts.push({ to, text: activityLine(routes), wake: routes.some((route) => wokenQuestions.has(route)) });
  }
  for (const [to, routes] of issueRoutesBySession(run.issueRoutes)) {
    posts.push({ to, text: issueChangeLine(routes), wake: false });
  }
  const watcher = githubWatcher(config);
  for (const [repo, cutAt] of run.mentionCuts) {
    posts.push({ to: watcher, text: mentionCutLine(repo, cutAt), wake: false });
  }
  // The watcher judges duplicates (T2677): only the new issues with candidates reach it, never woken.
  const duplicates = duplicateLine(run.duplicates, config.github.similarThreshold);
  if (duplicates !== undefined) {
    posts.push({ to: watcher, text: duplicates, wake: false });
  }
  const lines: string[] = [];
  // Each open security issue not paged before wakes its session and pages the owner, up to the run's cap; the rest
  // go to the lead in one line and one page. The state now holds them all as paged, so a page that failed is told to
  // the lead once rather than retried at every run.
  const { each, overCap } = capAlerts(unpagedIssues(run.security, before?.paged ?? new Map()));
  const team = kit.paths.team;
  for (const issue of each) {
    posts.push({ to: issue.to, text: securityLine(issue), wake: true });
    const page = await ownerPage(runtime, team, `security issue ${issueRef(issue.repo, issue.number)}`, (clock) => securityPageText(issue, team, clock));
    lines.push(page.line);
    if (page.why !== undefined) {
      posts.push({ to: config.roles.lead, text: unpagedLine(issue, page.why), wake: true });
    }
  }
  if (overCap.length > 0) {
    const page = await ownerPage(runtime, team, `${overCap.length} security issues past the cap`, (clock) => overCapPageText(overCap, team, config.roles.lead, clock));
    lines.push(page.line);
    posts.push({ to: config.roles.lead, text: overCapLine(overCap, page.why), wake: true });
  }
  // A watched workflow that now fails or has gone stale wakes each session told and pages the owner; one passing or
  // running again is a quiet line (failedRuns, T6803). The state holds the turn already, so a page that failed is told
  // to the lead once.
  const runTold = run.runNotify.length > 0 ? run.runNotify : [config.roles.lead];
  for (const news of untoldRuns(run.runNews, before?.runs ?? new Map())) {
    const urgent = isUrgent(news);
    runTold.forEach((to) => posts.push({ to, text: runNewsLine(news), wake: urgent }));
    if (urgent) {
      const page = await ownerPage(runtime, team, `workflow ${news.workflow}`, () => failedRunPage(news));
      lines.push(page.line);
      if (page.why !== undefined) {
        posts.push({ to: config.roles.lead, text: unpagedRunLine(news, page.why), wake: true });
      }
    }
  }
  const inboxes = inboxDepsOf(runtime, kit.paths).inboxes;
  const secrets = new SecretScanner(config.register.secretPatterns);
  const refused: string[] = lines;
  for (const { to, text, wake } of posts) {
    const problem =
      wake && config.wake.enabled
        ? await postUrgentLine(runtime, kit, config, { to, from: GITHUB_ACTOR, text })
        : await postLine(inboxes, secrets, { to, from: GITHUB_ACTOR, text, now: new Date(now) });
    if (problem !== undefined) {
      refused.push(`INBOX ${to}: not posted: ${problem}`);
    }
  }
  return refused;
}

/** Pages the owner with `text` about `what` (a security issue, a failed workflow run): the run's line, and why no page went (undefined once one did). */
async function ownerPage(runtime: CliRuntime, team: string, what: string, text: (clock: string) => string): Promise<{ readonly line: string; readonly why: string | undefined }> {
  try {
    const sent = await sendOwnerPage(runtime, team, (zone) => text(zone.clock(new Date(runtime.clock.now()))));
    // Beside the webhook page (#2806): ids alone, the issue's words stay in the webhook page and the lead's inbox.
    await raiseChatPage(runtime, team, { source: SYNC_HOST, failure: 'security-issue' });
    if (sent.status === 'ok') {
      return { line: `PAGED the owner for ${what} through ${sent.source.team}'s alerts.${sent.source.key}`, why: undefined };
    }
    const why =
      sent.status === 'none'
        ? `no team from ${team} up names alerts.pageWebhookFile or alerts.pageWebhookEnv`
        : `${sent.source.team}'s alerts.${sent.source.key}: ${sent.problem}`;
    return { line: `NO PAGE for ${what}: ${why}`, why };
  } catch (error) {
    const why = `the page failed: ${errorMessage(error)}`;
    return { line: `NO PAGE for ${what}: ${why}`, why };
  }
}
