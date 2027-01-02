import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { formatConfig } from '../../config/load.ts';
import type { JsonRecord } from '../../core/guards.ts';
import { settingsWriteRefusal } from '../../core/settings-writers.ts';
import type { CliHarness, CliResult } from '../../testing/cli-harness.ts';
import { fakeOwnerProof, ownerProofWorld, type OwnerProofWorld } from '../../testing/fake-owner-proof.ts';
import { provedTreeHarness, SUB_TEAMS, teamConfigOf, teamHomeOf, treeHarness, type ProvedTree } from '../../testing/team-tree.ts';
import { EXIT } from '../runtime.ts';
import { teamDetachAct, withRulesAbove } from './team-detach.ts';

/** Team `ops` under `app`, with `app`'s `alpha` as its security reviewer. */
const OPS_REVIEWED: JsonRecord = { ...SUB_TEAMS['ops'], roles: { lead: 'lead', securityReviewer: 'app/alpha' } };

const APP_RULES = 'Ship small.\n';

/** The rules block appended for {@link APP_RULES}: a dated heading (YYYY-MM-DD), a blank line and the rules. */
const RULES_BLOCK_LENGTH = '## Rules kept from team app at detach, YYYY-MM-DD\n\n'.length + APP_RULES.length;

/** The tree of `treeHarness`, `ops` reviewed by `app`'s `alpha`, `app` with a rules.md and one task. */
async function tree(): Promise<CliHarness> {
  const kit = await treeHarness();
  await kit.files.write(teamConfigOf('ops'), formatConfig(OPS_REVIEWED));
  await kit.files.write(join(teamHomeOf('app'), 'rules.md'), APP_RULES);
  const added = await kit.run(['add', '--title', 'x', '--description', 'what and why', '--priority', 'p2', '--session', 'lead']);
  assert.equal(added.code, EXIT.ok, added.stdout.join('\n'));
  return kit;
}

function detachOf(kit: CliHarness, argv: readonly string[], env: Record<string, string> = {}): Promise<CliResult> {
  return kit.run(['team', 'detach', ...argv], { env });
}

async function configOf(kit: CliHarness, team: string): Promise<unknown> {
  return JSON.parse((await kit.files.read(teamConfigOf(team))) ?? 'null');
}

