import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { formatConfig } from '../config/load.ts';
import { SHIPPED_CONFIG_FORMAT } from '../config/migrate.ts';
import { parseConfig } from '../config/parse.ts';
import { TeamTree } from '../config/tree.ts';
import { CONFIG_VERSION, type LaunchRestriction } from '../config/types.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { applyTeamSetup, configRecordOf, planTeamSetup, teamNodeOfSpec, teamSpecOf, type Checked, type SetupPlan, type TeamSpec } from './team-create.ts';

const CONFIG = resolve('/', 'kit', 'teams', 'shop', 'config.json');
const PROJECT = resolve('/', 'work', 'shop');
const POINTER = join(PROJECT, '.teamrig.json');
const SPEC: TeamSpec = { team: 'shop', lead: 'lead', sessions: ['lead', 'api', 'web'], parent: undefined };
const NO_TEAMS = new TeamTree([]);

/** A team already in the kit home: lead `lead` and one member `dev`, under `parent` when given. */
function existing(team: string, parent?: string): ReturnType<typeof teamNodeOfSpec> {
  return teamNodeOfSpec({ team, lead: 'lead', sessions: ['lead', 'dev'], parent });
}

function valueOf<T>(checked: Checked<T>): T {
  assert.ok(checked.ok, checked.ok ? '' : checked.problem);
  return checked.value;
}

function problemOf<T>(checked: Checked<T>): string {
  assert.ok(!checked.ok, 'expected a problem');
  return checked.problem;
}

function plan(
  files: MemoryFiles,
  spec: TeamSpec = SPEC,
  tree: TeamTree = NO_TEAMS,
  hosts: readonly string[] = ['claude-code'],
  restriction: LaunchRestriction = {},
): Promise<Checked<SetupPlan>> {
  return planTeamSetup(files, '/u', SHIPPED_CONFIG_FORMAT, spec, hosts, restriction, CONFIG, PROJECT, tree);
}

describe('teamSpecOf', () => {
  it('puts the lead first, once, whether or not --sessions lists it', () => {
    assert.deepEqual(valueOf(teamSpecOf('shop', 'api,web', 'lead')), SPEC);
    assert.deepEqual(valueOf(teamSpecOf('shop', ' api , lead,web', 'lead')), SPEC);
  });

  it('refuses ids it could not use as folder and file names', () => {
    assert.match(problemOf(teamSpecOf('Shop', 'api', 'lead')), /^team "Shop" is not an id/);
    assert.match(problemOf(teamSpecOf('shop', 'api', 'the lead')), /^--lead "the lead" is not a session id/);
    assert.match(problemOf(teamSpecOf('shop', 'api,$(rm -rf ~)', 'lead')), /^--sessions "\$\(rm -rf ~\)" is not a session id/);
    assert.match(problemOf(teamSpecOf('shop', 'api,,web', 'lead')), /^--sessions "" is not a session id/);
  });

  it('takes a parent team, refusing a bad id and the team itself', () => {
    assert.deepEqual(valueOf(teamSpecOf('shop', 'api,web', 'lead', 'app')), { ...SPEC, parent: 'app' });
    assert.match(problemOf(teamSpecOf('shop', 'api', 'lead', 'App')), /^--parent "App" is not a team id/);
    assert.equal(problemOf(teamSpecOf('shop', 'api', 'lead', 'shop')), '--parent shop is the team itself; a root team has no --parent');
  });

  it('refuses a session listed twice, and a team of the lead alone', () => {
    assert.equal(problemOf(teamSpecOf('shop', 'api,web,api', 'lead')), '--sessions lists "api" twice');
    assert.equal(problemOf(teamSpecOf('shop', 'lead', 'lead')), '--sessions needs at least one session besides the lead');
  });
});

