import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { holdingFreeze, parsePipelineFreezes, PIPELINE_FREEZES_FILE } from '../delivery/pipeline-freezes.ts';
import { commandLine } from '../test-run/shell.ts';
import { CLI_PID, CliHarness, KIT, TEAM } from '../testing/cli-harness.ts';
import { FakeSteps } from '../testing/fake-steps.ts';
import { EXIT } from './runtime.ts';

/** The freezes beside the host lock in the kit home, where every team on the host reads them. */
const FREEZES = join(KIT, PIPELINE_FREEZES_FILE);
/** TEAM with alpha its delivery owner. */
const OWNED = { ...TEAM, roles: { lead: 'lead', deliveryOwner: 'alpha' } };

function freezesIn(kit: CliHarness): unknown {
  return JSON.parse(kit.files.get(FREEZES) ?? 'null');
}

describe('teamrig pipeline freeze', () => {
  it('freezes every step kind from now to --to and prints FROZEN with its id', async () => {
    const kit = new CliHarness(OWNED);
    assert.deepEqual(await kit.run(['pipeline', 'freeze', '--session', 'alpha', '--to', '12:00', '--reason', 'PC downtime']), {
      code: EXIT.ok,
      stdout: ['FROZEN F1 2030-01-08 10:00 UTC → 2030-01-08 12:00 UTC, all steps, by alpha (PC downtime)'],
      stderr: [],
    });
    assert.deepEqual(freezesIn(kit), [{ id: 'F1', session: 'alpha', from: '2030-01-08T10:00:00.000Z', to: '2030-01-08T12:00:00.000Z', reason: 'PC downtime', at: '2030-01-08T10:00:00.000Z' }]);
  });

  it('freezes the kinds --kinds names from --from, by the lead', async () => {
    const kit = new CliHarness(OWNED);
    const result = await kit.run(['pipeline', 'freeze', '--session', 'lead', '--from', '2030-01-09 00:00', '--to', '2030-01-09 02:00', '--kinds', 'merge,deploy', '--reason', 'backup']);
    assert.deepEqual(result.stdout, ['FROZEN F1 2030-01-09 00:00 UTC → 2030-01-09 02:00 UTC, merge,deploy, by lead (backup)']);
  });

  it('refuses a session that is neither the lead nor the delivery owner, writing nothing', async () => {
    const kit = new CliHarness(OWNED);
    assert.deepEqual(await kit.run(['pipeline', 'freeze', '--session', 'bravo', '--to', '12:00', '--reason', 'PC downtime']), {
      code: EXIT.refused,
      stdout: ['REFUSED only the lead or the delivery owner (app-lead, app-alpha) freezes the pipeline'],
      stderr: [],
    });
    assert.equal(kit.files.get(FREEZES), undefined);
  });

  it('refuses an end before the start, and is a usage error for an unknown kind or a time it cannot read', async () => {
    const kit = new CliHarness(OWNED);
    assert.deepEqual((await kit.run(['pipeline', 'freeze', '--session', 'lead', '--to', '09:00', '--reason', 'late'])).stdout, ['REFUSED a freeze ends after it starts']);
    const unknown = await kit.run(['pipeline', 'freeze', '--session', 'lead', '--to', '12:00', '--kinds', 'merge,nap', '--reason', 'x']);
    assert.equal(unknown.code, EXIT.usage);
    assert.ok([...unknown.stdout, ...unknown.stderr].some((line) => line.includes('--kinds "merge,nap": nap is not a step kind (build, test, lint, push, merge, deploy, other, ship)')), JSON.stringify(unknown));
    assert.equal((await kit.run(['pipeline', 'freeze', '--session', 'lead', '--to', 'soon', '--reason', 'x'])).code, EXIT.usage);
    assert.equal(kit.files.get(FREEZES), undefined);
  });
});

