import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { KitConfig } from '../config/types.ts';
import { teamPaths } from '../core/home.ts';
import type { SignedClearance } from '../issues/read.ts';
import { ownerActChange } from '../owner-acts/claims.ts';
import { NO_OWNER_PROOF } from '../owner-proof/port.ts';
import type { ProofState } from '../owner-proof/state.ts';
import { testConfig } from '../testing/config.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { fakeOwnerProof, ownerProofWorld } from '../testing/fake-owner-proof.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { proveOwnerAct, recordOwnerAct, teamProofState, type OwnerProofRuntime } from './owner-proof-act.ts';
import { issueClearAct, signedClearanceOf } from './signed-clearance.ts';

const PATHS = teamPaths('/kit', 'app', undefined);
const THREAD = 'acme/web#7';
const HASH = 'a'.repeat(64);
const OTHER_HASH = 'b'.repeat(64);

interface Rig {
  readonly files: MemoryFiles;
  readonly config: KitConfig;
  readonly clock: FakeClock;
  /** What the commands said on stderr. */
  readonly said: string[];
  /** Signs `act` with the owner's key for `team` and appends its line, as an owner-only command does. */
  readonly sign: (act: readonly string[], team?: string) => Promise<void>;
  /** The clearance of a fresh command, with the proof in `state`. */
  readonly clearance: (state?: ProofState['kind'], config?: KitConfig) => SignedClearance | undefined;
}

async function rig(): Promise<Rig> {
  const adapter = fakeOwnerProof(ownerProofWorld());
  const enrolled = await adapter.enrol('teamrig-owner');
  if (enrolled.kind !== 'enrolled') throw new Error(`not enrolled: ${enrolled.kind}`);
  const clock = new FakeClock(Date.parse('2030-01-08T10:00:00.000Z'));
  const files = new MemoryFiles();
  const said: string[] = [];
  const runtime: OwnerProofRuntime = {
    files,
    clock,
    sleep: clock.sleep,
    pid: 4242,
    sessionProcesses: new FakeSessionProcesses(),
    newId: () => 'lock-1',
    ownerProof: (id) => (id === 'windows-hello' ? adapter : NO_OWNER_PROOF),
    out: {
      stdout: () => undefined,
      stderr: (line) => {
        said.push(line);
      },
    },
  };
  const config = testConfig({ owner: { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins: [{ ...enrolled.key }] } } });
  const sign = async (act: readonly string[], team: string = PATHS.team): Promise<void> => {
    const at = clock.now();
    const outcome = await proveOwnerAct(runtime, PATHS, config, await teamProofState(runtime, PATHS, config), { team, act, commit: null, cardDigest: null });
    if (outcome.kind === 'refused') throw new Error(JSON.stringify(outcome));
    await recordOwnerAct(runtime, PATHS, config, { at, act, outcome });
    said.length = 0;
  };
  return { files, config, clock, said, sign, clearance: (state = 'on', own = config) => signedClearanceOf(runtime, { paths: PATHS, config: own }, state) };
}

const logOf = async ({ files }: Rig): Promise<string> => (await files.read(PATHS.ownerActs)) ?? '';

describe('signedClearanceOf (T7895)', () => {
  it('clears the text the key signed, in its own thread alone, for as long as the line stands', async () => {
    const r = await rig();
    await r.sign(issueClearAct(THREAD, HASH));
    r.clock.advance(30 * 86_400_000);
    assert.equal(await r.clearance()?.(THREAD, HASH), true);
    assert.equal(await r.clearance()?.(THREAD, OTHER_HASH), false);
    assert.equal(await r.clearance()?.('acme/web#8', HASH), false);
    await r.files.write(PATHS.ownerActs, '');
    assert.equal(await r.clearance()?.(THREAD, HASH), false);
  });

  it('is there only while the proof is on', async () => {
    const r = await rig();
    await r.sign(issueClearAct(THREAD, HASH));
    assert.equal(r.clearance('off'), undefined);
    assert.equal(r.clearance('turned-down'), undefined);
  });

  it('clears nothing by a line whose words were changed, or by one signed for another team, another act or a key no longer pinned', async () => {
    const edited = await rig();
    await edited.sign(issueClearAct(THREAD, OTHER_HASH));
    await edited.files.write(PATHS.ownerActs, (await logOf(edited)).replaceAll(OTHER_HASH, HASH));
    assert.equal(await edited.clearance()?.(THREAD, HASH), false);

    const elsewhere = await rig();
    await elsewhere.sign(issueClearAct(THREAD, HASH), 'another-team');
    await elsewhere.sign([...issueClearAct(THREAD, HASH), '--more']);
    assert.equal(await elsewhere.clearance()?.(THREAD, HASH), false);

    const unpinned = await rig();
    await unpinned.sign(issueClearAct(THREAD, HASH));
    assert.equal(await unpinned.clearance('on', (await rig()).config)?.(THREAD, HASH), false);
  });

  it('reads past a line that is no act, and past one that fails, to the one that holds', async () => {
    const r = await rig();
    await r.sign(issueClearAct(THREAD, HASH), 'another-team');
    await r.files.write(PATHS.ownerActs, `not json\n${await logOf(r)}`);
    await r.sign(issueClearAct(THREAD, HASH));
    assert.equal(await r.clearance()?.(THREAD, HASH), true);
  });

  it('clears nothing while the nonce ledger cannot be read, and says so once', async () => {
    const r = await rig();
    await r.sign(issueClearAct(THREAD, HASH));
    await r.files.write(PATHS.ownerProofNonces, 'not json');
    const cleared = r.clearance();
    assert.deepEqual([await cleared?.(THREAD, HASH), await cleared?.(THREAD, HASH)], [false, false]);
    assert.equal(r.said.length, 1);
    assert.match(r.said[0] ?? '', /^NOTE the texts the owner cleared stay held: the owner-proof nonce ledger /u);
  });

  it('signs words that change no config, so the owner gate check takes nothing from them', () => {
    assert.equal(ownerActChange(issueClearAct(THREAD, HASH)), undefined);
  });
});
