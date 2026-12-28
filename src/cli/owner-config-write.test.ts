import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG_VERSION } from '../config/types.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { NO_OWNER_PROOF, type OwnerProofAdapter } from '../owner-proof/port.ts';
import { CliHarness, CONFIG_PATH, TEAM } from '../testing/cli-harness.ts';
import { fakeOwnerProof, ownerProofWorld, type OwnerProofWorld } from '../testing/fake-owner-proof.ts';
import { connectorRemoveAct } from './commands/connector.ts';
import { openTeamKit, requireConfig } from './kit.ts';
import { writeAsOwner } from './owner-config-write.ts';
import { teamProofState } from './owner-proof-act.ts';
import { EXIT, RefusedError, type ExitCode } from './runtime.ts';

const SECTION: JsonRecord = { site: 'acme', projects: ['ENG'] };
const BASE: JsonRecord = { ...TEAM, configVersion: CONFIG_VERSION, connectors: { jira: SECTION } };

interface Removal {
  readonly code: ExitCode;
  readonly stdout: readonly string[];
}

interface RemoveOptions {
  readonly yes: boolean;
  /** Whether the section reads as one no signed act accounts for. */
  readonly unsigned?: boolean;
  /** What the write leaves; the section goes by default. */
  readonly value?: JsonRecord;
  /** The caller's check of the file the change goes into. */
  readonly blocked?: (file: JsonRecord) => string | undefined;
  /** Takes each stderr line as it is printed. */
  readonly stderr?: (line: string) => void;
}

/** Removes the whole `connectors.jira` section as the owner: a structure, which `config set` itself keeps read-only. */
async function removeJira(kit: CliHarness, adapter: OwnerProofAdapter, options: RemoveOptions): Promise<Removal> {
  const stdout: string[] = [];
  const runtime = kit.runtime(
    { env: {}, ownerProof: (id) => (id === 'windows-hello' ? adapter : NO_OWNER_PROOF) },
    { stdout: (line) => stdout.push(line), stderr: options.stderr ?? (() => undefined) },
  );
  const team = await openTeamKit(runtime);
  const config = requireConfig(team, runtime, 'read');
  const code = await writeAsOwner(runtime, {
    kit: team,
    config,
    path: CONFIG_PATH,
    key: 'connectors.jira',
    value: options.value,
    act: connectorRemoveAct('jira'),
    proof: await teamProofState(runtime, team.paths, config),
    unsigned: () => Promise.resolve(options.unsigned ?? false),
    ...(options.blocked === undefined ? {} : { blocked: options.blocked }),
    yes: options.yes,
    backupName: 'connector.remove',
    words: {
      command: 'connector remove',
      verb: 'remove',
      line: 'teamrig connector remove jira --yes',
      shown: (value) => (value === undefined ? '(unset)' : JSON.stringify(value)),
    },
  });
  return { code, stdout };
}

async function sectionOf(kit: CliHarness): Promise<unknown> {
  const file: unknown = JSON.parse((await kit.files.read(CONFIG_PATH)) ?? '');
  const connectors = isRecord(file) ? file['connectors'] : undefined;
  return isRecord(connectors) ? connectors['jira'] : undefined;
}

interface EnrolledTeam {
  readonly kit: CliHarness;
  readonly adapter: OwnerProofAdapter;
  readonly world: OwnerProofWorld;
}

/** A team with the Jira section and one enrolled owner key, its enrolment prompt forgotten. */
async function enrolledTeam(): Promise<EnrolledTeam> {
  const world = ownerProofWorld();
  const adapter = fakeOwnerProof(world);
  const enrolled = await adapter.enrol('teamrig-owner');
  assert.equal(enrolled.kind, 'enrolled');
  const pins = enrolled.kind === 'enrolled' ? [{ ...enrolled.key }] : [];
  world.prompts.length = 0;
  return { kit: new CliHarness({ ...BASE, owner: { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins } } }), adapter, world };
}

/** The adapter, telling `seen` when its key is asked, so a spec reads what was said before the prompt. */
function tellingWhenAsked(adapter: OwnerProofAdapter, seen: string[]): OwnerProofAdapter {
  return {
    ...adapter,
    sign: (keyId, digestHex) => {
      seen.push('KEY ASKED');
      return adapter.sign(keyId, digestHex);
    },
  };
}