describe('configRecordOf', () => {
  it('writes the smallest config, tab status on, which reads back with no problems', () => {
    const record = configRecordOf(SPEC);
    assert.deepEqual(record, {
      configVersion: CONFIG_VERSION,
      team: { id: 'shop' },
      sessions: ['lead', 'api', 'web'],
      roles: { lead: 'lead' },
      tabStatus: { enabled: true },
    });
    const parsed = parseConfig(record);
    assert.deepEqual(parsed.issues, []);
    assert.deepEqual(parsed.config.sessions, SPEC.sessions);
    assert.equal(parsed.config.tabStatus.enabled, true);
    assert.deepEqual(configRecordOf({ ...SPEC, parent: 'app' })['team'], { id: 'shop', parent: 'app' });
  });

  it('names the hosts only when they are not the default, so the config reads back on the host it was made on', () => {
    assert.equal(configRecordOf(SPEC, ['claude-code'])['hosts'], undefined);
    const record = configRecordOf(SPEC, ['codex-cli']);
    assert.deepEqual(record['hosts'], ['codex-cli']);
    const parsed = parseConfig(record);
    assert.deepEqual(parsed.issues, []);
    assert.deepEqual(parsed.config.hosts, ['codex-cli']);
  });

  it('writes open.restriction only for the parts set, and it reads back as the team restriction (T6012)', () => {
    assert.equal(configRecordOf(SPEC, ['claude-code'], {})['open'], undefined, 'no restriction leaves the AI CLI its own config');
    const both = configRecordOf(SPEC, ['claude-code'], { sandbox: 'workspace-write', approval: 'never' });
    assert.deepEqual(both['open'], { restriction: { sandbox: 'workspace-write', approval: 'never' } });
    const parsed = parseConfig(both);
    assert.deepEqual(parsed.issues, []);
    assert.deepEqual(parsed.config.open.restriction, { sandbox: 'workspace-write', approval: 'never', sessions: {} });
    assert.deepEqual(configRecordOf(SPEC, ['claude-code'], { approval: 'on-request' })['open'], { restriction: { approval: 'on-request' } });
  });

  it('throws rather than write a config its own parser would refuse', () => {
    assert.throws(() => configRecordOf(SPEC, ['no-such-host']), /breaks its own schema at hosts/);
    assert.throws(() => configRecordOf({ team: 'shop', lead: 'Lead', sessions: ['Lead', 'api'], parent: undefined }), /breaks its own schema/);
  });
});

