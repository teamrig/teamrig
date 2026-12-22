import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { settingRows } from '../config/settings.ts';
import type { KitConfig, ServiceRoleConfig } from '../config/types.ts';
import { teamPaths } from '../core/home.ts';
import type { JsonRecord } from '../core/guards.ts';
import { readOwnerActs } from '../owner-acts/log.ts';
import { NO_OWNER_PROOF } from '../owner-proof/port.ts';
import type { ProofState } from '../owner-proof/state.ts';
import { testConfig } from '../testing/config.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { fakeOwnerProof, ownerProofWorld } from '../testing/fake-owner-proof.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { configSetAct } from './commands/config.ts';
import { rolesGrantAct } from './commands/roles.ts';
import { ownerGateWarnings, type OwnerGateCheck } from './owner-gate-check.ts';
import { ownerProofReader, proveOwnerAct, recordOwnerAct, teamProofState, type OwnerProofRuntime } from './owner-proof-act.ts';

const PATHS = teamPaths('/kit', 'app', undefined);
const NOW = '2030-01-08T10:00:00.000Z';
const SCHEMA: JsonRecord = {
  type: 'object',
  properties: {
    budget: { type: 'object', properties: { overAction: { type: 'string', enum: ['warn', 'ask-lead', 'ask', 'block'], default: 'warn' } } },
  },
};

interface Rig {
  readonly runtime: OwnerProofRuntime;
  readonly files: MemoryFiles;
  readonly config: KitConfig;
  /** Signs `act` with the owner's key and appends its line, as an owner-only command does once its change is written. */
  readonly sign: (act: readonly string[], team?: string) => Promise<void>;
}

async function rig(): Promise<Rig> {
  const world = ownerProofWorld();
  const adapter = fakeOwnerProof(world);
  const enrolled = await adapter.enrol('teamrig-owner');
  if (enrolled.kind !== 'enrolled') throw new Error(`not enrolled: ${enrolled.kind}`);
  const clock = new FakeClock(Date.parse(NOW));
  const files = new MemoryFiles();
  const runtime: OwnerProofRuntime = {
    files,
    clock,
    sleep: clock.sleep,
    pid: 4242,
    sessionProcesses: new FakeSessionProcesses(),
    newId: () => 'lock-1',
    ownerProof: (id) => (id === 'windows-hello' ? adapter : NO_OWNER_PROOF),
    out: { stdout: () => undefined, stderr: () => undefined },
  };
  const config = testConfig({ owner: { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins: [{ ...enrolled.key }] } } });
  const sign = async (act: readonly string[], team: string = PATHS.team): Promise<void> => {
    const at = clock.now();
    const outcome = await proveOwnerAct(runtime, PATHS, config, await teamProofState(runtime, PATHS, config), { team, act, commit: null, cardDigest: null });
    if (outcome.kind === 'refused') throw new Error(JSON.stringify(outcome));
    await recordOwnerAct(runtime, PATHS, config, { at, act, outcome });
  };
  return { runtime, files, config, sign };
}

interface CheckOptions {
  readonly raw?: JsonRecord;
  readonly roles?: Readonly<Record<string, ServiceRoleConfig>>;
  readonly state?: () => Promise<ProofState>;
  readonly pins?: OwnerGateCheck['pins'];
}

function checkOf(r: Rig, options: CheckOptions = {}): OwnerGateCheck {
  return {
    team: PATHS.team,
    logPath: PATHS.ownerActs,
    state: options.state ?? (() => teamProofState(r.runtime, PATHS, r.config)),
    pins: options.pins ?? r.config.owner.proof.pins,
    reads: ownerProofReader(r.runtime, PATHS, r.config),
    entries: async () => readOwnerActs((await r.files.read(PATHS.ownerActs)) ?? ''),
    rows: async () => settingRows(SCHEMA, options.raw ?? {}, []),
    roles: options.roles ?? {},
  };
}

async function keysOf(check: OwnerGateCheck): Promise<readonly string[]> {
  return (await ownerGateWarnings(check)).map((warning) => warning.key);
}

/** The log's one line with its signed act words swapped, as a hand edit of the line would leave it. */
async function swapActWords(files: MemoryFiles, from: string, to: string): Promise<void> {
  const text = (await files.read(PATHS.ownerActs)) ?? '';
  await files.write(PATHS.ownerActs, text.replace(`"${from}"`, `"${to}"`));
}

