import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { CONFIG_VERSION } from '../../config/types.ts';
import { isRecord, type JsonRecord } from '../../core/guards.ts';
import { readOwnerActs } from '../../owner-acts/log.ts';
import { NO_OWNER_PROOF, type OwnerProofAdapter } from '../../owner-proof/port.ts';
import { CliHarness, CONFIG_PATH, TEAM, TEAM_HOME, type RunOptions } from '../../testing/cli-harness.ts';
import { FakeCredentials } from '../../testing/fake-credentials.ts';
import { fakeOwnerProof,ownerProofWorld, type OwnerProofWorld } from '../../testing/fake-owner-proof.ts';
import { NO_SESSION_HOST } from '../../testing/host.ts';
import { EXIT } from '../runtime.ts';
import { connectorRemoveAct } from './connector.ts';

const LOG = join(TEAM_HOME, 'state', 'owner-acts.jsonl');
const CONNECTORS: JsonRecord = { jira: { site: 'acme', projects: ['ENG'] }, slack: { channel: 'ops' } };
const SHOWN = 'connectors.jira {"site":"acme","projects":["ENG"]} -> (unset)';
const REMOVE = ['connector', 'remove', 'jira'];

interface Rig {
  readonly kit: CliHarness;
  readonly world: OwnerProofWorld;
  readonly options: RunOptions;
}

/** A team with two connectors whose owner enrolled a key, its enrolment prompt forgotten; `wrap` changes how the key answers. */
async function rig(extra: JsonRecord = {}, wrap: (adapter: OwnerProofAdapter, kit: () => CliHarness) => OwnerProofAdapter = (adapter) => adapter): Promise<Rig> {
  const world = ownerProofWorld();
  const adapter = fakeOwnerProof(world);
  const enrolled = await adapter.enrol('teamrig-owner');
  if (enrolled.kind !== 'enrolled') throw new Error(`not enrolled: ${enrolled.kind}`);
  world.prompts.length = 0;
  const kit: CliHarness = new CliHarness({
    ...TEAM,
    configVersion: CONFIG_VERSION,
    connectors: CONNECTORS,
    owner: { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins: [{ ...enrolled.key }] } },
    ...extra,
  });
  const asked = wrap(adapter, () => kit);
  return { kit, world, options: { env: {}, credentials: new FakeCredentials(), ownerProof: (id) => (id === 'windows-hello' ? asked : NO_OWNER_PROOF) } };
}

async function fileOf(kit: CliHarness): Promise<JsonRecord> {
  const file: unknown = JSON.parse((await kit.files.read(CONFIG_PATH)) ?? '');
  assert.ok(isRecord(file));
  return file;
}

