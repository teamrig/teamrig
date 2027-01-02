import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Roster } from '../config/roster.ts';
import { TeamTree, teamNodeOf, type TeamNode } from '../config/tree.ts';
import type { RolesConfig } from '../config/types.ts';
import type { JsonRecord } from '../core/guards.ts';
import { CliHarness, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { testConfig } from '../testing/config.ts';
import { oversightRoleWarnings } from './oversight-role-check.ts';
import { EXIT } from './runtime.ts';

const BOTH: Omit<RolesConfig, 'lead'> = { securityReviewer: 'guard', deliveryOwner: 'ship' };

const MEMBERS: readonly string[] = ['lead', 'guard', 'ship', 'dev'];

/** {@link MEMBERS} and as many more as make a team of `size` sessions. */
function membersOf(size: number): string[] {
  return [...MEMBERS, ...Array.from({ length: size - MEMBERS.length }, (_, index) => `dev${index + 2}`)];
}

/** A team led by `lead`, with members `guard`, `ship` and `dev` unless `sessions` says otherwise, under `parent` when given. */
function team(id: string, roles: Omit<RolesConfig, 'lead'>, parent?: string, sessions: readonly string[] = MEMBERS): TeamNode {
  const config = testConfig({ sessions, roles: { lead: 'lead', ...roles }, team: parent === undefined ? { id } : { id, parent } });
  return teamNodeOf(id, config, new Roster(config, id));
}

function textsOf(tree: TeamTree, id: string): string[] {
  return oversightRoleWarnings(tree, id, 'lead').map((warning) => warning.text);
}

describe('oversightRoleWarnings', () => {
  it('warns of nothing for a team holding both roles, its own or a parent\'s', () => {
    const tree = new TeamTree([team('app', BOTH), team('web', { securityReviewer: 'app/guard', deliveryOwner: 'app/ship' }, 'app')]);
    assert.deepEqual(oversightRoleWarnings(tree, 'app', 'lead'), []);
    assert.deepEqual(oversightRoleWarnings(tree, 'web', 'lead'), []);
  });

  it('asks for a performance owner from 10 sessions on, each team by its own size, a holder above counting (T8466)', () => {
    const keysOf = (tree: TeamTree, id: string): string[] => oversightRoleWarnings(tree, id, 'lead').map((warning) => warning.key);
    assert.deepEqual(keysOf(new TeamTree([team('app', BOTH, undefined, membersOf(9))]), 'app'), []);
    const ten = new TeamTree([team('app', BOTH, undefined, membersOf(10)), team('web', { securityReviewer: 'app/guard', deliveryOwner: 'app/ship' }, 'app')]);
    assert.deepEqual(keysOf(ten, 'app'), ['role-missing app performanceOwner']);
    assert.match(textsOf(ten, 'app')[0] ?? '', /has no performance owner \(roles\.performanceOwner\).*\(teamrig hire <id> --role performance --yes\)$/);
    assert.deepEqual(keysOf(ten, 'web'), [], 'a small child team is not asked for one');
    const held = new TeamTree([
      team('app', { ...BOTH, performanceOwner: 'dev' }, undefined, membersOf(10)),
      team('web', { securityReviewer: 'app/guard', deliveryOwner: 'app/ship', performanceOwner: 'app/dev' }, 'app', membersOf(10)),
    ]);
    assert.deepEqual([...keysOf(held, 'app'), ...keysOf(held, 'web')], []);
  });

  it('names each missing role of a root team with the hire fix only, keyed by team and role (T6342)', () => {
    const warnings = oversightRoleWarnings(new TeamTree([team('app', {})]), 'app', 'lead');
    assert.deepEqual(
      warnings.map((warning) => warning.key),
      ['role-missing app deliveryOwner', 'role-missing app securityReviewer'],
    );
    assert.equal(
      warnings[1]?.text,
      'ROLE-MISSING team app has no security reviewer (roles.securityReviewer), so no session takes that oversight: hire one with an id not on the team (teamrig hire <id> --role security --yes)',
    );
    assert.equal(warnings[0]?.source, 'the oversight role check of team app (roles)');
    assert.ok(warnings.every((warning) => !warning.text.includes('config set')), 'config set refuses every roster key');
  });

  it("names the hire the team's hiring.policy takes: the owner's yes under owner, none by command under off (T6342)", () => {
    const tree = new TeamTree([team('app', {})]);
    assert.match(
      oversightRoleWarnings(tree, 'app', 'owner')[1]?.text ?? '',
      /: hire one with an id not on the team, once the owner says yes \(teamrig hire <id> --role security --approved-by "<who>" --yes\)$/,
    );
    assert.match(oversightRoleWarnings(tree, 'app', 'automatic')[1]?.text ?? '', /\(teamrig hire <id> --role security --yes\)$/);
    const off = oversightRoleWarnings(tree, 'app', 'off')[1]?.text ?? '';
    assert.match(off, /: hiring\.policy is off, so the team takes no hire by command: the owner turns hiring on first, then hire one$/);
  });

  it("tells a child team its parent's holder, with no command, only when the parent holds the role itself", () => {
    const tree = new TeamTree([team('app', { securityReviewer: 'guard' }), team('web', {}, 'app')]);
    const [delivery, security] = textsOf(tree, 'web');
    assert.match(security ?? '', /--role security --yes\); the parent's app\/guard holds it, but no command names it here yet$/);
    assert.match(delivery ?? '', /: hire one with an id not on the team \(teamrig hire <id> --role delivery --yes\)$/, 'the parent has no delivery owner to name');
  });

  it("names a grandparent's holder that the parent itself leaves the role to", () => {
    const tree = new TeamTree([team('app', BOTH), team('web', { securityReviewer: 'app/guard', deliveryOwner: 'app/ship' }, 'app'), team('ui', { deliveryOwner: 'web/ship' }, 'web')]);
    assert.deepEqual(textsOf(tree, 'ui').filter((text) => text.startsWith('ROLE-MISSING')).length, 1);
    assert.match(textsOf(tree, 'ui')[0] ?? '', /the parent's app\/guard holds it/);
  });

  it('flags a role left to a team that is not above it, or to a session that does not hold it there', () => {
    const tree = new TeamTree([team('app', { securityReviewer: 'guard' }), team('web', { securityReviewer: 'app/dev', deliveryOwner: 'ops/ship' }, 'app'), team('ops', BOTH, 'app')]);
    const warnings = oversightRoleWarnings(tree, 'web', 'lead');
    assert.deepEqual(
      warnings.map((warning) => warning.key),
      ['role-unreachable web deliveryOwner', 'role-unreachable web securityReviewer'],
    );
    assert.match(warnings[0]?.text ?? '', /^ROLE-UNREACHABLE team web's roles\.deliveryOwner names ops\/ship, but team ops is not above web/);
    assert.match(warnings[1]?.text ?? '', /^ROLE-UNREACHABLE team web's roles\.securityReviewer names app\/dev, which does not hold roles\.securityReviewer on team app/);
    assert.deepEqual(oversightRoleWarnings(tree, 'ops', 'lead'), [], "another team's broken role is not this team's to fix");
  });

  it('reads nothing for a team the tree has no node for', () => {
    assert.deepEqual(oversightRoleWarnings(new TeamTree([team('app', BOTH)]), 'gone', 'lead'), []);
  });
});

/** The ROLE- lines `check --all` prints for the lead of a team with `config`. */
async function roleLines(config: JsonRecord): Promise<string[]> {
  const result = await new CliHarness(config).run(['check', '--all'], { env: { TEAMRIG_SESSION: 'lead' } });
  assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
  return result.stdout.filter((line) => line.includes('ROLE-')).map((line) => line.trim());
}

describe('check: ROLE-MISSING (T5477)', () => {
  it('shows the lead each oversight role its team holds no session for', async () => {
    const lines = await roleLines(TEAM);
    assert.equal(lines.length, 2, lines.join('\n'));
    assert.match(lines[0] ?? '', /^from the oversight role check of team app \(roles\): ROLE-MISSING team app has no delivery owner \(roles\.deliveryOwner\)/);
    assert.match(lines[1] ?? '', /ROLE-MISSING team app has no security reviewer \(roles\.securityReviewer\)/);
  });

  it("shows the lead's start the same warnings, and posts them to the lead's inbox", async () => {
    const kit = new CliHarness(TEAM);
    await kit.holdSetUpMachine();
    const start = await kit.run(['start', '--all'], { env: { TEAMRIG_SESSION: 'lead' } });
    assert.equal(start.code, EXIT.ok, start.stderr.join('\n'));
    assert.equal(start.stdout.filter((line) => line.includes('ROLE-MISSING team app')).length, 2, start.stdout.join('\n'));
    const inbox = (await kit.files.read(join(TEAM_HOME, 'state', 'inbox', 'lead.md'))) ?? '';
    assert.match(inbox, /the oversight role check of team app \(roles\) raised a warning no session owns, so it is yours as lead: ROLE-MISSING team app has no security reviewer/);
  });

  for (const policy of ['owner', 'lead'] as const) {
    it(`clears once the lead runs the command each warning names under hiring.policy ${policy}, filling in <id> and <who> (T6342)`, async () => {
      const kit = new CliHarness({ ...TEAM, hiring: { policy } });
      const run = async (argv: readonly string[]): Promise<string[]> => {
        const result = await kit.run(argv, { env: { TEAMRIG_SESSION: 'lead' } });
        assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
        return result.stdout.filter((line) => line.includes('ROLE-')).map((line) => line.trim());
      };
      const warnings = await run(['check', '--all']);
      assert.equal(warnings.length, 2, warnings.join('\n'));
      for (const [index, warning] of warnings.entries()) {
        const command = /\(teamrig (hire <id> --role \w+(?: --approved-by "<who>")? --yes)\)/.exec(warning)?.[1];
        assert.ok(command !== undefined, `no command in: ${warning}`);
        assert.equal(command.includes('--approved-by'), policy === 'owner', 'only the owner policy asks for the yes');
        await run(command.replace('<id>', `oversight${index}`).replace('"<who>"', 'the-owner').split(' '));
      }
      assert.deepEqual(await run(['check', '--all']), []);
    });
  }

  it('shows nothing once the team holds both roles', async () => {
    assert.deepEqual(await roleLines({ ...TEAM, roles: { lead: 'lead', securityReviewer: 'alpha', deliveryOwner: 'bravo' } }), []);
  });
});
