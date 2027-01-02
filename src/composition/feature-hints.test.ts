import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { offHelpsWarnings } from '../cli/off-helps-check.ts';
import { EXIT } from '../cli/runtime.ts';
import { formatConfig } from '../config/load.ts';
import type { JsonRecord } from '../core/guards.ts';
import type { HintContext } from '../register/feature-hint.ts';
import type { Task } from '../register/fold.ts';
import type { TabNeed } from '../tabs/need.ts';
import { PROMPT_HOLD_MS } from '../tabs/prompt-hold.ts';
import { CliHarness, TEAM, TEAM_ID } from '../testing/cli-harness.ts';
import { testConfig } from '../testing/config.ts';
import { FakeGh } from '../testing/fake-gh.ts';
import { HINT_NOW, hintContext } from '../testing/hint-context.ts';
import { testTask } from '../testing/task.ts';
import { teamConfigOf } from '../testing/team-tree.ts';
import {
  FEATURE_HINTS,
  OFF_HELPS_MAX_SHARED_WINDOW_TABS,
  OFF_HELPS_MIN_CHANGED_TASKS,
  OFF_HELPS_MIN_CLOSED_WAIT_MS,
  OFF_HELPS_MIN_ISSUE_TASKS,
  OFF_HELPS_MIN_OPEN_TABS,
} from './feature-hints.ts';

/** The two rows that read which issues the active tasks hold. */
const ISSUE_LINK_HINTS = FEATURE_HINTS.filter((hint) => hint.key === 'github.repos' || hint.key === 'github.statusPush');

/** `count` active tasks holding issues of `repo`, numbered from `first`. */
function issueTasks(repo: string, count: number, first = 1): Task[] {
  return Array.from({ length: count }, (_, index) => testTask({ id: `T${first + index}`, ref: `gh:${repo}#${first + index}` }));
}

/** The keys of the import's and the status push's OFF-HELPS warnings for this config and these tasks. */
function warnedKeys(extra: JsonRecord, tasks: readonly Task[]): string[] {
  return offHelpsWarnings(hintContext({ config: testConfig(extra), tasks }), ISSUE_LINK_HINTS).map((warning) => warning.key);
}

describe('the feature hints: github.repos (T4584)', () => {
  it('names the repository most active tasks hold issues of, with the command that lists it', () => {
    const tasks = [...issueTasks('acme/web', 3), ...issueTasks('acme/api', 1, 10)];
    assert.deepEqual(offHelpsWarnings(hintContext({ tasks }), FEATURE_HINTS), [
      {
        key: 'off-helps github.repos',
        source: 'the feature hint check [featureHints.dismiss]',
        text:
          'OFF-HELPS github.repos is off: 3 active tasks hold issues of acme/web, linked by hand: the import makes each new issue there a task and tells ' +
          "its owner the issue's news. Turn on: teamrig config set github.repos acme/web; or add github.repos to featureHints.dismiss to stop this line",
      },
    ]);
  });

  it('counts a repository without case, and leaves out finished tasks and refs that name no issue', () => {
    const tasks = [
      testTask({ id: 'T1', ref: 'gh:Acme/Web#1' }),
      testTask({ id: 'T2', ref: 'gh:acme/web#2', status: 'done' }),
      testTask({ id: 'T3', ref: 'gh:acme/web' }),
      testTask({ id: 'T4', ref: 'local: kept off GitHub' }),
      ...issueTasks('acme/web', OFF_HELPS_MIN_ISSUE_TASKS - 1, 5),
    ];
    assert.deepEqual(warnedKeys({}, tasks), ['off-helps github.repos']);
    assert.deepEqual(warnedKeys({}, tasks.filter((task) => task.id !== 'T1')), []);
  });

  it('says nothing below the habit threshold, nor once repos are set', () => {
    assert.deepEqual(warnedKeys({}, issueTasks('acme/web', OFF_HELPS_MIN_ISSUE_TASKS - 1)), []);
    assert.deepEqual(warnedKeys({ github: { repos: ['acme/web'], statusPush: true } }, issueTasks('acme/web', 5)), []);
  });

  it('leaves out a repository another team of the tree lists, and names the busiest that none lists', () => {
    const otherTeams = [testConfig({ github: { repos: ['Acme/Web'] } })];
    const shared = issueTasks('acme/web', 5);
    assert.deepEqual(offHelpsWarnings(hintContext({ tasks: shared, otherTeams }), FEATURE_HINTS), []);
    const [warning, ...rest] = offHelpsWarnings(hintContext({ tasks: [...shared, ...issueTasks('acme/api', 3, 10)], otherTeams }), FEATURE_HINTS);
    assert.deepEqual(rest, []);
    assert.match(warning?.text ?? '', /3 active tasks hold issues of acme\/api, .* Turn on: teamrig config set github\.repos acme\/api;/u);
  });
});

