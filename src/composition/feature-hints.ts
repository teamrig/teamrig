import { isShortDay, pausableOf } from '../budget/pause.ts';
import { LeadTree } from '../config/lead-tree.ts';
import { isRightNow } from '../config/priorities.ts';
import { KIT_NAME } from '../core/home.ts';
import { parseRef } from '../issues/ref.ts';
import { issueTasksByRepo } from '../issues/tasks-by-repo.ts';
import type { FeatureHint, HintContext } from '../register/feature-hint.ts';
import type { Task } from '../register/fold.ts';
import { isImportSource } from '../register/model.ts';
import { isDueToday } from '../register/views.ts';
import { asksFor } from '../tabs/needs-you.ts';
import { PROMPT_HOLD_MS } from '../tabs/prompt-hold.ts';

/**
 * The features that are off by default and when each would help, for the OFF-HELPS check (src/cli/off-helps-check.ts,
 * T4584). A row reads its tool's own config keys and names its tool to the lead, so the table is composed here, where
 * tools may be named, and the check knows none of them.
 */

/**
 * The fewest active tasks holding issues of one repository that make linking issues a habit rather than a one-off:
 * below it, the import or the push would serve too little to ask the lead about.
 */
export const OFF_HELPS_MIN_ISSUE_TASKS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The repository most active tasks hold issues of, when it reaches OFF_HELPS_MIN_ISSUE_TASKS. One that another team of
 * the tree lists is left out: a team split gives a child tasks of its parent's repository, and a second import would
 * make each of its issues a task twice.
 */
function busiestRepo({ tasks, otherTeams }: HintContext): [string, number] | undefined {
  const elsewhere = new Set(otherTeams.flatMap((config) => config.github.repos));
  const [first] = issueTasksByRepo(tasks).filter(([repo]) => !elsewhere.has(repo));
  return first !== undefined && first[1] >= OFF_HELPS_MIN_ISSUE_TASKS ? first : undefined;
}

/** How many active tasks hold issues of the repositories listed in `github.repos`. */
function listedIssueTasks({ config, tasks }: HintContext): number {
  const listed = new Set(config.github.repos);
  return issueTasksByRepo(tasks).reduce((sum, [repo, count]) => sum + (listed.has(repo) ? count : 0), 0);
}

/** The issue import: off while no repository is listed. */
const importHint: FeatureHint = {
  key: 'github.repos',
  isOff: (config) => config.github.repos.length === 0,
  wouldHelp: (context) => {
    const busiest = busiestRepo(context);
    return busiest === undefined
      ? undefined
      : `${busiest[1]} active tasks hold issues of ${busiest[0]}, linked by hand: the import makes each new issue there a task and tells its owner the issue's news`;
  },
  turnOn: (context) => `${KIT_NAME} config set github.repos ${busiestRepo(context)?.[0] ?? '<owner/name>'}`,
};

/** The status push: it serves only listed repositories, so it is asked about once some are. */
const statusPushHint: FeatureHint = {
  key: 'github.statusPush',
  isOff: (config) => config.github.repos.length > 0 && !config.github.statusPush,
  wouldHelp: (context) => {
    const count = listedIssueTasks(context);
    return count < OFF_HELPS_MIN_ISSUE_TASKS
      ? undefined
      : `${count} active tasks hold issues of github.repos, and those issues show no task status until a session pushes it: ` +
          `the status push sends each one's labels and assignees with the automatic sync. It needs a gh login that can write issues; ` +
          `read its plan first (${KIT_NAME} issue sync --push)`;
  },
  turnOn: () => `${KIT_NAME} config set github.statusPush true`,
};

/** The fewest tasks added in a week with an issue of one repository that make an issue per task the team's way. */
export const OFF_HELPS_MIN_ADDED_WITH_ISSUE = 5;

