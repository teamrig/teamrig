import { KIT_NAME } from '../core/home.ts';
import { issueTasksByRepo } from '../issues/tasks-by-repo.ts';
import type { FeatureHint, HintContext } from '../register/feature-hint.ts';
import type { Task } from '../register/fold.ts';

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

/** The repository most active tasks hold issues of, when it reaches OFF_HELPS_MIN_ISSUE_TASKS. */
function busiestRepo(tasks: readonly Task[]): [string, number] | undefined {
  const [first] = issueTasksByRepo(tasks);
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
  wouldHelp: ({ tasks }) => {
    const busiest = busiestRepo(tasks);
    return busiest === undefined
      ? undefined
      : `${busiest[1]} active tasks hold issues of ${busiest[0]}, linked by hand: the import makes each new issue there a task and tells its owner the issue's news`;
  },
  turnOn: ({ tasks }) => `${KIT_NAME} config set github.repos ${busiestRepo(tasks)?.[0] ?? '<owner/name>'}`,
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

/** The hint table, in the order `check` prints it; each other off-by-default feature joins it with its probe (#1864). */
export const FEATURE_HINTS: readonly FeatureHint[] = [importHint, statusPushHint];