describe('connector remove (T7386)', () => {
  it('shows the change without --yes, in an agent run too, and asks no gesture', async () => {
    const { kit, world, options } = await rig();
    const before = await kit.files.read(CONFIG_PATH);
    const preview = await kit.run(REMOVE, { ...options, env: { CLAUDECODE: '1' } });
    assert.deepEqual([preview.code, preview.stdout], [EXIT.ok, [`PREVIEW remove ${SHOWN}; nothing written (add --yes: the owner's key signs it)`]]);
    assert.deepEqual(world.prompts, []);
    assert.equal(await kit.files.read(CONFIG_PATH), before);
  });

  it("takes out the one section after one gesture of the owner's key, and keeps the signed act", async () => {
    const { kit, world, options } = await rig();
    const removed = await kit.run([...REMOVE, '--yes'], options);
    assert.equal(removed.code, EXIT.ok, removed.stdout.join('\n'));
    assert.ok(removed.stdout[0]?.startsWith(`REMOVE ${SHOWN}, signed by the owner's key; the old config is at `), removed.stdout[0]);
    assert.ok(removed.stderr.includes("the owner's key is asked to sign: teamrig connector remove jira"), removed.stderr.join('\n'));
    assert.equal(world.prompts.length, 1);
    assert.deepEqual((await fileOf(kit))['connectors'], { slack: { channel: 'ops' } });
    const acts = readOwnerActs(kit.files.get(LOG) ?? '');
    assert.deepEqual(acts.map((entry) => (entry.kind === 'act' ? entry.line.act : entry.why)), [connectorRemoveAct('jira')]);
  });

  it('shows a control or format character of the section as an escape, before the prompt too, and still removes it', async () => {
    const [csi, override] = [String.fromCodePoint(0x9b), String.fromCodePoint(0x202e)];
    const { kit, options } = await rig({ connectors: { slack: { channel: `ops${csi}2J${override}x` } } });
    const shown = 'remove connectors.slack {"channel":"ops\\x9b2J\\u202ex"} -> (unset)';
    const preview = await kit.run(['connector', 'remove', 'slack'], options);
    assert.deepEqual(preview.stdout, [`PREVIEW ${shown}; nothing written (add --yes: the owner's key signs it)`]);
    const removed = await kit.run(['connector', 'remove', 'slack', '--yes'], options);
    assert.equal(removed.code, EXIT.ok, removed.stdout.join('\n'));
    assert.ok(removed.stderr.includes(`about to ${shown}`), removed.stderr.join('\n'));
    assert.equal((await fileOf(kit))['connectors'], undefined, 'the last section takes the empty key with it');
  });

  it('refuses an id that is no connector id, so a dotted path never removes one key of a section', async () => {
    const { kit, world, options } = await rig();
    const before = await kit.files.read(CONFIG_PATH);
    for (const id of ['jira.site', '__proto__', 'Jira', '']) {
      const refused = await kit.run(['connector', 'remove', id, '--yes'], options);
      assert.equal(refused.code, EXIT.refused, id);
      assert.deepEqual(refused.stdout, [`REFUSED "${id}" is no connector id (lower-case words joined by -, such as jira); nothing removed`]);
    }
    assert.deepEqual(world.prompts, []);
    assert.equal(await kit.files.read(CONFIG_PATH), before);
  });

  it('refuses an id the config does not hold, naming those it does, never as unchanged', async () => {
    const { kit, world, options } = await rig();
    for (const id of ['jirra', 'constructor']) {
      const refused = await kit.run(['connector', 'remove', id, '--yes'], options);
      assert.deepEqual([refused.code, refused.stdout], [EXIT.refused, [`REFUSED the team config has no connector "${id}"; it has jira, slack`]]);
    }
    const none = await rig({ connectors: {} });
    assert.deepEqual((await none.kit.run(REMOVE, none.options)).stdout, ['REFUSED the team config has no connector "jira"; it has none']);
    assert.deepEqual(world.prompts, []);
  });

  it('refuses, in its preview too, while a chat notice still sends to the connector', async () => {
    const { kit, world, options } = await rig({ chat: { notices: { decision: ['slack'], ask: ['slack'] } } });
    for (const args of [['connector', 'remove', 'slack'], ['connector', 'remove', 'slack', '--yes']]) {
      const refused = await kit.run(args, options);
      assert.deepEqual(
        [refused.code, refused.stdout],
        [EXIT.refused, ['REFUSED chat.notices.decision, chat.notices.ask still name slack; take it out there first; connectors.slack is unchanged']],
      );
    }
    assert.deepEqual(world.prompts, []);
    const free = await kit.run(REMOVE, options);
    assert.equal(free.code, EXIT.ok, `a connector no notice names can go: ${free.stdout.join(' ')}`);
  });

  it("refuses when a chat notice came to name the connector while the owner's key was asked", async () => {
    const { kit, options } = await rig({}, (adapter, team) => ({
      ...adapter,
      sign: async (keyId, digestHex) => {
        await team().files.write(CONFIG_PATH, JSON.stringify({ ...(await fileOf(team())), chat: { notices: { ask: ['jira'] } } }));
        return adapter.sign(keyId, digestHex);
      },
    }));
    const refused = await kit.run([...REMOVE, '--yes'], options);
    assert.deepEqual([refused.code, refused.stdout], [EXIT.refused, ['REFUSED chat.notices.ask still names jira; take it out there first; connectors.jira is unchanged']]);
    assert.deepEqual((await fileOf(kit))['connectors'], CONNECTORS);
  });

  it('signs the removal again as it stands once the log lost its act, then refuses the absent id', async () => {
    const { kit, world, options } = await rig();
    assert.equal((await kit.run(['connector', 'remove', 'slack', '--yes'], options)).code, EXIT.ok);
    const beforeRemoval = kit.files.get(LOG) ?? '';
    kit.clock.advance(60_000);
    assert.equal((await kit.run([...REMOVE, '--yes'], options)).code, EXIT.ok);
    assert.equal((await kit.run(REMOVE, options)).code, EXIT.refused);

    await kit.files.write(LOG, beforeRemoval);
    kit.clock.advance(60_000);
    const signed = await kit.run([...REMOVE, '--yes'], options);
    assert.deepEqual([signed.code, signed.stdout], [EXIT.ok, ["SIGNED connectors.jira (unset) as it stands, by the owner's key; the config is unchanged"]]);
    assert.equal(world.prompts.length, 3);
    assert.equal((await kit.run(REMOVE, options)).code, EXIT.refused);
  });

  it('writes nothing where an agent runs it, where its host cannot tell, or with no key enrolled', async () => {
    const { kit, world, options } = await rig();
    const before = await kit.files.read(CONFIG_PATH);
    for (const run of [{ ...options, env: { CLAUDECODE: '1' } }, { ...options, host: NO_SESSION_HOST }]) {
      assert.equal((await kit.run([...REMOVE, '--yes'], run)).code, EXIT.refused);
    }
    assert.deepEqual(world.prompts, []);
    assert.equal(await kit.files.read(CONFIG_PATH), before);

    const keyless = new CliHarness({ ...TEAM, configVersion: CONFIG_VERSION, connectors: CONNECTORS });
    const refused = await keyless.run([...REMOVE, '--yes'], { env: {} });
    assert.equal(refused.code, EXIT.refused);
    assert.match(refused.stdout[0] ?? '', /no owner key is enrolled, so nothing can sign teamrig connector remove; connectors\.jira is unchanged$/);
  });
});