describe('the feature hints: github.statusPush (T4584)', () => {
  it('counts only the tasks holding issues of the listed repositories, and names the push plan to read first', () => {
    const tasks = [...issueTasks('acme/web', 2), ...issueTasks('acme/api', 1, 10), ...issueTasks('other/site', 4, 20)];
    const [warning, ...rest] = offHelpsWarnings(hintContext({ config: testConfig({ github: { repos: ['acme/web', 'acme/api'] } }), tasks }), FEATURE_HINTS);
    assert.deepEqual([warning?.key, rest], ['off-helps github.statusPush', []]);
    assert.equal(
      warning?.text,
      'OFF-HELPS github.statusPush is off: 3 active tasks hold issues of github.repos, and those issues show no task status until a session pushes it: ' +
        "the status push sends each one's labels and assignees with the automatic sync. It needs a gh login that can write issues; read its plan first " +
        '(teamrig issue sync --push). Turn on: teamrig config set github.statusPush true; or add github.statusPush to featureHints.dismiss to stop this line',
    );
  });

  it('says nothing with the push on, or too few tasks holding the listed issues', () => {
    assert.deepEqual(warnedKeys({ github: { repos: ['acme/web'], statusPush: true } }, issueTasks('acme/web', 5)), []);
    assert.deepEqual(warnedKeys({ github: { repos: ['acme/web'] } }, [...issueTasks('acme/web', 2), ...issueTasks('other/site', 5, 10)]), []);
  });
});

/** The text of the one row `key`, or undefined while it says nothing. */
function lineOf(key: string, overrides: Partial<HintContext>): string | undefined {
  return offHelpsWarnings(hintContext(overrides), FEATURE_HINTS).find((warning) => warning.key === `off-helps ${key}`)?.text;
}

describe('the feature hints: github.issueAtAdd (T4584)', () => {
  const config = testConfig({ github: { repos: ['acme/web', 'acme/api'] } });
  const local = (count: number): Task[] => Array.from({ length: count }, (_, index) => testTask({ id: `T${100 + index}` }));

  it('names the listed repository most of the added tasks hold an issue of, and what an add then needs', () => {
    assert.equal(
      lineOf('github.issueAtAdd', { config, tasks: [...issueTasks('acme/web', 6), ...issueTasks('acme/api', 1, 20), ...local(2)] }),
      'OFF-HELPS github.issueAtAdd is off: 6 of the 9 tasks added in the last 7 days hold an issue of acme/web: with it on, no task is added without one by ' +
        'oversight, as an add is then refused unless it gives --issue, a --ref to an issue, --local <reason> or --issue-later <reason>. ' +
        'Turn on: teamrig config set github.issueAtAdd acme/web; or add github.issueAtAdd to featureHints.dismiss to stop this line',
    );
  });

  it('needs more than half of the added tasks, and counts finished ones', () => {
    const done = issueTasks('acme/web', 5).map((task): Task => ({ ...task, status: 'done' }));
    assert.notEqual(lineOf('github.issueAtAdd', { config, tasks: [...done, ...local(4)] }), undefined);
    assert.equal(lineOf('github.issueAtAdd', { config, tasks: [...done, ...local(5)] }), undefined);
  });

  it('leaves out imported tasks, older ones, and a repository the team does not list or another team of its tree does', () => {
    const tasks = issueTasks('acme/web', 5);
    const first = (extra: Partial<Task>): Task[] => tasks.map((task, index) => (index === 0 ? { ...task, ...extra } : task));
    assert.notEqual(lineOf('github.issueAtAdd', { config, tasks }), undefined);
    assert.equal(lineOf('github.issueAtAdd', { config, tasks: first({ source: 'github' }) }), undefined);
    assert.equal(lineOf('github.issueAtAdd', { config, tasks: first({ createdAt: '2029-12-31T09:59:59.000Z' }) }), undefined);
    assert.equal(lineOf('github.issueAtAdd', { config, tasks: issueTasks('other/site', 5) }), undefined);
    assert.equal(lineOf('github.issueAtAdd', { config, tasks, otherTeams: [testConfig({ github: { repos: ['acme/web'] } })] }), undefined);
  });

  it('says nothing once it is set, nor while no repository is listed', () => {
    const tasks = issueTasks('acme/web', 5);
    assert.equal(lineOf('github.issueAtAdd', { config: testConfig({ github: { repos: ['acme/web'], issueAtAdd: 'acme/web' } }), tasks }), undefined);
    assert.equal(lineOf('github.issueAtAdd', { config: testConfig(), tasks }), undefined);
  });
});