describe('planTeamSetup and applyTeamSetup', () => {
  it('writes the config, then the pointer, in an empty kit and project', async () => {
    const files = new MemoryFiles();
    const planned = valueOf(await plan(files));
    assert.deepEqual(files.paths(), [], 'planning writes nothing');
    assert.deepEqual(planned.config, { kind: 'create', path: CONFIG, text: formatConfig(configRecordOf(SPEC)) });
    assert.deepEqual(planned.pointer, { kind: 'create', path: POINTER, text: '{\n  "team": "shop"\n}\n' });
    assert.equal(planned.tabStatus, true, 'a new team shows tab status');
    valueOf(await applyTeamSetup(files, planned));
    assert.equal(files.get(CONFIG), formatConfig(configRecordOf(SPEC)));
    assert.equal(files.get(POINTER), '{\n  "team": "shop"\n}\n');
  });

  it('writes the running host into a new config, and keeps a config that names none', async () => {
    const files = new MemoryFiles();
    const planned = valueOf(await plan(files, SPEC, NO_TEAMS, ['codex-cli']));
    assert.deepEqual(planned.config, { kind: 'create', path: CONFIG, text: formatConfig(configRecordOf(SPEC, ['codex-cli'])) });
    valueOf(await applyTeamSetup(files, valueOf(await plan(files))));
    assert.equal(valueOf(await plan(files, SPEC, NO_TEAMS, ['codex-cli'])).config.kind, 'keep', 'a repeat from another host leaves the config as it is');
  });

  it('keeps a config under the restriction asked, or when none is asked, and refuses one under another (T6012)', async () => {
    const files = new MemoryFiles();
    const asked: LaunchRestriction = { sandbox: 'read-only', approval: 'never' };
    const planned = valueOf(await plan(files, SPEC, NO_TEAMS, ['claude-code'], asked));
    assert.deepEqual(planned.config, { kind: 'create', path: CONFIG, text: formatConfig(configRecordOf(SPEC, ['claude-code'], asked)) });
    valueOf(await applyTeamSetup(files, planned));
    assert.equal(valueOf(await plan(files, SPEC, NO_TEAMS, ['claude-code'], asked)).config.kind, 'keep');
    assert.equal(valueOf(await plan(files)).config.kind, 'keep', 'a repeat asking none keeps the restriction written');
    const refusal = `team shop already exists at ${CONFIG} under another open.restriction; --sandbox, --approval and --network are written only for a new team, so change that config by hand`;
    assert.equal(problemOf(await plan(files, SPEC, NO_TEAMS, ['claude-code'], { sandbox: 'workspace-write', approval: 'never' })), refusal);
    assert.equal(problemOf(await plan(files, SPEC, NO_TEAMS, ['claude-code'], { ...asked, network: false })), refusal, 'a network the kept config leaves unset is another restriction');
  });

  it('keeps both on a second run with the same team, in any session order', async () => {
    const files = new MemoryFiles();
    valueOf(await applyTeamSetup(files, valueOf(await plan(files))));
    const again = valueOf(await plan(files, { ...SPEC, sessions: ['lead', 'web', 'api'] }));
    assert.deepEqual(again.config, { kind: 'keep', path: CONFIG, why: 'team shop already has these sessions' });
    assert.deepEqual(again.pointer, { kind: 'keep', path: POINTER, why: 'the project is already tied to team shop' });
    assert.equal(again.tabStatus, true);
    valueOf(await applyTeamSetup(files, again));
  });

  it('keeps a pointer a parent folder already gives this team', async () => {
    const parent = join(resolve('/', 'work'), '.teamrig.json');
    const files = new MemoryFiles({ [parent]: '{"team": "shop"}' });
    const planned = valueOf(await plan(files));
    assert.deepEqual(planned.pointer, { kind: 'keep', path: parent, why: 'the project is already tied to team shop' });
  });

  it('refuses a team that exists with other sessions or another lead', async () => {
    const other = formatConfig({ configVersion: 1, sessions: ['boss', 'api', 'web'], roles: { lead: 'boss' } });
    assert.equal(
      problemOf(await plan(new MemoryFiles({ [CONFIG]: other }))),
      `team shop already exists at ${CONFIG} with sessions boss, api, web (lead boss, no parent); choose another team name, or change that config by hand`,
    );
    const fewer = formatConfig({ configVersion: 1, sessions: ['lead', 'api'], roles: { lead: 'lead' } });
    assert.match(problemOf(await plan(new MemoryFiles({ [CONFIG]: fewer }))), /already exists .* with sessions lead, api \(lead lead, no parent\)/);
  });

  it('keeps a config written before team trees, and refuses one with another parent', async () => {
    const older = formatConfig({ configVersion: 1, sessions: ['lead', 'api', 'web'], roles: { lead: 'lead' } });
    const kept = valueOf(await plan(new MemoryFiles({ [CONFIG]: older })));
    assert.deepEqual([kept.config.kind, kept.tabStatus], ['keep', false], 'a kept config keeps its own tab status, off by default');
    assert.match(problemOf(await plan(new MemoryFiles({ [CONFIG]: older }), { ...SPEC, parent: 'app' })), /\(lead lead, no parent\)/);
    const child = formatConfig({ configVersion: 1, team: { id: 'shop', parent: 'ops' }, sessions: ['lead', 'api', 'web'], roles: { lead: 'lead' } });
    assert.match(problemOf(await plan(new MemoryFiles({ [CONFIG]: child }))), /\(lead lead, parent ops\)/);
  });

  it('refuses a team whose config cannot be read', async () => {
    assert.match(problemOf(await plan(new MemoryFiles({ [CONFIG]: 'not json' }))), /already has a config at .* and it cannot be read \(.+\); choose another team name$/);
  });

  it('refuses a project tied to another team, or with a broken pointer', async () => {
    assert.equal(
      problemOf(await plan(new MemoryFiles({ [POINTER]: '{"team": "blog"}' }))),
      `${PROJECT} is already tied to team blog by ${POINTER}; give another --project, or remove that pointer first`,
    );
    assert.match(problemOf(await plan(new MemoryFiles({ [POINTER]: '{"tea": 1}' }))), /has no "team" text; .*; fix or remove it, then run this again$/);
  });

  it('hangs a team under a parent, keeping a project tied to a team of the same tree', async () => {
    const files = new MemoryFiles({ [POINTER]: '{"team": "app"}' });
    const tree = new TeamTree([existing('app')]);
    const planned = valueOf(await plan(files, { ...SPEC, parent: 'app' }, tree));
    assert.equal(planned.config.kind, 'create');
    assert.deepEqual(planned.pointer, {
      kind: 'keep',
      path: POINTER,
      why: "the project stays tied to team app, in the same tree as shop; open shop's sessions with teamrig open shop/<id>",
    });
    const unrelated = new TeamTree([existing('app'), existing('blog')]);
    assert.match(problemOf(await plan(new MemoryFiles({ [POINTER]: '{"team": "blog"}' }), { ...SPEC, parent: 'app' }, unrelated)), /already tied to team blog/);
  });

  it('refuses a parent with no config, a level too deep and a parent with all its child teams', async () => {
    assert.equal(
      problemOf(await plan(new MemoryFiles(), { ...SPEC, parent: 'app' })),
      'parent team app has no config; create it first with teamrig team create app --sessions <id,id>',
    );
    const deep = new TeamTree([existing('app'), existing('web', 'app'), existing('ui', 'web')]);
    assert.match(problemOf(await plan(new MemoryFiles(), { ...SPEC, parent: 'ui' }, deep)), /^team shop cannot join that tree: team shop is at level 4 of its tree/);
    const full = new TeamTree([existing('app'), ...['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'].map((id) => existing(id, 'app'))]);
    assert.match(problemOf(await plan(new MemoryFiles(), { ...SPEC, parent: 'app' }, full)), /^team shop cannot join that tree: team app has 9 child teams/);
  });

  it('refuses a session name another team already uses, but not a tree that was broken before', async () => {
    const renamed = { ...existing('blog'), names: new Map([['lead', 'shop-api']]) };
    assert.equal(
      problemOf(await plan(new MemoryFiles(), SPEC, new TeamTree([renamed]))),
      'the session name shop-api is already used by blog/lead, and Claude Code session names are machine-wide; choose another team id, or rename blog/lead with teamrig rename',
    );
    const broken = new TeamTree([existing('app'), existing('lost', 'gone')]);
    assert.equal(valueOf(await plan(new MemoryFiles(), { ...SPEC, parent: 'app' }, broken)).config.kind, 'create');
  });

  it('stops when a file appears between the check and the write, and a rerun completes', async () => {
    const files = new MemoryFiles();
    const planned = valueOf(await plan(files));
    await files.write(POINTER, '{"team": "shop"}');
    assert.equal(problemOf(await applyTeamSetup(files, planned)), `${POINTER} appeared while the team was being set up; run the command again`);
    assert.equal(files.get(CONFIG), formatConfig(configRecordOf(SPEC)), 'the config was written first');
    const rerun = valueOf(await plan(files));
    assert.equal(rerun.config.kind, 'keep');
    assert.equal(rerun.pointer.kind, 'keep');
  });
});
