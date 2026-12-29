import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { claimsDirOf, writeClaim } from '../../delivery/claims.ts';
import { formatRunRecord, runRecordPathOf } from '../../delivery/detached-runs.ts';
import { CLI_PID, CliHarness } from '../../testing/cli-harness.ts';
import { FakeSessionProcesses } from '../../testing/fake-session-processes.ts';
import { teamConfigOf, teamHomeOf, treeHarness } from '../../testing/team-tree.ts';
import { DISPATCHER_NEXT, DISPATCHER_RECORD } from './queue-dispatch.ts';

const SCRIPT = 'C:\\kit\\dist\\cli\\main.js';
const STARTED = Date.parse('2030-01-08T09:00:00Z');
const AT = '2030-01-08T09:00:00.000Z';
const DETACHED = join(teamHomeOf('app'), 'state', 'deploys', 'detached');
const LEAD = { TEAMRIG_SESSION: 'lead' };

function launch(session: string, team = 'app'): string {
  return `"C:\\node\\node.exe" ${SCRIPT} launch ${session} --team ${team} --project C:\\w\\app --no-prompt`;
}

/** A terminal with two live tabs (alpha's, and the lead's this CLI runs in), and two launchers whose terminal ended. */
function host(): FakeSessionProcesses {
  return new FakeSessionProcesses()
    .add({ pid: 10, parentPid: 1, name: 'WindowsTerminal.exe', commandLine: 'wt' }, STARTED)
    .add({ pid: 20, parentPid: 10, name: 'node.exe', commandLine: launch('alpha') }, STARTED + 1_000)
    .add({ pid: 30, parentPid: 10, name: 'node.exe', commandLine: launch('lead') }, STARTED + 3_000)
    .add({ pid: CLI_PID, parentPid: 30, name: 'node.exe', commandLine: `node ${SCRIPT} cleanup` }, STARTED + 4_000)
    .add({ pid: 40, parentPid: 11, name: 'node.exe', commandLine: launch('alpha') }, STARTED + 5_000)
    .add({ pid: 41, parentPid: 40, name: 'claude.exe', commandLine: 'claude' }, STARTED + 6_000)
    .add({ pid: 50, parentPid: 11, name: 'node.exe', commandLine: launch('bravo') }, STARTED + 7_000);
}

function withDispatchers(processes: FakeSessionProcesses, ...pids: number[]): FakeSessionProcesses {
  for (const pid of pids) {
    processes.add({ pid, parentPid: 12, name: 'node.exe', commandLine: `"C:\\node\\node.exe" ${SCRIPT} queue --dispatch` }, STARTED + pid);
  }
  return processes;
}

async function nameDispatcher(kit: CliHarness, record: string, pid: number): Promise<void> {
  await kit.files.write(join(DETACHED, record), JSON.stringify({ pid, startedAt: AT }));
}

async function recordRun(kit: CliHarness, pid: number): Promise<void> {
  const id = '20300108-090000-1';
  await kit.files.write(runRecordPathOf(DETACHED, id), formatRunRecord({ v: 3, command: 'queue', id, team: 'app', session: 'alpha', what: 'build', log: join(DETACHED, `${id}.log`), pid, startedAt: AT }));
}