/** The week's tasks the team added itself, and how many of them hold an issue of the repository most do. */
interface AddedWithIssue {
  readonly repo: string;
  readonly linked: number;
  readonly added: number;
}

/**
 * The listed repository more than half of the last week's tasks hold an issue of, whatever their status now. A task
 * the import made holds its issue by itself and tells nothing of what the team does at an add, so it is left out; so
 * is a repository another team of the tree lists.
 */
function issueAtAddHabit({ config, tasks, otherTeams, now }: HintContext): AddedWithIssue | undefined {
  const elsewhere = new Set(otherTeams.flatMap((other) => other.github.repos));
  const added = tasks.filter((task) => !isImportSource(task.source) && now - Date.parse(task.createdAt) <= 7 * DAY_MS);
  const repos = added.map((task) => parseRef(task.ref)?.repo);
  const [most] = config.github.repos
    .filter((repo) => !elsewhere.has(repo))
    .map((repo) => ({ repo, linked: repos.filter((held) => held === repo).length, added: added.length }))
    .sort((a, b) => b.linked - a.linked);
  return most !== undefined && most.linked >= OFF_HELPS_MIN_ADDED_WITH_ISSUE && most.linked * 2 > most.added ? most : undefined;
}

/** The issue each add opens or names: it serves only a listed repository, so it is asked about once some are. */
const issueAtAddHint: FeatureHint = {
  key: 'github.issueAtAdd',
  isOff: (config) => config.github.repos.length > 0 && config.github.issueAtAdd === undefined,
  wouldHelp: (context) => {
    const habit = issueAtAddHabit(context);
    return habit === undefined
      ? undefined
      : `${habit.linked} of the ${habit.added} tasks added in the last 7 days hold an issue of ${habit.repo}: with it on, no task is added without one by oversight, ` +
          'as an add is then refused unless it gives --issue, a --ref to an issue, --local <reason> or --issue-later <reason>';
  },
  turnOn: (context) => `${KIT_NAME} config set github.issueAtAdd ${issueAtAddHabit(context)?.repo ?? '<owner/name>'}`,
};

/** The fewest sessions under a leader whose register changes are more than it reads one by one. */
export const OFF_HELPS_MIN_LED_SESSIONS = 3;

/** The fewest tasks of a leader's tree changed by others in a day that a digest of them saves reading. */
export const OFF_HELPS_MIN_CHANGED_TASKS = 10;

/** What a leader's digest would have shown over the last day. */
interface LedChanges {
  readonly leader: string;
  readonly sessions: number;
  readonly changed: number;
}

/**
 * The leader with the most tasks of its tree changed by others in the last day, among those past both thresholds.
 * The digest shows a leader the changes of its own group's tasks and its own, never those it wrote itself.
 */
function busiestLeader({ config, tasks, now }: HintContext): LedChanges | undefined {
  const tree = new LeadTree(config);
  const recent = tasks.filter((task) => now - Date.parse(task.updatedAt) <= DAY_MS);
  const [busiest] = config.sessions
    .filter((id) => tree.isLeader(id))
    .map((leader) => {
      const group = tree.groupOf(leader);
      const owners = new Set([leader, ...group]);
      return { leader, sessions: group.length, changed: recent.filter((task) => owners.has(task.owner) && task.updatedBy !== leader).length };
    })
    .filter(({ sessions, changed }) => sessions >= OFF_HELPS_MIN_LED_SESSIONS && changed >= OFF_HELPS_MIN_CHANGED_TASKS)
    .sort((a, b) => b.changed - a.changed);
  return busiest;
}

/** The leader digest: it serves a leader whose group changes more tasks than it can follow by reading each. */
const leaderDigestHint: FeatureHint = {
  key: 'register.leaderDigest',
  isOff: (config) => !config.register.leaderDigest,
  wouldHelp: (context) => {
    const busiest = busiestLeader(context);
    return busiest === undefined
      ? undefined
      : `${busiest.leader} leads ${busiest.sessions} sessions, and others changed ${busiest.changed} tasks of its tree in the last 24 hours: ` +
          'the digest shows each leader those changes once, at its next prompt, with no wake';
  },
  turnOn: () => `${KIT_NAME} config set register.leaderDigest true`,
};