describe('the feature hints: register.leaderDigest (T4584)', () => {
  const SESSIONS = ['lead', 'alpha', 'bravo', 'charlie', 'delta'];
  const team = testConfig({ sessions: SESSIONS });
  const changed = (count: number, overrides: Partial<Task> = {}): Task[] =>
    Array.from({ length: count }, (_, index) => testTask({ id: `T${index + 1}`, updatedBy: 'alpha', ...overrides }));

  it('names the leader, its sessions and the tasks others changed in the last day', () => {
    assert.equal(
      lineOf('register.leaderDigest', { config: team, tasks: changed(12) }),
      'OFF-HELPS register.leaderDigest is off: lead leads 4 sessions, and others changed 12 tasks of its tree in the last 24 hours: the digest shows each ' +
        'leader those changes once, at its next prompt, with no wake. Turn on: teamrig config set register.leaderDigest true; ' +
        'or add register.leaderDigest to featureHints.dismiss to stop this line',
    );
  });

  it("counts neither the leader's own changes, nor older ones, nor tasks outside its tree", () => {
    const short = changed(OFF_HELPS_MIN_CHANGED_TASKS - 1);
    const line = (extra: Partial<Task>): string | undefined => lineOf('register.leaderDigest', { config: team, tasks: [...short, testTask({ id: 'T99', updatedBy: 'alpha', ...extra })] });
    assert.notEqual(line({}), undefined);
    assert.equal(line({ updatedBy: 'lead' }), undefined);
    assert.equal(line({ updatedAt: '2030-01-06T09:59:59.000Z' }), undefined);
    assert.equal(line({ owner: 'someone-else' }), undefined);
  });

  it('names a sub-lead when its own group is the one others change, and says nothing of a small group or with the digest on', () => {
    const grouped = testConfig({ sessions: SESSIONS, leads: { alpha: ['bravo', 'charlie', 'delta'] } });
    const byLead = changed(10, { owner: 'bravo', updatedBy: 'lead' });
    assert.match(lineOf('register.leaderDigest', { config: grouped, tasks: byLead }) ?? '', /is off: alpha leads 3 sessions, and others changed 10 tasks/u);
    assert.equal(lineOf('register.leaderDigest', { config: testConfig(), tasks: changed(12) }), undefined);
    assert.equal(lineOf('register.leaderDigest', { config: testConfig({ sessions: SESSIONS, register: { leaderDigest: true } }), tasks: changed(12) }), undefined);
  });
});

describe('the feature hints: budget.enabled (T4584)', () => {
  it('names the sessions that share the week and its use, a reading of 0% included', () => {
    assert.equal(
      lineOf('budget.enabled', { usedPct: 41.6 }),
      'OFF-HELPS budget.enabled is off: 3 sessions share one weekly limit, 42% of it used so far: the budget warns a session that passes its share of the ' +
        'day and tells each how to pace its work. Turn on: teamrig config set budget.enabled true; or add budget.enabled to featureHints.dismiss to stop this line',
    );
    assert.match(lineOf('budget.enabled', { usedPct: 0 }) ?? '', /, 0% of it used so far/u);
  });

  it('says nothing with no usage reading, for a team of one, or with the budget on', () => {
    assert.equal(lineOf('budget.enabled', {}), undefined);
    assert.equal(lineOf('budget.enabled', { config: testConfig({ sessions: ['lead'] }), usedPct: 40 }), undefined);
    assert.equal(lineOf('budget.enabled', { config: testConfig({ budget: { enabled: true } }), usedPct: 40 }), undefined);
  });
});

