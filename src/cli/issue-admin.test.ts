import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { issueAdminCredential } from '../core/credentials.ts';
import type { Env } from '../core/home.ts';
import { NO_OWNER_PROOF, type OwnerProofAdapter } from '../owner-proof/port.ts';
import { adminRolePath } from '../issues/admin-store.ts';
import { CliHarness, TEAM_HOME, type CliResult, type RunOptions } from '../testing/cli-harness.ts';
import { FakeCredentials } from '../testing/fake-credentials.ts';
import { fakeOwnerProof, ownerProofWorld, type OwnerProofWorld } from '../testing/fake-owner-proof.ts';
import { FakeTerminal } from '../testing/fake-terminal.ts';
import { LEAD_TEAM, ok } from '../testing/hired-team.ts';
import { EXIT } from './runtime.ts';

const ROLE_FILE = adminRolePath(TEAM_HOME);
const KEY_NAME = issueAdminCredential('app');
const UNDER_CLAUDE_CODE: Env = { CLAUDECODE: '1' };

/** A team of lead and alpha whose store reads and writes `credentials`, so a test sees what was saved and can make a save fail. */
interface AdminTeam {
  readonly kit: CliHarness;
  readonly credentials: FakeCredentials;
  run(args: readonly string[], env?: Env): Promise<CliResult>;
}

function optionsOf(credentials: FakeCredentials, env: Env = {}, extra: RunOptions = {}): RunOptions {
  return { ...extra, env, credentials, keys: { keeper: credentials, terminal: new FakeTerminal() } };
}

function teamWith(credentials = new FakeCredentials()): AdminTeam {
  const kit = new CliHarness(LEAD_TEAM);
  return { kit, credentials, run: (args, env) => kit.run([...args], optionsOf(credentials, env)) };
}

function assertRefused(result: CliResult, reason: RegExp): void {
  assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
  assert.match(result.stdout.join('\n'), reason);
}

