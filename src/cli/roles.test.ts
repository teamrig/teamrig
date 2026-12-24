import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { readOwnerActs } from '../owner-acts/log.ts';
import { NO_OWNER_PROOF, type OwnerProofAdapter } from '../owner-proof/port.ts';
import { SERVICE_COMMAND_REACH } from '../permissions/service-commands.ts';
import { CliHarness, CONFIG_PATH, TEAM_HOME, USER_HOME, type CliResult, type RunOptions } from '../testing/cli-harness.ts';
import { fakeOwnerProof, ownerProofWorld, type OwnerProofWorld } from '../testing/fake-owner-proof.ts';
import { ok } from '../testing/hired-team.ts';
import { OFF_NOTE, rolesGrantAct, rolesRevokeAct } from './commands/roles.ts';
import { EXIT } from './runtime.ts';

const TEAM: JsonRecord = { sessions: ['lead', 'alpha', 'bravo'], roles: { lead: 'lead' } };

function rolesOf(kit: CliHarness): unknown {
  const text = kit.files.get(CONFIG_PATH);
  const config: unknown = text === undefined ? undefined : JSON.parse(text);
  assert.ok(isRecord(config));
  return config['serviceRoles'];
}

/** The person's own host settings, where `automode install` puts the team's lines. */
const SETTINGS = join(USER_HOME, '.claude', 'settings.json');

/** The installed code host role line, naming the holders of the roles that write there, as the host's automatic approval reads it. */
function rolesLineOf(kit: CliHarness): string {
  const line = (kit.files.get(SETTINGS) ?? '').split('\n').find((text) => text.includes(' role is held by '));
  assert.ok(line !== undefined, 'the code host role line is installed');
  return line;
}

function refusal(result: CliResult): string {
  assert.equal(result.code, EXIT.refused, result.stdout.join('\n'));
  return result.stdout.join('\n');
}