describe('the feature hints: budget.pauseByPriority (T4584)', () => {
  const config = testConfig({ budget: { enabled: true } });
  const day = { allowancePct: 9.04, plannedPct: 14.3 };

  it('names what the short day gives and what the pace line plans', () => {
    assert.equal(
      lineOf('budget.pauseByPriority', { config, day }),
      'OFF-HELPS budget.pauseByPriority is off: today is a short day: what is left of the week gives it 9% of the week, and the pace line plans 14.3%: ' +
        'on such a day it funds the sessions with the most urgent queued tasks first and pauses those the day does not reach. ' +
        'Turn on: teamrig config set budget.pauseByPriority true; or add budget.pauseByPriority to featureHints.dismiss to stop this line',
    );
  });

  it('says nothing on a day that is not short, or that no reading gives', () => {
    assert.equal(lineOf('budget.pauseByPriority', { config, day: { allowancePct: 14.3, plannedPct: 14.3 } }), undefined);
    assert.equal(lineOf('budget.pauseByPriority', { config }), undefined);
  });

  it('says nothing to a team no session of which would be paused, with the budget off, or with the pause on', () => {
    assert.equal(lineOf('budget.pauseByPriority', { config: testConfig({ sessions: ['lead'], budget: { enabled: true } }), day }), undefined);
    assert.equal(lineOf('budget.pauseByPriority', { day }), undefined);
    assert.equal(lineOf('budget.pauseByPriority', { config: testConfig({ budget: { enabled: true, pauseByPriority: true } }), day }), undefined);
  });
});

/** An open tab of `session` that asks nothing, with any field overridden. */
function openTab(session: string, overrides: Partial<TabNeed> = {}): TabNeed {
  return { session, state: 'ready', kind: null, text: null, task: null, pid: 7100, since: new Date(HINT_NOW).toISOString(), ...overrides };
}

describe('the feature hints: tabStatus.enabled (T4584)', () => {
  const openTabs = ['lead', 'alpha', 'bravo'].map((session) => openTab(session));

  it('names the open tabs, and where the circle shows', () => {
    assert.equal(
      lineOf('tabStatus.enabled', { openTabs }),
      "OFF-HELPS tabStatus.enabled is off: 3 tabs of the team are open: a colored circle before each tab's title shows which works, which is done and which " +
        'waits for the user. It shows where the AI CLI leaves the tab title to hooks, which teamrig install offers to set. ' +
        'Turn on: teamrig config set tabStatus.enabled true; or add tabStatus.enabled to featureHints.dismiss to stop this line',
    );
  });

  it('says nothing with fewer tabs open, or with the circle on', () => {
    assert.equal(lineOf('tabStatus.enabled', { openTabs: openTabs.slice(0, OFF_HELPS_MIN_OPEN_TABS - 1) }), undefined);
    assert.equal(lineOf('tabStatus.enabled', { config: testConfig({ tabStatus: { enabled: true } }), openTabs }), undefined);
  });
});

describe('the feature hints: needsYou.osToast (T4584)', () => {
  const asking = (session: string, waitedMs: number, overrides: Partial<TabNeed> = {}): TabNeed =>
    openTab(session, { kind: 'permission', text: 'Bash: npm test', since: new Date(HINT_NOW - waitedMs).toISOString(), ...overrides });

  it('names the tab whose ask has waited longest, and not what it asks', () => {
    assert.equal(
      lineOf('needsYou.osToast', { openTabs: [asking('alpha', PROMPT_HOLD_MS), asking('bravo', PROMPT_HOLD_MS + 150_000), openTab('lead')] }),
      "OFF-HELPS needsYou.osToast is off: bravo has waited 12 min for the user's answer in its tab: one notification of the operating system per ask " +
        'reaches a user who has no tab of the team in view. Turn on: teamrig config set needsYou.osToast true; ' +
        'or add needsYou.osToast to featureHints.dismiss to stop this line',
    );
  });

  it('says nothing of a fresh ask, or of a kind the team does not show', () => {
    assert.notEqual(lineOf('needsYou.osToast', { openTabs: [asking('alpha', PROMPT_HOLD_MS)] }), undefined);
    assert.equal(lineOf('needsYou.osToast', { openTabs: [asking('alpha', PROMPT_HOLD_MS - 1)] }), undefined);
    assert.equal(lineOf('needsYou.osToast', { openTabs: [asking('alpha', PROMPT_HOLD_MS, { kind: 'error' })] }), undefined);
  });

  it('says nothing with the band off, or with the notification on', () => {
    const openTabs = [asking('alpha', PROMPT_HOLD_MS)];
    assert.equal(lineOf('needsYou.osToast', { config: testConfig({ needsYou: { enabled: false } }), openTabs }), undefined);
    assert.equal(lineOf('needsYou.osToast', { config: testConfig({ needsYou: { osToast: true } }), openTabs }), undefined);
  });
});

