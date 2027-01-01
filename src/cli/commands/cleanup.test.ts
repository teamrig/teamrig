import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../../core/guards.ts';
import { claimsDirOf, writeClaim } from '../../delivery/claims.ts';
import { formatRunRecord, runRecordPathOf } from '../../delivery/detached-runs.ts';
import { CLI_PID, CliHarness, KIT } from '../../testing/cli-harness.ts';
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

const HOUR = 3_600_000;
const BUSY = { cpuMs: 9 * HOUR };
const LOOP = 'bash -c secret-word';

/** A team's host with this command's own tab (12, 13), the AI CLI (14) of alpha's tab (11) over a shell loop (20, 21, 22), and a busy process no one started (60). */
async function runawayHost(config: JsonRecord = {}): Promise<CliHarness> {
  const kit = await treeHarness(config);
  const started = kit.clock.now() - 10 * HOUR;
  kit.sessionProcesses
    .add({ pid: 12, parentPid: 1, name: 'claude.exe', commandLine: 'claude' }, started)
    .add({ pid: 13, parentPid: 12, name: 'bash.exe', commandLine: 'bash' }, started)
    .add({ pid: CLI_PID, parentPid: 13, name: 'node.exe', commandLine: `node ${SCRIPT} cleanup runaway` }, started)
    .add({ pid: 11, parentPid: 1, name: 'node.exe', commandLine: launch('alpha') }, started)
    .add({ pid: 14, parentPid: 11, name: 'claude.exe', commandLine: 'claude' }, started)
    .add({ pid: 20, parentPid: 14, name: 'bash.exe', commandLine: LOOP }, started)
    .add({ pid: 21, parentPid: 20, name: 'node.exe', commandLine: 'node again.js' }, started)
    .add({ pid: 22, parentPid: 21, name: 'sed.exe', commandLine: 'sed' }, started, BUSY)
    .add({ pid: 60, parentPid: 59, name: 'miner.exe', commandLine: 'miner' }, started, BUSY);
  return kit;
}

const LOOP_LINE = 'RUNAWAY pid 20 bash.exe app/alpha, under the AI CLI at pid 14: pid 22 sed.exe used 540 min of CPU';
const COUNT = '2 runaway(s) over 30 min of CPU, 1 of them yours to end';

