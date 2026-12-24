import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG_VERSION } from '../config/types.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { NO_OWNER_PROOF, type OwnerProofAdapter } from '../owner-proof/port.ts';
import { CliHarness, CONFIG_PATH, TEAM } from '../testing/cli-harness.ts';
import { fakeOwnerProof, ownerProofWorld } from '../testing/fake-owner-proof.ts';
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

/** Removes the whole `connectors.jira` section as the owner: a structure, which `config set` itself keeps read-only. */
async function removeJira(kit: CliHarness, adapter: OwnerProofAdapter, yes: boolean): Promise<Removal> {
  const stdout: string[] = [];
  const runtime = kit.runtime(
    { env: {}, ownerProof: (id) => (id === 'windows-hello' ? adapter : NO_OWNER_PROOF) },
    { stdout: (line) => stdout.push(line), stderr: () => undefined },
  );
  const team = await openTeamKit(runtime);
  const config = requireConfig(team, runtime, 'read');
  const code = await writeAsOwner(runtime, {
    kit: team,
    config,
    path: CONFIG_PATH,
    key: 'connectors.jira',
    value: undefined,
    act: ['connector', 'remove', 'jira'],
    proof: await teamProofState(runtime, team.paths, config),
    unsigned: () => Promise.resolve(false),
    yes,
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

describe('writeAsOwner', () => {
  it("removes a whole section after one gesture of the owner's key", async () => {
    const world = ownerProofWorld();
    const adapter = fakeOwnerProof(world);
    const enrolled = await adapter.enrol('teamrig-owner');
    assert.equal(enrolled.kind, 'enrolled');
    const pins = enrolled.kind === 'enrolled' ? [{ ...enrolled.key }] : [];
    world.prompts.length = 0;
    const kit = new CliHarness({ ...BASE, owner: { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins } } });
    const removed = await removeJira(kit, adapter, true);
    assert.equal(removed.code, EXIT.ok, removed.stdout.join('\n'));
    assert.match(removed.stdout[0] ?? '', /^REMOVE connectors\.jira \{"site":"acme","projects":\["ENG"\]\} -> \(unset\), signed by the owner's key; the old config is at .*connector\.remove\.json$/);
    assert.equal(world.prompts.length, 1);
    assert.equal(await sectionOf(kit), undefined);
  });

  it('previews with no key enrolled, and refuses the write, which nothing could sign', async () => {
    const world = ownerProofWorld();
    const kit = new CliHarness(BASE);
    const before = await kit.files.read(CONFIG_PATH);
    const preview = await removeJira(kit, fakeOwnerProof(world), false);
    assert.equal(preview.code, EXIT.ok);
    assert.match(preview.stdout[0] ?? '', /^PREVIEW remove connectors\.jira .* -> \(unset\); nothing written/);
    await assert.rejects(
      removeJira(kit, fakeOwnerProof(world), true),
      (error: unknown) => error instanceof RefusedError && error.message.includes('no owner key is enrolled, so nothing can sign teamrig connector remove; connectors.jira is unchanged'),
    );
    assert.deepEqual(world.prompts, []);
    assert.equal(await kit.files.read(CONFIG_PATH), before);
  });
});