describe('the feature hints: open.teamWindow (T4584)', () => {
  const tabs = (count: number): TabNeed[] => Array.from({ length: count }, (_, index) => openTab(`s${index}`));

  it('names the teams of the machine and the open tabs', () => {
    assert.equal(
      lineOf('open.teamWindow', { namesWindows: true, machineTeams: 2, openTabs: tabs(3) }),
      'OFF-HELPS open.teamWindow is off: this machine has 2 teams, and 3 tabs of this team are open: each new tab opens in the window used last, ' +
        "and with it on, in one window of the team's own, apart from every other tab. " +
        'Turn on: teamrig config set open.teamWindow true; or add open.teamWindow to featureHints.dismiss to stop this line',
    );
    assert.match(lineOf('open.teamWindow', { namesWindows: true, machineTeams: 2, openTabs: tabs(1) }) ?? '', /, and 1 tab of this team is open: /u);
  });

  it("names the tabs alone for the machine's one team, once they are many", () => {
    const many = OFF_HELPS_MAX_SHARED_WINDOW_TABS + 1;
    assert.match(lineOf('open.teamWindow', { namesWindows: true, openTabs: tabs(many) }) ?? '', /^OFF-HELPS open\.teamWindow is off: 6 tabs of this team are open: /u);
    assert.equal(lineOf('open.teamWindow', { namesWindows: true, openTabs: tabs(many - 1) }), undefined);
  });

  it('says nothing with no tab open, in a terminal that names no window, or with it on', () => {
    const openTabs = tabs(8);
    assert.equal(lineOf('open.teamWindow', { namesWindows: true, machineTeams: 2 }), undefined);
    assert.equal(lineOf('open.teamWindow', { machineTeams: 2, openTabs }), undefined);
    assert.equal(lineOf('open.teamWindow', { config: testConfig({ open: { teamWindow: true } }), namesWindows: true, machineTeams: 2, openTabs }), undefined);
  });
});

describe('the feature hints: open.idle.reopenForDueToday (T4584)', () => {
  const MIN = 60_000;
  const minutesAgo = (minutes: number): string => new Date(HINT_NOW - minutes * MIN).toISOString();
  const dueToday = (overrides: Partial<Task> = {}): Task => testTask({ due: '2030-01-07', assignedAt: minutesAgo(45), ...overrides });
  const closedSince = new Map([['alpha', HINT_NOW - 60 * MIN]]);
  const line = (overrides: Partial<HintContext>): string | undefined => lineOf('open.idle.reopenForDueToday', { closedSince, tasks: [dueToday()], ...overrides });

  it('names the task that has waited longest for its closed owner', () => {
    assert.equal(
      line({ tasks: [dueToday({ id: 'T2', assignedAt: minutesAgo(31) }), dueToday()] }),
      'OFF-HELPS open.idle.reopenForDueToday is off: T1 is due today or overdue and has waited 45 min for alpha, closed when it was handed over: ' +
        'with it on, such a task reopens its closed owner at once. Turn on: teamrig config set open.idle.reopenForDueToday true; ' +
        'or add open.idle.reopenForDueToday to featureHints.dismiss to stop this line',
    );
  });

  it('counts an overdue task, and none due later, undated, right-now or begun', () => {
    assert.notEqual(line({ tasks: [dueToday({ due: '2030-01-05' })] }), undefined);
    for (const overrides of [{ due: '2030-01-08' }, { due: null }, { priority: 0 }, { status: 'in-progress' }] as const) {
      assert.equal(line({ tasks: [dueToday(overrides)] }), undefined, JSON.stringify(overrides));
    }
  });

  it('says nothing of a task handed over before the close or only just, or of an owner whose tab is open', () => {
    assert.equal(line({ tasks: [dueToday({ assignedAt: minutesAgo(61) })] }), undefined);
    assert.equal(line({ tasks: [dueToday({ assignedAt: new Date(HINT_NOW - OFF_HELPS_MIN_CLOSED_WAIT_MS + 1).toISOString() })] }), undefined);
    assert.equal(line({ closedSince: new Map() }), undefined);
    assert.equal(line({ openTabs: [openTab('alpha')] }), undefined);
  });

  it('says nothing with the wakes off, or with it on', () => {
    assert.equal(line({ config: testConfig({ wake: { enabled: false } }) }), undefined);
    assert.equal(line({ config: testConfig({ open: { idle: { reopenForDueToday: true } } }) }), undefined);
  });
});

