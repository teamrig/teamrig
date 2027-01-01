import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import { TEAM_HOME, type CliHarness } from '../testing/cli-harness.ts';
import { treeHarness } from '../testing/team-tree.ts';
import { EXIT } from './runtime.ts';

const HOUR = 3_600_000;
const BUSY = { cpuMs: 9 * HOUR };
const LEAD = { env: { TEAMRIG_SESSION: 'lead' } };
const SOURCE = 'from the runaway check [register.check.runawayCpuMinutes]:';
const LOOP_TEXT = 'RUNAWAY pid 20 bash.exe app/alpha, under the AI CLI at pid 14: pid 22 sed.exe used 540 min of CPU; teamrig cleanup runaway lists it, and --yes ends it';

/** The command line of a tab's launcher. */
function launch(session: string, team: string): string {
  return `node C:\\kit\\main.js launch ${session} --team ${team}`;
}

/** The AI CLI (14) of alpha's tab (11) over a shell loop (20, 22), and a busy process whose starter is gone (60). */
async function host(config: JsonRecord = {}): Promise<CliHarness> {
  const kit = await treeHarness(config);
  const started = kit.clock.now() - 10 * HOUR;
  kit.sessionProcesses
    .add({ pid: 11, parentPid: 1, name: 'node.exe', commandLine: launch('alpha', 'app') }, started)
    .add({ pid: 14, parentPid: 11, name: 'claude.exe', commandLine: 'claude' }, started)
    .add({ pid: 20, parentPid: 14, name: 'bash.exe', commandLine: 'bash -c secret-word' }, started)
    .add({ pid: 22, parentPid: 20, name: 'sed.exe', commandLine: 'sed' }, started, BUSY)
    .add({ pid: 60, parentPid: 59, name: 'miner.exe', commandLine: 'miner' }, started, BUSY);
  return kit;
}

async function rows(kit: CliHarness): Promise<string[]> {
  const result = await kit.run(['check', '--all'], LEAD);
  assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
  return result.stdout.filter((line) => line.includes('RUNAWAY'));
}

describe('check RUNAWAY (T7645)', () => {
  it('flags each runaway for the lead, with what cleanup does with it and no command line', async () => {
    assert.deepEqual(await rows(await host()), [
      `${SOURCE} ${LOOP_TEXT}`,
      `${SOURCE} RUNAWAY pid 60 miner.exe (no team), its starter is gone: pid 60 miner.exe used 540 min of CPU; teamrig cleanup runaway leaves it alone, ` +
        'as no AI CLI or shell is known to have started it, so look at it yourself',
    ]);
  });

  it("names who may end one that is not this team's, or that is no session's", async () => {
    const kit = await host();
    const tab = (commandLine: string) => kit.sessionProcesses.exit(60).add({ pid: 11, parentPid: 1, name: 'node.exe', commandLine }, kit.clock.now() - 10 * HOUR);
    tab(launch('api', 'shop'));
    assert.match((await rows(kit)).join('\n'), /RUNAWAY pid 20 bash\.exe shop\/api, .*; it is not yours to end: that session or its team's lead ends it with teamrig cleanup runaway --yes$/);
    tab('node other.js');
    assert.match((await rows(kit)).join('\n'), /RUNAWAY pid 20 bash\.exe \(no session\), .*; teamrig cleanup runaway leaves it alone, as no teamrig launcher runs its AI CLI/);
  });

  it('lists no process while the limit is 0', async () => {
    const kit = await host({ register: { check: { runawayCpuMinutes: 0 } } });
    kit.sessionProcesses.whenListed(() => assert.fail('listed the processes'));
    assert.deepEqual(await rows(kit), []);
  });

  it('flags nothing, and check still passes, when the processes cannot be listed', async () => {
    const kit = await host();
    kit.sessionProcesses.hideListing();
    assert.deepEqual(await rows(kit), []);
  });

  it('is not covered by an open task that names the config key', async () => {
    const kit = await host();
    const added = await kit.run(['add', '--title', 'Tune register.check.runawayCpuMinutes', '--description', 'what and why', '--owner', 'lead', '--priority', 'p1'], LEAD);
    assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
    assert.equal((await rows(kit)).length, 2);
  });

  it('tells the lead once from any session, and again for a later process with the same id', async () => {
    const kit = await host();
    kit.sessionProcesses.exit(60);
    const told = async (): Promise<number> => {
      assert.equal((await kit.run(['start'], { env: { TEAMRIG_SESSION: 'alpha' } })).code, EXIT.ok);
      const inbox = (await kit.files.read(join(TEAM_HOME, 'state', 'inbox', 'lead.md'))) ?? '';
      return inbox.split('\n').filter((line) => line.includes('RUNAWAY pid 20')).length;
    };
    assert.deepEqual([await told(), await told()], [1, 1]);
    kit.sessionProcesses.add({ pid: 20, parentPid: 14, name: 'bash.exe', commandLine: 'bash' }, kit.clock.now() - 9 * HOUR);
    kit.sessionProcesses.add({ pid: 22, parentPid: 20, name: 'sed.exe', commandLine: 'sed' }, kit.clock.now() - 9 * HOUR, BUSY);
    assert.equal(await told(), 2);
  });
});
