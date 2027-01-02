import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { parseConfig } from '../config/parse.ts';
import { Roster } from '../config/roster.ts';
import type { JsonRecord } from '../core/guards.ts';
import type { Task } from '../register/fold.ts';
import type { TaskElsewhere } from '../register/tree.ts';
import type { KeptRule, TeamRules } from '../rules/pack.ts';
import { testTask } from '../testing/task.ts';
import type { Checked } from './team-create.ts';
import { detachLines, planTeamDetach, type DetachChoices, type DetachingTeam, type DetachPlan, type DetachTree } from './team-detach.ts';

/** Team `app`, the root: it sets the account's week that its child `web` reads. */
const APP_RECORD: JsonRecord = {
  team: { id: 'app' },
  sessions: ['lead', 'dave', 'po'],
  roles: { lead: 'lead', securityReviewer: 'dave', deliveryOwner: 'po' },
  budget: { enabled: true, account: 'main', weeklyLimitW: 680_000_000, subagentWeight: 3 },
};

/** Team `web` under `app`: `ann` leads it, `bob` works in it, and `app`'s holders take its two other roles. */
const WEB_RECORD: JsonRecord = {
  team: { id: 'web', parent: 'app' },
  sessions: ['ann', 'bob'],
  roles: { lead: 'ann', securityReviewer: 'app/dave', deliveryOwner: 'app/po' },
  budget: { subagentWeight: 2 },
};

const PATHS = { home: resolve('kit', 'teams', 'web'), state: resolve('kit', 'teams', 'web', 'state') };

function webOf(record: JsonRecord = WEB_RECORD): DetachingTeam {
  const app = parseConfig(APP_RECORD);
  assert.deepEqual(app.issues, [], 'the parent config must be valid');
  const { config, issues } = parseConfig(record, app.config.budget);
  assert.deepEqual(issues, [], 'the child config must be valid');
  return { team: 'web', config, record, paths: PATHS, roster: new Roster(config, 'web') };
}

function treeOf(overrides: Partial<DetachTree> = {}): DetachTree {
  return { rulesAbove: [], keptAbove: [], tasks: new Map(), elsewhere: new Map(), highest: 41, ...overrides };
}

function tasksOf(...tasks: Task[]): Map<string, Task> {
  return new Map(tasks.map((task) => [task.id, task]));
}

function elsewhereOf(team: string, ...tasks: Task[]): Map<string, TaskElsewhere> {
  return new Map(tasks.map((task) => [task.id, { team, task }]));
}

const CHOICES: DetachChoices = { roles: {}, day: '2026-11-28' };

function valueOf<T>(checked: Checked<T>): T {
  assert.ok(checked.ok, checked.ok ? '' : checked.problem);
  return checked.value;
}

function problemOf<T>(checked: Checked<T>): string {
  assert.ok(!checked.ok, 'expected a problem');
  return checked.problem;
}

function plan(tree: DetachTree = treeOf(), choices: DetachChoices = CHOICES, team: DetachingTeam = webOf()): DetachPlan {
  return valueOf(planTeamDetach(team, tree, choices));
}

