import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { KitConfig } from '../config/types.ts';
import { teamPaths } from '../core/home.ts';
import { hostIdFile } from '../core/host-id.ts';
import { ledgerText, parseLedger } from '../owner-proof/nonce-store.ts';
import type { PinnedKey } from '../owner-proof/pin.ts';
import { NO_OWNER_PROOF, unprovedOwnerProof, type OwnerProofAdapter, type OwnerProofAdapters } from '../owner-proof/port.ts';
import type { ProveRefusal } from '../owner-proof/prove.ts';
import { isActId } from '../owner-proof/record.ts';
import { testConfig } from '../testing/config.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { fakeOwnerProof, ownerProofWorld, type OwnerProofWorld } from '../testing/fake-owner-proof.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { challengeCode } from '../owner-proof/challenge.ts';
import { readOwnerActs } from '../owner-acts/log.ts';
import { ownerProofLedger, ownerProofReader, proveOwnerAct, proveRefusalText, recordOwnerAct, shownActLines, teamProofState, type OwnerAct, type OwnerProofRuntime } from './owner-proof-act.ts';

const KIT = '/kit';
const PATHS = teamPaths(KIT, 'app', undefined);
const ACT: OwnerAct = { team: 'app', act: ['owner', 'decide', 'app/T1', '--approve'], commit: null, cardDigest: 'c'.repeat(64) };

interface Rig {
  readonly world: OwnerProofWorld;
  readonly adapter: OwnerProofAdapter;
  readonly files: MemoryFiles;
  readonly runtime: OwnerProofRuntime;
  readonly stdout: string[];
  readonly stderr: string[];
}

function rig(adapters?: OwnerProofAdapters): Rig {
  const world = ownerProofWorld();
  const adapter = fakeOwnerProof(world);
  const files = new MemoryFiles();
  const clock = new FakeClock(Date.parse('2030-01-08T10:00:00.000Z'));
  const stdout: string[] = [];
  const stderr: string[] = [];
  const runtime: OwnerProofRuntime = {
    files,
    clock,
    sleep: clock.sleep,
    pid: 4242,
    sessionProcesses: new FakeSessionProcesses(),
    newId: () => 'lock-1',
    ownerProof: adapters ?? ((id) => (id === 'windows-hello' ? adapter : NO_OWNER_PROOF)),
    out: { stdout: (line) => stdout.push(line), stderr: (line) => stderr.push(line) },
  };
  return { world, adapter, files, runtime, stdout, stderr };
}

async function pinOf(adapter: OwnerProofAdapter): Promise<PinnedKey> {
  const outcome = await adapter.enrol('teamrig-owner');
  if (outcome.kind !== 'enrolled') throw new Error(`not enrolled: ${outcome.kind}`);
  return outcome.key;
}

function configOf(pins: readonly PinnedKey[], adapter = 'windows-hello'): KitConfig {
  return testConfig({ owner: { proof: { adapter, ttlSeconds: 300, pins: pins.map((pin) => ({ ...pin })) } } });
}

describe('teamProofState', () => {
  it('is off with no pin, asking the adapter nothing', async () => {
    const asked: string[] = [];
    const ownerProof: OwnerProofAdapters = (id) => {
      asked.push(id);
      return NO_OWNER_PROOF;
    };
    const r = rig(ownerProof);
    assert.deepEqual(await teamProofState(r.runtime, PATHS, testConfig()), { kind: 'off' });
    assert.deepEqual(asked, []);
    assert.equal(r.files.get(PATHS.ownerProofEnrolment), undefined, 'no enrolment is recorded with no pin');
  });

  it('is on with a pin and a ready adapter, and turned down when the adapter is not ready', async () => {
    const r = rig();
    const pin = await pinOf(r.adapter);
    assert.deepEqual(await teamProofState(r.runtime, PATHS, configOf([pin])), { kind: 'on', adapter: 'windows-hello', pins: [pin] });
    const unproved = rig(unprovedOwnerProof);
    assert.deepEqual(await teamProofState(unproved.runtime, PATHS, configOf([pin])), { kind: 'turned-down', why: 'adapter-unavailable' });
  });

  it('turns the proof down, never off, once a config write empties the pins of an enrolled key (security T5908 G1)', async () => {
    const r = rig();
    const pin = await pinOf(r.adapter);
    await teamProofState(r.runtime, PATHS, configOf([pin]));
    assert.ok(r.files.get(PATHS.ownerProofEnrolment) !== undefined, 'the first read with a pin records the enrolment');
    assert.deepEqual(await teamProofState(r.runtime, PATHS, configOf([])), { kind: 'turned-down', why: 'no-pins' });
    assert.deepEqual(await teamProofState(r.runtime, PATHS, configOf([], 'none')), { kind: 'turned-down', why: 'no-pins' });
  });
});

