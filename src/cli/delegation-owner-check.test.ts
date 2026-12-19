import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { KitConfig } from '../config/types.ts';
import { teamPaths } from '../core/home.ts';
import type { Grant } from '../delegations/log.ts';
import { grantAct } from '../delegations/owner-act.ts';
import { NO_OWNER_PROOF } from '../owner-proof/port.ts';
import type { ProofState } from '../owner-proof/state.ts';
import { testConfig } from '../testing/config.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { fakeOwnerProof, ownerProofWorld } from '../testing/fake-owner-proof.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { grantOwnerCheck } from './delegation-owner-check.ts';
import { ownerProofReader, proveOwnerAct, teamProofState, type OwnerProofRuntime } from './owner-proof-act.ts';

const PATHS = teamPaths('/kit', 'app', undefined);
const NOW = '2030-01-08T10:00:00.000Z';
const GRANT: Grant = {
  kind: 'grant',
  class: 'rebuildable-data',
  gate: 'destructive data operations',
  to: 'lead',
  conditions: '/app/conditions.md',
  sha256: 'a'.repeat(64),
  until: '2030-03-31',
  evidence: ['parity'],
  trialUses: 3,
  vetoHours: 24,
  by: 'owner',
  at: NOW,
};

interface Rig {
  readonly runtime: OwnerProofRuntime;
  readonly config: KitConfig;
  /** The grant with the proof the owner's key made for it at the rig's clock. */
  readonly signed: (grant: Grant) => Promise<Grant>;
}

async function rig(): Promise<Rig> {
  const world = ownerProofWorld();
  const adapter = fakeOwnerProof(world);
  const enrolled = await adapter.enrol('teamrig-owner');
  if (enrolled.kind !== 'enrolled') throw new Error(`not enrolled: ${enrolled.kind}`);
  const clock = new FakeClock(Date.parse(NOW));
  const runtime: OwnerProofRuntime = {
    files: new MemoryFiles(),
    clock,
    sleep: clock.sleep,
    pid: 4242,
    sessionProcesses: new FakeSessionProcesses(),
    newId: () => 'lock-1',
    ownerProof: (id) => (id === 'windows-hello' ? adapter : NO_OWNER_PROOF),
    out: { stdout: () => undefined, stderr: () => undefined },
  };
  const config = testConfig({ owner: { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins: [{ ...enrolled.key }] } } });
  const signed = async (grant: Grant): Promise<Grant> => {
    const outcome = await proveOwnerAct(runtime, PATHS, config, await teamProofState(runtime, PATHS, config), grantAct(PATHS.team, grant));
    if (outcome.kind !== 'proved') throw new Error(JSON.stringify(outcome));
    return { ...grant, ownerProof: outcome.record };
  };
  return { runtime, config, signed };
}

function checkOf(r: Rig, state: () => Promise<ProofState>): ReturnType<typeof grantOwnerCheck> {
  return grantOwnerCheck({ team: PATHS.team, state, reads: ownerProofReader(r.runtime, PATHS, r.config) });
}

describe('grantOwnerCheck', () => {
  it('passes every grant while the proof is off, and reads the proof state once a read, only when asked', async () => {
    const r = await rig();
    let reads = 0;
    const check = checkOf(r, async () => {
      reads += 1;
      return { kind: 'off' };
    });
    assert.equal(reads, 0, 'no grant asked, no state read');
    assert.equal(await check(GRANT), undefined);
    assert.equal(await check({ ...GRANT, class: 'raw-trades' }), undefined);
    assert.equal(reads, 1);
  });

  it("passes a grant whose proof the owner's key made when the grant was written", async () => {
    const r = await rig();
    const check = checkOf(r, () => teamProofState(r.runtime, PATHS, r.config));
    assert.equal(await check(await r.signed(GRANT)), undefined);
  });

  it('refuses a proof issued days after the time the grant line shows, though it signed that very line', async () => {
    const r = await rig();
    const check = checkOf(r, () => teamProofState(r.runtime, PATHS, r.config));
    const dated = await r.signed({ ...GRANT, at: '2030-01-05T10:00:00.000Z' });
    assert.equal(await check(dated), `its owner proof was issued at ${dated.ownerProof?.challenge.issuedAt ?? ''}, not when the grant was written`);
  });

  it('refuses a proof issued well before the time the grant line shows', async () => {
    const r = await rig();
    const check = checkOf(r, () => teamProofState(r.runtime, PATHS, r.config));
    const dated = await r.signed({ ...GRANT, at: '2030-01-08T11:00:00.000Z' });
    assert.match((await check(dated)) ?? '', /^its owner proof was issued at .*, not when the grant was written$/);
  });
});
