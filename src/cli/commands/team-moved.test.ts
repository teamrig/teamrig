import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatConfig } from '../../config/load.ts';
import { isRecord, type JsonRecord } from '../../core/guards.ts';
import { settingsWriteRefusal } from '../../core/settings-writers.ts';
import type { CliHarness, CliResult } from '../../testing/cli-harness.ts';
import { fakeOwnerProof, ownerProofWorld, type OwnerProofWorld } from '../../testing/fake-owner-proof.ts';
import { provedTreeHarness, SUB_TEAMS, teamConfigOf, treeHarness, type ProvedTree } from '../../testing/team-tree.ts';
import { EXIT } from '../runtime.ts';
import { withMoved, withoutMoved } from '../../setup/team-moved.ts';
import { teamMovedAct, teamUnmoveAct } from './team-moved.ts';

const ADD_TO_OPS = ['add', '--title', 'x', '--description', 'what and why', '--priority', 'p2', '--session', 'lead', '--team', 'ops'];

function teamOf(kit: CliHarness, verb: 'moved' | 'unmove', argv: readonly string[], env: Record<string, string> = {}): Promise<CliResult> {
  return kit.run(['team', verb, ...argv], { env });
}

async function configOf(kit: CliHarness, team: string): Promise<unknown> {
  return JSON.parse((await kit.files.read(teamConfigOf(team))) ?? 'null');
}

describe('team moved (T6037)', () => {
  it('prints the freeze and writes nothing without --yes', async () => {
    const kit = await treeHarness();
    const before = await kit.files.read(teamConfigOf('ops'));
    const result = await teamOf(kit, 'moved', ['ops', '--to', 'office-pc', '--session', 'lead']);
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual(result.stdout, ['DRY RUN nothing is written', 'MOVED team ops is frozen here, moved to office-pc: its writes are refused, its files stay for a rollback']);
    assert.equal(await kit.files.read(teamConfigOf('ops')), before);
  });

  it("writes team.moved with --yes outside an agent, then refuses the team's writes", async () => {
    const kit = await treeHarness();
    const result = await teamOf(kit, 'moved', ['ops', '--to', 'office-pc', '--yes', '--session', 'lead']);
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual(await configOf(kit, 'ops'), { ...SUB_TEAMS['ops'], team: { id: 'ops', parent: 'app', moved: { to: 'office-pc', at: '2030-01-08T10:00:00.000Z' } } });
    assert.ok(result.stdout.some((line) => line.startsWith(`WROTE ${teamConfigOf('ops')}: team ops moved to office-pc on 2030-01-08 10:00 UTC (old copy: `)), result.stdout.join('\n'));
    const added = await kit.run(ADD_TO_OPS);
    assert.equal(added.code, EXIT.refused);
    assert.match(added.stdout[0] ?? '', /^REFUSED team ops moved to office-pc on 2030-01-08 10:00 UTC: it is frozen here/);
  });

  it('names the mark it replaces when the team was marked before', async () => {
    const kit = await treeHarness();
    await teamOf(kit, 'moved', ['ops', '--to', 'office-pc', '--yes', '--session', 'lead']);
    const again = await teamOf(kit, 'moved', ['ops', '--to', 'laptop', '--session', 'lead']);
    assert.equal(again.code, EXIT.ok, again.stdout.join('\n'));
    assert.equal(again.stdout[1], 'MOVED team ops was marked moved to office-pc on 2030-01-08 10:00 UTC; the mark now names laptop');
  });

  it("refuses --yes where an agent runs it, and writes nothing", async () => {
    const kit = await treeHarness();
    const before = await kit.files.read(teamConfigOf('ops'));
    const result = await teamOf(kit, 'moved', ['ops', '--to', 'office-pc', '--yes', '--session', 'lead'], { CLAUDECODE: '1' });
    assert.deepEqual([result.code, result.stdout], [EXIT.refused, [`REFUSED ${settingsWriteRefusal('team moved', 'CLAUDECODE')}`]]);
    assert.equal(await kit.files.read(teamConfigOf('ops')), before);
  });

  it('refuses a missing or malformed --to, a team with teams below, one outside the caller and a caller who is not the lead', async () => {
    const kit = await treeHarness();
    assert.equal((await teamOf(kit, 'moved', ['ops', '--session', 'lead'])).code, EXIT.usage);
    const bad = await teamOf(kit, 'moved', ['ops', '--to', 'two words', '--session', 'lead']);
    assert.equal(bad.code, EXIT.usage);
    assert.match(bad.stderr.join('\n'), /--to two words is no machine name/);
    const web = await teamOf(kit, 'moved', ['web', '--to', 'office-pc', '--session', 'lead']);
    assert.deepEqual(web.stdout, ['REFUSED team web has teams below it (ui); mark each of them first, so no team below a frozen one still works']);
    const sibling = await teamOf(kit, 'moved', ['web', '--to', 'office-pc', '--session', 'lead'], { TEAMRIG_TEAM: 'ops' });
    assert.deepEqual(sibling.stdout, ['REFUSED team web is neither team ops nor below it; its own lead or a lead above it marks a team moved']);
    const worker = await teamOf(kit, 'moved', ['ops', '--to', 'office-pc', '--session', 'alpha']);
    assert.equal(worker.code, EXIT.refused);
    assert.match(worker.stdout.join('\n'), /only the lead .* marks a team moved/);
  });
});

