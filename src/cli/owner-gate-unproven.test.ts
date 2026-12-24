import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CONFIG_VERSION } from '../config/types.ts';
import type { JsonRecord } from '../core/guards.ts';
import { NO_OWNER_PROOF } from '../owner-proof/port.ts';
import { CliHarness, TEAM, TEAM_HOME, type RunOptions } from '../testing/cli-harness.ts';
import { fakeOwnerProof, ownerProofWorld } from '../testing/fake-owner-proof.ts';
import { configSchemaPathOf } from './commands/config.ts';
import { EXIT, type SelfLocation } from './runtime.ts';

const SELF: SelfLocation = { node: 'node', script: join('/', 'opt', 'teamrig', 'dist', 'cli', 'main.js'), execArgv: [] };
const SCHEMA_TEXT = await readFile(new URL('../../plugins/teamrig/config.schema.json', import.meta.url), 'utf8');

/** A team whose owner enrolled a key, with budget.targetPct set in its file by hand, past the owner's key. */
async function handSetTeam(): Promise<{ kit: CliHarness; options: RunOptions }> {
  const world = ownerProofWorld();
  const adapter = fakeOwnerProof(world);
  const enrolled = await adapter.enrol('teamrig-owner');
  if (enrolled.kind !== 'enrolled') throw new Error(`not enrolled: ${enrolled.kind}`);
  const config: JsonRecord = { ...TEAM, configVersion: CONFIG_VERSION, budget: { targetPct: 95 }, owner: { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins: [{ ...enrolled.key }] } } };
  const kit = new CliHarness(config);
  await kit.files.write(configSchemaPathOf(SELF.script), SCHEMA_TEXT);
  return { kit, options: { self: SELF, env: { TEAMRIG_SESSION: 'lead' }, ownerProof: (id) => (id === 'windows-hello' ? adapter : NO_OWNER_PROOF) } };
}

async function gateRows(kit: CliHarness, options: RunOptions): Promise<string[]> {
  const result = await kit.run(['check', '--all'], options);
  assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
  return result.stdout.filter((line) => line.includes('OWNER-GATE-UNPROVEN'));
}

describe('check OWNER-GATE-UNPROVEN (T7521)', () => {
  it("tells the lead of an owner-gated key set by hand, until the owner's key signs it", async () => {
    const { kit, options } = await handSetTeam();
    const rows = await gateRows(kit, options);
    assert.equal(rows.length, 1, rows.join('\n'));
    assert.match(rows[0] ?? '', /OWNER-GATE-UNPROVEN budget\.targetPct is 95, which no act the owner's key signed set\./);

    const signed = await kit.run(['config', 'set', 'budget.targetPct', '90', '--yes'], options);
    assert.equal(signed.code, EXIT.ok, signed.stdout.join('\n'));
    assert.deepEqual(await gateRows(kit, options), [], 'the signed act accounts for the value now in the file');
  });

  it('clears once the owner signs the value as it stands, the config unchanged', async () => {
    const { kit, options } = await handSetTeam();
    const signed = await kit.run(['config', 'set', 'budget.targetPct', '95', '--yes'], options);
    assert.equal(signed.code, EXIT.ok, signed.stdout.join('\n'));
    assert.deepEqual(await gateRows(kit, options), []);
  });

  it('tells the lead of a signed revoke the log lost, until the owner signs the revoke as it stands', async () => {
    const { kit, options } = await handSetTeam();
    const log = join(TEAM_HOME, 'state', 'owner-acts.jsonl');
    const act = async (...args: string[]): Promise<void> => {
      const result = await kit.run([...args, '--yes'], options);
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      kit.clock.advance(60_000);
    };
    await act('config', 'set', 'budget.targetPct', '95');
    await act('roles', 'grant', 'github', '--holder', 'lead', '--commands', 'issue close');
    const beforeRevoke = kit.files.get(log) ?? '';
    await act('roles', 'revoke', 'github');
    assert.deepEqual(await gateRows(kit, options), []);

    await kit.files.write(log, beforeRevoke);
    const rows = await gateRows(kit, options);
    assert.equal(rows.length, 1, rows.join('\n'));
    assert.match(rows[0] ?? '', /no longer holds acts the owner's key signed, which decide serviceRoles\.github: "roles revoke github" signed at /);

    await act('roles', 'revoke', 'github');
    assert.deepEqual(await gateRows(kit, options), [], 'the revoke signed again accounts for the role that is gone');
  });
});