describe('writeAsOwner', () => {
  it("removes a whole section after one gesture of the owner's key", async () => {
    const { kit, adapter, world } = await enrolledTeam();
    const removed = await removeJira(kit, adapter, { yes: true });
    assert.equal(removed.code, EXIT.ok, removed.stdout.join('\n'));
    assert.match(removed.stdout[0] ?? '', /^REMOVE connectors\.jira \{"site":"acme","projects":\["ENG"\]\} -> \(unset\), signed by the owner's key; the old config is at .*connector\.remove\.json$/);
    assert.equal(world.prompts.length, 1);
    assert.equal(await sectionOf(kit), undefined);
  });

  it("says the whole change before the key's prompt", async () => {
    const { kit, adapter } = await enrolledTeam();
    const seen: string[] = [];
    await removeJira(kit, tellingWhenAsked(adapter, seen), { yes: true, stderr: (line) => seen.push(line) });
    assert.equal(seen[0], 'about to remove connectors.jira {"site":"acme","projects":["ENG"]} -> (unset)');
    assert.equal(seen.filter((line) => line === 'KEY ASKED').length, 1);
  });

  it("says the value it signs as it stands before the key's prompt", async () => {
    const { kit, adapter } = await enrolledTeam();
    const seen: string[] = [];
    const signed = await removeJira(kit, tellingWhenAsked(adapter, seen), { yes: true, unsigned: true, value: SECTION, stderr: (line) => seen.push(line) });
    assert.match(signed.stdout[0] ?? '', /^SIGNED connectors\.jira /);
    assert.equal(seen[0], 'about to sign connectors.jira {"site":"acme","projects":["ENG"]} as it stands, which no act the owner\'s key signed set');
    assert.equal(seen.filter((line) => line === 'KEY ASKED').length, 1);
  });

  it('refuses a change the config cannot take, in its preview too, with no gesture asked', async () => {
    const { kit, adapter, world } = await enrolledTeam();
    const before = await kit.files.read(CONFIG_PATH);
    for (const yes of [false, true]) {
      await assert.rejects(
        removeJira(kit, adapter, { yes, blocked: () => 'chat.notices still names jira' }),
        (error: unknown) => error instanceof RefusedError && error.message === 'chat.notices still names jira; connectors.jira is unchanged',
      );
    }
    assert.deepEqual(world.prompts, []);
    assert.equal(await kit.files.read(CONFIG_PATH), before);
  });

  it("refuses a change the config stopped taking while the owner's key was asked", async () => {
    const { kit, adapter, world } = await enrolledTeam();
    const changing: OwnerProofAdapter = {
      ...adapter,
      sign: async (keyId, digestHex) => {
        const file: unknown = JSON.parse((await kit.files.read(CONFIG_PATH)) ?? '');
        assert.ok(isRecord(file));
        await kit.files.write(CONFIG_PATH, JSON.stringify({ ...file, note: 'needs jira' }));
        return adapter.sign(keyId, digestHex);
      },
    };
    await assert.rejects(
      removeJira(kit, changing, { yes: true, blocked: (file) => (file['note'] === undefined ? undefined : 'the note needs jira') }),
      (error: unknown) => error instanceof RefusedError && error.message === 'the note needs jira; connectors.jira is unchanged',
    );
    assert.equal(world.prompts.length, 1);
    assert.deepEqual(await sectionOf(kit), SECTION);
  });

  it('previews with no key enrolled, and refuses the write, which nothing could sign', async () => {
    const world = ownerProofWorld();
    const kit = new CliHarness(BASE);
    const before = await kit.files.read(CONFIG_PATH);
    const preview = await removeJira(kit, fakeOwnerProof(world), { yes: false });
    assert.equal(preview.code, EXIT.ok);
    assert.match(preview.stdout[0] ?? '', /^PREVIEW remove connectors\.jira .* -> \(unset\); nothing written/);
    const said: string[] = [];
    await assert.rejects(
      removeJira(kit, fakeOwnerProof(world), { yes: true, stderr: (line) => said.push(line) }),
      (error: unknown) => error instanceof RefusedError && error.message.includes('no owner key is enrolled, so nothing can sign teamrig connector remove; connectors.jira is unchanged'),
    );
    assert.deepEqual(world.prompts, []);
    assert.deepEqual(said, []);
    assert.equal(await kit.files.read(CONFIG_PATH), before);
  });
});