/** The fewest sessions that share a week, so one's use is another's loss. */
export const OFF_HELPS_MIN_BUDGET_SESSIONS = 2;

/** The budget's live warning: a child team takes the setting of the team above, so its own config tells whether it is on. */
const budgetHint: FeatureHint = {
  key: 'budget.enabled',
  isOff: (config) => !config.budget.enabled,
  wouldHelp: ({ config, usedPct }) =>
    usedPct === undefined || config.sessions.length < OFF_HELPS_MIN_BUDGET_SESSIONS
      ? undefined
      : `${config.sessions.length} sessions share one weekly limit, ${Math.round(usedPct)}% of it used so far: ` +
        'the budget warns a session that passes its share of the day and tells each how to pace its work',
  turnOn: () => `${KIT_NAME} config set budget.enabled true`,
};

/** How many of the team's sessions a short day would pause with the pause on: none in a team of the lead and its delivery owner. */
function pausableCount({ team, config }: HintContext): number {
  return pausableOf({ ...config, budget: { ...config.budget, pauseByPriority: true } }, team, config.sessions).size;
}

/** A share of the week in percent, to one decimal: a day's part is small, so whole percents could read as equal. */
function dayPct(pct: number): string {
  return `${Math.round(pct * 10) / 10}%`;
}

/** The short day's pause: it reads the budget's day, so it is asked about once the budget is on. */
const pauseByPriorityHint: FeatureHint = {
  key: 'budget.pauseByPriority',
  isOff: (config) => config.budget.enabled && !config.budget.pauseByPriority,
  wouldHelp: (context) => {
    const { day } = context;
    return day === undefined || !isShortDay(day) || pausableCount(context) === 0
      ? undefined
      : `today is a short day: what is left of the week gives it ${dayPct(day.allowancePct)} of the week, and the pace line plans ${dayPct(day.plannedPct)}: ` +
          'on such a day it funds the sessions with the most urgent queued tasks first and pauses those the day does not reach';
  },
  turnOn: () => `${KIT_NAME} config set budget.pauseByPriority true`,
};

/** The fewest open tabs among which the one at work, or the one that waits for the user, is not seen at a glance. */
export const OFF_HELPS_MIN_OPEN_TABS = 3;

/** The circle before each tab's title: on in a new team, so it is asked about in one made before it. */
const tabStatusHint: FeatureHint = {
  key: 'tabStatus.enabled',
  isOff: (config) => !config.tabStatus.enabled,
  wouldHelp: ({ openTabs }) =>
    openTabs === undefined || openTabs.length < OFF_HELPS_MIN_OPEN_TABS
      ? undefined
      : `${openTabs.length} tabs of the team are open: a colored circle before each tab's title shows which works, which is done and which waits for the user. ` +
        `It shows where the AI CLI leaves the tab title to hooks, which ${KIT_NAME} install offers to set`,
  turnOn: () => `${KIT_NAME} config set tabStatus.enabled true`,
};

/** The OS notification of an ask: it goes out for the asks the needs-you band shows, so it is asked about while that is on. */
const osToastHint: FeatureHint = {
  key: 'needsYou.osToast',
  isOff: (config) => config.needsYou.enabled && !config.needsYou.osToast,
  wouldHelp: ({ config, openTabs, now }) => {
    const oldest = openTabs === undefined ? undefined : asksFor(openTabs, null, config.needsYou.kinds).at(-1);
    const waitedMs = oldest === undefined ? 0 : now - Date.parse(oldest.since);
    return oldest === undefined || waitedMs < PROMPT_HOLD_MS
      ? undefined
      : `${oldest.session} has waited ${Math.floor(waitedMs / 60_000)} min for the user's answer in its tab: ` +
          'one notification of the operating system per ask reaches a user who has no tab of the team in view';
  },
  turnOn: () => `${KIT_NAME} config set needsYou.osToast true`,
};