describe('teamrig cleanup runaway (T7645)', () => {
  it('without --yes tells each runaway and which it leaves alone, shows no command line, and ends nothing', async () => {
    const kit = await runawayHost();
    const result = await kit.run(['cleanup', 'runaway'], { env: LEAD });
    assert.equal(result.code, 0, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, [
      LOOP_LINE,
      'RUNAWAY pid 60 miner.exe (no team), its starter is gone: pid 60 miner.exe used 540 min of CPU; left alone, as no AI CLI or shell is known to have started it',
      COUNT,
      'DRY RUN ended nothing; run it again with --yes to end the 1',
    ]);
    assert.deepEqual(kit.sessionProcesses.ends, []);
  });

  it('with --yes ends the root, which takes its processes along on Windows, and leaves the rest', async () => {
    const kit = await runawayHost();
    const result = await kit.run(['cleanup', 'runaway', '--yes'], { env: LEAD });
    assert.equal(result.code, 0);
    assert.equal(result.stdout.at(-1), 'ENDED pid 20 bash.exe and the processes it started');
    assert.deepEqual(kit.sessionProcesses.ends, [{ pid: 20, how: 'force' }]);
    assert.deepEqual([22, 14, 60, CLI_PID].map((pid) => kit.sessionProcesses.alive(pid)), [false, true, true, true]);
  });

  it("with --yes ends a session's own for that session, and leaves another's, marked not yours", async () => {
    for (const [caller, ends] of [['alpha', [20]], ['bravo', []]] as const) {
      const kit = await runawayHost();
      const result = await kit.run(['cleanup', 'runaway', '--yes', '--session', caller]);
      assert.equal(result.code, 0);
      assert.equal(result.stdout[0], caller === 'alpha' ? LOOP_LINE : `${LOOP_LINE} (not yours)`);
      assert.deepEqual(kit.sessionProcesses.ends.map(({ pid }) => pid), ends);
    }
  });

  it("ends one of a team below for the root's lead, and none of a team that is not below", async () => {
    for (const [team, ends] of [['ui', [20]], ['shop', []]] as const) {
      const kit = await runawayHost();
      kit.sessionProcesses.add({ pid: 11, parentPid: 1, name: 'node.exe', commandLine: launch('pixel', team) }, kit.clock.now() - 10 * HOUR);
      await kit.run(['cleanup', 'runaway', '--yes'], { env: LEAD });
      assert.deepEqual(kit.sessionProcesses.ends.map(({ pid }) => pid), ends, team);
    }
  });

  it("ends an orphaned shell for the root's lead alone, not for a session or a lead of a team below", async () => {
    for (const [env, ends] of [[LEAD, [80]], [{ TEAMRIG_SESSION: 'alpha' }, []], [{ TEAMRIG_TEAM: 'web', TEAMRIG_SESSION: 'lead' }, []]] as const) {
      const kit = await runawayHost();
      kit.sessionProcesses.exit(22).exit(60).add({ pid: 80, parentPid: 79, name: 'bash.exe', commandLine: 'bash' }, kit.clock.now() - 10 * HOUR, BUSY);
      const result = await kit.run(['cleanup', 'runaway', '--yes'], { env });
      assert.equal(result.stdout[0]?.endsWith(' (not yours)'), ends.length === 0);
      assert.deepEqual(kit.sessionProcesses.ends.map(({ pid }) => pid), ends, JSON.stringify(env));
    }
  });

  it('tells one under an AI CLI no launcher runs, and ends it for no one', async () => {
    const kit = await runawayHost();
    kit.sessionProcesses.exit(11);
    const result = await kit.run(['cleanup', 'runaway', '--yes'], { env: LEAD });
    assert.equal(result.stdout[0], "RUNAWAY pid 20 bash.exe (no session), under the AI CLI at pid 14: pid 22 sed.exe used 540 min of CPU; left alone, as no teamrig launcher runs its AI CLI, so it is no session's");
    assert.deepEqual(kit.sessionProcesses.ends, []);
  });

  it('ends every process from the root to the hot one where an end takes one process only', async () => {
    const kit = await runawayHost();
    kit.sessionProcesses.endOneOnly();
    const result = await kit.run(['cleanup', 'runaway', '--yes'], { env: LEAD });
    assert.equal(result.code, 0);
    assert.deepEqual(kit.sessionProcesses.ends.map(({ pid }) => pid), [20, 21, 22]);
  });

  it('leaves a root whose id another process took, by its command line, starter, start or lower age', async () => {
    const root = { pid: 20, parentPid: 14, name: 'bash.exe', commandLine: LOOP };
    const [age, younger] = [{ ageMs: 10 * HOUR }, { ageMs: HOUR }];
    const cases = [
      { was: {}, now: { info: { ...root, commandLine: 'bash other' }, late: 0, usage: {} } },
      { was: {}, now: { info: { ...root, parentPid: 12 }, late: 0, usage: {} } },
      { was: {}, now: { info: root, late: 1, usage: {} } },
      { was: age, now: { info: root, late: 0, usage: younger } },
    ];
    for (const { was, now } of cases) {
      const kit = await runawayHost();
      const started = kit.clock.now() - 10 * HOUR;
      kit.sessionProcesses.add(root, started, was).whenListed(() => kit.sessionProcesses.add(now.info, started + now.late, now.usage));
      const result = await kit.run(['cleanup', 'runaway', '--yes'], { env: LEAD });
      assert.deepEqual([result.code, result.stdout.at(-1), kit.sessionProcesses.ends], [0, 'GONE pid 20 bash.exe: it had ended already', []], JSON.stringify(now));
    }
  });

  it('never offers the line it runs on itself', async () => {
    const kit = await runawayHost();
    const started = kit.clock.now() - 10 * HOUR;
    kit.sessionProcesses.exit(22).exit(60).add({ pid: 13, parentPid: 12, name: 'bash.exe', commandLine: 'bash' }, started).add({ pid: 15, parentPid: 13, name: 'sed.exe', commandLine: 'sed' }, started, BUSY);
    const result = await kit.run(['cleanup', 'runaway', '--yes'], { env: LEAD });
    assert.deepEqual([result.stdout, kit.sessionProcesses.ends], [['0 runaway(s) over 30 min of CPU, 0 of them yours to end'], []]);
  });

  it('tells an orphaned shell that a running queued step may have started, and leaves it', async () => {
    const kit = await runawayHost();
    const now = kit.clock.now();
    kit.sessionProcesses.exit(22).exit(60).add({ pid: 80, parentPid: 79, name: 'bash.exe', commandLine: 'bash' }, now - 10 * HOUR, BUSY).add({ pid: 70, parentPid: 14, name: 'node.exe', commandLine: 'node' }, now - 11 * HOUR);
    const [acquiredAt, expiresAt] = [now - 11 * HOUR, now + HOUR].map((ms) => new Date(ms).toISOString());
    await kit.files.write(join(KIT, 'host.lock'), JSON.stringify({ token: 'id-1', pid: 70, session: 'alpha', purpose: 'the suite', kit: '0.600.0', acquiredAt, expiresAt }));
    const result = await kit.run(['cleanup', 'runaway', '--yes'], { env: LEAD });
    assert.match(result.stdout[0] ?? '', /^RUNAWAY pid 80 bash\.exe \(no team\), under a shell whose starter is gone: .*; left alone, as a queued step that runs now may have started it$/);
    assert.deepEqual(kit.sessionProcesses.ends, []);
  });

  it('fails on a failed end, naming the process', async () => {
    const kit = await runawayHost();
    kit.sessionProcesses.endOneOnly().failEnd(21, 'access denied');
    const result = await kit.run(['cleanup', 'runaway', '--yes'], { env: LEAD });
    assert.deepEqual([result.code, result.stdout.at(-1)], [1, 'FAILED pid 20 bash.exe: pid 21: access denied']);
  });

  it('ends nothing and fails when the processes cannot be listed, at first or before an end', async () => {
    const first = await runawayHost();
    first.sessionProcesses.hideListing();
    const unread = await first.run(['cleanup', 'runaway', '--yes'], { env: LEAD });
    assert.deepEqual([unread.code, unread.stderr], [1, ["FAILED the host's processes could not be listed, so nothing was ended"]]);
    const later = await runawayHost();
    later.sessionProcesses.whenListed(() => later.sessionProcesses.hideListing());
    const result = await later.run(['cleanup', 'runaway', '--yes'], { env: LEAD });
    assert.deepEqual([result.code, result.stdout.at(-1)], [1, 'FAILED pid 20 bash.exe: pid 20 could not be re-read, so it was left running']);
    assert.deepEqual([...first.sessionProcesses.ends, ...later.sessionProcesses.ends], []);
  });

  it('reads nothing while the team set the limit to 0', async () => {
    const kit = await runawayHost({ register: { check: { runawayCpuMinutes: 0 } } });
    kit.sessionProcesses.whenListed(() => assert.fail('listed the processes'));
    const result = await kit.run(['cleanup', 'runaway', '--yes'], { env: LEAD });
    assert.deepEqual([result.code, result.stdout], [0, ['register.check.runawayCpuMinutes is 0, so no process counts as a runaway: nothing was read or ended']]);
  });
});