describe('planTeamDetach', () => {
  it('drops the parent and records the parent left, the next id of the tree and no away ids', () => {
    const { config, detached } = plan();
    assert.deepEqual(config['team'], { id: 'web', detached: { from: 'app', firstId: 42, away: [] } });
    assert.deepEqual(detached, { from: 'app', firstId: 42, away: [] });
  });

  it('writes a config that parses as a root team with no issue', () => {
    const { config } = parseConfig(plan().config);
    assert.equal(config.team?.parent, undefined);
    assert.equal(config.team?.detached?.from, 'app');
  });

  it("moves each role a team above holds to the team's lead by default", () => {
    const { config, rolesMoved } = plan();
    assert.deepEqual(config['roles'], { lead: 'ann', securityReviewer: 'ann', deliveryOwner: 'ann' });
    assert.deepEqual(rolesMoved, [
      { role: 'deliveryOwner', from: 'app/po', to: 'ann' },
      { role: 'securityReviewer', from: 'app/dave', to: 'ann' },
    ]);
  });

  it('moves a performance owner above like the other roles (T8466)', () => {
    const team = webOf({ ...WEB_RECORD, roles: { lead: 'ann', performanceOwner: 'app/perf' } });
    const { config, rolesMoved } = plan(treeOf(), CHOICES, team);
    assert.deepEqual(config['roles'], { lead: 'ann', performanceOwner: 'ann' });
    assert.deepEqual(rolesMoved, [{ role: 'performanceOwner', from: 'app/perf', to: 'ann' }]);
  });

  it('moves a role to the session the choices name', () => {
    const { config } = plan(treeOf(), { ...CHOICES, roles: { securityReviewer: 'bob' } });
    assert.deepEqual(config['roles'], { lead: 'ann', securityReviewer: 'bob', deliveryOwner: 'ann' });
  });

  it('leaves a role the team holds itself as it is', () => {
    const team = webOf({ ...WEB_RECORD, roles: { lead: 'ann', securityReviewer: 'bob' } });
    const { config, rolesMoved } = plan(treeOf(), CHOICES, team);
    assert.deepEqual(config['roles'], { lead: 'ann', securityReviewer: 'bob' });
    assert.deepEqual(rolesMoved, []);
  });

  it('refuses a role choice that is no session of the team', () => {
    const problem = problemOf(planTeamDetach(webOf(), treeOf(), { ...CHOICES, roles: { securityReviewer: 'zed' } }));
    assert.match(problem, /zed is not a session of team web/);
  });

  it('refuses a role choice for a role no team above holds', () => {
    const team = webOf({ ...WEB_RECORD, roles: { lead: 'ann', securityReviewer: 'bob' } });
    const problem = problemOf(planTeamDetach(team, treeOf(), { ...CHOICES, roles: { securityReviewer: 'ann' } }));
    assert.match(problem, /securityReviewer is bob, no team above's/);
  });

  it('refuses a root team', () => {
    const team = webOf({ ...WEB_RECORD, team: { id: 'web' }, roles: { lead: 'ann' } });
    assert.match(problemOf(planTeamDetach(team, treeOf(), CHOICES)), /has no parent; it is a root team already/);
  });

  it("refuses while an own task waits on another team's session's decision or approval", () => {
    const waiting = testTask({ id: 'T7', owner: 'bob', status: 'waiting', waits: [{ kind: 'approval', who: 'app/lead' }] });
    const problem = problemOf(planTeamDetach(webOf(), treeOf({ tasks: tasksOf(waiting) }), CHOICES));
    assert.match(problem, /resolve them first: T7 waits on approval:app\/lead/);
  });

  it('names an approval already given by a session it leaves, with how to keep the task moving (T6781)', () => {
    const answer = { verdict: 'approved' as const, by: 'app/lead', at: '2026-11-28T10:00:00.000Z', note: null };
    const granted = testTask({ id: 'T7', owner: 'bob', status: 'waiting', waits: [{ kind: 'approval', who: 'app/lead' }], answer });
    const problem = problemOf(planTeamDetach(webOf(), treeOf({ tasks: tasksOf(granted) }), CHOICES));
    assert.match(problem, /T7 waits on approval:app\/lead, approved there, but no approval crosses: use it first, or set T7 waiting on a session of team web$/);
  });

  it("goes on with a wait on the team's own session or the owner", () => {
    const own = testTask({ id: 'T7', owner: 'bob', status: 'waiting', waits: [{ kind: 'approval', who: 'ann' }] });
    const owner = testTask({ id: 'T8', owner: 'bob', status: 'waiting', waits: [{ kind: 'decision', who: 'owner' }] });
    assert.ok(planTeamDetach(webOf(), treeOf({ tasks: tasksOf(own, owner) }), CHOICES).ok);
  });

  it('writes the week keys it read from above with their values, and keeps its own', () => {
    const { config, budgetWritten } = plan();
    assert.deepEqual(budgetWritten, ['enabled', 'account', 'weeklyLimitW']);
    assert.deepEqual(config['budget'], { subagentWeight: 2, enabled: true, account: 'main', weeklyLimitW: 680_000_000 });
    const parsed = parseConfig(config).config.budget;
    const before = webOf().config.budget;
    assert.deepEqual([parsed.enabled, parsed.account, parsed.weeklyLimitW, parsed.subagentWeight], [before.enabled, before.account, before.weeklyLimitW, before.subagentWeight]);
  });

  it('drops a delivery folder outside the team, as a split leaves it', () => {
    const outside = resolve('kit', 'teams', 'app', 'state', 'deploys');
    const team = webOf({ ...WEB_RECORD, delivery: { dir: outside, checkTimeoutSeconds: 600 } });
    const { config, deliveryDropped } = plan(treeOf(), CHOICES, team);
    assert.equal(deliveryDropped, outside);
    assert.deepEqual(config['delivery'], { checkTimeoutSeconds: 600 });
  });

  it("keeps a delivery folder inside the team's own folder", () => {
    const team = webOf({ ...WEB_RECORD, delivery: { dir: 'deploys' } });
    const { config, deliveryDropped } = plan(treeOf(), CHOICES, team);
    assert.equal(deliveryDropped, undefined);
    assert.deepEqual(config['delivery'], { dir: 'deploys' });
  });

  it('appends the rules of each team above under a dated heading, its own left out', () => {
    const rulesAbove: TeamRules[] = [
      { ancestor: 'app', path: 'app-rules.md', text: '- Ship small.\n' },
      { ancestor: 'mid', path: 'mid-rules.md', text: '   ' },
      { ancestor: undefined, path: 'web-rules.md', text: '- Own rule.' },
    ];
    assert.equal(plan(treeOf({ rulesAbove })).rulesAppend, '## Rules kept from team app at detach, 2026-11-28\n\n- Ship small.\n');
  });

  it('copies the kept rules above it that it lacks, without their team tag', () => {
    const mine = { file: '~/CLAUDE.md', text: 'never push', rule: 'push', wins: 'local' };
    const keptAbove: KeptRule[] = [
      { file: '~/CLAUDE.md', text: 'never push', rule: 'push', wins: 'local', team: 'app' },
      { file: '~/CLAUDE.md', text: 'tabs only', rule: 'commits', wins: 'local', reason: 'editor', team: 'app' },
    ];
    const team = webOf({ ...WEB_RECORD, ruleConflicts: [mine] });
    const { config, keptCopied } = plan(treeOf({ keptAbove }), CHOICES, team);
    assert.equal(keptCopied, 1);
    assert.deepEqual(config['ruleConflicts'], [mine, { file: '~/CLAUDE.md', text: 'tabs only', rule: 'commits', wins: 'local', reason: 'editor' }]);
  });

  it('records the ids its tasks name in other registers as away, in number order', () => {
    const tasks = tasksOf(
      testTask({ id: 'T30', owner: 'bob', after: ['T12', 'T31'] }),
      testTask({ id: 'T31', owner: 'bob', status: 'waiting', waits: [{ kind: 'task', id: 'T9' }, { kind: 'task', id: 'T12' }] }),
      testTask({ id: 'T32', owner: 'bob', after: ['T99'] }),
    );
    const elsewhere = elsewhereOf('app', testTask({ id: 'T9' }), testTask({ id: 'T12' }));
    assert.deepEqual(plan(treeOf({ tasks, elsewhere })).detached.away, ['T9', 'T12']);
  });

  it("lists other teams' tasks that run after, wait on or ask its tasks and sessions", () => {
    const tasks = tasksOf(testTask({ id: 'T30', owner: 'bob' }));
    const elsewhere = elsewhereOf(
      'app',
      testTask({ id: 'T5', after: ['T30'] }),
      testTask({ id: 'T6', status: 'waiting', waits: [{ kind: 'task', id: 'T30' }, { kind: 'decision', who: 'web/ann' }, { kind: 'approval', who: 'app/lead' }] }),
    );
    assert.deepEqual(plan(treeOf({ tasks, elsewhere })).leftBehind, [
      { team: 'app', task: 'T5', kind: 'after', on: 'T30' },
      { team: 'app', task: 'T6', kind: 'waits', on: 'T30' },
      { team: 'app', task: 'T6', kind: 'decision', on: 'web/ann' },
    ]);
  });
});

describe('detachLines', () => {
  it('names the parent, the id floor, each role moved, the keys written and what is left behind', () => {
    const tasks = tasksOf(testTask({ id: 'T30', owner: 'bob', after: ['T5'] }));
    const elsewhere = elsewhereOf('app', testTask({ id: 'T5' }), testTask({ id: 'T6', after: ['T30'] }));
    const rulesAbove: TeamRules[] = [{ ancestor: 'app', path: 'r.md', text: 'x' }];
    assert.deepEqual(detachLines(plan(treeOf({ tasks, elsewhere, rulesAbove }))), [
      'team web leaves team app and becomes a root team; its task ids go on from T42',
      '  deliveryOwner: app/po -> ann',
      '  securityReviewer: app/dave -> ann',
      '  budget keys written with the values read from above: enabled, account, weeklyLimitW',
      '  rules of the teams above appended to its rules.md (53 characters)',
      '  ids its tasks name in other registers, read as unknown from then on: T5',
      "  left behind: team app's T6 runs after T30",
    ]);
  });

  it('counts away ids past ten', () => {
    const ids = Array.from({ length: 12 }, (_, index) => `T${index + 1}`);
    const tasks = tasksOf(testTask({ id: 'T30', owner: 'bob', after: ids }));
    const elsewhere = elsewhereOf('app', ...ids.map((id) => testTask({ id })));
    const line = detachLines(plan(treeOf({ tasks, elsewhere }))).find((text) => text.includes('read as unknown'));
    assert.equal(line, '  ids its tasks name in other registers, read as unknown from then on: T1, T2, T3, T4, T5, T6, T7, T8, T9, T10 and 2 more');
  });
});