/** The most tabs of one team a window holds beside other tabs before finding one of them takes a search. */
export const OFF_HELPS_MAX_SHARED_WINDOW_TABS = 5;

/** The window of the team's own: it opens only in a terminal that names windows, so elsewhere it is not asked about. */
const teamWindowHint: FeatureHint = {
  key: 'open.teamWindow',
  isOff: (config) => !config.open.teamWindow,
  wouldHelp: ({ openTabs, machineTeams, namesWindows }) => {
    if (openTabs === undefined || !namesWindows) {
      return undefined;
    }
    const shared = machineTeams > 1 && openTabs.length > 0;
    if (!shared && openTabs.length <= OFF_HELPS_MAX_SHARED_WINDOW_TABS) {
      return undefined;
    }
    const teams = shared ? `this machine has ${machineTeams} teams, and ` : '';
    const tabs = openTabs.length === 1 ? '1 tab of this team is open' : `${openTabs.length} tabs of this team are open`;
    return `${teams}${tabs}: each new tab opens in the window used last, and with it on, in one window of the team's own, apart from every other tab`;
  },
  turnOn: () => `${KIT_NAME} config set open.teamWindow true`,
};

/** How long a task due today waits for its closed owner before the wait is more than the idle pass's next rounds. */
export const OFF_HELPS_MIN_CLOSED_WAIT_MS = 30 * 60 * 1000;

/**
 * The task due today or overdue that has waited longest for an owner teamrig had closed before the task was handed to
 * it. Right-now work is left out, as it reopens its owner with the key off too; so is a task its owner has begun.
 */
function longestClosedWait({ tasks, openTabs, now, zone, closedSince }: HintContext): Task | undefined {
  if (openTabs === undefined) {
    return undefined;
  }
  const open = new Set(openTabs.map((tab) => tab.session));
  const [longest] = tasks
    .filter((task) => {
      const closedAt = closedSince.get(task.owner);
      const assignedAt = Date.parse(task.assignedAt);
      return (
        closedAt !== undefined &&
        !open.has(task.owner) &&
        task.status === 'open' &&
        !isRightNow(task.priority) &&
        assignedAt >= closedAt &&
        now - assignedAt >= OFF_HELPS_MIN_CLOSED_WAIT_MS &&
        isDueToday(task, zone, now)
      );
    })
    .sort((a, b) => Date.parse(a.assignedAt) - Date.parse(b.assignedAt));
  return longest;
}

/** The reopen for a task due today: it goes through the team's wakes, so it is asked about while those are on. */
const reopenForDueTodayHint: FeatureHint = {
  key: 'open.idle.reopenForDueToday',
  isOff: (config) => config.wake.enabled && !config.open.idle.reopenForDueToday,
  wouldHelp: (context) => {
    const task = longestClosedWait(context);
    return task === undefined
      ? undefined
      : `${task.id} is due today or overdue and has waited ${Math.floor((context.now - Date.parse(task.assignedAt)) / 60_000)} min for ${task.owner}, closed when it was handed over: ` +
          'with it on, such a task reopens its closed owner at once';
  },
  turnOn: () => `${KIT_NAME} config set open.idle.reopenForDueToday true`,
};

/** The hint table, in the order `check` prints it; each other off-by-default feature joins it with its probe (#1864). */
export const FEATURE_HINTS: readonly FeatureHint[] = [
  importHint,
  statusPushHint,
  issueAtAddHint,
  leaderDigestHint,
  budgetHint,
  pauseByPriorityHint,
  tabStatusHint,
  osToastHint,
  teamWindowHint,
  reopenForDueTodayHint,
];
