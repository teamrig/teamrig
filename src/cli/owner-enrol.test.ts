import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG_MIGRATIONS, type ConfigFormat } from '../config/migrate.ts';
import { CONFIG_VERSION } from '../config/types.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { NO_OWNER_PROOF, type OwnerProofAdapter } from '../owner-proof/port.ts';
import { teamPaths } from '../core/home.ts';
import { CliHarness, CONFIG_PATH, KIT, TEAM, type CliResult, type RunOptions } from '../testing/cli-harness.ts';
import { fakeOwnerProof, ownerProofWorld, type OwnerProofWorld } from '../testing/fake-owner-proof.ts';
import { NO_SESSION_HOST } from '../testing/host.ts';
import { ok } from '../testing/hired-team.ts';
import { DEFAULT_OWNER_KEY, enrolPreviewLine, nextKeyId } from './commands/owner-enrol.ts';
import { EXIT } from './runtime.ts';

const CURRENT_TEAM: JsonRecord = { ...TEAM, configVersion: CONFIG_VERSION };

/** A team on the current config layout, and run options whose windows-hello adapter is the fake over `world`. */
function rig(world: OwnerProofWorld = ownerProofWorld(), config: JsonRecord = CURRENT_TEAM): { kit: CliHarness; options: RunOptions } {
  const adapter = fakeOwnerProof(world);
  return { kit: new CliHarness(config), options: { ownerProof: (id) => (id === 'windows-hello' ? adapter : NO_OWNER_PROOF) } };
}

async function fileOf(kit: CliHarness): Promise<JsonRecord> {
  const parsed: unknown = JSON.parse((await kit.files.read(CONFIG_PATH)) ?? '');
  assert.ok(isRecord(parsed));
  return parsed;
}

/** The owner.proof the file as written holds. */
async function proofOf(kit: CliHarness): Promise<unknown> {
  const owner = (await fileOf(kit))['owner'];
  return isRecord(owner) ? owner['proof'] : undefined;
}

function assertRefused(result: CliResult, reason: RegExp): void {
  assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
  assert.match(result.stdout.join('\n'), reason);
}

const ENROL = ['owner', 'enrol', '--adapter', 'windows-hello'];

/** Where the harness team keeps its enrolment record. */
const ENROLMENT_PATH = teamPaths(KIT, 'app', undefined).ownerProofEnrolment;

