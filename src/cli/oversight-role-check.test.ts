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

/** A team led by `lead` with members `guard`, `ship` and `dev`, under `parent` when given. */
function team(id: string, roles: Omit<RolesConfig, 'lead'>, parent?: string): TeamNode {
  const config = testConfig({ sessions: ['lead', 'guard', 'ship', 'dev'], roles: { lead: 'lead', ...roles }, team: parent === undefined ? { id } : { id, parent } });
  return teamNodeOf(id, config, new Roster(config, id));
}

function textsOf(tree: TeamTree, id: string): string[] {
  return oversightRoleWarnings(tree, id).map((warning) => warning.text);
}

describe('oversightRoleWarnings', () => {
  it('warns of nothing for a team holding both roles, its own or a parent\'s', () => {
    const tree = new TeamTree([team('app', BOTH), team('web', { securityReviewer: 'app/guard', deliveryOwner: 'app/ship' }, 'app')]);
    assert.deepEqual(oversightRoleWarnings(tree, 'app'), []);
    assert.deepEqual(oversightRoleWarnings(tree, 'web'), []);
  });

  it('names each missing role of a root team with the hire and the config fix, keyed by team and role', () => {
    const warnings = oversightRoleWarnings(new TeamTree([team('app', {})]), 'app');
    assert.deepEqual(
      warnings.map((warning) => warning.key),
      ['role-missing app deliveryOwner', 'role-missing app securityReviewer'],
    );
    assert.equal(
      warnings[1]?.text,
      'ROLE-MISSING team app has no security reviewer (roles.securityReviewer), so no session takes that oversight: hire one (teamrig hire <id> --role security --yes) or name a session of the team (teamrig config set roles.securityReviewer <id> --yes)',
    );
    assert.equal(warnings[0]?.source, 'the oversight role check of team app (roles)');
  });

  it("offers a child team its parent's holder first, only when the parent holds the role itself", () => {
    const tree = new TeamTree([team('app', { securityReviewer: 'guard' }), team('web', {}, 'app')]);
    const [delivery, security] = textsOf(tree, 'web');
    assert.match(security ?? '', /: name the parent's \(teamrig config set roles\.securityReviewer app\/guard --yes\), hire one/);
    assert.match(delivery ?? '', /: hire one \(teamrig hire <id> --role delivery --yes\)/, 'the parent has no delivery owner to name');
  });

  it("names a grandparent's holder that the parent itself leaves the role to", () => {
    const tree = new TeamTree([team('app', BOTH), team('web', { securityReviewer: 'app/guard', deliveryOwner: 'app/ship' }, 'app'), team('ui', { deliveryOwner: 'web/ship' }, 'web')]);
    assert.deepEqual(textsOf(tree, 'ui').filter((text) => text.startsWith('ROLE-MISSING')).length, 1);
    assert.match(textsOf(tree, 'ui')[0] ?? '', /config set roles\.securityReviewer app\/guard --yes/);
  });

  it('flags a role left to a team that is not above it, or to a session that does not hold it there', () => {
    const tree = new TeamTree([team('app', { securityReviewer: 'guard' }), team('web', { securityReviewer: 'app/dev', deliveryOwner: 'ops/ship' }, 'app'), team('ops', BOTH, 'app')]);
    const warnings = oversightRoleWarnings(tree, 'web');
    assert.deepEqual(
      warnings.map((warning) => warning.key),
      ['role-unreachable web deliveryOwner', 'role-unreachable web securityReviewer'],
    );
    assert.match(warnings[0]?.text ?? '', /^ROLE-UNREACHABLE team web's roles\.deliveryOwner names ops\/ship, but team ops is not above web/);
    assert.match(warnings[1]?.text ?? '', /^ROLE-UNREACHABLE team web's roles\.securityReviewer names app\/dev, which does not hold roles\.securityReviewer on team app/);
    assert.deepEqual(oversightRoleWarnings(tree, 'ops'), [], "another team's broken role is not this team's to fix");
  });

  it('reads nothing for a team the tree has no node for', () => {
    assert.deepEqual(oversightRoleWarnings(new TeamTree([team('app', BOTH)]), 'gone'), []);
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
    await kit.holdSecretDeny();
    const start = await kit.run(['start', '--all'], { env: { TEAMRIG_SESSION: 'lead' } });
    assert.equal(start.code, EXIT.ok, start.stderr.join('\n'));
    assert.equal(start.stdout.filter((line) => line.includes('ROLE-MISSING team app')).length, 2, start.stdout.join('\n'));
    const inbox = (await kit.files.read(join(TEAM_HOME, 'state', 'inbox', 'lead.md'))) ?? '';
    assert.match(inbox, /the oversight role check of team app \(roles\) raised a warning no session owns, so it is yours as lead: ROLE-MISSING team app has no security reviewer/);
  });

  it('shows nothing once the team holds both roles', async () => {
    assert.deepEqual(await roleLines({ ...TEAM, roles: { lead: 'lead', securityReviewer: 'alpha', deliveryOwner: 'bravo' } }), []);
  });
});