describe('team unmove (T6037)', () => {
  async function movedTree(): Promise<CliHarness> {
    const kit = await treeHarness();
    await kit.files.write(teamConfigOf('ops'), formatConfig({ ...SUB_TEAMS['ops'], team: { id: 'ops', parent: 'app', moved: { to: 'office-pc', at: '2030-01-08T09:00:00.000Z' } } }));
    return kit;
  }

  it('prints the thaw without --yes, then drops the mark with it and the team writes again', async () => {
    const kit = await movedTree();
    const dry = await teamOf(kit, 'unmove', ['ops', '--session', 'lead']);
    assert.deepEqual(dry.stdout, ['DRY RUN nothing is written', 'UNMOVE team ops, moved to office-pc on 2030-01-08 09:00 UTC, takes writes here again']);
    assert.equal((await kit.run(ADD_TO_OPS)).code, EXIT.refused);
    const result = await teamOf(kit, 'unmove', ['ops', '--yes', '--session', 'lead']);
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual(await configOf(kit, 'ops'), SUB_TEAMS['ops']);
    assert.equal((await kit.run(ADD_TO_OPS)).code, EXIT.ok);
  });

  it("runs from the frozen team itself, whose other writes are refused", async () => {
    const kit = await movedTree();
    const result = await teamOf(kit, 'unmove', ['ops', '--yes', '--session', 'lead'], { TEAMRIG_TEAM: 'ops' });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
  });

  it('refuses a team not marked moved, and --yes where an agent runs it', async () => {
    const kit = await treeHarness();
    assert.deepEqual((await teamOf(kit, 'unmove', ['ops', '--session', 'lead'])).stdout, ['REFUSED team ops is not marked moved; there is nothing to thaw']);
    const moved = await movedTree();
    const agent = await teamOf(moved, 'unmove', ['ops', '--yes', '--session', 'lead'], { CLAUDECODE: '1' });
    assert.deepEqual(agent.stdout, [`REFUSED ${settingsWriteRefusal('team unmove', 'CLAUDECODE')}`]);
  });
});

const OPS_MOVED: JsonRecord = { ...SUB_TEAMS['ops'], team: { id: 'ops', parent: 'app', moved: { to: 'office-pc', at: '2030-01-08T09:00:00.000Z' } } };

/** The tree with the owner's key enrolled in each team `keyed` names, the enrolment's prompt cleared. */
async function provedOf(world: OwnerProofWorld, keyed: readonly string[], config: { readonly ops?: JsonRecord } = {}): Promise<ProvedTree> {
  const proved = await provedTreeHarness(fakeOwnerProof(world), keyed, config);
  world.prompts.length = 0;
  return proved;
}

