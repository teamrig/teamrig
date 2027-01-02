import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { formatConfig } from '../config/load.ts';
import { CONFIG_MIGRATIONS, type ConfigFormat } from '../config/migrate.ts';
import { CONFIG_VERSION } from '../config/types.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { NO_OWNER_PROOF, unprovedOwnerProof, type OwnerProofAdapter } from '../owner-proof/port.ts';
import { readOwnerActs } from '../owner-acts/log.ts';
import { CliHarness, CONFIG_PATH, TEAM, TEAM_HOME, type RunOptions } from '../testing/cli-harness.ts';
import { fakeOwnerProof, ownerProofWorld, type OwnerProofWorld } from '../testing/fake-owner-proof.ts';
import { NO_SESSION_HOST } from '../testing/host.ts';
import { SUB_TEAMS, teamConfigOf, treeHarness } from '../testing/team-tree.ts';
import { configSchemaPathOf } from './commands/config.ts';
import type { SelfLocation } from './runtime.ts';
import { EXIT } from './runtime.ts';

const SELF: SelfLocation = { node: 'node', script: join('/', 'opt', 'teamrig', 'dist', 'cli', 'main.js'), execArgv: [] };
const SCHEMA_TEXT = await readFile(new URL('../../plugins/teamrig/config.schema.json', import.meta.url), 'utf8');
const CURRENT_TEAM: JsonRecord = { ...TEAM, configVersion: CONFIG_VERSION, messages: { maxLines: 12 } };
const AS_LEAD = { self: SELF, env: { TEAMRIG_SESSION: 'lead' } };
/** The lead on Windows, whose adapter can make a key. */
const AS_LEAD_READY: RunOptions = { ...AS_LEAD, platform: 'win32', ownerProof: () => fakeOwnerProof(ownerProofWorld()) };

async function teamWithSchema(config: JsonRecord = CURRENT_TEAM): Promise<CliHarness> {
  const kit = new CliHarness(config);
  await kit.files.write(configSchemaPathOf(SELF.script), SCHEMA_TEXT);
  return kit;
}

async function fileOf(kit: CliHarness): Promise<JsonRecord> {
  const parsed: unknown = JSON.parse((await kit.files.read(CONFIG_PATH)) ?? '');
  assert.ok(isRecord(parsed));
  return parsed;
}