describe('proveOwnerAct', () => {
  it('asks nothing and writes nothing while the proof is off', async () => {
    const r = rig();
    assert.deepEqual(await proveOwnerAct(r.runtime, PATHS, testConfig(), { kind: 'off' }, ACT), { kind: 'off' });
    assert.deepEqual(r.world.prompts, []);
    assert.equal(r.files.get(PATHS.ownerProofNonces), undefined);
    assert.equal(r.files.get(hostIdFile(KIT)), undefined);
    assert.deepEqual(r.stderr, []);
  });

  it("prints the act and the signed challenge's code on stderr before the prompt, stdout left to the command (T4758 C6)", async () => {
    const r = rig();
    const config = configOf([await pinOf(r.adapter)]);
    const outcome = await proveOwnerAct(r.runtime, PATHS, config, await teamProofState(r.runtime, PATHS, config), ACT);
    if (outcome.kind !== 'proved') throw new Error(JSON.stringify(outcome));
    assert.deepEqual(r.stderr, shownActLines({ act: ACT.act, commit: null, code: challengeCode(outcome.record.challenge) }, 300));
    assert.deepEqual(r.stdout, []);
  });

  it("signs the act with this machine's host id, spends its nonce in the team's ledger and names a UUID act id", async () => {
    const r = rig();
    const config = configOf([await pinOf(r.adapter)]);
    const outcome = await proveOwnerAct(r.runtime, PATHS, config, await teamProofState(r.runtime, PATHS, config), ACT);
    assert.equal(outcome.kind, 'proved', JSON.stringify(outcome));
    if (outcome.kind !== 'proved') return;
    const { record } = outcome;
    assert.deepEqual(record.challenge.act, ACT.act);
    assert.equal(record.challenge.cardDigest, ACT.cardDigest);
    assert.equal(record.challenge.hostId, r.files.get(hostIdFile(KIT))?.trim());
    assert.equal(isActId(record.actId), true, record.actId);
    const ledger = parseLedger(r.files.get(PATHS.ownerProofNonces), PATHS.ownerProofNonces);
    assert.deepEqual(
      ledger.map((entry) => [entry.nonce, entry.spentBy]),
      [[record.challenge.nonce, record.actId]],
    );
  });

  it('refuses when the owner declines at the prompt', async () => {
    const r = rig();
    const config = configOf([await pinOf(r.adapter)]);
    r.world.gesture = 'decline';
    const outcome = await proveOwnerAct(r.runtime, PATHS, config, await teamProofState(r.runtime, PATHS, config), ACT);
    assert.deepEqual(outcome, { kind: 'refused', refusal: { kind: 'declined' } });
  });
});

describe('recordOwnerAct (T7521)', () => {
  const AT = Date.parse('2030-01-08T09:59:59.000Z');

  it("appends the signed act, when it was dated and the key's proof to the team's owner-act log", async () => {
    const r = rig();
    const config = configOf([await pinOf(r.adapter)]);
    const outcome = await proveOwnerAct(r.runtime, PATHS, config, await teamProofState(r.runtime, PATHS, config), ACT);
    if (outcome.kind !== 'proved') throw new Error(JSON.stringify(outcome));
    await recordOwnerAct(r.runtime, PATHS, config, { at: AT, act: ACT.act, outcome });
    assert.deepEqual(readOwnerActs(r.files.get(PATHS.ownerActs) ?? ''), [{ kind: 'act', line: { at: new Date(AT).toISOString(), act: ACT.act, ownerProof: outcome.record } }]);
  });

  it("keeps the act beside its nonce in the ledger, so a line the log loses later shows", async () => {
    const r = rig();
    const config = configOf([await pinOf(r.adapter)]);
    const outcome = await proveOwnerAct(r.runtime, PATHS, config, await teamProofState(r.runtime, PATHS, config), ACT);
    if (outcome.kind !== 'proved') throw new Error(JSON.stringify(outcome));
    const { challenge } = outcome.record;
    assert.deepEqual(await ownerProofLedger(r.runtime, PATHS, config).keptActs(), [], 'a proved act is kept only once its line is written');
    await recordOwnerAct(r.runtime, PATHS, config, { at: AT, act: ACT.act, outcome });
    assert.deepEqual(await ownerProofLedger(r.runtime, PATHS, config).keptActs(), [{ nonce: challenge.nonce, issuedAt: challenge.issuedAt, act: ACT.act }]);
  });

  it('writes the line before the ledger keeps the act, so a run that stops between them reads as no lost line', async () => {
    const r = rig();
    const config = configOf([await pinOf(r.adapter)]);
    const outcome = await proveOwnerAct(r.runtime, PATHS, config, await teamProofState(r.runtime, PATHS, config), ACT);
    if (outcome.kind !== 'proved') throw new Error(JSON.stringify(outcome));
    await r.files.write(PATHS.ownerProofNonces, ledgerText([]));
    await assert.rejects(recordOwnerAct(r.runtime, PATHS, config, { at: AT, act: ACT.act, outcome }), /only an act that spent its nonce is kept/);
    assert.equal(readOwnerActs(r.files.get(PATHS.ownerActs) ?? '').length, 1);
  });

  it('writes nothing for an act run with the proof off', async () => {
    const r = rig();
    await recordOwnerAct(r.runtime, PATHS, testConfig(), { at: AT, act: ACT.act, outcome: { kind: 'off' } });
    assert.equal(r.files.get(PATHS.ownerActs), undefined);
    assert.equal(r.files.get(PATHS.ownerProofNonces), undefined);
  });
});

