import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { offHelpsWarnings } from '../cli/off-helps-check.ts';
import { EXIT } from '../cli/runtime.ts';
import { formatConfig } from '../config/load.ts';
import type { JsonRecord } from '../core/guards.ts';
import type { HintContext } from '../register/feature-hint.ts';
import type { Task } from '../register/fold.ts';
import { CliHarness, TEAM, TEAM_ID } from '../testing/cli-harness.ts';
import { testConfig } from '../testing/config.ts';
import { FakeGh } from '../testing/fake-gh.ts';
import { hintContext } from '../testing/hint-context.ts';
import { testTask } from '../testing/task.ts';
import { teamConfigOf } from '../testing/team-tree.ts';
import { FEATURE_HINTS, OFF_HELPS_MIN_CHANGED_TASKS, OFF_HELPS_MIN_ISSUE_TASKS } from './feature-hints.ts';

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
