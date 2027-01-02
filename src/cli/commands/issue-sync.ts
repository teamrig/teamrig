import { KIT_NAME } from '../../core/home.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { activityRoutes, type ActivityAudience, type ActivityRoute } from '../../sync/activity.ts';
import { writerText, type StampReading } from '../../sync/post-writer.ts';
import { addedTasks, type AddedTask, type RepoFailure } from '../../sync/auto.ts';
import { followersOf, parseFollows } from '../../sync/follows.ts';
import { issueMarkStep, type IssueAudience, type IssueChangeRoute, type IssueMark } from '../../sync/issue-marks.ts';
import { GITHUB_TRACKER, importRules, issueOwner, issueRef } from '../../sync/map.ts';
import { matchMoved } from '../../sync/moved.ts';
import { planSync, refHolders, type SyncStep } from '../../sync/plan.ts';
import { historyOnce, syncHolders } from '../../sync/retired.ts';
import { withCiExcerpts } from '../../sync/ci-excerpt.ts';
import { runNewsLine, syncWatchedRuns } from '../../sync/failed-runs.ts';
import {
  firstMentionWatch,
  mentionItems,
  mentionReadSince,
  mentionStep,
  mentionTime,
  type MentionItem,
  type MentionRoute,
  type MentionRouting,
  type MentionWatch,
  type SeenMention,
} from '../../sync/mention-route.ts';
import { securityIssues, type SecurityIssue } from '../../sync/security-alert.ts';
import { eventsByRecipient, owingLogs, pullEvents, pullListeners, pullNewsText, pullRecipient, pullTasks, type PullEvent, type PullWatch } from '../../sync/pull-news.ts';
import { ourLogins } from '../../sync/trust.ts';
import { applySteps, closedSince, type StepOutcome } from '../../sync/sync.ts';
import { GITHUB_REPOS_HOST, type HostRepoName, type PullRequests, type ReviewPosts } from '../../issues/host.ts';
import type { HostPull } from '../../issues/pull.ts';
import { issueAssigneesOf } from '../../composition/issue-assignees.ts';
import { outputReadingOf } from '../../composition/outside-reader.ts';
import type { Task } from '../../register/fold.ts';
import { ACTIVE_STATUSES, GITHUB_SOURCE } from '../../register/model.ts';
import { parseRef } from '../../issues/ref.ts';
import { formatScopeFile, type ScopeRunKind } from '../../sync/scope-hold.ts';
import type { ScopeRequest } from '../../sync/scope.ts';
import { addsOf, heldAt, scopePlace, scopeRequestOf } from './import-scope.ts';
import { GITHUB_ACTOR } from '../../register/policy.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { connectorTeamOf, hostsOf, reposOf } from '../issue-hosts.ts';
import { openTeamKit, requireConfig, rosterOf } from '../kit.ts';
import { RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { teamPostGate } from '../team-post-gate.ts';
import { teamRegister } from '../team-register.ts';
import { withDescriptions } from '../card-texts.ts';
import type { Register } from '../../register/register.ts';
import type { GithubConfig } from '../../config/types.ts';
import { mirrorsIssue } from '../../issues/similar.ts';
import { duplicateFinds, duplicateRunLine, type DuplicateFind } from '../../sync/duplicates.ts';
import type { Thread } from '../../sync/clock.ts';
import type { HostIssue } from '../../issues/issue.ts';
import { claimBudget, recordClaims } from './issue-claim.ts';
import { clockMarking, pullThreads, recordClocks, repoThreads } from './issue-clock.ts';
import { fieldRunOf } from './issue-field-push.ts';
import { reserveHour, settleHour } from './issue-push-hour.ts';
import { issuePush, pushEndLine, pushRepos } from './issue-push.ts';
import { CONNECTOR_OFF } from '../connector-off.ts';
import { githubOffBy, readSyncState, reportAutoSync } from './issue-sync-auto.ts';
import { leftOutLines, previewLines, pullTaskLines, refusedReason, resultLines, shown, stepLine, syncExit, type RepoEnd } from './issue-sync-lines.ts';
import { fileReporterStore, fileScopeStore, NO_TRACKER_SYNC, syncTrackers } from './tracker-sync.ts';
import { githubWatcher } from '../../sync/watcher.ts';
import { GITHUB_CONNECTOR_ID, githubState, openGithubState } from '../github-state.ts';
import { areaLabelsOf, type AreaRead } from '../../sync/area-labels.ts';
import { recordAreaLabels } from '../area-label-check.ts';

/**
 * `issue sync [--repo <owner/name>] [--yes]`: brings the task list in step with the GitHub issues of the team's
 * `github.repos`, inbound; `--push` plans the outbound half instead (issue-push.ts). Each repository is listed through the issue host port (issues/host.ts; on GitHub
 * with the token saved for its owner, never the gh login), and an ACCESS line names it, once
 * per owner; no saved token, or one the store could not read, fails that owner's repositories, never read through the login
 * instead. A sync only lists issues, and the
 * register's import writes (register.ts) touch only the tasks it added, as `github`. Without `--yes` it
 * shows what it would write and writes nothing. Either way a LEFT OUT line names, by number only, the open
 * issues of a repository that the trust rule kept out (sync/trust.ts). `--auto`, which the watch runs when GitHub changed (issue-watch.ts), writes as
 * `--yes` does and tells each owner's inbox its new tasks, and the lead's when the failing repositories change or
 * an issue is newly left out. Each repository's pull requests are read too and compared with what the last
 * `--auto` read of them (pull-news.ts): a PULL NEWS line per session names what happened since, but only `--auto`
 * keeps what it read and tells each session's inbox, so a run by hand changes nothing there. A new pull request that
 * news goes to the watcher for also gets a task of the watcher's, due at its answer target (pull-news.ts pullTasks),
 * written as the import's tasks are and shown by the dry run. `--auto` also reads each
 * repository's posts changed since its last read and routes each new mention of one of ours to a session
 * (mention-route.ts); a run by hand reads none. First, unless `--repo` is given, it imports the issues of every other
 * tracker the team's `connectors` map names (tracker-sync.ts, Jira), each written as its own source, even when GitHub's
 * import is off; their failures and added tasks join GitHub's for `--auto`'s report. Exit 1 when a repository or
 * another tracker's place could not be read (its tasks stay as they are, and its pull request and mention watches), 2
 * when the register refused a step or another tracker's section, else 0.
 */
export async function issueSync(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  if (args.switches.has('push')) {
    return issuePush(args, runtime);
  }
  if (args.switches.has('fields')) {
    throw new RefusedError('--fields previews the field push, so it goes with --push: teamrig issue sync --push --fields');
  }
  const auto = args.switches.has('auto');
  const write = auto || args.switches.has('yes');
  if (auto && args.flags.has('repo')) {
    throw new RefusedError('--auto reads every repository of github.repos, to know which still fail; leave out --repo');
  }
  const kit = await openTeamKit(runtime);
  await openGithubState(runtime.files, kit.paths);
  const config = requireConfig(kit, runtime, write ? 'write' : 'read');
  const say = (line: string): void => runtime.out.stdout(line);
  const register = teamRegister(runtime, kit.paths, config);
  // The issues' tasks and the pull requests' tasks are written as one source.
  const writeSteps = (steps: readonly SyncStep[]): Promise<StepOutcome[]> => applySteps(register, GITHUB_SOURCE, steps);
  const rules = importRules(config);
  const started = runtime.clock.now();
  const since = closedSince(new Date(started), config.github.closedDays);
  // --repo names one GitHub repository, so a run given it reads no other tracker.
  const runKind: ScopeRunKind = auto ? 'auto' : write ? 'yes' : 'preview';
  const scopeStore = fileScopeStore(runtime.files, kit.paths);
  // Read only by a place whose plan would add, and once for every place and tracker (retired.ts).
  const history = historyOnce(async () => (await register.history()).state.tasks.values());
  const others = args.flags.has('repo') ? NO_TRACKER_SYNC : await syncTrackers({ runtime, config, team: kit.paths.team, register, history, rules, since, kind: runKind, scopes: scopeStore, reporters: fileReporterStore(runtime.files, kit.paths) }, say);
  const ours = ourLogins(config.github);
  const listed = config.github.repos;
  const offBy = githubOffBy(runtime.env);
  const noGithub =
    offBy !== undefined
      ? `OFF ${offBy}=${CONNECTOR_OFF} turns the GitHub import off on this machine; nothing of it was read or written`
      : listed.length === 0
        ? 'OFF no repository to read: list them as "owner/name" under github.repos in the team config; nothing of GitHub was read or written'
        : undefined;
  if (noGithub !== undefined) {
    say(noGithub);
    // The other trackers' threads are still timed when GitHub is not read: its clocks stay as they were.
    if (write && others.clocked.length > 0) {
      (await recordClocks(runtime, kit, config, new Set(others.clocked), others.threads, { pulls: [], ours })).forEach(say);
    }
    return syncExit(others.ends);
  }
  const pushing = auto && config.github.statusPush;
  /** The issues of each repository read, for the claim pass, which writes to GitHub only when the run pushes. */
  const claimRead = new Map<string, readonly HostIssue[]>();
  // github.repos is GitHub's list, so every repository it names is GitHub's: its issues on the tracker (host), its
  // pull requests, checks, posts and label file on the code host.
  const { tracker: host, codeHost } = await hostsOf(GITHUB_REPOS_HOST, runtime, new SecretScanner(config.register.secretPatterns), connectorTeamOf(kit.paths.team, config));
  const told = new Set<string>();
  const ends: RepoEnd[] = [...others.ends];
  const added: AddedTask[] = [...others.added];
  /** The tasks the run added for GitHub issues, not pull requests: those --auto names duplicate candidates for (sync/duplicates.ts). */
  const issueAdded: AddedTask[] = [];
  const failures: RepoFailure[] = [...others.failures];
  const leftOut = new Map<string, readonly number[]>();
  const unread = new Set<string>();
  const last = await readSyncState(runtime, kit);
  const watched = last?.pulls ?? new Map<string, PullWatch>();
  const scanned = last?.mentions ?? new Map<string, MentionWatch>();
  const mentions = new Map<string, MentionWatch>();
  const mentionRoutes: MentionRoute[] = [];
  const mentionCuts = new Map<string, string>();
  const activity: ActivityRoute[] = [];
  const lastIssues = last?.issues ?? new Map<string, ReadonlyMap<number, IssueMark>>();
  const issueMarks = new Map<string, ReadonlyMap<number, IssueMark>>();
  const issueRoutes: IssueChangeRoute[] = [];
  // Read once, without the lock: a follow made while this run reads is heard from the next run.
  const followers = auto && config.github.activity ? followersOf(parseFollows((await runtime.files.read(githubState(kit.paths).follows)) ?? '')) : new Map<string, string[]>();
  const watcher = githubWatcher(config);
  const routing: MentionRouting = { ours, self: undefined, rules, watcher, secrets: new SecretScanner(config.register.secretPatterns) };
  const pulls = new Map<string, PullWatch>();
  // Each repository's open pull requests as read here, so the status push plans its in-review labels without a second read.
  const openPulls = new Map<string, readonly HostPull[]>();
  const pullNews: PullEvent[] = [];
  /** Every pull request read, open or changed, whose outside authors the active contributor clock keeps. */
  const readPullList: HostPull[] = [];
  const security = new Map<string, readonly SecurityIssue[]>();
  let written = 0;
  /** The open threads of the repositories read, for the response clock, and those repositories. */
  const threads: Thread[] = [...others.threads];
  const clocked = new Set<string>(others.clocked);
  /** The area labels on each repository's open issues, kept by a writing run for check's AREA-UNMAPPED. */
  const areas = new Map<string, AreaRead>();
  // The tracker marks whose post is the team's answer (tracker.clocks); one that cannot keeps every clock as it was.
  const marking = clockMarking(host, ours);
  if (write && marking.kind === 'off') {
    say(marking.line);
  }
  const mark = marking.kind === 'marks' ? marking.mark : undefined;
  // The scope each repository last took (scope-hold.ts), and the adds planned so far, which sync.maxNewPerSync counts across them.
  const takenScopes = await scopeStore.read(GITHUB_SOURCE);
  const places = new Map(takenScopes);
  const planned = { adds: 0 };
  const scopeHolds: string[] = [...others.scopeHolds];
  /** The name each former repository name goes by now, read once a run. */
  const formerNames = new Map<string, HostRepoName>();
  for (const repo of reposOf(listed, args.flags.get('repo'))) {
    const reach = await host.reach(repo, 'read');
    if (reach.kind === 'unreachable') {
      say(`FAILED ${repo}: ${reach.reason}; its tasks stay as they are`);
      ends.push('failed');
      failures.push({ repo, reason: reach.reason });
      unread.add(repo);
      continue;
    }
    if (!told.has(reach.scope)) {
      told.add(reach.scope);
      say(`ACCESS ${reach.access}`);
    }
    // The whole open list is read, never the scope's alone: answer clocks, claims, security and mentions follow every
    // issue of the repository; the scope cuts only what the import plans (scopePlace).
    const read = await host.list(repo, since);
    if (read.kind === 'failed') {
      say(`FAILED ${repo}: ${read.reason}; its tasks stay as they are`);
      ends.push('failed');
      failures.push({ repo, reason: read.reason });
      unread.add(repo);
      continue;
    }
    read.notes.forEach((note) => say(`NOTE ${repo}: ${note}`));
    // Refs under a name the repository had before a rename or move match its issues, so none is added twice.
    const matched = await matchMoved(host, { repo, issues: read.issues, tasks: [...(await register.snapshot()).state.tasks.values()], listed }, rules, GITHUB_TRACKER, formerNames);
    if (matched.kind === 'failed') {
      say(`FAILED ${repo}: ${matched.reason}; its tasks stay as they are`);
      ends.push('failed');
      failures.push({ repo, reason: matched.reason });
      unread.add(repo);
      continue;
    }
    matched.lines.forEach(say);
    const { tasks } = matched;
    const planHolders = await syncHolders(read.issues, tasks, rules, GITHUB_TRACKER, history);
    const imported = planHolders.imported;
    const active = [...imported.values()].filter((task) => ACTIVE_STATUSES.includes(task.status));
    // GitHub names the team's people by the logins of github.owners, so the request carries them itself.
    const request: ScopeRequest = { ...scopeRequestOf(config.sync.scope, rules.acceptLabel, heldAt(repo, active, parseRef)), people: [...ours] };
    const scoped = scopePlace(
      { kind: runKind, source: GITHUB_SOURCE, target: repo, sync: config.sync, request, taken: places.get(repo), active: active.length, plannedAdds: planned.adds, refOf: (issue) => issueRef(repo, issue.number), cut: read.cut === true },
      read.issues,
      (issues) => planSync(issues, planHolders.imported, rules, GITHUB_TRACKER, planHolders.linked, planHolders.archived),
    );
    if (scoped.place !== undefined) {
      places.set(repo, scoped.place);
    }
    const { plan } = scoped;
    planned.adds += addsOf(plan);
    scopeHolds.push(...scoped.scopeHolds);
    // A security issue goes to its task's owner, else where the import would route it; an outsider's left-out report too.
    security.set(repo, securityIssues(read.issues, (issue) => imported.get(issueRef(issue.repo, issue.number))?.owner ?? issueOwner(issue, rules)));
    leftOut.set(repo, plan.leftOut);
    // The tasks holding each ref before this run wrote, so a close that finishes a task now is news to its owner.
    const holders = refHolders(tasks);
    if (auto && config.github.activity) {
      const audienceOf = (number: number): IssueAudience => issueAudience(holders.get(issueRef(repo, number)), followers.get(issueRef(repo, number)) ?? []);
      const marked = issueMarkStep(repo, read.issues, lastIssues.get(repo) ?? new Map<number, IssueMark>(), audienceOf, routing);
      issueMarks.set(repo, marked.after);
      issueRoutes.push(...marked.routes);
      marked.routes.forEach((route) => say(`ISSUE NEWS ${route.to}: ${route.ref} ${route.changes.join(', ')}`));
    }
    const leftOutText = [...scoped.scopeLines, ...scoped.heldLines, ...leftOutLines(repo, plan.leftOut, rules.acceptLabel)];
    let end: RepoEnd = 'ok';
    let issueThreads: Thread[] = [];
    if (write) {
      const outcomes = await writeSteps(plan.steps);
      // Against the tasks as written, so an issue the import just took is held by its new task.
      issueThreads = mark === undefined ? [] : repoThreads(GITHUB_CONNECTOR_ID, read.issues, [...(await register.snapshot()).state.tasks.values()], rules, mark, (issue) => issueRef(issue.repo, issue.number));
      claimRead.set(repo, read.issues);
      areas.set(repo, { labels: areaLabelsOf(read.issues), cut: read.cut === true });
      [...resultLines(repo, plan, outcomes), ...leftOutText].forEach(say);
      written += outcomes.filter((outcome) => outcome.result.ok).length;
      const issueTasks = addedTasks(outcomes);
      added.push(...issueTasks);
      issueAdded.push(...issueTasks);
      const refused = refusedReason(outcomes);
      if (refused !== undefined) {
        failures.push({ repo, reason: refused });
        end = 'refused';
      }
    } else {
      [...previewLines(repo, plan, read.cut === true), ...leftOutText].forEach(say);
    }
    const watch = await readPulls(codeHost, repo, watched.get(repo));
    watch.lines.forEach(say);
    if (watch.kind === 'failed') {
      if (end === 'ok') {
        failures.push({ repo, reason: watch.reason });
      }
      ends.push('failed');
      continue;
    }
    pulls.set(repo, watch.after);
    openPulls.set(repo, watch.open);
    pullNews.push(...watch.events);
    readPullList.push(...watch.pulls);
    // One owner lookup, so the answer clocks and the pull request tasks route to the same people.
    const taskOwners = new Map(tasks.map((task) => [task.id, task.owner]));
    const ownerOf = (id: string): string | undefined => taskOwners.get(id);
    if (write && mark !== undefined) {
      // Only once both reads are in: a repository whose pull requests could not be read keeps every clock it had.
      threads.push(...issueThreads, ...pullThreads(GITHUB_CONNECTOR_ID, watch.open, (pull) => pullRecipient(pull, ours, ownerOf, watcher), mark));
      clocked.add(repo);
    }
    const pullSteps = pullTasks(watch.events, { ours, ownerOf, watcher, held: new Set(tasks.flatMap((task) => (task.ref === null ? [] : [task.ref]))), rules, targetHours: config.replies.targetHours.pull });
    if (pullSteps.length > 0 && write) {
      const outcomes = await writeSteps(pullSteps);
      pullTaskLines(repo, outcomes).forEach(say);
      written += outcomes.filter((outcome) => outcome.result.ok).length;
      added.push(...addedTasks(outcomes));
      const refused = refusedReason(outcomes);
      if (refused !== undefined && end === 'ok') {
        failures.push({ repo, reason: refused });
        end = 'refused';
      }
    } else if (pullSteps.length > 0) {
      [`PULL TASKS ${repo}: ${pullSteps.length} to add`, ...shown(pullSteps.map((step) => stepLine(step, 'new')))].forEach(say);
    }
    if (auto) {
      const items = mentionItems(repo, { issues: read.issues, pulls: watch.pulls }, { ofRef: (ref) => holders.get(ref)?.owner, ofTask: (id) => tasks.find((held) => held.id === id)?.owner }, ours);
      const audienceOf = config.github.activity ? (number: number): ActivityAudience => ({ owner: items(number).taskOwner, followers: followers.get(issueRef(repo, number)) ?? [] }) : undefined;
      const scan = await readMentions(codeHost, repo, scanned.get(repo), { readAt: mentionTime(runtime.clock.now()), cutoffMs: Date.parse(since), itemOf: items, routing, stamps: { team: kit.paths.team, stamped: config.github.stamp }, audienceOf });
      scan.lines.forEach(say);
      if (scan.kind === 'failed') {
        if (end === 'ok') {
          failures.push({ repo, reason: scan.reason });
        }
        ends.push('failed');
        continue;
      }
      mentions.set(repo, scan.after);
      mentionRoutes.push(...scan.routes);
      activity.push(...scan.activity);
      if (scan.cutAt !== undefined) {
        mentionCuts.set(repo, scan.cutAt);
      }
    }
    ends.push(end);
  }
  const finalTasks = [...(await register.snapshot()).state.tasks.values()];
  const owners = new Map(finalTasks.map((task) => [task.id, task.owner]));
  const holders = refHolders(finalTasks);
  // Only --auto tells the news, so only it reads the failed jobs' logs for it and writes their excerpts.
  const readOutput = outputReadingOf({ kind: 'repos', repos: new Set(listed) }, runtime.shippedHosts);
  const ci = auto ? await withCiExcerpts({ host: codeHost, read: (log) => readOutput(log, 'raw'), files: runtime.files, dir: githubState(kit.paths).ci, now: new Date(runtime.clock.now()).toISOString(), ours }, pullNews) : { events: pullNews.filter((event) => event.kind !== 'ci-log'), lines: [], owed: new Set<string>() };
  ci.lines.forEach(say);
  for (const [repo, watch] of pulls) {
    pulls.set(repo, owingLogs(repo, watch, ci.owed));
  }
  // Checks turning green, and the copies for a linked task's owner and the followers, are activity (github.activity).
  const heard = config.github.activity ? ci.events : ci.events.filter((event) => event.kind !== 'checks-passing');
  const news = eventsByRecipient(heard, (pull) => {
    const recipient = pullRecipient(pull, ours, (task) => owners.get(task), watcher);
    const ref = issueRef(pull.repo, pull.number);
    // The owners of the tasks holding it or an issue it closes: its own task's, or the one it fixes.
    const linked = [pull.number, ...pull.closes].flatMap((number) => holders.get(issueRef(pull.repo, number))?.owner ?? []);
    return config.github.activity ? pullListeners(recipient, linked, followers.get(ref) ?? []) : [{ to: recipient, followed: false }];
  });
  for (const [to, events] of news) {
    const { text, wake } = pullNewsText(events, ours);
    say(`PULL NEWS ${to}${wake ? ' (wakes)' : ''}: ${text}`);
  }
  if (write && formatScopeFile(places) !== formatScopeFile(takenScopes)) {
    await scopeStore.write(GITHUB_SOURCE, places);
  }
  if (write) {
    (await recordClocks(runtime, kit, config, clocked, threads, { pulls: readPullList, ours })).forEach(say);
    await recordAreaLabels(runtime, kit, config, areas);
  }
  if (pushing) {
    const hour = await reserveHour(runtime, kit, config);
    hour.lines.forEach(say);
    const writesPerRun = hour.writesPerRun;
    const gate = teamPostGate(await rosterOf(runtime, kit, config), config, new SecretScanner(config.register.secretPatterns));
    // Before the push, so it plans against the assignees the claims set; the claims' writes share the run's budget.
    const claimed = await recordClaims(runtime, kit, config, { host, labelFiles: codeHost, gate, read: claimRead, started, writes: claimBudget(writesPerRun) });
    claimed.lines.forEach(say);
    // The import's tasks are in the register now, so the push plans against them. A repository the import could
    // not read is not pushed: it would fail the same way, and its failure is already told.
    const pushed = await pushRepos(
      {
        host,
        pulls: codeHost,
        gate,
        openPulls,
        repos: listed.filter((repo) => !unread.has(repo)),
        since,
        tasks: async () => (await register.snapshot()).state.tasks.values(),
        send: true,
        // No closes: the automatic push sends labels and assignees only (security verdict F1 on T2876); it prints each close held.
        limits: { writesPerRun: Math.max(0, writesPerRun - claimed.writes), closes: false },
        ...issueAssigneesOf(config),
        told,
        fields: await fieldRunOf(runtime, config, kit.paths, register),
      },
      say,
    );
    say(pushEndLine(true, pushed, writesPerRun));
    (await settleHour(runtime, kit, config, hour, claimed.writes + pushed.writes)).forEach(say);
    for (const failure of pushed.failures) {
      ends.push('failed');
      // One failure per repository, so the lead is told a repository fails once; the first reason stands.
      if (!failures.some((known) => known.repo === failure.repo)) {
        failures.push({ repo: failure.repo, reason: `status push: ${failure.reason}` });
      }
    }
  }
  if (auto) {
    // The code host's section, read once for the run watch and the duplicate finder below.
    const section = config.github;
    // Only --auto tells a watched workflow's turn (failedRuns, T6803), so only it reads the runs; a read that
    // fails keeps the watch, so the next run still tells the turn.
    const watch = section.failedRuns;
    const watchedRuns = await syncWatchedRuns(codeHost.workflowRuns, watch, last?.runs ?? new Map(), runtime.clock.now());
    for (const failure of watchedRuns.failures) {
      say(`FAILED ${failure.repo}: ${failure.reason}; its watch stays as it was`);
      ends.push('failed');
      failures.push(failure);
    }
    watchedRuns.news.forEach((news) => say(`RUN NEWS ${runNewsLine(news)}`));
    const duplicates = await newIssueDuplicates(register, issueAdded, new Date(runtime.clock.now()), section);
    duplicates.forEach((find) => say(duplicateRunLine(find, section.similarThreshold)));
    (await reportAutoSync(runtime, kit, config, { added, failures, leftOut, pulls, pullNews: news, security, mentions, mentionRoutes, mentionCuts, activityRoutes: activity, issues: issueMarks, runs: watchedRuns.runs, runNews: watchedRuns.news, runNotify: watch.notify, issueRoutes, scopeHolds, duplicates })).forEach(say);
  } else if (news.size > 0) {
    say(`NOTE only ${KIT_NAME} issue sync --auto tells the pull request news and keeps what it read, so the next run names it again`);
  }
  say(
    write
      ? `WROTE ${written} change(s) to the task list as ${GITHUB_ACTOR}${pushing ? '' : '; GitHub was only read'}`
      : `PREVIEW nothing was written; ${KIT_NAME} issue sync --yes writes the above as ${GITHUB_ACTOR}`,
  );
  return syncExit(ends);
}

/** One repository's pull request read: the lines it prints, and why it failed or what it read and the events since the last read. */
type PullRead =
  | { readonly kind: 'failed'; readonly reason: string; readonly lines: readonly string[] }
  | { readonly kind: 'read'; readonly after: PullWatch; readonly events: readonly PullEvent[]; readonly pulls: readonly HostPull[]; readonly open: readonly HostPull[]; readonly lines: readonly string[] };

/**
 * Reads `repo`'s pull requests and compares them with `before`, the watch the last `--auto` run kept (pull-news.ts).
 * The first read of a repository only marks, so the news starts with the next one.
 */
async function readPulls(host: PullRequests, repo: string, before: PullWatch | undefined): Promise<PullRead> {
  const read = await host.pulls(repo, before?.cursor);
  if (read.kind === 'failed') {
    const reason = `pull requests: ${read.reason}`;
    return { kind: 'failed', reason, lines: [`FAILED ${repo} ${reason}; what was last read of them stays`] };
  }
  const step = pullEvents(before, read.open, read.changed);
  return { kind: 'read', after: step.after, events: step.events, pulls: [...read.open, ...read.changed], open: read.open, lines: read.notes.map((note) => `NOTE ${repo}: ${note}`) };
}

/**
 * One repository's post read: the lines it prints, and why it failed or its watch after, its mention routes, its
 * activity routes and where it was cut.
 */
type MentionRead =
  | { readonly kind: 'failed'; readonly reason: string; readonly lines: readonly string[] }
  | {
      readonly kind: 'read';
      readonly after: MentionWatch;
      readonly routes: readonly MentionRoute[];
      readonly activity: readonly ActivityRoute[];
      readonly cutAt: string | undefined;
      readonly lines: readonly string[];
    };

/**
 * Reads `repo`'s posts changed since `before`, the watch the last `--auto` run kept, and routes their new mentions
 * (mention-route.ts) and, when `audienceOf` is given (github.activity), the rest of their new posts on an item a task
 * holds or a session follows (activity.ts), from the same read. A repository with no watch yet is not read: its scan
 * starts at `readAt`, so the first run routes nothing written before. A route prints without its excerpt, which only
 * the routed session's inbox gets.
 */
async function readMentions(
  host: ReviewPosts,
  repo: string,
  before: MentionWatch | undefined,
  at: {
    readonly readAt: string;
    readonly cutoffMs: number;
    readonly itemOf: (number: number) => MentionItem;
    readonly routing: MentionRouting;
    readonly stamps: StampReading;
    readonly audienceOf: ((number: number) => ActivityAudience) | undefined;
  },
): Promise<MentionRead> {
  if (before === undefined) {
    return { kind: 'read', after: firstMentionWatch(at.readAt), routes: [], activity: [], cutAt: undefined, lines: [`NOTE ${repo}: the mention scan starts now; the next run reads what was written since`] };
  }
  const read = await host.posts(repo, mentionReadSince(before, at.cutoffMs));
  if (read.kind === 'failed') {
    const reason = `mentions: ${read.reason}`;
    return { kind: 'failed', reason, lines: [`FAILED ${repo} ${reason}; the scan goes on from where it was`] };
  }
  const step = mentionStep(repo, before, read, at.readAt, at.itemOf, at.routing, at.cutoffMs);
  // Against the marks before this read, so a post its mention marked just now is still new to its other sessions.
  const activity = at.audienceOf === undefined ? { routes: [], marks: new Map<string, SeenMention>() } : activityRoutes(repo, read.posts, before.seen, at.audienceOf, step.routes, { ...at.routing, ...at.stamps });
  return {
    kind: 'read',
    // A mention's mark keeps its logins, so it wins over the plain mark of the same post.
    after: { ...step.after, seen: new Map([...activity.marks, ...step.after.seen]) },
    routes: step.routes,
    activity: activity.routes,
    cutAt: read.cutAt,
    lines: [
      ...read.notes.map((note) => `NOTE ${repo}: ${note}`),
      ...step.routes.map((route) => `MENTION ${route.to}: ${route.ref} names ${route.logins.map((login) => `@${login}`).join(', ')}, by ${route.author}`),
      ...activity.routes.map((route) => `ACTIVITY ${route.to}${route.wake ? ' (wakes)' : ''}: ${route.ref} ${route.kind} by ${writerText(route)}`),
      ...(read.cutAt === undefined ? [] : [`NOTE ${repo}: the mention read was cut off; it read through ${read.cutAt} and the next run goes on from there`]),
    ],
  };
}

/** Who hears of an issue's close, reopen and labels: the owner of the task holding it, finished once done or dropped, and its followers. */
function issueAudience(task: Pick<Task, 'owner' | 'status'> | undefined, followers: readonly string[]): IssueAudience {
  return { owner: task === undefined ? undefined : { to: task.owner, finished: task.status === 'done' || task.status === 'dropped' }, followers };
}

/**
 * The duplicate candidates of each GitHub issue the run added (sync/duplicates.ts), scored over the issues the register
 * mirrors once the run wrote, so an issue added in this run is a candidate of the next one too. A snapshot's task line
 * leaves the body out (T4781), so the history fills in the bodies when any compared one is cut. No GitHub call.
 */
async function newIssueDuplicates(register: Register, added: readonly AddedTask[], now: Date, github: Pick<GithubConfig, 'closedDays' | 'similarThreshold'>): Promise<readonly DuplicateFind[]> {
  if (added.length === 0) {
    return [];
  }
  const ids = new Set(added.map((task) => task.id));
  const mirrored = mirrorsIssue(now, github.closedDays);
  const read = await withDescriptions(await register.snapshot(), () => register.history(), (task) => ids.has(task.id) || mirrored(task));
  return duplicateFinds(added, [...read.state.tasks.values()], now, github.closedDays, github.similarThreshold);
}