describe("team moved and unmove with an owner key enrolled: the key signs the write (T7436)", () => {
  it("marks the team moved after one gesture of the owner's key, showing the act signed", async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedOf(world,['ops']);
    const result = await kit.run(['team', 'moved', 'ops', '--to', 'office-pc', '--yes', '--session', 'lead'], options);
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.equal(world.prompts.length, 1);
    assert.ok(result.stderr.includes("the owner's key is asked to sign: teamrig team moved ops --to office-pc"), result.stderr.join('\n'));
    assert.ok(result.stdout.some((line) => line.startsWith(`WROTE ${teamConfigOf('ops')}: team ops moved to office-pc on 2030-01-08 10:00 UTC, signed by the owner's key (old copy: `)), result.stdout.join('\n'));
  });

  it("thaws the team after the owner's key signs the unmove", async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedOf(world,['ops'], { ops: OPS_MOVED });
    const result = await kit.run(['team', 'unmove', 'ops', '--yes', '--session', 'lead'], options);
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.ok(result.stderr.includes("the owner's key is asked to sign: teamrig team unmove ops"), result.stderr.join('\n'));
    assert.ok(result.stdout.some((line) => line.startsWith(`WROTE ${teamConfigOf('ops')}: team ops is no longer marked moved, signed by the owner's key (old copy: `)), result.stdout.join('\n'));
    const config = await configOf(kit, 'ops');
    assert.ok(isRecord(config));
    assert.deepEqual(config['team'], { id: 'ops', parent: 'app' });
  });

  it("asks the caller's key where the marked team enrolled none, so a key above holds the teams below", async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedOf(world,['app']);
    const result = await kit.run(['team', 'moved', 'ops', '--to', 'office-pc', '--yes', '--session', 'lead'], options);
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.equal(world.prompts.length, 1);
    world.gesture = 'decline';
    const refused = await kit.run(['team', 'unmove', 'ops', '--yes', '--session', 'lead'], options);
    assert.equal(refused.code, EXIT.refused);
    assert.match(refused.stdout.join('\n'), /the owner declined the proof at the prompt; team ops is unchanged$/);
  });

  it('asks nothing on a dry run, and refuses a declined gesture and a turned-down proof, writing nothing', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedOf(world,['ops']);
    const before = await kit.files.read(teamConfigOf('ops'));
    assert.equal((await kit.run(['team', 'moved', 'ops', '--to', 'office-pc', '--session', 'lead'], options)).code, EXIT.ok);
    assert.deepEqual(world.prompts, []);
    world.gesture = 'decline';
    const declined = await kit.run(['team', 'moved', 'ops', '--to', 'office-pc', '--yes', '--session', 'lead'], options);
    assert.equal(declined.code, EXIT.refused);
    assert.match(declined.stdout.join('\n'), /the owner declined the proof at the prompt; team ops is unchanged$/);
    world.gesture = 'approve';
    world.ready = false;
    const down = await kit.run(['team', 'moved', 'ops', '--to', 'office-pc', '--yes', '--session', 'lead'], options);
    assert.equal(down.code, EXIT.refused);
    assert.match(down.stdout.join('\n'), /the owner proof is turned down: .*; team ops is unchanged$/);
    assert.equal(await kit.files.read(teamConfigOf('ops')), before);
  });
});

describe('teamMovedAct and teamUnmoveAct', () => {
  it('name the team and the machine, --yes left out', () => {
    assert.deepEqual(teamMovedAct('ops', 'office-pc'), ['team', 'moved', 'ops', '--to', 'office-pc']);
    assert.deepEqual(teamUnmoveAct('ops'), ['team', 'unmove', 'ops']);
  });
});

describe('withMoved, withoutMoved', () => {
  const moved = { to: 'office-pc', at: '2030-01-08T09:00:00.000Z' };

  it('adds a team section naming the team to a config with none, and keeps one that is there', () => {
    assert.deepEqual(withMoved({ sessions: ['a'] }, 'app', moved), { sessions: ['a'], team: { id: 'app', moved } });
    assert.deepEqual(withMoved({ team: { id: 'ops', parent: 'app' } }, 'ops', moved), { team: { id: 'ops', parent: 'app', moved } });
  });

  it('drops only the mark, and reads no mark as nothing to drop', () => {
    assert.deepEqual(withoutMoved({ team: { id: 'ops', parent: 'app', moved } }), { team: { id: 'ops', parent: 'app' } });
    assert.equal(withoutMoved({ team: { id: 'ops' } }), undefined);
    assert.equal(withoutMoved({ sessions: [] }), undefined);
  });
});