describe('teamrig pipeline freeze --while', () => {
  const MINUTE = 60_000;
  const BACKUP = ['pipeline', 'freeze', '--session', 'alpha', '--while', '--reason', 'backup', '--', 'backup.sh', '--full'];
  const FROZEN = 'FROZEN F1 2030-01-08 10:00 UTC → 2030-01-15 10:00 UTC, all steps, by alpha (backup), while process 4242 runs';
  const UNFROZEN = 'UNFROZEN F1 2030-01-08 10:00 UTC → 2030-01-08 10:05 UTC, all steps, by alpha (backup), while process 4242 runs';

  /** Whether a test step may start now, read from the freezes file while this process still runs. */
  function testHeld(kit: CliHarness): boolean {
    const read = parsePipelineFreezes(kit.files.get(FREEZES));
    return read.kind === 'read' && holdingFreeze(read.freezes, kit.clock.now(), 'test', (pid) => pid === CLI_PID) !== undefined;
  }

  it('holds the pipeline while its command runs, held by this process, and ends the freeze when the command passes', async () => {
    const kit = new CliHarness(OWNED);
    const held: boolean[] = [];
    const steps = new FakeSteps(kit.clock).ends(0, 5 * MINUTE).whileRunning(async () => {
      held.push(testHeld(kit));
    });
    assert.deepEqual(await kit.run(BACKUP, { steps, platform: 'linux' }), { code: EXIT.ok, stdout: [FROZEN, UNFROZEN], stderr: [] });
    assert.deepEqual(held, [true]);
    assert.deepEqual(
      steps.ran.map((request) => [request.command, request.timeoutMs]),
      [[commandLine(['backup.sh', '--full'], 'linux'), 7 * 24 * 60 * MINUTE]],
      'the command is killed at the longest a freeze may last',
    );
    assert.equal(testHeld(kit), false);
  });

  it('ends the freeze when the command fails, and says how it ended', async () => {
    const kit = new CliHarness(OWNED);
    const steps = new FakeSteps(kit.clock).ends(1, 5 * MINUTE);
    assert.deepEqual(await kit.run(BACKUP, { steps }), { code: EXIT.failed, stdout: [FROZEN, UNFROZEN, 'FAILED the command exited 1'], stderr: [] });
    assert.equal(testHeld(kit), false);
  });

  it('kills the command at --to, and ends the freeze', async () => {
    const kit = new CliHarness(OWNED);
    const steps = new FakeSteps(kit.clock).ends({ kind: 'timedOut' }, 2 * 60 * MINUTE);
    const result = await kit.run([...BACKUP.slice(0, 7), '--to', '12:00', ...BACKUP.slice(7)], { steps });
    assert.deepEqual(result.stdout.slice(1), [
      'UNFROZEN F1 2030-01-08 10:00 UTC → 2030-01-08 12:00 UTC, all steps, by alpha (backup), while process 4242 runs',
      'FAILED the command ran until the freeze ended and was killed',
    ]);
    assert.deepEqual([result.code, steps.ran.map((request) => request.timeoutMs)], [EXIT.failed, [2 * 60 * MINUTE]]);
  });

  it('says so when the lead ended the freeze while its command ran', async () => {
    const kit = new CliHarness(OWNED);
    kit.sessionProcesses.add({ pid: CLI_PID, parentPid: 1, name: 'node.exe', commandLine: 'node teamrig pipeline freeze --while' });
    const steps = new FakeSteps(kit.clock).ends(0, 5 * MINUTE).whileRunning(async () => {
      assert.equal((await kit.run(['pipeline', 'unfreeze', 'F1', '--session', 'lead'])).code, EXIT.ok);
    });
    const result = await kit.run(BACKUP, { steps });
    assert.deepEqual([result.code, result.stdout.slice(1)], [EXIT.ok, ['UNFROZEN F1 had already ended (no live pipeline freeze is F1 (live: none))']]);
  });

  it('ends the freeze even when the command cannot start', async () => {
    const kit = new CliHarness(OWNED);
    const steps = new FakeSteps(kit.clock).failsWith(new Error('no such folder'));
    await kit.run(BACKUP, { steps });
    assert.equal(testHeld(kit), false);
    assert.deepEqual(parsePipelineFreezes(kit.files.get(FREEZES)), {
      kind: 'read',
      freezes: [{ id: 'F1', session: 'alpha', from: '2030-01-08T10:00:00.000Z', to: '2030-01-08T10:00:00.000Z', reason: 'backup', pid: CLI_PID, at: '2030-01-08T10:00:00.000Z' }],
    });
  });

  it('is a usage error with no command, with --from, or with a command but no --while, running and writing nothing', async () => {
    const kit = new CliHarness(OWNED);
    const steps = new FakeSteps(kit.clock);
    const usage = async (argv: readonly string[], says: string): Promise<void> => {
      const result = await kit.run(argv, { steps });
      assert.equal(result.code, EXIT.usage, JSON.stringify(result));
      assert.ok([...result.stdout, ...result.stderr].some((line) => line.includes(says)), JSON.stringify(result));
    };
    await usage(BACKUP.slice(0, 7), '--while needs the command it holds the pipeline for');
    await usage([...BACKUP.slice(0, 7), '--from', '11:00', ...BACKUP.slice(7)], '--while starts the freeze now');
    await usage(['pipeline', 'freeze', '--session', 'alpha', '--to', '12:00', '--reason', 'backup', '--', 'backup.sh'], 'a command after -- runs only with --while');
    assert.deepEqual([steps.ran, kit.files.get(FREEZES)], [[], undefined]);
  });

  it('refuses another session before running the command', async () => {
    const kit = new CliHarness(OWNED);
    const steps = new FakeSteps(kit.clock);
    assert.equal((await kit.run(['pipeline', 'freeze', '--session', 'bravo', ...BACKUP.slice(4)], { steps })).code, EXIT.refused);
    assert.deepEqual(steps.ran, []);
  });
});

describe('teamrig pipeline unfreeze', () => {
  it('ends a holding freeze now and prints UNFROZEN; refuses an id no live freeze has', async () => {
    const kit = new CliHarness(OWNED);
    assert.equal((await kit.run(['pipeline', 'freeze', '--session', 'alpha', '--to', '12:00', '--reason', 'PC downtime'])).code, EXIT.ok);
    assert.deepEqual(await kit.run(['pipeline', 'unfreeze', 'F1', '--session', 'lead']), {
      code: EXIT.ok,
      stdout: ['UNFROZEN F1 2030-01-08 10:00 UTC → 2030-01-08 10:00 UTC, all steps, by alpha (PC downtime)'],
      stderr: [],
    });
    assert.deepEqual((await kit.run(['pipeline', 'unfreeze', 'F1', '--session', 'lead'])).stdout, ['REFUSED no live pipeline freeze is F1 (live: none)']);
  });

  it('refuses another session, and is a usage error with no id', async () => {
    const kit = new CliHarness(OWNED);
    assert.deepEqual((await kit.run(['pipeline', 'unfreeze', 'F1', '--session', 'bravo'])).stdout, ['REFUSED only the lead or the delivery owner (app-lead, app-alpha) ends a pipeline freeze']);
    assert.equal((await kit.run(['pipeline', 'unfreeze', '--session', 'lead'])).code, EXIT.usage);
  });
});