describe('teamrig owner enrol (T6015)', () => {
  it("pins the key one gesture made, with its adapter, keeping every other key and the old file", async () => {
    const world = ownerProofWorld();
    const { kit, options } = rig(world);
    const result = ok(await kit.run([...ENROL, '--yes'], options));
    assert.deepEqual(world.prompts, [`enrol ${DEFAULT_OWNER_KEY}`]);
    assert.match(result.stdout[0] ?? '', /^ENROLLED teamrig-owner \(ed25519\) with windows-hello: owner\.proof\.adapter and owner\.proof\.pins are set; the old config is at .*owner\.enrol\.json$/);
    const proof = await proofOf(kit);
    assert.ok(isRecord(proof));
    assert.equal(proof['adapter'], 'windows-hello');
    const pins = proof['pins'];
    assert.ok(Array.isArray(pins) && pins.length === 1);
    const [pin]: unknown[] = pins;
    assert.ok(isRecord(pin));
    assert.deepEqual([pin['keyId'], pin['algorithm']], [DEFAULT_OWNER_KEY, 'ed25519']);
    assert.match(String(pin['publicKeyPem']), /^-----BEGIN PUBLIC KEY-----/);
    assert.deepEqual((await fileOf(kit))['sessions'], TEAM['sessions']);
  });

  it('makes the key --key names', async () => {
    const world = ownerProofWorld();
    const { kit, options } = rig(world);
    ok(await kit.run([...ENROL, '--key', 'laptop.owner_1', '--yes'], options));
    assert.deepEqual(world.prompts, ['enrol laptop.owner_1']);
  });

  it('shows what it would do without --yes, asking no gesture and writing nothing', async () => {
    const world = ownerProofWorld();
    const { kit, options } = rig(world);
    const before = kit.files.get(CONFIG_PATH);
    const result = ok(await kit.run(ENROL, options));
    assert.deepEqual(result.stdout, [enrolPreviewLine(DEFAULT_OWNER_KEY, 'windows-hello')]);
    assert.deepEqual(world.prompts, []);
    assert.equal(kit.files.get(CONFIG_PATH), before);
  });

  it('refuses a declined gesture and an adapter that cannot make a key, writing nothing', async () => {
    const world = ownerProofWorld({ gesture: 'decline' });
    const { kit, options } = rig(world);
    const before = kit.files.get(CONFIG_PATH);
    assertRefused(await kit.run([...ENROL, '--yes'], options), /^REFUSED the owner declined windows-hello's prompt, so no key was made and nothing was written; to enrol it later, run teamrig owner enrol --adapter windows-hello --yes in your own terminal; or skip it: teamrig works without an owner key$/);
    world.ready = false;
    assertRefused(await kit.run([...ENROL, '--yes'], options), /^REFUSED windows-hello cannot make a key on this system: the fake system is not ready; no fix is known; to try again later, run teamrig owner enrol --adapter windows-hello --yes in your own terminal; or skip it: teamrig works without an owner key$/);
    assertRefused(await kit.run(['owner', 'enrol', '--adapter', 'touch-id', '--yes'], options), /^REFUSED touch-id cannot make a key on this system: the owner proof adapter is none; no fix is known; .*--adapter touch-id --yes/);
    assert.equal(kit.files.get(CONFIG_PATH), before);
  });

  it('refuses an adapter that makes no key once it said it could, naming why', async () => {
    const world = ownerProofWorld();
    const { kit } = rig(world);
    const adapter = fakeOwnerProof(world);
    const vanishing = { ...adapter, enrol: () => Promise.resolve({ kind: 'unavailable', why: 'the key store is locked' } as const) };
    const before = kit.files.get(CONFIG_PATH);
    assertRefused(await kit.run([...ENROL, '--yes'], { ownerProof: () => vanishing }), /^REFUSED windows-hello made no key: the key store is locked; nothing was written; no fix is known; .*or skip it: /);
    assert.equal(kit.files.get(CONFIG_PATH), before);
  });

  it('names the fix an adapter knows, whether it was not ready or failed at the gesture, for every adapter that makes a key', async () => {
    const unavailable = { kind: 'unavailable', why: 'it is not set up', fix: 'set it up' } as const;
    for (const id of ['windows-hello', 'touch-id', 'polkit', 'security-key'] as const) {
      const step = `fix: set it up, then run teamrig owner enrol --adapter ${id} --yes in your own terminal; or skip it: teamrig works without an owner key`;
      const { kit } = rig();
      const before = kit.files.get(CONFIG_PATH);
      const adapter = fakeOwnerProof(ownerProofWorld(), id);
      const words = ['owner', 'enrol', '--adapter', id, '--yes'];
      const unready = await kit.run(words, { ownerProof: () => ({ ...adapter, readiness: () => Promise.resolve(unavailable) }) });
      assert.deepEqual([unready.code, unready.stdout], [EXIT.refused, [`REFUSED ${id} cannot make a key on this system: it is not set up; ${step}`]]);
      const failed = await kit.run(words, { ownerProof: () => ({ ...adapter, enrol: () => Promise.resolve(unavailable) }) });
      assert.deepEqual([failed.code, failed.stdout], [EXIT.refused, [`REFUSED ${id} made no key: it is not set up; nothing was written; ${step}`]]);
      assert.equal(kit.files.get(CONFIG_PATH), before);
      ok(await kit.run(words, { ownerProof: () => adapter }));
    }
  });

  it('names another key in the line to run when that name is taken, a line that then works', async () => {
    const { kit } = rig();
    const adapter = fakeOwnerProof(ownerProofWorld());
    const taken = new Set(['teamrig-owner', 'teamrig-owner-2']);
    const holding: OwnerProofAdapter = {
      ...adapter,
      enrol: (keyId) => (taken.has(keyId) ? Promise.resolve({ kind: 'unavailable', why: 'it is there', fix: 'make one of another name', keyTaken: true }) : adapter.enrol(keyId)),
    };
    const options: RunOptions = { ownerProof: () => holding };
    const lineIn = (result: CliResult): string[] => {
      const line = /then run teamrig (owner enrol .* --yes) in your own terminal/.exec(result.stdout.join('\n'))?.[1];
      assert.ok(line !== undefined, result.stdout.join('\n'));
      return line.split(' ');
    };
    const second = lineIn(await kit.run([...ENROL, '--yes'], options));
    assert.deepEqual(second, [...ENROL, '--key', 'teamrig-owner-2', '--yes']);
    const third = lineIn(await kit.run(second, options));
    assert.deepEqual(third, [...ENROL, '--key', 'teamrig-owner-3', '--yes']);
    ok(await kit.run(third, options));
  });

  it('keeps the key the person named in the line to run again', async () => {
    const { kit, options } = rig(ownerProofWorld({ gesture: 'decline' }));
    assertRefused(await kit.run([...ENROL, '--key', 'laptop', '--yes'], options), /to enrol it later, run teamrig owner enrol --adapter windows-hello --key laptop --yes in your own terminal/);
  });

  it('counts a taken name up within the longest name a key takes', () => {
    assert.deepEqual(['a', 'a-9', 'a-2026122500', 'b'.repeat(64)].map(nextKeyId), ['a-2', 'a-10', 'a-2026122500-2', `${'b'.repeat(62)}-2`]);
  });

  it('refuses when a key is pinned already, before any gesture', async () => {
    const world = ownerProofWorld();
    const { kit, options } = rig(world);
    ok(await kit.run([...ENROL, '--yes'], options));
    world.prompts.length = 0;
    const before = kit.files.get(CONFIG_PATH);
    assertRefused(await kit.run([...ENROL, '--key', 'second', '--yes'], options), /^REFUSED owner\.proof\.pins holds a key already; teamrig owner enrol makes the first key only/);
    assert.deepEqual(world.prompts, []);
    assert.equal(kit.files.get(CONFIG_PATH), before);
  });

  it('refuses once a key was ever enrolled, though the pins were emptied since, before any gesture (T6042)', async () => {
    const world = ownerProofWorld();
    const { kit, options } = rig(world);
    await kit.files.write(ENROLMENT_PATH, '{"v":1}\n');
    const before = kit.files.get(CONFIG_PATH);
    assertRefused(
      await kit.run([...ENROL, '--yes'], options),
      /^REFUSED an owner key was enrolled for this team before, so the owner proof is turned down, not unset; teamrig owner enrol makes the first key only/,
    );
    assert.deepEqual(world.prompts, []);
    assert.equal(kit.files.get(CONFIG_PATH), before);
  });

  it('refuses an enrolment recorded while the gesture waited, writing no pin', async () => {
    const world = ownerProofWorld();
    const { kit } = rig(world);
    const adapter = fakeOwnerProof(world);
    const racing = {
      ...adapter,
      enrol: async (keyId: string) => {
        await kit.files.write(ENROLMENT_PATH, '{"v":1}\n');
        return adapter.enrol(keyId);
      },
    };
    const before = kit.files.get(CONFIG_PATH);
    assertRefused(await kit.run([...ENROL, '--yes'], { ownerProof: () => racing }), /^REFUSED an owner key was enrolled for this team before/);
    assert.equal(kit.files.get(CONFIG_PATH), before);
  });

  it('refuses a key pinned while the gesture waited, keeping that key', async () => {
    const world = ownerProofWorld();
    const { kit } = rig(world);
    const adapter = fakeOwnerProof(world);
    const racing = {
      ...adapter,
      enrol: async (keyId: string) => {
        const first = await adapter.enrol('first');
        if (first.kind !== 'enrolled') throw new Error(`not enrolled: ${first.kind}`);
        await kit.files.write(CONFIG_PATH, JSON.stringify({ ...CURRENT_TEAM, owner: { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins: [{ ...first.key }] } } }));
        return adapter.enrol(keyId);
      },
    };
    const before = await kit.files.read(CONFIG_PATH);
    assertRefused(await kit.run([...ENROL, '--yes'], { ownerProof: () => racing }), /^REFUSED owner\.proof\.pins holds a key already/);
    assert.notEqual(await kit.files.read(CONFIG_PATH), before);
    const proof = await proofOf(kit);
    assert.ok(isRecord(proof) && Array.isArray(proof['pins']));
    assert.deepEqual(proof['pins'].map((pin: unknown) => (isRecord(pin) ? pin['keyId'] : undefined)), ['first']);
  });

  it('refuses with --yes in an agent\'s run and where no run of an agent can be told, but still previews there', async () => {
    const world = ownerProofWorld();
    const { kit, options } = rig(world);
    const before = kit.files.get(CONFIG_PATH);
    assertRefused(
      await kit.run([...ENROL, '--yes'], { ...options, env: { CLAUDECODE: '1' } }),
      /^REFUSED teamrig owner enrol makes the owner's key, so it is refused where an agent runs it \(CLAUDECODE is set: .*\); the owner types it in their own terminal$/,
    );
    assertRefused(await kit.run([...ENROL, '--yes'], { ...options, host: NO_SESSION_HOST }), /^REFUSED teamrig owner enrol is for the person alone, /);
    assert.deepEqual(world.prompts, []);
    assert.equal(kit.files.get(CONFIG_PATH), before);
    ok(await kit.run(ENROL, { ...options, env: { CLAUDECODE: '1' } }));
  });

  it('takes only an adapter that makes a key, and a plain key name', async () => {
    const { kit, options } = rig();
    for (const [words, reason] of [
      [['owner', 'enrol'], /--adapter is required/],
      [['owner', 'enrol', '--adapter', 'none'], /--adapter takes the adapter that makes the owner's key, one of windows-hello, touch-id, polkit, security-key, not "none"/],
      [['owner', 'enrol', '--adapter', 'hello'], /not "hello"/],
      [[...ENROL, '--key', 'a b'], /--key takes 1 to 64 letters, digits, dots, dashes or underscores, not "a b"/],
      [[...ENROL, '--key', 'k'.repeat(65)], /--key takes 1 to 64/],
      [[...ENROL, 'extra'], /unexpected "extra"/],
    ] as const) {
      const result = await kit.run([...words], options);
      assert.equal(result.code, EXIT.usage, words.join(' '));
      assert.match([...result.stdout, ...result.stderr].join('\n'), reason, words.join(' '));
    }
  });

  it('refuses a config in an older layout until it is updated', async () => {
    const renamed: ConfigFormat = {
      version: CONFIG_VERSION + 1,
      migrations: [...CONFIG_MIGRATIONS, { from: CONFIG_VERSION, firstRelease: '9.0.0', apply: (config) => ({ config, changes: ['nothing'] }) }],
    };
    const world = ownerProofWorld();
    const { kit, options } = rig(world);
    assertRefused(await kit.run([...ENROL, '--yes'], { ...options, configFormat: renamed }), /an older layout, so a setting cannot change until it is updated/);
    assert.deepEqual(world.prompts, []);
  });
});