describe('roles grant, revoke and list', () => {
  it('previews a grant and writes nothing without --yes', async () => {
    const kit = new CliHarness(TEAM);
    const before = kit.files.get(CONFIG_PATH);
    const result = ok(await kit.run(['roles', 'grant', 'github', '--holder', 'alpha', '--commands', 'issue close']));
    assert.deepEqual(result.stdout, [
      'PREVIEW roles grant github: held by alpha; runs issue close; nothing written (add --yes to write)',
      `REACH issue close: ${SERVICE_COMMAND_REACH['issue close']}`,
    ]);
    assert.match(result.stdout.join('\n'), /any issue or pull request of github.repos, an outside author's too/, 'a grant says it reaches pull requests (T2984)');
    assert.equal(kit.files.get(CONFIG_PATH), before);
  });

  it('writes the role with --yes, keeps the old config, adds a holder and lists them', async () => {
    const kit = new CliHarness(TEAM);
    const before = kit.files.get(CONFIG_PATH);
    const result = ok(await kit.run(['roles', 'grant', 'github', '--holder', 'alpha', '--commands', 'issue close', '--yes']));
    assert.match(result.stdout[0] ?? '', /^GRANTED github: held by alpha; runs issue close; the old config is at .*config\.roles-grant\.json$/);
    assert.deepEqual(result.stdout.slice(1), [`REACH issue close: ${SERVICE_COMMAND_REACH['issue close']}`, OFF_NOTE]);
    assert.equal(kit.files.get(join(TEAM_HOME, 'backups', 'config.roles-grant.json')), before);
    assert.deepEqual(rolesOf(kit), { github: { holders: ['alpha'], commands: ['issue close'] } });
    ok(await kit.run(['config', 'validate']));
    ok(await kit.run(['roles', 'grant', 'github', '--holder', 'bravo', '--yes']));
    assert.deepEqual(rolesOf(kit), { github: { holders: ['alpha', 'bravo'], commands: ['issue close'] } });
    assert.deepEqual(ok(await kit.run(['roles', 'list'])).stdout, ['github: held by alpha, bravo; runs issue close']);
  });

  it('loads a version 8 config whose role holds issue comment as issue close, and revokes it (T3169)', async () => {
    const kit = new CliHarness({ ...TEAM, configVersion: 8, serviceRoles: { github: { holders: ['alpha', 'bravo'], commands: ['issue close', 'issue comment'] } } });
    assert.deepEqual(ok(await kit.run(['roles', 'list'])).stdout, ['github: held by alpha, bravo; runs issue close']);
    const one = ok(await kit.run(['roles', 'revoke', 'github', '--holder', 'alpha', '--yes']));
    assert.match(one.stdout.join('\n'), /REVOKED github: held by bravo; runs issue close; the old config is at /);
    assert.deepEqual(rolesOf(kit), { github: { holders: ['bravo'], commands: ['issue close'] } });
  });

  it('revokes one holder, then the whole role, dropping serviceRoles once empty', async () => {
    const kit = new CliHarness({ ...TEAM, serviceRoles: { github: { holders: ['alpha', 'bravo'], commands: ['issue close'] } } });
    const one = ok(await kit.run(['roles', 'revoke', 'github', '--holder', 'alpha', '--yes']));
    assert.match(one.stdout[0] ?? '', /^REVOKED github: held by bravo; runs issue close; the old config is at .*config\.roles-revoke\.json$/);
    assert.deepEqual(rolesOf(kit), { github: { holders: ['bravo'], commands: ['issue close'] } });
    const all = ok(await kit.run(['roles', 'revoke', 'github', '--yes']));
    assert.match(all.stdout[0] ?? '', /^REVOKED github: no role; the old config is at /);
    assert.equal(rolesOf(kit), undefined);
    assert.deepEqual(ok(await kit.run(['roles', 'list'])).stdout, [
      'no service roles; the owner grants one with `teamrig roles grant <role> --holder <id> --commands <a,b> --yes`',
    ]);
  });

  it("rewrites the installed auto mode lines on a revoke, so the host's approval no longer reads the holder as granted (T6672 F1)", async () => {
    const kit = new CliHarness({ ...TEAM, serviceRoles: { github: { holders: ['alpha', 'bravo'], commands: ['issue close'] } } });
    ok(await kit.run(['automode', 'install', '--yes']));
    assert.ok(rolesLineOf(kit).includes('alpha'), rolesLineOf(kit));
    const installed = kit.files.get(SETTINGS);
    const preview = ok(await kit.run(['roles', 'revoke', 'github', '--holder', 'alpha']));
    assert.match(preview.stdout.join('\n'), /\nAUTOMODE with --yes, would rewrite team \S+'s auto mode lines in .*settings\.json:\n {2}REMOVE .*\n {2}ADD /);
    assert.equal(kit.files.get(SETTINGS), installed, 'a preview writes no settings');
    const result = ok(await kit.run(['roles', 'revoke', 'github', '--holder', 'alpha', '--yes']));
    assert.match(result.stdout[1] ?? '', /^REWROTE team \S+'s auto mode lines in .*settings\.json; the old settings file is at /);
    assert.ok(!rolesLineOf(kit).includes('alpha') && rolesLineOf(kit).includes('bravo'), rolesLineOf(kit));
    assert.match(ok(await kit.run(['roles', 'revoke', 'github', '--yes'])).stdout[1] ?? '', /^REWROTE /);
    assert.match(rolesLineOf(kit), / role is held by no session /);
  });

  it('names the install to run where the lines are not in the settings, writing none there', async () => {
    const kit = new CliHarness({ ...TEAM, serviceRoles: { github: { holders: ['alpha'], commands: ['issue close'] } } });
    const result = ok(await kit.run(['roles', 'revoke', 'github', '--yes']));
    assert.match(result.stdout[1] ?? '', /^AUTOMODE team \S+'s auto mode lines are not in .*settings\.json; .*run `teamrig automode install --yes` there$/);
    assert.equal(kit.files.get(SETTINGS), undefined);
  });

  it('keeps the revoke but fails, naming the install to run, when the settings cannot be read', async () => {
    const kit = new CliHarness({ ...TEAM, serviceRoles: { github: { holders: ['alpha'], commands: ['issue close'] } } });
    await kit.files.write(SETTINGS, '{ not json');
    const result = await kit.run(['roles', 'revoke', 'github', '--yes']);
    assert.equal(result.code, EXIT.failed, result.stdout.join('\n'));
    assert.match(result.stdout[1] ?? '', /^NOT REWRITTEN team \S+'s auto mode lines in .*settings\.json: .*; fix that, then run `teamrig automode install --yes`$/);
    assert.equal(rolesOf(kit), undefined, 'the revoke is written all the same');
    assert.equal(kit.files.get(SETTINGS), '{ not json');
  });

  it('refuses a team holder for a command that acts as whoever runs it, writing nothing', async () => {
    const kit = new CliHarness(TEAM);
    const before = kit.files.get(CONFIG_PATH);
    assert.match(refusal(await kit.run(['roles', 'grant', 'github', '--holder', 'team', '--commands', 'issue close', '--yes'])), /name the sessions that hold it/);
    assert.equal(kit.files.get(CONFIG_PATH), before);
  });

  it('refuses an unknown holder, a role that is not there and a bad role name', async () => {
    const kit = new CliHarness(TEAM);
    assert.notEqual((await kit.run(['roles', 'grant', 'github', '--holder', 'zulu', '--commands', 'issue close'])).code, EXIT.ok);
    assert.match(refusal(await kit.run(['roles', 'revoke', 'github'])), /there is no role github/);
    assert.match(refusal(await kit.run(['roles', 'grant', 'Git Hub', '--holder', 'alpha', '--commands', 'issue close'])), /new config cannot be read|serviceRoles/);
  });

  // #1478: this tab reads a command only a newer teamrig knows as left out, so a write of its narrowed roles would delete it.
  it('refuses a grant or revoke while the config has a warning, writing nothing', async () => {
    const kit = new CliHarness({ ...TEAM, serviceRoles: { github: { holders: ['alpha'], commands: ['issue close', 'issue delete'] } } });
    const before = kit.files.get(CONFIG_PATH);
    for (const call of [
      ['roles', 'grant', 'github', '--holder', 'bravo', '--commands', 'issue close', '--yes'],
      ['roles', 'revoke', 'github', '--holder', 'alpha', '--yes'],
      ['roles', 'grant', 'docs', '--holder', 'bravo', '--commands', 'issue close'],
    ]) {
      assert.match(refusal(await kit.run(call)), /nothing written: serviceRoles\.github\.commands\[1\]: "issue delete" is no command this teamrig knows.*this tab would drop it/, call.join(' '));
    }
    assert.equal(kit.files.get(CONFIG_PATH), before);
  });

  it('refuses a command outside the table and a grant without --holder as usage errors', async () => {
    const kit = new CliHarness(TEAM);
    const unknown = await kit.run(['roles', 'grant', 'github', '--holder', 'alpha', '--commands', 'pr merge']);
    assert.equal(unknown.code, EXIT.usage);
    assert.match(unknown.stderr.join('\n'), /"pr merge" is no command a service role may hold; one of: issue close/);
    const comment = await kit.run(['roles', 'grant', 'github', '--holder', 'alpha', '--commands', 'issue comment']);
    assert.equal(comment.code, EXIT.usage, 'a bare comment is no command a role holds (T3169)');
    assert.match(comment.stderr.join('\n'), /"issue comment" is no command a service role may hold; one of: issue close, issue migrate, queue ship, queue merge$/m);
    assert.equal((await kit.run(['roles', 'grant', 'github', '--commands', 'issue close'])).code, EXIT.usage);
  });

  it("says on a write that no owner key is enrolled, so only the host's ask held it, and not on a preview (T7418)", async () => {
    const kit = new CliHarness(TEAM);
    const preview = ok(await kit.run(['roles', 'grant', 'github', '--holder', 'alpha', '--commands', 'issue close']));
    assert.ok(!preview.stdout.includes(OFF_NOTE), preview.stdout.join('\n'));
    const revoked = ok(await new CliHarness({ ...TEAM, serviceRoles: GITHUB }).run(['roles', 'revoke', 'github', '--yes']));
    assert.equal(revoked.stdout.at(-1), OFF_NOTE);
  });
});

const GITHUB: JsonRecord = { github: { holders: ['alpha', 'bravo'], commands: ['issue close'] } };

/** A team whose owner enrolled a key with the fake adapter, the world answering its prompts; a person's run by default. */
async function provedTeam(world: OwnerProofWorld, serviceRoles: JsonRecord = {}, adapter: OwnerProofAdapter = fakeOwnerProof(world)): Promise<{ kit: CliHarness; options: RunOptions }> {
  const enrolled = await adapter.enrol('teamrig-owner');
  if (enrolled.kind !== 'enrolled') throw new Error(`not enrolled: ${enrolled.kind}`);
  world.prompts.length = 0;
  const roles = Object.keys(serviceRoles).length === 0 ? {} : { serviceRoles };
  const kit = new CliHarness({ ...TEAM, ...roles, owner: { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins: [{ ...enrolled.key }] } } });
  return { kit, options: { env: {}, ownerProof: (id) => (id === 'windows-hello' ? adapter : NO_OWNER_PROOF) } };
}

describe("roles grant and revoke with the owner proof on: the owner's key signs them, as config set of an owner-gated key (T7418)", () => {
  it("grants after one gesture of the owner's key, showing the act signed on stderr", async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world);
    const result = await kit.run(['roles', 'grant', 'github', '--holder', 'alpha', '--commands', 'issue close', '--yes'], options);
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.match(result.stdout[0] ?? '', /^GRANTED github: held by alpha; runs issue close, signed by the owner's key; the old config is at .*config\.roles-grant\.json$/);
    assert.equal(world.prompts.length, 1);
    assert.ok(result.stderr.includes("the owner's key is asked to sign: teamrig roles grant github --holder alpha --commands issue close"), result.stderr.join('\n'));
    assert.ok(!result.stdout.includes(OFF_NOTE));
    assert.deepEqual(rolesOf(kit), { github: { holders: ['alpha'], commands: ['issue close'] } });
  });

  it("revokes after the owner's key signs the revoke of that holder", async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world, GITHUB);
    const result = await kit.run(['roles', 'revoke', 'github', '--holder', 'alpha', '--yes'], options);
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.match(result.stdout[0] ?? '', /^REVOKED github: held by bravo; runs issue close, signed by the owner's key; the old config is at /);
    assert.ok(result.stderr.includes("the owner's key is asked to sign: teamrig roles revoke github --holder alpha"), result.stderr.join('\n'));
    assert.deepEqual(rolesOf(kit), { github: { holders: ['bravo'], commands: ['issue close'] } });
    const acts = readOwnerActs(kit.files.get(join(TEAM_HOME, 'state', 'owner-acts.jsonl')) ?? '');
    assert.deepEqual(acts.map((entry) => (entry.kind === 'act' ? entry.line.act : entry.why)), [rolesRevokeAct('github', 'alpha')], 'the signed act is kept for a later reader (T7521)');
  });

  it('previews without --yes in any run, an agent run included, asking no gesture and writing nothing', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world);
    const before = kit.files.get(CONFIG_PATH);
    const preview = ok(await kit.run(['roles', 'grant', 'github', '--holder', 'alpha', '--commands', 'issue close'], { ...options, env: { CLAUDECODE: '1' } }));
    assert.equal(preview.stdout[0], "PREVIEW roles grant github: held by alpha; runs issue close; nothing written (add --yes: the owner's key signs it)");
    assert.deepEqual(world.prompts, []);
    assert.equal(kit.files.get(CONFIG_PATH), before);
  });

  it('refuses an agent run, a declined gesture and a turned-down proof, writing nothing', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world, GITHUB);
    const before = kit.files.get(CONFIG_PATH);
    const agent = await kit.run(['roles', 'grant', 'github', '--holder', 'alpha', '--commands', 'issue migrate', '--yes'], { ...options, env: { CLAUDECODE: '1', TEAMRIG_SESSION: 'alpha' } });
    assert.match(refusal(agent), /a service role is a permission, an owner gate, so teamrig roles grant --yes is refused where an agent runs it \(CLAUDECODE is set: /);
    assert.deepEqual(world.prompts, []);
    world.gesture = 'decline';
    assert.match(refusal(await kit.run(['roles', 'revoke', 'github', '--yes'], options)), /the owner declined the proof at the prompt; the roles are unchanged$/);
    world.gesture = 'approve';
    world.ready = false;
    assert.match(refusal(await kit.run(['roles', 'revoke', 'github', '--yes'], options)), /the owner proof is turned down: .*; the roles are unchanged$/);
    assert.equal(kit.files.get(CONFIG_PATH), before);
    assert.equal(kit.files.get(join(TEAM_HOME, 'backups', 'config.roles-revoke.json')), undefined);
  });

  it('asks no gesture for a change the roles refuse, a grant the owner signed already included', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world);
    assert.match(refusal(await kit.run(['roles', 'revoke', 'docs', '--yes'], options)), /there is no role docs/);
    assert.deepEqual(world.prompts, []);
    ok(await kit.run(['roles', 'grant', 'github', '--holder', 'alpha', '--commands', 'issue close', '--yes'], options));
    assert.equal(world.prompts.length, 1);
    assert.match(refusal(await kit.run(['roles', 'grant', 'github', '--holder', 'alpha', '--yes'], options)), /held so already/);
    assert.match(refusal(await kit.run(['roles', 'grant', 'github', '--holder', 'alpha', '--commands', 'issue close', '--yes'], options)), /held so already/);
    assert.equal(world.prompts.length, 1, 'a signed grant asks no gesture again');
  });

  it("signs a grant the roles hold but no act of the owner's key granted as it stands, writing nothing (T7521)", async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world, GITHUB);
    const before = kit.files.get(CONFIG_PATH);
    const preview = ok(await kit.run(['roles', 'grant', 'github', '--holder', 'alpha', '--commands', 'issue close'], { ...options, env: { CLAUDECODE: '1' } }));
    assert.deepEqual(preview.stdout, [
      "PREVIEW sign roles grant github: held by alpha, bravo; runs issue close as it stands, which no act the owner's key signed granted; nothing written (add --yes: the owner's key signs it)",
    ]);
    assert.deepEqual(world.prompts, []);
    const agent = await kit.run(['roles', 'grant', 'github', '--holder', 'alpha', '--commands', 'issue close', '--yes'], { ...options, env: { CLAUDECODE: '1' } });
    assert.match(refusal(agent), /teamrig roles grant --yes is refused where an agent runs it/);
    assert.deepEqual(world.prompts, []);

    const signed = ok(await kit.run(['roles', 'grant', 'github', '--holder', 'alpha', '--commands', 'issue close', '--yes'], options));
    assert.deepEqual(signed.stdout, ["SIGNED roles grant github: held by alpha, bravo; runs issue close as it stands, by the owner's key; the config is unchanged"]);
    assert.equal(world.prompts.length, 1);
    assert.equal(kit.files.get(CONFIG_PATH), before, 'no write');
    assert.equal(kit.files.get(join(TEAM_HOME, 'backups', 'config.roles-grant.json')), undefined, 'no backup');
    const acts = readOwnerActs(kit.files.get(join(TEAM_HOME, 'state', 'owner-acts.jsonl')) ?? '');
    assert.deepEqual(acts.map((entry) => (entry.kind === 'act' ? entry.line.act : entry.why)), [rolesGrantAct('github', { kind: 'session', id: 'alpha' }, ['issue close'])]);

    // bravo's hold is still no act of the owner's key, so its grant signs too; alpha's is held so already.
    kit.clock.advance(60_000);
    assert.match(refusal(await kit.run(['roles', 'grant', 'github', '--holder', 'alpha', '--yes'], options)), /held so already/);
    const bravo = ok(await kit.run(['roles', 'grant', 'github', '--holder', 'bravo', '--yes'], options));
    assert.match(bravo.stdout[0] ?? '', /^SIGNED roles grant github: held by alpha, bravo; runs issue close as it stands/);
    assert.equal(world.prompts.length, 2);
  });

  it('signs a revoke already in effect as it stands once its signed act is gone from the log, and refuses it before (T7521)', async () => {
    const log = join(TEAM_HOME, 'state', 'owner-acts.jsonl');
    for (const holder of [['--holder', 'alpha'], []]) {
      const world = ownerProofWorld();
      const { kit, options } = await provedTeam(world);
      ok(await kit.run(['roles', 'grant', 'github', '--holder', 'alpha', '--commands', 'issue close', '--yes'], options));
      const granted = kit.files.get(log) ?? '';
      kit.clock.advance(60_000);
      ok(await kit.run(['roles', 'revoke', 'github', ...holder, '--yes'], options));
      assert.match(refusal(await kit.run(['roles', 'revoke', 'github', ...holder, '--yes'], options)), /there is no role github/);
      assert.equal(world.prompts.length, 2, 'a revoke whose act the log holds asks no gesture');

      await kit.files.write(log, granted);
      const before = kit.files.get(CONFIG_PATH);
      kit.clock.advance(60_000);
      const preview = ok(await kit.run(['roles', 'revoke', 'github', ...holder], options));
      assert.deepEqual(preview.stdout, [
        "PREVIEW sign roles revoke github: no role as it stands, whose signed act the owner-act log no longer holds; nothing written (add --yes: the owner's key signs it)",
      ]);
      const signed = ok(await kit.run(['roles', 'revoke', 'github', ...holder, '--yes'], options));
      assert.deepEqual(signed.stdout, ["SIGNED roles revoke github: no role as it stands, by the owner's key; the config is unchanged"]);
      assert.equal(kit.files.get(CONFIG_PATH), before, 'no write');
      assert.equal(world.prompts.length, 3);
      assert.match(refusal(await kit.run(['roles', 'revoke', 'github', ...holder, '--yes'], options)), /there is no role github/);
      assert.equal(world.prompts.length, 3, 'signed again, it stands');
    }
  });

  it("keeps no signed act when the roles changed while the owner's key was asked to sign them as they stand (T7521)", async () => {
    const world = ownerProofWorld();
    let kit: CliHarness | undefined;
    const adapter = fakeOwnerProof(world);
    const racing: OwnerProofAdapter = {
      ...adapter,
      sign: async (keyId, digestHex) => {
        const text = kit?.files.get(CONFIG_PATH);
        const file: unknown = text === undefined ? undefined : JSON.parse(text);
        if (kit !== undefined && isRecord(file)) {
          await kit.files.write(CONFIG_PATH, JSON.stringify({ ...file, serviceRoles: { github: { holders: ['bravo'], commands: ['issue close'] } } }));
        }
        return adapter.sign(keyId, digestHex);
      },
    };
    const proved = await provedTeam(world, GITHUB, racing);
    kit = proved.kit;
    const raced = await kit.run(['roles', 'grant', 'github', '--holder', 'alpha', '--yes'], proved.options);
    assert.match(refusal(raced), /the roles changed while the owner's key was asked; nothing kept, run roles grant again$/);
    assert.equal(kit.files.get(join(TEAM_HOME, 'state', 'owner-acts.jsonl')), undefined, 'no act kept');
  });

  it("refuses the write when the roles changed while the owner's key was asked, keeping that change", async () => {
    const world = ownerProofWorld();
    let kit: CliHarness | undefined;
    const adapter = fakeOwnerProof(world);
    const racing: OwnerProofAdapter = {
      ...adapter,
      sign: async (keyId, digestHex) => {
        const text = kit?.files.get(CONFIG_PATH);
        const file: unknown = text === undefined ? undefined : JSON.parse(text);
        if (kit !== undefined && isRecord(file)) {
          await kit.files.write(CONFIG_PATH, JSON.stringify({ ...file, serviceRoles: { github: { holders: ['bravo'], commands: ['issue close'] } } }));
        }
        return adapter.sign(keyId, digestHex);
      },
    };
    const proved = await provedTeam(world, GITHUB, racing);
    kit = proved.kit;
    assert.match(refusal(await kit.run(['roles', 'revoke', 'github', '--holder', 'alpha', '--yes'], proved.options)), /the roles changed while the owner's key was asked; nothing written, run roles revoke again$/);
    assert.deepEqual(rolesOf(kit), { github: { holders: ['bravo'], commands: ['issue close'] } });
  });
});

describe('rolesGrantAct and rolesRevokeAct', () => {
  it('name the role, the holder by id or team, and the commands given, --yes left out', () => {
    assert.deepEqual(rolesGrantAct('github', { kind: 'session', id: 'alpha' }, ['issue close', 'queue ship']), ['roles', 'grant', 'github', '--holder', 'alpha', '--commands', 'issue close,queue ship']);
    assert.deepEqual(rolesGrantAct('github', { kind: 'team' }, []), ['roles', 'grant', 'github', '--holder', 'team']);
    assert.deepEqual(rolesRevokeAct('github', undefined), ['roles', 'revoke', 'github']);
    assert.deepEqual(rolesRevokeAct('github', 'bravo'), ['roles', 'revoke', 'github', '--holder', 'bravo']);
  });
});