describe('team detach (T5950 slice D)', () => {
  it("prints the plan of making ops a root team and writes nothing without --yes", async () => {
    const kit = await tree();
    const before = await kit.files.read(teamConfigOf('ops'));
    const result = await detachOf(kit, ['ops', '--session', 'lead']);
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual(result.stdout.slice(0, 3), [
      'DRY RUN nothing is written',
      'DETACH team ops leaves team app and becomes a root team; its task ids go on from T2',
      'DETACH   securityReviewer: app/alpha -> lead',
    ]);
    assert.ok(result.stdout.includes(`DETACH   rules of the teams above appended to its rules.md (${RULES_BLOCK_LENGTH} characters)`), result.stdout.join('\n'));
    assert.equal(await kit.files.read(teamConfigOf('ops')), before);
    assert.equal(await kit.files.read(join(teamHomeOf('ops'), 'rules.md')), undefined);
  });

  it('gives a role to the session --role names, by its name', async () => {
    const kit = await tree();
    const result = await detachOf(kit, ['ops', '--role', 'securityReviewer=ops-run', '--session', 'lead']);
    assert.ok(result.stdout.includes('DETACH   securityReviewer: app/alpha -> run'), result.stdout.join('\n'));
  });

  it('writes the rules above, then the config as a root team, with --yes outside an agent', async () => {
    const kit = await tree();
    const result = await detachOf(kit, ['ops', '--yes', '--session', 'lead']);
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.equal(result.stdout.includes('DRY RUN nothing is written'), false);
    assert.deepEqual(await configOf(kit, 'ops'), {
      ...OPS_REVIEWED,
      team: { id: 'ops', detached: { from: 'app', firstId: 2, away: [] } },
      roles: { lead: 'lead', securityReviewer: 'lead' },
    });
    const rules = (await kit.files.read(join(teamHomeOf('ops'), 'rules.md'))) ?? '';
    assert.match(rules, /^## Rules kept from team app at detach, \d{4}-\d{2}-\d{2}\n\nShip small\.\n$/);
    assert.ok(result.stdout.some((line) => line.startsWith(`WROTE ${teamConfigOf('ops')}: team ops is a root team (old copy: `)), result.stdout.join('\n'));
    assert.equal(result.stdout.at(-1), "NEXT restart team ops's sessions, so each starts with its new roles and rules");
    const again = await detachOf(kit, ['ops', '--yes', '--session', 'lead']);
    assert.equal(again.code, EXIT.refused);
    assert.deepEqual(again.stdout, ["REFUSED team ops is neither team app nor below it; its own lead or a lead above it detaches it"], 'a root team is out of the tree');
  });

  it("refuses --yes where an agent runs it, and writes nothing", async () => {
    const kit = await tree();
    const before = await kit.files.read(teamConfigOf('ops'));
    const result = await detachOf(kit, ['ops', '--yes', '--session', 'lead'], { CLAUDECODE: '1' });
    assert.deepEqual([result.code, result.stdout], [EXIT.refused, [`REFUSED ${settingsWriteRefusal('team detach', 'CLAUDECODE')}`]]);
    assert.equal(await kit.files.read(teamConfigOf('ops')), before);
  });

  it('refuses a team with teams below it, one not below the caller, and a caller who is not the lead', async () => {
    const kit = await tree();
    const web = await detachOf(kit, ['web', '--session', 'lead']);
    assert.deepEqual([web.code, web.stdout], [EXIT.refused, ['REFUSED team web has teams below it (ui); detach each of them first, or move the whole subtree with team export --subtree']]);
    const sibling = await detachOf(kit, ['web', '--session', 'lead'], { TEAMRIG_TEAM: 'ops' });
    assert.deepEqual(sibling.stdout, ["REFUSED team web is neither team ops nor below it; its own lead or a lead above it detaches it"]);
    const worker = await detachOf(kit, ['ops', '--session', 'alpha']);
    assert.equal(worker.code, EXIT.refused);
    assert.match(worker.stdout.join('\n'), /only the lead .* detaches a team/);
    const unknown = await detachOf(kit, ['shop', '--session', 'lead']);
    assert.deepEqual(unknown.stdout, ['REFUSED no team shop with a config that loads in this kit home']);
  });

  it("detaches the caller's own team when its lead runs it", async () => {
    const kit = await tree();
    const result = await detachOf(kit, ['ops', '--session', 'lead'], { TEAMRIG_TEAM: 'ops' });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.equal(result.stdout[1], 'DETACH team ops leaves team app and becomes a root team; its task ids go on from T2');
  });

  it('refuses a --role that is no role a team above holds, or no session of the team', async () => {
    const kit = await tree();
    const role = await detachOf(kit, ['ops', '--role', 'lead=run', '--session', 'lead']);
    assert.equal(role.code, EXIT.usage);
    assert.match(role.stderr.join('\n'), /--role lead is no role a team above holds: deliveryOwner, securityReviewer/);
    const session = await detachOf(kit, ['ops', '--role', 'securityReviewer=nobody', '--session', 'lead']);
    assert.equal(session.code, EXIT.refused);
  });

  it("refuses while another team's role names one of its sessions", async () => {
    const kit = await treeHarness({ roles: { lead: 'lead', securityReviewer: 'ops/run' } });
    const result = await detachOf(kit, ['ops', '--session', 'lead']);
    assert.deepEqual(result.stdout, ["REFUSED team ops's sessions hold roles of other teams; give them to sessions of those teams first: team app's securityReviewer is ops/run"]);
  });
});

/** {@link tree} with the owner's key enrolled in each team `keyed` names. */
async function provedTree(world: OwnerProofWorld, keyed: readonly string[]): Promise<ProvedTree> {
  const proved = await provedTreeHarness(fakeOwnerProof(world), keyed, { ops: OPS_REVIEWED });
  await proved.kit.files.write(join(teamHomeOf('app'), 'rules.md'), APP_RULES);
  world.prompts.length = 0;
  return proved;
}

describe("team detach with an owner key enrolled: the key signs the write (T7436)", () => {
  it("detaches after one gesture of the owner's key, showing the act with its roles signed", async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTree(world, ['ops']);
    const result = await kit.run(['team', 'detach', 'ops', '--role', 'securityReviewer=ops-run', '--yes', '--session', 'lead'], options);
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.equal(world.prompts.length, 1);
    assert.ok(result.stderr.includes("the owner's key is asked to sign: teamrig team detach ops --role securityReviewer=run"), result.stderr.join('\n'));
    assert.ok(result.stdout.some((line) => line.startsWith(`WROTE ${teamConfigOf('ops')}: team ops is a root team, signed by the owner's key (old copy: `)), result.stdout.join('\n'));
  });

  it("asks the caller's key where the team enrolled none, and refuses a declined gesture writing nothing", async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTree(world, ['app']);
    world.gesture = 'decline';
    const before = await kit.files.read(teamConfigOf('ops'));
    const result = await kit.run(['team', 'detach', 'ops', '--yes', '--session', 'lead'], options);
    assert.equal(result.code, EXIT.refused, result.stdout.join('\n'));
    assert.match(result.stdout.join('\n'), /the owner declined the proof at the prompt; team ops is unchanged$/);
    assert.equal(world.prompts.length, 1);
    assert.equal(await kit.files.read(teamConfigOf('ops')), before);
    assert.equal(await kit.files.read(join(teamHomeOf('ops'), 'rules.md')), undefined);
  });

  it('asks nothing on a dry run', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTree(world, ['ops']);
    assert.equal((await kit.run(['team', 'detach', 'ops', '--session', 'lead'], options)).code, EXIT.ok);
    assert.deepEqual(world.prompts, []);
  });
});

describe('teamDetachAct', () => {
  it('names the team and each role given by session id in role order, --yes left out', () => {
    assert.deepEqual(teamDetachAct('ops', {}), ['team', 'detach', 'ops']);
    assert.deepEqual(teamDetachAct('ops', { securityReviewer: 'run', deliveryOwner: 'lead' }), ['team', 'detach', 'ops', '--role', 'deliveryOwner=lead,securityReviewer=run']);
  });
});

describe('withRulesAbove', () => {
  it('appends the rules once, on a line of their own, and leaves a file that holds them', () => {
    assert.equal(withRulesAbove('', '## R\n'), '## R\n');
    assert.equal(withRulesAbove('Own.', '## R\n'), 'Own.\n## R\n');
    assert.equal(withRulesAbove('Own.\n', '## R\n'), 'Own.\n## R\n');
    assert.equal(withRulesAbove('Own.\n## R\n', '## R\n'), undefined);
    assert.equal(withRulesAbove('Own.\n', ''), undefined);
  });
});