describe('config set', () => {
  it('shows the change without --yes and writes nothing', async () => {
    const kit = await teamWithSchema();
    const result = await kit.run(['config', 'set', 'messages.maxLines', '20'], AS_LEAD);
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(result.stdout, ['PREVIEW set messages.maxLines 12 -> 20; nothing written (add --yes to write)']);
    assert.deepEqual((await fileOf(kit))['messages'], { maxLines: 12 });
  });

  it('writes the value by the key type with --yes, keeping every other key and the old file', async () => {
    const kit = await teamWithSchema();
    const result = await kit.run(['config', 'set', 'register.verifyGate', 'warn', '--yes'], AS_LEAD);
    assert.equal(result.code, EXIT.ok);
    assert.match(result.stdout[0] ?? '', /^SET register\.verifyGate \(unset: default "refuse"\) -> "warn"; the old config is at .*config\.set\.json$/);
    const file = await fileOf(kit);
    assert.deepEqual([file['register'], file['messages'], file['sessions']], [{ verifyGate: 'warn' }, { maxLines: 12 }, TEAM['sessions']]);
    const typed = await kit.run(['config', 'set', 'messages.coldAfterMinutes', '0', '--yes'], AS_LEAD);
    assert.equal(typed.code, EXIT.ok);
    assert.deepEqual((await fileOf(kit))['messages'], { maxLines: 12, coldAfterMinutes: 0 });
  });

  it('removes a key with --unset, so it reads its default', async () => {
    const kit = await teamWithSchema();
    const result = await kit.run(['config', 'set', 'messages.maxLines', '--unset', '--yes'], AS_LEAD);
    assert.equal(result.code, EXIT.ok);
    assert.match(result.stdout[0] ?? '', /^SET messages\.maxLines 12 -> \(unset: default 10\); the old config is at /);
    assert.equal((await fileOf(kit))['messages'], undefined);
  });

  it('writes nothing when the key already holds the value', async () => {
    const kit = await teamWithSchema();
    const before = await kit.files.read(CONFIG_PATH);
    const result = await kit.run(['config', 'set', 'messages.maxLines', '12', '--yes'], AS_LEAD);
    assert.deepEqual([result.code, result.stdout], [EXIT.ok, ['UNCHANGED messages.maxLines 12']]);
    assert.equal(await kit.files.read(CONFIG_PATH), before);
  });

  it('lets a set fix the only problem in the config, and refuses one that leaves another', async () => {
    const broken = { ...CURRENT_TEAM, messages: { maxLines: 'many' } };
    const fixed = await (await teamWithSchema(broken)).run(['config', 'set', 'messages.maxLines', '15', '--yes'], AS_LEAD);
    assert.equal(fixed.code, EXIT.ok);
    const elsewhere = await (await teamWithSchema(broken)).run(['config', 'set', 'messages.coldAfterMinutes', '5', '--yes'], AS_LEAD);
    assert.equal(elsewhere.code, EXIT.refused);
    assert.match(elsewhere.stdout[0] ?? '', /nothing written: messages\.maxLines: /);
  });

  it('refuses anyone but the lead', async () => {
    const result = await (await teamWithSchema()).run(['config', 'set', 'messages.maxLines', '20', '--yes'], { self: SELF, env: { TEAMRIG_SESSION: 'alpha' } });
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout[0] ?? '', /only the lead \(.*\) changes the team config$/);
  });

  it('sets what a project is called on a root team, and refuses an accent outside the palette (T8088)', async () => {
    const kit = await teamWithSchema();
    const named = await kit.run(['config', 'set', 'about.name', 'Web shop', '--yes'], AS_LEAD);
    assert.equal(named.code, EXIT.ok, named.stdout.join('\n'));
    assert.deepEqual((await fileOf(kit))['about'], { name: 'Web shop' });
    const red = await kit.run(['config', 'set', 'about.accent', 'red', '--yes'], AS_LEAD);
    assert.equal(red.code, EXIT.refused);
    assert.deepEqual((await fileOf(kit))['about'], { name: 'Web shop' });
  });

  it('refuses about on a team under another, naming the root and not the parent, and lets --unset clear it (T8088)', async () => {
    const kit = await treeHarness();
    await kit.files.write(configSchemaPathOf(SELF.script), SCHEMA_TEXT);
    const asUiLead: RunOptions = { self: SELF, env: { TEAMRIG_TEAM: 'ui', TEAMRIG_SESSION: 'lead' } };
    const ui = { ...SUB_TEAMS['ui'], configVersion: CONFIG_VERSION };
    await kit.files.write(teamConfigOf('ui'), formatConfig(ui));
    for (const yes of [[], ['--yes']]) {
      const refused = await kit.run(['config', 'set', 'about.name', 'Screens', ...yes], asUiLead);
      assert.equal(refused.code, EXIT.refused);
      assert.match(refused.stdout[0] ?? '', /about\.name is set only on a root team, and ui is not one: the lead of its root team app sets it there$/);
    }
    assert.equal(await kit.files.read(teamConfigOf('ui')), formatConfig(ui));
    await kit.files.write(teamConfigOf('ui'), formatConfig({ ...ui, about: { name: 'Screens' } }));
    const cleared = await kit.run(['config', 'set', 'about.name', '--unset', '--yes'], asUiLead);
    assert.equal(cleared.code, EXIT.ok, cleared.stdout.join('\n'));
    assert.equal(await kit.files.read(teamConfigOf('ui')), formatConfig(ui));
  });

  it('names the parent where the root of a team cannot be told (T8088)', async () => {
    const kit = await treeHarness();
    await kit.files.write(configSchemaPathOf(SELF.script), SCHEMA_TEXT);
    await kit.files.write(teamConfigOf('ui'), formatConfig({ ...SUB_TEAMS['ui'], configVersion: CONFIG_VERSION, team: { id: 'ui', parent: 'gone' } }));
    const refused = await kit.run(['config', 'set', 'about.group', 'Shops', '--yes'], { self: SELF, env: { TEAMRIG_TEAM: 'ui', TEAMRIG_SESSION: 'lead' } });
    assert.equal(refused.code, EXIT.refused);
    assert.match(refused.stdout[0] ?? '', /the lead of the root above its parent gone sets it there$/);
  });

  it('refuses an owner-gated key, a roster key, a group and an unknown key', async () => {
    const kit = await teamWithSchema();
    const cases: readonly (readonly [readonly string[], RegExp])[] = [
      [['budget.targetPct', '90'], /budget\.targetPct is read-only: owner gate: budget; only the owner changes it: in your own editor, set budget\.targetPct in .*config\.json, then run teamrig config validate; or enrol an owner key once \(teamrig owner enrol --adapter [a-z-]+ --yes\), then run teamrig config set budget\.targetPct 90, both in your own terminal$/],
      [['dbWriteGuard.writes', 'allow'], /dbWriteGuard\.writes is read-only: owner gate: permissions; only the owner changes it: .*teamrig config set dbWriteGuard\.writes allow, both in/],
      // A structure is never config set's to write, so no such line is named.
      [['dbWriteGuard.programs', '[]'], /dbWriteGuard\.programs is read-only: owner gate: permissions; only the owner changes it: in your own editor, set dbWriteGuard\.programs in [^;]*, then run teamrig config validate$/],
      // A session that could set it could loosen its own next start (T6012).
      [['open.restriction.sandbox', 'none'], /open\.restriction\.sandbox is read-only: owner gate: permissions; only the owner changes it: /],
      [['sessions', 'lead,alpha'], /sessions is read-only: the roster: [^;]*$/],
      [['messages', '3'], /messages holds 2 keys; set one: messages\.maxLines, messages\.coldAfterMinutes$/],
      [['message', '3'], /the config has no key message; teamrig config get lists them$/],
    ];
    for (const [words, refusal] of cases) {
      const result = await kit.run(['config', 'set', ...words, '--yes'], AS_LEAD_READY);
      assert.equal(result.code, EXIT.refused, words.join(' '));
      assert.match(result.stdout[0] ?? '', refusal);
    }
  });

  it('names the step of the owner for --unset, for a value a shell would split, and where no adapter makes a key', async () => {
    const kit = await teamWithSchema();
    const refusal = async (words: readonly string[], options: RunOptions = AS_LEAD_READY): Promise<string> => {
      const result = await kit.run(['config', 'set', ...words, '--yes'], options);
      assert.equal(result.code, EXIT.refused, words.join(' '));
      return result.stdout[0] ?? '';
    };
    const unset = await refusal(['open.headroom.maxTabs', '--unset']);
    assert.match(unset, /owner gate: resource changes; .*remove open\.headroom\.maxTabs from .*teamrig config set open\.headroom\.maxTabs --unset, both in/);
    for (const value of ['a b', '$(x)', 'a;b', '["a"]']) {
      const line = await refusal(['refresh.endCommand', value]);
      assert.ok(!line.includes(`refresh.endCommand ${value}`), line);
    }
    const noAdapter = await refusal(['budget.targetPct', '90'], { ...AS_LEAD_READY, platform: 'aix' });
    assert.match(noAdapter, /then run teamrig config validate$/);
  });

  it('names the enrol only where the adapter can make a key, now or after the fix it names', async () => {
    const kit = await teamWithSchema();
    const refusal = async (options: RunOptions): Promise<string> => (await kit.run(['config', 'set', 'budget.targetPct', '90', '--yes'], options)).stdout[0] ?? '';
    for (const platform of ['darwin', 'linux'] as const) {
      assert.match(await refusal({ ...AS_LEAD, platform, ownerProof: unprovedOwnerProof }), /then run teamrig config validate$/, platform);
    }
    const mendable: OwnerProofAdapter = { ...fakeOwnerProof(ownerProofWorld()), readiness: () => Promise.resolve({ kind: 'unavailable', why: 'it is not set up', fix: 'set it up' }) };
    assert.match(await refusal({ ...AS_LEAD_READY, ownerProof: () => mendable }), /config validate; or set it up, then enrol an owner key once \(teamrig owner enrol --adapter windows-hello --yes\), then run teamrig config set budget\.targetPct 90, both in your own terminal$/);
  });

  it('lets the lead name the GitHub watcher, one of the sessions, and refuses a name not on the roster', async () => {
    const kit = await teamWithSchema();
    const named = await kit.run(['config', 'set', 'github.watcher', 'bravo', '--yes'], AS_LEAD);
    assert.equal(named.code, EXIT.ok, named.stdout.join('\n'));
    const github = (await fileOf(kit))['github'];
    assert.equal(isRecord(github) ? github['watcher'] : undefined, 'bravo');
    const before = await kit.files.read(CONFIG_PATH);
    const stranger = await kit.run(['config', 'set', 'github.watcher', 'zulu', '--yes'], AS_LEAD);
    assert.notEqual(stranger.code, EXIT.ok);
    assert.match(stranger.stdout.join('\n'), /github\.watcher.*"zulu" is not one of the sessions/);
    assert.equal(await kit.files.read(CONFIG_PATH), before);
  });

  it('sets the automatic restart to true, false or lead, and refuses any other word (#3426)', async () => {
    const kit = await teamWithSchema();
    for (const [word, value] of [['true', true], ['lead', 'lead'], ['false', false]] as const) {
      const result = await kit.run(['config', 'set', 'refresh.autoRestart', word, '--yes'], AS_LEAD);
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      const refresh = (await fileOf(kit))['refresh'];
      assert.equal(isRecord(refresh) ? refresh['autoRestart'] : undefined, value, word);
    }
    const before = await kit.files.read(CONFIG_PATH);
    const members = await kit.run(['config', 'set', 'refresh.autoRestart', 'members', '--yes'], AS_LEAD);
    assert.equal(members.code, EXIT.refused);
    assert.match(members.stdout[0] ?? '', /refresh\.autoRestart takes one of true, false, "lead", not "members"$/);
    assert.equal(await kit.files.read(CONFIG_PATH), before);
  });

  it('refuses a value the key does not take, naming what it takes', async () => {
    const kit = await teamWithSchema();
    const result = await kit.run(['config', 'set', 'messages.maxLines', '99', '--yes'], AS_LEAD);
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout[0] ?? '', /messages\.maxLines takes 3 to 50, not 99$/);
  });

  it('refuses an older config until it is updated, naming the step to type', async () => {
    const renamed: ConfigFormat = {
      version: CONFIG_VERSION + 1,
      migrations: [...CONFIG_MIGRATIONS, { from: CONFIG_VERSION, firstRelease: '9.0.0', apply: (config) => ({ config, changes: ['nothing'] }) }],
    };
    const result = await (await teamWithSchema()).run(['config', 'set', 'messages.maxLines', '20', '--yes'], { ...AS_LEAD, configFormat: renamed });
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout[0] ?? '', /an older layout, so a setting cannot change until it is updated; to update it, with a backup kept first, type: \/teamrig steps run config-format --yes$/);
  });

  it('needs a key and a value, or --unset alone', async () => {
    const kit = await teamWithSchema();
    for (const words of [[], ['messages.maxLines'], ['messages.maxLines', '3', '--unset'], ['messages.maxLines', '3', '4']]) {
      assert.equal((await kit.run(['config', 'set', ...words], AS_LEAD)).code, EXIT.usage, words.join(' '));
    }
  });
});