describe('teamrig cleanup', () => {
  it('without --yes prints each process and which are stale, and ends nothing', async () => {
    const processes = host();
    const result = await new CliHarness().run(['cleanup'], { sessionProcesses: processes, env: LEAD });
    assert.equal(result.code, 0);
    assert.deepEqual(
      result.stdout.map((line) => line.split(', started')[0]),
      [
        'LIVE launcher pid 20 app/alpha',
        'LIVE launcher pid 30 app/lead',
        'STALE launcher pid 40 app/alpha',
        'STALE launcher pid 50 app/bravo',
        '4 teamrig process(es), 2 stale, 2 of them yours to stop',
        'DRY RUN ended nothing; run it again with --yes to end the 2 stale',
      ],
    );
    assert.deepEqual(processes.ends, []);
  });

  it('with --yes ends each stale launcher and what it started, and leaves the live ones', async () => {
    const processes = host();
    const result = await new CliHarness().run(['cleanup', '--yes'], { sessionProcesses: processes, env: LEAD });
    assert.equal(result.code, 0);
    assert.deepEqual(processes.ends, [{ pid: 40, how: 'force' }, { pid: 50, how: 'force' }]);
    assert.deepEqual(result.stdout.slice(-2), ['ENDED pid 40 app/alpha launcher and the processes it started', 'ENDED pid 50 app/bravo launcher and the processes it started']);
    assert.deepEqual([processes.alive(41), processes.alive(20), processes.alive(30)], [false, true, true]);
  });

  it("ends only its own for a session that leads no one, found by its name too, and marks the rest", async () => {
    for (const caller of ['alpha', 'app-alpha']) {
      const processes = withDispatchers(host(), 60);
      const result = await new CliHarness().run(['cleanup', '--yes', '--session', caller], { sessionProcesses: processes });
      assert.equal(result.code, 0);
      assert.deepEqual(processes.ends, [{ pid: 40, how: 'force' }]);
      assert.deepEqual(result.stdout.filter((line) => line.endsWith('(not yours)')).map((line) => line.split(',')[0]), ['LIVE launcher pid 30 app/lead', 'STALE launcher pid 50 app/bravo', 'STALE dispatcher pid 60 (no team)']);
    }
  });

  it("ends the stale ones of the teams below for the root's lead, never a team's of no tree of its own", async () => {
    const processes = host()
      .add({ pid: 70, parentPid: 11, name: 'node.exe', commandLine: launch('pixel', 'ui') }, STARTED + 8_000)
      .add({ pid: 71, parentPid: 11, name: 'node.exe', commandLine: launch('api', 'shop') }, STARTED + 9_000);
    const kit = await treeHarness();
    await kit.run(['cleanup', '--yes'], { sessionProcesses: processes, env: LEAD });
    assert.deepEqual(processes.ends.map(({ pid }) => pid), [40, 50, 70]);
  });

  it('leaves the one dispatcher its folder names where duplicates run, and the one waiting to take over', async () => {
    const processes = withDispatchers(host(), 60, 61, 62, 63);
    const kit = new CliHarness();
    await nameDispatcher(kit, DISPATCHER_RECORD, 60);
    await nameDispatcher(kit, DISPATCHER_NEXT, 61);
    const result = await kit.run(['cleanup', '--yes'], { sessionProcesses: processes, env: LEAD });
    assert.equal(result.code, 0);
    assert.deepEqual([60, 61, 62, 63].map((pid) => processes.alive(pid)), [true, true, false, false]);
  });

  it('never stops a dispatcher a run record or a claim names, by --yes or by --pid', async () => {
    const kit = new CliHarness();
    await recordRun(kit, 60);
    const step = { v: 1, id: '20300108-090001-2', team: 'app', session: 'alpha', what: 'test', log: join(DETACHED, 'test.log'), argv: ['queue', '--what', 'test', '--', 'npm', 'test'], cwd: '/work/app', env: {}, parkedAt: AT } as const;
    await writeClaim(kit.files, claimsDirOf(DETACHED), { v: 1, pid: 61, version: '0.1.0', script: SCRIPT, claimedAt: AT, step });
    const processes = withDispatchers(new FakeSessionProcesses(), 60, 61);
    await kit.run(['cleanup', '--yes'], { sessionProcesses: processes, env: LEAD });
    for (const pid of ['60', '61']) {
      const result = await kit.run(['cleanup', '--pid', pid], { sessionProcesses: processes, env: LEAD });
      assert.equal(result.code, 2);
      assert.match(result.stdout.at(-1) ?? '', new RegExp(`^REFUSED pid ${pid}: it holds a step`));
    }
    assert.deepEqual(processes.ends, []);
  });

  it('keeps a stale dispatcher that took a step after the census', async () => {
    const kit = new CliHarness();
    const processes = withDispatchers(new FakeSessionProcesses(), 60);
    // The census sees 60 idle; by its end it runs a step's process.
    processes.whenListed(() => processes.add({ pid: 65, parentPid: 60, name: 'npm.exe', commandLine: 'npm test' }, STARTED + 9_000));
    const result = await kit.run(['cleanup', '--yes'], { sessionProcesses: processes, env: LEAD });
    assert.equal(result.stdout.at(-1), 'KEPT pid 60 (no team) dispatcher: a process it started still runs, so it is never stopped');
    assert.deepEqual(processes.ends, []);
  });

  it("stops no unnamed dispatcher while a team's config does not load", async () => {
    const kit = new CliHarness();
    await kit.files.write(teamConfigOf('web'), '{ torn');
    const processes = withDispatchers(new FakeSessionProcesses(), 60);
    await kit.run(['cleanup', '--yes'], { sessionProcesses: processes, env: LEAD });
    assert.deepEqual(processes.ends, []);
  });

  it('with --pid ends that one alone, even when live', async () => {
    const processes = host();
    const result = await new CliHarness().run(['cleanup', '--pid', '20'], { sessionProcesses: processes, env: LEAD });
    assert.equal(result.code, 0);
    assert.deepEqual(processes.ends, [{ pid: 20, how: 'force' }]);
  });

  it("refuses a --pid that is no teamrig process, not in scope, or the caller's own tab", async () => {
    const processes = host();
    const refused = async (pid: string, caller: string): Promise<string | undefined> => {
      const result = await new CliHarness().run(['cleanup', '--yes', '--pid', pid, '--session', caller], { sessionProcesses: processes });
      assert.equal(result.code, 2);
      return result.stdout.at(-1);
    };
    assert.equal(await refused('10', 'lead'), 'REFUSED pid 10 is no teamrig launcher or dispatcher of this host');
    assert.equal(await refused('50', 'alpha'), "REFUSED pid 50 is app/bravo's, not in your scope");
    assert.equal(await refused('30', 'lead'), 'REFUSED pid 30 runs this very command');
    assert.deepEqual(processes.ends, []);
  });

  it('leaves an id that runs something else by the time it would end it, and fails on a failed end', async () => {
    const processes = host().failEnd(50, 'access denied');
    processes.whenListed(() => processes.add({ pid: 40, parentPid: 1, name: 'notepad.exe', commandLine: 'notepad' }));
    const result = await new CliHarness().run(['cleanup', '--yes'], { sessionProcesses: processes, env: LEAD });
    assert.equal(result.code, 1);
    assert.deepEqual(processes.ends, [{ pid: 50, how: 'force' }]);
    assert.deepEqual(result.stdout.slice(-2), ['GONE pid 40 app/alpha launcher: it had ended already', 'FAILED pid 50 app/bravo launcher: access denied']);
  });

  it('leaves an id a reopened tab of the same session took, by its other starter or its other start', async () => {
    const processes = host();
    processes.whenListed(() =>
      processes
        .add({ pid: 40, parentPid: 10, name: 'node.exe', commandLine: launch('alpha') }, STARTED + 5_000)
        .add({ pid: 50, parentPid: 11, name: 'node.exe', commandLine: launch('bravo') }, STARTED + 9_000),
    );
    const result = await new CliHarness().run(['cleanup', '--yes'], { sessionProcesses: processes, env: LEAD });
    assert.equal(result.code, 0);
    assert.deepEqual(processes.ends, []);
  });

  it('ends nothing and fails when the processes cannot be listed, at first or again', async () => {
    const hidden = host().hideListing();
    const first = await new CliHarness().run(['cleanup', '--yes'], { sessionProcesses: hidden, env: LEAD });
    assert.deepEqual([first.code, first.stderr], [1, ["FAILED the host's processes could not be listed, so nothing was read or ended"]]);
    const later = host();
    later.whenListed(() => later.hideListing());
    const second = await new CliHarness().run(['cleanup', '--yes'], { sessionProcesses: later, env: LEAD });
    assert.equal(second.code, 1);
    assert.equal(second.stdout.at(-1), 'FAILED pid 50 app/bravo launcher: the processes could not be listed again, so it was left running');
    assert.deepEqual([...hidden.ends, ...later.ends], []);
  });

  it("never ends its own tab's launcher, even when that one's terminal is gone", async () => {
    const processes = new FakeSessionProcesses()
      .add({ pid: 30, parentPid: 12, name: 'node.exe', commandLine: launch('lead') }, STARTED)
      .add({ pid: CLI_PID, parentPid: 30, name: 'node.exe', commandLine: `node ${SCRIPT} cleanup` }, STARTED + 1_000);
    const result = await new CliHarness().run(['cleanup', '--yes'], { sessionProcesses: processes, env: LEAD });
    assert.deepEqual([result.code, result.stdout.at(-1), processes.ends], [0, '1 teamrig process(es), 0 stale, 0 of them yours to stop', []]);
  });
});