describe('teamrig owner issue-admin (T2705)', () => {
  it('names the admin, saves its key, and issue admin reads it back', async () => {
    const { kit, credentials, run } = teamWith();
    const set = ok(await run(['owner', 'issue-admin', 'alpha']));
    assert.deepEqual(set.stdout, [
      "SET alpha is the issue admin of team app: it may close, comment on and delete any issue, pull request or branch of the team's repositories; every other session only its own",
    ]);
    assert.deepEqual(credentials.writes, [KEY_NAME]);
    assert.match(kit.files.get(ROLE_FILE) ?? '', /"session": ?"alpha"/);
    assert.match(ok(await run(['issue', 'admin'])).stdout.join(''), /^ADMIN alpha is the issue admin of team app, set \d{4}-\d\d-\d\dT/);
  });

  it('reads a role file a session edited to name itself as broken: no session is admin', async () => {
    const { kit, run } = teamWith();
    ok(await run(['owner', 'issue-admin', 'alpha']));
    const file = kit.files.get(ROLE_FILE) ?? '';
    await kit.files.write(ROLE_FILE, file.replace('"alpha"', '"lead"'));
    assert.match(ok(await run(['issue', 'admin'])).stdout.join(''), /^BROKEN .*; no session is admin until the owner runs teamrig owner issue-admin <session> again$/);
  });

  it('removes the role with none, and says when there was none', async () => {
    const { run } = teamWith();
    ok(await run(['owner', 'issue-admin', 'alpha']));
    assert.deepEqual(ok(await run(['owner', 'issue-admin', 'none'])).stdout, ['CLEARED team app has no issue admin now']);
    assert.deepEqual(ok(await run(['owner', 'issue-admin', 'none'])).stdout, ['NONE team app had no issue admin; nothing changed']);
    assert.deepEqual(ok(await run(['issue', 'admin'])).stdout, ['NONE team app has no issue admin: each session acts only on its own issues, pull requests and branches']);
  });

  it('fails, leaving the role as it was, when the key cannot be saved', async () => {
    const { kit, run } = teamWith(new FakeCredentials().writeFailsOn(KEY_NAME, 'no keyring is running'));
    const result = await run(['owner', 'issue-admin', 'alpha']);
    assert.equal(result.code, EXIT.failed);
    assert.deepEqual(result.stdout, ['FAILED the issue admin key was not saved: no keyring is running; the role is as it was']);
    assert.equal(kit.files.get(ROLE_FILE), undefined);
  });

  it('refuses a session not on the team, writing nothing', async () => {
    const { kit, credentials, run } = teamWith();
    assertRefused(await run(['owner', 'issue-admin', 'stranger']), /stranger/);
    assert.deepEqual(credentials.writes, []);
    assert.equal(kit.files.get(ROLE_FILE), undefined);
  });

  it('refuses under CLAUDECODE, so no agent names an admin, itself or another, or removes one', async () => {
    const { credentials, run } = teamWith();
    assertRefused(
      await run(['owner', 'issue-admin', 'alpha'], UNDER_CLAUDE_CODE),
      /^REFUSED teamrig owner issue-admin acts as the owner, so it is refused where an agent runs it \(CLAUDECODE is set: an agent's tool call, a script it runs or a hook\); the owner types it in their own terminal$/,
    );
    ok(await run(['owner', 'issue-admin', 'alpha']));
    assertRefused(await run(['owner', 'issue-admin', 'none'], UNDER_CLAUDE_CODE), /acts as the owner/);
    assert.deepEqual(credentials.writes, [KEY_NAME]);
  });

  it('lets any session read who the admin is under CLAUDECODE', async () => {
    const { run } = teamWith();
    ok(await run(['owner', 'issue-admin', 'alpha']));
    assert.match(ok(await run(['issue', 'admin'], UNDER_CLAUDE_CODE)).stdout.join(''), /^ADMIN alpha /);
  });
});

/** A team whose owner enrolled a key with the fake adapter, the world answering its prompts. */
async function provedTeam(world: OwnerProofWorld, adapter: OwnerProofAdapter = fakeOwnerProof(world)): Promise<{ kit: CliHarness; extra: RunOptions }> {
  const enrolled = await adapter.enrol('teamrig-owner');
  if (enrolled.kind !== 'enrolled') throw new Error(`not enrolled: ${enrolled.kind}`);
  world.prompts.length = 0;
  const kit = new CliHarness({ ...LEAD_TEAM, owner: { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins: [{ ...enrolled.key }] } } });
  return { kit, extra: { ownerProof: (id) => (id === 'windows-hello' ? adapter : NO_OWNER_PROOF) } };
}

describe("owner issue-admin with the owner's proof (T2705)", () => {
  it("sets the admin after one gesture of the owner's key, naming the act signed", async () => {
    const world = ownerProofWorld();
    const { kit, extra } = await provedTeam(world);
    const credentials = new FakeCredentials();
    const result = await kit.run(['owner', 'issue-admin', 'alpha'], optionsOf(credentials, {}, extra));
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.equal(world.prompts.length, 1);
    assert.ok(result.stderr.includes("the owner's key is asked to sign: teamrig owner issue-admin alpha"), result.stderr.join('\n'));
    assert.deepEqual(credentials.writes, [KEY_NAME]);
  });

  it('writes nothing when the owner declines the gesture', async () => {
    const world = ownerProofWorld();
    const { kit, extra } = await provedTeam(world);
    world.gesture = 'decline';
    const credentials = new FakeCredentials();
    const result = await kit.run(['owner', 'issue-admin', 'alpha'], optionsOf(credentials, {}, extra));
    assert.equal(result.code, EXIT.refused, result.stdout.join('\n'));
    assert.match(result.stdout.join(''), /the issue admin role is as it was$/);
    assert.deepEqual(credentials.writes, []);
    assert.equal(kit.files.get(ROLE_FILE), undefined);
  });
});