/** A team whose owner enrolled a key with the fake adapter, the world answering its prompts (T5900 S4). */
async function provedTeam(world: OwnerProofWorld, adapter: OwnerProofAdapter = fakeOwnerProof(world)): Promise<{ kit: CliHarness; options: RunOptions }> {
  const enrolled = await adapter.enrol('teamrig-owner');
  if (enrolled.kind !== 'enrolled') throw new Error(`not enrolled: ${enrolled.kind}`);
  world.prompts.length = 0;
  const kit = await teamWithSchema({ ...CURRENT_TEAM, budget: { targetPct: 95 }, owner: { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins: [{ ...enrolled.key }] } } });
  return { kit, options: { self: SELF, env: {}, ownerProof: (id) => (id === 'windows-hello' ? adapter : NO_OWNER_PROOF) } };
}

function budgetOf(file: JsonRecord): unknown {
  const budget = file['budget'];
  return isRecord(budget) ? budget['targetPct'] : undefined;
}

describe("config set of an owner-gated key with the owner's proof (T5900 S4)", () => {
  it("writes the key after one gesture of the owner's key, showing the act signed on stderr", async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world);
    const result = await kit.run(['config', 'set', 'budget.targetPct', '90', '--yes'], options);
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.match(result.stdout[0] ?? '', /^SET budget\.targetPct 95 -> 90, signed by the owner's key; the old config is at .*config\.set\.json$/);
    assert.equal(world.prompts.length, 1);
    assert.ok(result.stderr.includes("the owner's key is asked to sign: teamrig config set budget.targetPct 90"), result.stderr.join('\n'));
    assert.equal(budgetOf(await fileOf(kit)), 90);
    const acts = readOwnerActs(kit.files.get(join(TEAM_HOME, 'state', 'owner-acts.jsonl')) ?? '');
    assert.deepEqual(acts.map((entry) => (entry.kind === 'act' ? entry.line.act : entry.why)), [['config', 'set', 'budget.targetPct', '90']], 'the signed act is kept for a later reader (T7521)');
  });

  it('signs --unset as the act, and previews without --yes asking no gesture, even in an agent run', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world);
    const preview = await kit.run(['config', 'set', 'budget.targetPct', '80'], { ...options, env: { CLAUDECODE: '1' } });
    assert.deepEqual([preview.code, preview.stdout], [EXIT.ok, ["PREVIEW set budget.targetPct 95 -> 80; nothing written (add --yes: the owner's key signs it)"]]);
    assert.deepEqual(world.prompts, []);
    const unset = await kit.run(['config', 'set', 'budget.targetPct', '--unset', '--yes'], options);
    assert.equal(unset.code, EXIT.ok, unset.stdout.join('\n'));
    assert.ok(unset.stderr.includes("the owner's key is asked to sign: teamrig config set budget.targetPct --unset"));
    assert.equal(budgetOf(await fileOf(kit)), undefined);
  });

  it('writes nothing on a declined gesture, a turned-down proof or an agent run', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world);
    const before = await kit.files.read(CONFIG_PATH);
    world.gesture = 'decline';
    const declined = await kit.run(['config', 'set', 'budget.targetPct', '90', '--yes'], options);
    assert.equal(declined.code, EXIT.refused);
    assert.match(declined.stdout[0] ?? '', /the owner declined the proof at the prompt; budget\.targetPct is unchanged$/);
    world.gesture = 'approve';
    world.ready = false;
    const down = await kit.run(['config', 'set', 'budget.targetPct', '90', '--yes'], options);
    assert.equal(down.code, EXIT.refused);
    assert.match(down.stdout[0] ?? '', /the owner proof is turned down: .*; budget\.targetPct is unchanged$/);
    world.ready = true;
    world.prompts.length = 0;
    const agent = await kit.run(['config', 'set', 'budget.targetPct', '90', '--yes'], { ...options, env: { CLAUDECODE: '1' } });
    assert.equal(agent.code, EXIT.refused);
    assert.match(agent.stdout[0] ?? '', /budget\.targetPct is an owner gate, so teamrig config set of it is refused where an agent runs it \(CLAUDECODE is set: .*the owner types it in their own terminal: teamrig config set budget\.targetPct 90$/);
    const untold = await kit.run(['config', 'set', 'budget.targetPct', '90', '--yes'], { ...options, host: NO_SESSION_HOST });
    assert.equal(untold.code, EXIT.refused);
    assert.deepEqual(world.prompts, []);
    assert.equal(await kit.files.read(CONFIG_PATH), before);
  });

  it('refuses a gated key as turned down, never read-only as if off, once a recorded enrolment lost its pins (T6042)', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world);
    const seen = await kit.run(['config', 'set', 'budget.targetPct', '90'], options);
    assert.equal(seen.code, EXIT.ok, 'the read that sees the pin records the enrolment');
    await kit.files.write(CONFIG_PATH, JSON.stringify({ ...CURRENT_TEAM, budget: { targetPct: 95 }, owner: { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins: [] } } }));
    const before = await kit.files.read(CONFIG_PATH);
    const emptied = await kit.run(['config', 'set', 'budget.targetPct', '90', '--yes'], options);
    assert.equal(emptied.code, EXIT.refused);
    assert.match(emptied.stdout[0] ?? '', /the owner proof is turned down: a key was enrolled but owner\.proof\.pins holds none now; budget\.targetPct is unchanged$/);
    assert.deepEqual(world.prompts, []);
    assert.equal(await kit.files.read(CONFIG_PATH), before);
  });

  it('keeps a gated structure read-only', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world);
    const structure = await kit.run(['config', 'set', 'priorities.allocation', '{}', '--yes'], options);
    assert.equal(structure.code, EXIT.refused);
    assert.match(structure.stdout[0] ?? '', /^REFUSED priorities\.allocation is read-only: owner gate: budget; only the owner changes it: [^;]*, then run teamrig config validate$/);
    assert.deepEqual(world.prompts, []);
  });

  it("signs a value set before the key as it stands, writing nothing, then holds it unchanged with no gesture (T7521)", async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world);
    const before = await kit.files.read(CONFIG_PATH);
    const preview = await kit.run(['config', 'set', 'budget.targetPct', '95'], options);
    assert.deepEqual(
      [preview.code, preview.stdout],
      [EXIT.ok, ["PREVIEW sign budget.targetPct 95 as it stands, which no act the owner's key signed set; nothing written (add --yes: the owner's key signs it)"]],
    );
    assert.deepEqual(world.prompts, []);

    const signed = await kit.run(['config', 'set', 'budget.targetPct', '95', '--yes'], options);
    assert.deepEqual([signed.code, signed.stdout], [EXIT.ok, ["SIGNED budget.targetPct 95 as it stands, by the owner's key; the config is unchanged"]]);
    assert.equal(world.prompts.length, 1);
    assert.equal(await kit.files.read(CONFIG_PATH), before, 'no write, no backup');
    const acts = readOwnerActs(kit.files.get(join(TEAM_HOME, 'state', 'owner-acts.jsonl')) ?? '');
    assert.deepEqual(acts.map((entry) => (entry.kind === 'act' ? entry.line.act : entry.why)), [['config', 'set', 'budget.targetPct', '95']]);

    const again = await kit.run(['config', 'set', 'budget.targetPct', '95', '--yes'], options);
    assert.deepEqual([again.code, again.stdout], [EXIT.ok, ['UNCHANGED budget.targetPct 95']]);
    assert.equal(world.prompts.length, 1, 'a signed value asks no gesture');
  });

  it('signs a key back at its default as it stands once the act that unset it is gone from the log (T7521)', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world);
    const log = join(TEAM_HOME, 'state', 'owner-acts.jsonl');
    const unset = ['config', 'set', 'budget.targetPct', '--unset', '--yes'];
    assert.equal((await kit.run(['config', 'set', 'budget.targetPct', '90', '--yes'], options)).code, EXIT.ok);
    const beforeUnset = kit.files.get(log) ?? '';
    kit.clock.advance(60_000);
    assert.equal((await kit.run(unset, options)).code, EXIT.ok);
    assert.match((await kit.run(unset, options)).stdout[0] ?? '', /^UNCHANGED budget\.targetPct /);
    assert.equal(world.prompts.length, 2);

    await kit.files.write(log, beforeUnset);
    kit.clock.advance(60_000);
    const signed = await kit.run(unset, options);
    assert.equal(signed.code, EXIT.ok, signed.stdout.join('\n'));
    assert.match(signed.stdout[0] ?? '', /^SIGNED budget\.targetPct .* as it stands, by the owner's key; the config is unchanged$/);
    assert.match((await kit.run(unset, options)).stdout[0] ?? '', /^UNCHANGED budget\.targetPct /);
    assert.equal(world.prompts.length, 3);
  });

  it('refuses the write when the key changed while the gesture waited, keeping that change', async () => {
    const world = ownerProofWorld();
    let kit: CliHarness | undefined;
    const adapter = fakeOwnerProof(world);
    const racing: OwnerProofAdapter = {
      ...adapter,
      sign: async (keyId, digestHex) => {
        if (kit !== undefined) {
          const file = await fileOf(kit);
          await kit.files.write(CONFIG_PATH, JSON.stringify({ ...file, budget: { targetPct: 70 } }));
        }
        return adapter.sign(keyId, digestHex);
      },
    };
    const proved = await provedTeam(world, racing);
    kit = proved.kit;
    const result = await kit.run(['config', 'set', 'budget.targetPct', '90', '--yes'], proved.options);
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout[0] ?? '', /budget\.targetPct changed while the owner's key was asked \(now 70\); nothing written, run config set again$/);
    assert.equal(budgetOf(await fileOf(kit)), 70);
  });
});
