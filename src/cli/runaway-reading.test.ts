import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { formatConfig } from '../config/load.ts';
import { CLI_PID, KIT, type CliHarness } from '../testing/cli-harness.ts';
import { SUB_TEAMS, teamConfigOf, treeHarness } from '../testing/team-tree.ts';
import { readRunaways, runawayText, type RunawayReading } from './runaway-reading.ts';
import { loadTree } from './tree.ts';

const HOUR = 3_600_000;
const LOCK = join(KIT, 'host.lock');
const OWN_LOCK = join(KIT, 'teams', 'ops', 'state', 'own.lock');
const STEP_PID = 70;

/** A tab's AI CLI (12) with a shell loop under it (20, 22), and a queued step (70) whose child (71) is as busy. */
async function host(): Promise<CliHarness> {
  const kit = await treeHarness();
  const started = kit.clock.now() - 10 * HOUR;
  const busy = { cpuMs: 9 * HOUR };
  kit.sessionProcesses
    .add({ pid: 12, parentPid: 1, name: 'claude.exe', commandLine: 'claude' }, started)
    .add({ pid: 20, parentPid: 12, name: 'bash.exe', commandLine: 'bash -c secret-word' }, started)
    .add({ pid: 22, parentPid: 20, name: 'sed.exe', commandLine: 'sed' }, started, busy)
    .add({ pid: STEP_PID, parentPid: 12, name: 'node.exe', commandLine: 'node main.js queue' }, started)
    .add({ pid: 71, parentPid: STEP_PID, name: 'node.exe', commandLine: 'node --test' }, started, busy);
  return kit;
}

/** What the lock at a path, or a share of it, holds for the step at {@link STEP_PID}. */
function stepRecord(kit: CliHarness, id: string): Record<string, unknown> {
  const now = kit.clock.now();
  const [acquiredAt, expiresAt] = [now - 9 * HOUR, now + HOUR].map((ms) => new Date(ms).toISOString());
  return { token: id, pid: STEP_PID, session: 'alpha', purpose: 'the suite', kit: '0.600.0', acquiredAt, expiresAt };
}

async function read(kit: CliHarness): Promise<RunawayReading> {
  return readRunaways(kit.runtime(), await loadTree(kit.runtime()), 30);
}

async function roots(kit: CliHarness): Promise<readonly number[]> {
  const reading = await read(kit);
  assert.equal(reading.kind, 'read');
  return reading.kind === 'read' ? reading.runaways.map(({ root }) => root.info.pid) : [];
}

describe('readRunaways (T7645)', () => {
  it('reads each busy line under an AI CLI when no step runs', async () => {
    assert.deepEqual(await roots(await host()), [20, STEP_PID]);
  });

  it('leaves out the step that holds the host lock, one that shares the host, and one that set its share aside', async () => {
    const share = { reserveMb: 512 };
    for (const [path, more] of [[LOCK, {}], [join(`${LOCK}.shared`, 'id-1.json'), share], [join(`${LOCK}.away`, 'id-1.json'), share]] as const) {
      const kit = await host();
      await kit.files.write(path, JSON.stringify({ ...stepRecord(kit, 'id-1'), ...more }));
      assert.deepEqual(await roots(kit), [20], path);
    }
  });

  it("leaves out a step under another team's own host lock", async () => {
    const kit = await host();
    await kit.files.write(teamConfigOf('ops'), formatConfig({ ...SUB_TEAMS['ops'], delivery: { queue: { lockPath: 'state/own.lock' } } }));
    await kit.files.write(OWN_LOCK, JSON.stringify(stepRecord(kit, 'id-1')));
    assert.deepEqual(await roots(kit), [20]);
  });

  it("fails while a team's config or a host lock cannot be read, or the processes cannot be listed", async () => {
    const badConfig = await host();
    await badConfig.files.write(teamConfigOf('ops'), '{ not json');
    assert.deepEqual(await read(badConfig), { kind: 'failed', why: 'the config of ops cannot be read, so its queued steps cannot be told from a runaway' });
    const badLock = await host();
    await badLock.files.write(LOCK, '{ torn');
    assert.deepEqual(await read(badLock), { kind: 'failed', why: `the host lock ${LOCK} cannot be read, so its queued step cannot be told from a runaway` });
    const unlisted = await host();
    unlisted.sessionProcesses.hideListing();
    assert.deepEqual(await read(unlisted), { kind: 'failed', why: "the host's processes could not be listed" });
  });

  it('leaves out the line this process runs on', async () => {
    const kit = await host();
    kit.sessionProcesses.add({ pid: CLI_PID, parentPid: 20, name: 'node.exe', commandLine: 'node main.js check' }, kit.clock.now());
    assert.deepEqual(await roots(kit), [STEP_PID]);
  });

  it('is not held up by a team folder with no config', async () => {
    const kit = await host();
    await kit.files.write(join(KIT, 'teams', 'old', 'notes.md'), 'left over');
    assert.deepEqual(await roots(kit), [20, STEP_PID]);
  });
});

describe('runawayText (T7645)', () => {
  it('names the root, whose it is, where it hangs and the CPU time, and no command line', async () => {
    const reading = await read(await host());
    const first = reading.kind === 'read' ? reading.runaways[0] : undefined;
    assert.ok(first !== undefined);
    assert.equal(runawayText(first), 'pid 20 bash.exe (no session), under the AI CLI at pid 12: pid 22 sed.exe used 540 min of CPU');
    assert.equal(runawayText({ ...first, launch: { session: 'alpha', team: 'app' } }), 'pid 20 bash.exe app/alpha, under the AI CLI at pid 12: pid 22 sed.exe used 540 min of CPU');
    assert.equal(runawayText({ ...first, reach: 'orphaned-shell' }), 'pid 20 bash.exe (no team), under a shell whose starter is gone: pid 22 sed.exe used 540 min of CPU');
    assert.equal(runawayText({ ...first, reach: 'starter-gone' }), 'pid 20 bash.exe (no team), its starter is gone: pid 22 sed.exe used 540 min of CPU');
  });
});