describe('connector remove, the credentials it leaves (T7386)', () => {
  const TOKEN = 'teamrig-jira-acme';
  const SIGN_IN = 'teamrig-jira-oauth-acme';

  it('names each one still saved, its page to revoke it on and the line that deletes it, and removes none', async () => {
    const { kit, options } = await rig();
    const store = new FakeCredentials().saves(TOKEN, 'token-secret').saves(SIGN_IN, 'sign-in-secret');
    const removed = await kit.run([...REMOVE, '--yes'], { ...options, credentials: store });
    assert.equal(removed.code, EXIT.ok);
    assert.equal(removed.stdout.length, 3, removed.stdout.join('\n'));
    for (const [line, name] of [[removed.stdout[1] ?? '', TOKEN], [removed.stdout[2] ?? '', SIGN_IN]] as const) {
      assert.ok(line.startsWith(`still saved in the test store: ${name}, the site's `), line);
      assert.match(line, /; it works until you revoke it at https:\/\/id\.atlassian\.com\//u);
      assert.ok(line.includes(`; teamrig key remove --credential ${name} deletes it here`), line);
    }
    assert.doesNotMatch([...removed.stdout, ...removed.stderr].join('\n'), /-secret/u);
    assert.deepEqual(store.removes, []);
  });

  it('says nothing of one that is not saved, and says so of one that could not be read', async () => {
    const { kit, options } = await rig();
    const store = new FakeCredentials().failsOn(SIGN_IN, 'keyring locked');
    const removed = await kit.run([...REMOVE, '--yes'], { ...options, credentials: store });
    assert.equal(removed.code, EXIT.ok);
    assert.equal(removed.stdout.length, 2, removed.stdout.join('\n'));
    assert.match(removed.stdout[1] ?? '', /^teamrig-jira-oauth-acme, .* may still be saved: the test store could not be read \(keyring locked\); /u);
  });

  it('says it cannot name the credential of a connector teamrig does not ship', async () => {
    const { kit, options } = await rig();
    const removed = await kit.run(['connector', 'remove', 'slack', '--yes'], options);
    assert.deepEqual(removed.stdout.slice(1), ['teamrig does not ship the connector "slack", so it cannot name a credential saved for it: look for one in the test store']);
  });

  it('says where the keys are listed that stay after a shipped connector that declares no credential', async () => {
    const { kit, options } = await rig({ connectors: { github: {} } });
    const removed = await kit.run(['connector', 'remove', 'github', '--yes'], options);
    assert.equal(removed.code, EXIT.ok, removed.stdout.join('\n'));
    assert.deepEqual(removed.stdout.slice(1), ["GitHub declares no credential of its own; a key saved with teamrig key add stays saved: teamrig key list names the team's"]);
  });

  it('reads no credential for a preview or a refused write', async () => {
    const { kit, options } = await rig();
    const store = new FakeCredentials().saves(TOKEN, 'k');
    assert.equal((await kit.run(REMOVE, { ...options, credentials: store })).code, EXIT.ok);
    assert.equal((await kit.run([...REMOVE, '--yes'], { ...options, credentials: store, env: { CLAUDECODE: '1' } })).code, EXIT.refused);
    assert.deepEqual(store.reads, []);
  });
});