describe('ownerGateWarnings', () => {
  it('reads nothing past the state while the proof is off', async () => {
    const r = await rig();
    let reads = 0;
    const check: OwnerGateCheck = {
      ...checkOf(r, { raw: { budget: { overAction: 'block' } } }),
      state: async () => ({ kind: 'off' }),
      entries: async () => {
        reads += 1;
        return [];
      },
    };
    assert.deepEqual(await ownerGateWarnings(check), []);
    assert.equal(reads, 0);
  });

  it("holds an owner-gated key the owner's key signed, and warns nothing", async () => {
    const r = await rig();
    await r.sign(configSetAct('budget.overAction', 'block'));
    assert.deepEqual(await keysOf(checkOf(r, { raw: { budget: { overAction: 'block' } } })), []);
  });

  it('warns of an owner-gated key set by hand, naming the key and the owner gate', async () => {
    const r = await rig();
    const [warning] = await ownerGateWarnings(checkOf(r, { raw: { budget: { overAction: 'block' } } }));
    assert.equal(warning?.key, 'owner-gate-unproven budget.overAction');
    assert.equal(warning?.source, 'the owner gate check [owner.proof]');
    assert.match(warning?.text ?? '', /^OWNER-GATE-UNPROVEN budget\.overAction is "block", which no act the owner's key signed set\. /);
    assert.deepEqual(warning?.names, ['budget.overAction']);
  });

  it('counts nothing for a line whose signed words were changed after, and names it once', async () => {
    const r = await rig();
    await r.sign(configSetAct('budget.overAction', 'ask'));
    await swapActWords(r.files, 'ask', 'block');
    const warnings = await ownerGateWarnings(checkOf(r, { raw: { budget: { overAction: 'block' } } }));
    assert.deepEqual(
      warnings.map((warning) => warning.key),
      ['owner-gate-unproven lines', 'owner-gate-unproven budget.overAction'],
    );
    assert.match(warnings[0]?.text ?? '', /the config set at 2030-01-08T10:00:00\.000Z \(other-act\)/);
    assert.deepEqual(warnings[0]?.names, [PATHS.ownerActs]);
  });

  it("counts nothing for a line another team's act signed", async () => {
    const r = await rig();
    await r.sign(configSetAct('budget.overAction', 'block'), 'other');
    assert.deepEqual(await keysOf(checkOf(r, { raw: { budget: { overAction: 'block' } } })), ['owner-gate-unproven lines', 'owner-gate-unproven budget.overAction']);
  });

  it('counts nothing for a line dated far from when its proof was issued', async () => {
    const r = await rig();
    await r.sign(configSetAct('budget.overAction', 'block'));
    const text = (await r.files.read(PATHS.ownerActs)) ?? '';
    await r.files.write(PATHS.ownerActs, text.replace(`"at":"${NOW}"`, '"at":"2030-01-05T10:00:00.000Z"'));
    const warnings = await ownerGateWarnings(checkOf(r, { raw: { budget: { overAction: 'block' } } }));
    assert.match(warnings[0]?.text ?? '', /\(issued at .*, not when the line was written\)/);
    assert.equal(warnings.length, 2);
  });

  it('names an unreadable line by its number, and still checks the signed lines around it', async () => {
    const r = await rig();
    await r.files.write(PATHS.ownerActs, 'not json\n');
    await r.sign(configSetAct('budget.overAction', 'block'));
    const warnings = await ownerGateWarnings(checkOf(r, { raw: { budget: { overAction: 'block' } } }));
    assert.deepEqual(
      warnings.map((warning) => warning.key),
      ['owner-gate-unproven lines'],
    );
    assert.match(warnings[0]?.text ?? '', /line 1 \(not JSON\)/);
  });

  it('checks the lines against the pinned keys while the adapter cannot sign here', async () => {
    const r = await rig();
    await r.sign(configSetAct('budget.overAction', 'block'));
    const check = checkOf(r, { raw: { budget: { overAction: 'block' } }, state: async () => ({ kind: 'turned-down', why: 'adapter-unavailable' }) });
    assert.deepEqual(await keysOf(check), []);
  });

  it('tells once why every line fails when no pinned key is left', async () => {
    const r = await rig();
    await r.sign(configSetAct('budget.overAction', 'block'));
    const check = checkOf(r, { raw: { budget: { overAction: 'block' } }, state: async () => ({ kind: 'turned-down', why: 'no-pins' }), pins: [] });
    const warnings = await ownerGateWarnings(check);
    assert.deepEqual(
      warnings.map((warning) => warning.key),
      ['owner-gate-unproven proof', 'owner-gate-unproven lines', 'owner-gate-unproven budget.overAction'],
    );
    assert.match(warnings[1]?.text ?? '', /\(unknown-key\)/);
  });

  it('holds a signed service role grant and warns of a holder added by hand', async () => {
    const r = await rig();
    await r.sign(rolesGrantAct('ship', { kind: 'session', id: 's-1' }, ['queue ship']));
    const roles = { ship: { holders: ['s-1', 's-2'], commands: ['queue ship'] } } satisfies Record<string, ServiceRoleConfig>;
    assert.deepEqual(await keysOf(checkOf(r, { roles })), ['owner-gate-unproven serviceRoles.ship.holders.s-2']);
  });
});