describe('the feature hints: open tabs that could not be read (T4584)', () => {
  it('says nothing in each row that needs them, though its other facts hold', () => {
    const openTabs = undefined;
    const closedSince = new Map([['alpha', HINT_NOW - 3_600_000]]);
    const tasks = [testTask({ due: '2030-01-07', assignedAt: new Date(HINT_NOW - 2_700_000).toISOString() })];
    assert.notEqual(lineOf('open.idle.reopenForDueToday', { closedSince, tasks }), undefined, 'no tab open: the owner is closed');
    assert.equal(lineOf('open.idle.reopenForDueToday', { closedSince, tasks, openTabs }), undefined, 'tabs unread: the owner may be open');
    assert.equal(lineOf('tabStatus.enabled', { openTabs }), undefined);
    assert.equal(lineOf('needsYou.osToast', { openTabs }), undefined);
    assert.equal(lineOf('open.teamWindow', { namesWindows: true, machineTeams: 2, openTabs }), undefined);
  });
});

describe('the feature hints: the table (T4584)', () => {
  it('holds one entry per key, each a config key path', () => {
    const keys = FEATURE_HINTS.map((hint) => hint.key);
    assert.equal(new Set(keys).size, keys.length);
    keys.forEach((key) => assert.match(key, /^[a-z][A-Za-z0-9]*(?:\.[a-z][A-Za-z0-9]*)+$/u));
  });
});

describe('teamrig check OFF-HELPS (T4584)', () => {
  const AS_LEAD = { env: { TEAMRIG_SESSION: 'lead' }, gh: new FakeGh() };

  async function offHelpsRows(team: JsonRecord, other?: JsonRecord): Promise<string[]> {
    const kit = new CliHarness(team);
    if (other !== undefined) {
      await kit.files.write(teamConfigOf('org'), formatConfig(other));
    }
    for (const number of [1, 2, 3]) {
      const added = await kit.run(['add', '--title', `Issue ${number}`, '--description', `Issue ${number}: what and why`, '--priority', 'p2', '--ref', `gh:acme/web#${number}`], AS_LEAD);
      assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
    }
    const result = await kit.run(['check', '--all'], AS_LEAD);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    return result.stdout.filter((line) => line.includes('OFF-HELPS'));
  }

  it("shows the lead the status push line among the unowned warnings when the team's issue tasks would use it", async () => {
    const rows = await offHelpsRows({ ...TEAM, github: { repos: ['acme/web'] } });
    assert.equal(rows.length, 1, rows.join('\n'));
    assert.match(rows[0] ?? '', /^from the feature hint check \[featureHints\.dismiss\]: OFF-HELPS github\.statusPush is off: 3 active tasks /u);
  });

  it('shows a child team no import its parent runs, and a team of another tree its own', async () => {
    const org = { configVersion: 1, team: { id: 'org' }, sessions: ['lead'], roles: { lead: 'lead' }, github: { repos: ['acme/web'] } };
    assert.deepEqual(await offHelpsRows({ ...TEAM, team: { id: TEAM_ID, parent: 'org' } }, org), []);
    const apart = await offHelpsRows({ ...TEAM, team: { id: TEAM_ID } }, org);
    assert.equal(apart.length, 1, apart.join('\n'));
    assert.match(apart[0] ?? '', /OFF-HELPS github\.repos is off: 3 active tasks hold issues of acme\/web/u);
  });

  it('shows nothing once the lead dismissed it', async () => {
    assert.deepEqual(await offHelpsRows({ ...TEAM, github: { repos: ['acme/web'] }, featureHints: { dismiss: ['github.statusPush'] } }), []);
  });
});
