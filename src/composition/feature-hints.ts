import { LeadTree } from '../config/lead-tree.ts';
import { KIT_NAME } from '../core/home.ts';
import { issueTasksByRepo } from '../issues/tasks-by-repo.ts';
import type { FeatureHint, HintContext } from '../register/feature-hint.ts';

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

/** The fewest sessions under a leader whose register changes are more than it reads one by one. */
export const OFF_HELPS_MIN_LED_SESSIONS = 3;

/** The fewest tasks of a leader's tree changed by others in a day that a digest of them saves reading. */
export const OFF_HELPS_MIN_CHANGED_TASKS = 10;

const DAY_MS = 24 * 60 * 60 * 1000;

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

/** The hint table, in the order `check` prints it; each other off-by-default feature joins it with its probe (#1864). */
export const FEATURE_HINTS: readonly FeatureHint[] = [importHint, statusPushHint, leaderDigestHint, budgetHint];