describe('ownerProofReader (T5900)', () => {
  it('reads nothing until asked, then the host id the proof signed and its nonce spent by the act, without spending more', async () => {
    const r = rig();
    const reader = ownerProofReader(r.runtime, PATHS, testConfig());
    assert.equal(r.files.get(hostIdFile(KIT)), undefined);
    assert.deepEqual(await reader.nonceOf('f'.repeat(64)), { kind: 'unknown' });
    const config = configOf([await pinOf(r.adapter)]);
    const outcome = await proveOwnerAct(r.runtime, PATHS, config, await teamProofState(r.runtime, PATHS, config), ACT);
    if (outcome.kind !== 'proved') throw new Error(JSON.stringify(outcome));
    const { challenge, actId } = outcome.record;
    assert.equal(await reader.hostId(), challenge.hostId);
    const before = r.files.get(PATHS.ownerProofNonces);
    const state = await reader.nonceOf(challenge.nonce);
    assert.equal(state.kind, 'used');
    if (state.kind === 'used') assert.equal(state.spentBy, actId);
    assert.equal(r.files.get(PATHS.ownerProofNonces), before);
  });
});

describe('shownActLines', () => {
  it('names the act as the command it is, the commit when there is one, the code and how long it can be signed', () => {
    assert.deepEqual(shownActLines({ act: ['owner', 'decide', 'app/T1', '--approve'], commit: 'a'.repeat(40), code: 'e85a-5f8b' }, 300), [
      "the owner's key is asked to sign: teamrig owner decide app/T1 --approve",
      `  commit ${'a'.repeat(40)}`,
      '  code e85a-5f8b, signable for 300 s',
      '  decline any key prompt you did not start here',
    ]);
    assert.equal(shownActLines({ act: ['config', 'set'], commit: null, code: '0000-0000' }, 60).some((line) => line.includes('commit')), false);
  });
});

describe('proveRefusalText', () => {
  it('says why in words the owner reads', () => {
    assert.equal(proveRefusalText({ kind: 'declined' }), 'the owner declined the proof at the prompt');
    assert.equal(
      proveRefusalText({ kind: 'turned-down', why: 'adapter-unavailable' }),
      "the owner proof is turned down: owner.proof.adapter's key cannot sign on this system now",
    );
    assert.equal(proveRefusalText({ kind: 'key-ambiguous', keyIds: ['a', 'b'] }), 'several owner keys are pinned (a, b) and the act names none to sign with');
  });

  it('names every refusal by its own words, each turned-down reason and the detail it carries', () => {
    const cases: readonly (readonly [ProveRefusal, string])[] = [
      [{ kind: 'turned-down', why: 'no-pins' }, 'the owner proof is turned down: a key was enrolled but owner.proof.pins holds none now'],
      [{ kind: 'turned-down', why: 'adapter-none' }, 'the owner proof is turned down: a key was enrolled but owner.proof.adapter is none now'],
      [{ kind: 'adapter-changed', configured: 'windows-hello', running: 'none' }, 'the owner proof is set for windows-hello, but this run has none'],
      [{ kind: 'key-unknown', keyId: 'old-key' }, 'no pinned owner key is named old-key'],
      [{ kind: 'unavailable', why: 'no TPM' }, "the owner's key could not sign: no TPM"],
      [{ kind: 'not-verified', reason: 'bad-signature' }, "the owner's proof did not verify (bad-signature)"],
    ];
    for (const [refusal, text] of cases) assert.equal(proveRefusalText(refusal), text, refusal.kind);
  });
});
