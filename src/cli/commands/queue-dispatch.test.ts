import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import type { HostSource } from '../../composition/host-ports.ts';
import type { Sleep } from '../../core/lock.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { AdoptedError, CLAIM_FORMAT, claimPathOf, claimsDirOf, writeClaim } from '../../delivery/claims.ts';
import { formatRunRecord, RUN_RECORD_FORMAT, runRecordPathOf } from '../../delivery/detached-runs.ts';
import { park, PARKED_AFTER_FORMAT, PARKED_FORMAT, parkedDirOf, parkedPathOf, type ParkedStep } from '../../delivery/parked.ts';
import { keepRunEnd, RUN_END_FORMAT } from '../../delivery/run-ends.ts';
import { CliHarness, CLI_PID, KIT } from '../../testing/cli-harness.ts';
import { FakeProcesses } from '../../testing/fake-processes.ts';
import { FakeSessionProcesses } from '../../testing/fake-session-processes.ts';
import { hostNaming } from '../../testing/host.ts';
import { MemoryFiles } from '../../testing/memory-files.ts';
import type { ParsedArgs } from '../args.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { MERGE_FLAGS, MERGE_SWITCHES } from './merge-args.ts';
import { QUEUE_FLAGS, QUEUE_SWITCHES } from './queue-args.ts';
import { DISPATCH_POLL_MS, DISPATCHER_LOG, DISPATCHER_NEXT, DISPATCHER_RECORD, dispatch, ensureDispatcher, isDispatcherLine, LINE_SAMPLE_EVERY_MS, LOG_TRIM_EVERY_MS, parkStep, type DetachedRunners, type LineLeaver, type LineSampler, type StepRun } from './queue-dispatch.ts';

const DETACHED = resolve('/', 'deploys', 'detached');
const PARKED = parkedDirOf(DETACHED);
const RECORD = join(DETACHED, DISPATCHER_RECORD);

function stepOf(id: string, what: string, cwd: string, parkedAt: string): ParkedStep {
  return {
    v: PARKED_FORMAT,
    id,
    team: 'app',
    session: 'alpha',
    what,
    log: join(DETACHED, `${id}.log`),
    argv: ['queue', '--detached-run', id, '--session', 'alpha', '--what', what, '--', 'npm', 'run', what],
    cwd,
    env: { PATH: '/usr/bin', TZ: id },
    parkedAt,
  };
}

const BUILD = stepOf('20300108-100000-1', 'build', resolve('/', 'work', 'api'), '2030-01-08T10:00:00.000Z');
const TEST = stepOf('20300108-100001-2', 'test', resolve('/', 'work', 'web'), '2030-01-08T10:00:01.000Z');

/** What one run of a parked step saw: its arguments and the runtime it was given. */
interface Seen {
  readonly id: string | undefined;
  readonly cwd: string;
  readonly env: CliRuntime['env'];
}

/** A step run that records what it saw, prints a line and, when given, waits for `gate` before it ends. */
function recording(seen: Seen[], gate?: () => Promise<void>): StepRun {
  return async (args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> => {
    seen.push({ id: args.flags.get('detached-run'), cwd: runtime.cwd, env: runtime.env });
    runtime.out.stdout(`ran ${args.flags.get('what') ?? ''}`);
    await gate?.();
    return EXIT.ok;
  };
}

/** A merge run that records the command and switches it was given and prints a line. */
function mergeRecording(seen: string[]): StepRun {
  return async (args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> => {
    seen.push([args.command, args.flags.get('detached-run') ?? '', ...args.switches].join(' '));
    runtime.out.stdout(`merged in ${runtime.cwd}`);
    return EXIT.ok;
  };
}

/** The dispatcher's runners: `queue` runs as `run`, and `merge` as `merge`, read with its own flags and `--detached-run`. */
function runnersOf(run: StepRun, merge: StepRun = mergeRecording([])): DetachedRunners {
  return {
    queue: { flags: QUEUE_FLAGS, switches: QUEUE_SWITCHES, run },
    merge: { flags: MERGE_FLAGS, switches: MERGE_SWITCHES, run: merge },
  };
}

/**
 * The polls past which a dispatcher under test counts as one that never ends (T7740). The fake clock's sleep ends at
 * once, so such a dispatcher would spin on promises, which the test runner's time limit never interrupts: it fails
 * here instead. No spec's dispatcher comes near it.
 */
const POLL_CAP = 1_000;

/** The fake clock's sleep, refused past `POLL_CAP` polls. */
function cappedSleep(kit: CliHarness): Sleep {
  let polls = 0;
  return async (ms) => {
    polls += 1;
    if (polls > POLL_CAP) {
      throw new Error(`the dispatcher polled ${POLL_CAP} times and never ended`);
    }
    await kit.clock.sleep(ms);
  };
}

/** A dispatcher's lines and its end, over `files` and `sessionProcesses`; one polling past `POLL_CAP` times fails. */
async function runDispatcher(
  kit: CliHarness,
  run: StepRun,
  options: { readonly files?: MemoryFiles; readonly sessionProcesses?: FakeSessionProcesses; readonly env?: Record<string, string>; readonly host?: HostSource; readonly merge?: StepRun; readonly leave?: LineLeaver } = {},
): Promise<{ code: ExitCode; lines: string[] }> {
  const lines: string[] = [];
  const runtime = kit.runtime({ ...options, sleep: cappedSleep(kit), env: { GH_TOKEN: 'dispatcher-token', ...options.env } }, { stdout: (line) => lines.push(line), stderr: (line) => lines.push(line) });
  const code = await dispatch(runtime, DETACHED, runnersOf(run, options.merge), undefined, options.leave);
  return { code, lines };
}

describe('queue --dispatch (T4093)', () => {
  it('runs every parked step side by side, each in its own folder, environment and log, then ends with nothing parked', async () => {
    const kit = new CliHarness();
    await park(kit.files, PARKED, TEST);
    await park(kit.files, PARKED, BUILD);
    const seen: Seen[] = [];
    let release: () => void = () => undefined;
    const bothRunning = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    const gate = async (): Promise<void> => {
      if (seen.length === 2) {
        release();
      }
      await bothRunning;
    };
    const { code, lines } = await runDispatcher(kit, recording(seen, gate), { env: { TZ: 'dispatcher' } });
    assert.equal(code, EXIT.ok);
    assert.deepEqual(
      seen.map(({ id, cwd, env }) => [id, cwd, env['TZ'], env['GH_TOKEN']]),
      [
        [BUILD.id, BUILD.cwd, BUILD.id, 'dispatcher-token'],
        [TEST.id, TEST.cwd, TEST.id, 'dispatcher-token'],
      ],
      'oldest first, the second started while the first still ran, each with its own environment and the credentials added back',
    );
    assert.deepEqual([kit.files.get(BUILD.log), kit.files.get(TEST.log)], ['ran build\n', 'ran test\n']);
    assert.deepEqual(lines, [`dispatcher pid ${CLI_PID} for ${DETACHED}`, `running parked step ${BUILD.id}: build`, `running parked step ${TEST.id}: test`, 'dispatcher ends: nothing parked or running']);
    assert.deepEqual([kit.files.get(RECORD), await kit.files.list(PARKED)], [undefined, []]);
  });

  it('gives every step it runs the same ticket reads, so a waiting step costs no read of the whole line (T7997)', async () => {
    const kit = new CliHarness();
    await park(kit.files, PARKED, BUILD);
    await park(kit.files, PARKED, TEST);
    const given: CliRuntime['ticketReads'][] = [];
    await runDispatcher(kit, async (_args, runtime) => {
      given.push(runtime.ticketReads);
      return EXIT.ok;
    });
    assert.equal(given.length, 2);
    assert.ok(given[0] !== undefined);
    assert.equal(given[1], given[0]);
  });

  it("runs a step with no session variable of the dispatcher's starter: the shipped host's and those the running host names", async () => {
    const kit = new CliHarness();
    await park(kit.files, PARKED, { ...BUILD, env: { ...BUILD.env, AGENT_RUN: 'parker' } });
    const seen: Seen[] = [];
    const host = hostNaming({ marks: ['AGENT_RUN'], identity: ['AGENT_SESSION'] }, {}, { session: ['AGENT_SOCKET'], parked: [], login: [] });
    const env = { CLAUDECODE: '1', CLAUDE_CODE_MESSAGING_TOKEN: 't', AGENT_RUN: 'dispatcher', AGENT_SESSION: 's-1', AGENT_SOCKET: '/run/agent', JAVA_HOME: '/jdk' };
    const { code } = await runDispatcher(kit, recording(seen), { env, host });
    assert.equal(code, EXIT.ok);
    assert.deepEqual(seen.map((step) => step.env), [{ TEAMRIG_HOME: KIT, GH_TOKEN: 'dispatcher-token', JAVA_HOME: '/jdk', PATH: '/usr/bin', TZ: BUILD.id, AGENT_RUN: 'parker' }]);
  });

  it('runs a step with no variable its parked file names off the allow-list, code-loading ones too (T7104)', async () => {
    const kit = new CliHarness();
    await park(kit.files, PARKED, { ...BUILD, env: { ...BUILD.env, NODE_OPTIONS: '--require /tmp/x.js', LD_PRELOAD: '/tmp/x.so', GIT_SSH_COMMAND: 'x' } });
    const seen: Seen[] = [];
    const { code } = await runDispatcher(kit, recording(seen), { env: { NODE_OPTIONS: '--max-old-space-size=4096' } });
    assert.equal(code, EXIT.ok);
    assert.deepEqual(seen.map((step) => step.env), [{ TEAMRIG_HOME: KIT, GH_TOKEN: 'dispatcher-token', NODE_OPTIONS: '--max-old-space-size=4096', PATH: '/usr/bin', TZ: BUILD.id }]);
  });

  it("runs a step with the dispatcher's older connector off switch, never its parked file's (T7104)", async () => {
    const kit = new CliHarness();
    await park(kit.files, PARKED, { ...BUILD, env: { ...BUILD.env, TEAMRIG_GITHUB: 'on' } });
    const seen: Seen[] = [];
    const { code } = await runDispatcher(kit, recording(seen), { env: { TEAMRIG_GITHUB: 'off' } });
    assert.equal(code, EXIT.ok);
    assert.deepEqual(seen.map((step) => step.env), [{ TEAMRIG_HOME: KIT, GH_TOKEN: 'dispatcher-token', TEAMRIG_GITHUB: 'off', PATH: '/usr/bin', TZ: BUILD.id }]);
  });

  it('runs a step without an older connector off switch only its parked file names (T7104)', async () => {
    const kit = new CliHarness();
    await park(kit.files, PARKED, { ...BUILD, env: { ...BUILD.env, TEAMRIG_GITHUB: 'off' } });
    const seen: Seen[] = [];
    const { code } = await runDispatcher(kit, recording(seen), {});
    assert.equal(code, EXIT.ok);
    assert.deepEqual(seen.map((step) => step.env), [{ TEAMRIG_HOME: KIT, GH_TOKEN: 'dispatcher-token', PATH: '/usr/bin', TZ: BUILD.id }]);
  });

  it("writes a step's refusal or failure to its log and runs on", async () => {
    const kit = new CliHarness();
    await park(kit.files, PARKED, { ...BUILD, argv: ['status'] });
    const { code } = await runDispatcher(kit, recording([]));
    assert.equal(code, EXIT.ok);
    await park(kit.files, PARKED, { ...TEST, argv: ['queue', '--what', 'test', '--', 'npm', 'test'] });
    const { code: second } = await runDispatcher(kit, recording([]));
    assert.equal(second, EXIT.ok);
    assert.match(kit.files.get(BUILD.log) ?? '', /^FAILED .+\n$/);
    assert.equal(kit.files.get(TEST.log), 'FAILED a parked step runs only a detached queue or merge run: queue --what test -- npm test\n');
  });

  it('writes only the adoption to the log of a step a newer dispatcher adopted, never FAILED: its adopter ends it (T7748)', async () => {
    const kit = new CliHarness();
    await park(kit.files, PARKED, BUILD);
    const adopted: StepRun = async () => {
      throw new AdoptedError();
    };
    const { code } = await runDispatcher(kit, adopted);
    assert.equal(code, EXIT.ok);
    assert.equal(kit.files.get(BUILD.log), 'its step was adopted by a newer dispatcher, which runs it under the same id\n');
  });

  it('runs a parked detached merge as merge, read with its own switches, in its own folder and log (T5419)', async () => {
    const kit = new CliHarness();
    const branch = resolve('/', 'work', 'api-fix');
    await park(kit.files, PARKED, { ...BUILD, what: 'merge fix', cwd: branch, argv: ['merge', '--detached-run', BUILD.id, '--session', 'alpha', '--keep-remote'] });
    const queued: Seen[] = [];
    const merged: string[] = [];
    const { code } = await runDispatcher(kit, recording(queued), { merge: mergeRecording(merged) });
    assert.equal(code, EXIT.ok);
    assert.deepEqual([queued, merged], [[], [`merge ${BUILD.id} keep-remote claimed`]]);
    assert.equal(kit.files.get(BUILD.log), `merged in ${branch}\n`);
  });

  it("refuses a parked merge that is no detached run, or that carries a flag merge does not take (T5419)", async () => {
    const kit = new CliHarness();
    await park(kit.files, PARKED, { ...BUILD, argv: ['merge', '--session', 'alpha'] });
    await park(kit.files, PARKED, { ...TEST, argv: ['merge', '--detached-run', TEST.id, '--what', 'test'] });
    const merged: string[] = [];
    const { code } = await runDispatcher(kit, recording([]), { merge: mergeRecording(merged) });
    assert.equal(code, EXIT.ok);
    assert.deepEqual(merged, [], 'neither ran');
    assert.equal(kit.files.get(BUILD.log), 'FAILED a parked step runs only a detached queue or merge run: merge --session alpha\n');
    assert.match(kit.files.get(TEST.log) ?? '', /^FAILED .*--what.*\n$/);
  });

  it('ends at once when another live dispatcher holds the folder', async () => {
    const kit = new CliHarness();
    await park(kit.files, PARKED, BUILD);
    await kit.files.write(RECORD, JSON.stringify({ pid: 5100, startedAt: '2030-01-08T09:00:00.000Z' }));
    const sessionProcesses = new FakeSessionProcesses().add({ pid: 5100, parentPid: 1, name: 'node', commandLine: 'node main.js queue --dispatch' });
    const seen: Seen[] = [];
    const { lines } = await runDispatcher(kit, recording(seen), { sessionProcesses });
    assert.deepEqual([lines, seen.length, kit.files.get(parkedPathOf(PARKED, BUILD.id)) !== undefined], [[`a dispatcher already runs for ${DETACHED}`], 0, true]);
  });

  for (const [label, sessionProcesses] of [
    ['a dead dispatcher', new FakeSessionProcesses()],
    ["a process that took a dead dispatcher's pid", new FakeSessionProcesses().add({ pid: 5100, parentPid: 1, name: 'node', commandLine: 'node build.js' })],
  ] as const) {
    it(`takes the folder over from ${label}'s record`, async () => {
      const kit = new CliHarness();
      await park(kit.files, PARKED, BUILD);
      await kit.files.write(RECORD, JSON.stringify({ pid: 5100, startedAt: '2030-01-08T09:00:00.000Z' }));
      const seen: Seen[] = [];
      await runDispatcher(kit, recording(seen), { sessionProcesses });
      assert.deepEqual(seen.map(({ id }) => id), [BUILD.id]);
    });
  }

  it('names a file that is no parked step once, leaves it, and still ends', async () => {
    const kit = new CliHarness();
    const torn = parkedPathOf(PARKED, '20300108-095900-9');
    await kit.files.write(torn, '{"v":1,');
    await park(kit.files, PARKED, BUILD);
    const { lines } = await runDispatcher(kit, recording([]));
    assert.deepEqual(lines.filter((line) => line.startsWith('left ')), [`left ${torn}: it is no parked step`]);
    assert.equal(kit.files.get(torn), '{"v":1,');
    assert.equal(lines.at(-1), 'dispatcher ends: nothing parked or running');
  });

  it('holds the folder again for a step parked after it gave up its record, so no step is left unrun', async () => {
    const kit = new CliHarness();
    const files = new ParkOnFirstRemove(kit, RECORD, TEST);
    await park(files, PARKED, BUILD);
    const seen: Seen[] = [];
    const { lines } = await runDispatcher(kit, recording(seen), { files });
    assert.deepEqual(seen.map(({ id }) => id), [BUILD.id, TEST.id]);
    assert.deepEqual([lines.at(-1), files.get(RECORD)], ['dispatcher ends: nothing parked or running', undefined]);
  });

  it('looks for newly parked steps every poll while a step runs', async () => {
    const kit = new CliHarness();
    await park(kit.files, PARKED, BUILD);
    const seen: Seen[] = [];
    const start = kit.clock.now();
    let parkedLater = false;
    const gate = async (): Promise<void> => {
      if (!parkedLater) {
        parkedLater = true;
        await park(kit.files, PARKED, TEST);
        await kit.clock.sleep(DISPATCH_POLL_MS * 3);
      }
    };
    await runDispatcher(kit, recording(seen, gate));
    assert.deepEqual(seen.map(({ id }) => id), [BUILD.id, TEST.id]);
    assert.ok(kit.clock.now() - start >= DISPATCH_POLL_MS);
  });
});

describe('a step queued after a run (T7656)', () => {
  const PUSH: ParkedStep = { ...stepOf('20300108-100002-3', 'push', resolve('/', 'work', 'api'), '2030-01-08T10:00:02.000Z'), v: PARKED_AFTER_FORMAT, after: BUILD.id };

  it('waits parked while the run it follows runs here, and starts once that run wrote its end', async () => {
    const kit = new CliHarness();
    await park(kit.files, PARKED, BUILD);
    await park(kit.files, PARKED, PUSH);
    const seen: Seen[] = [];
    let ended = false;
    const run: StepRun = async (args, runtime) => {
      const id = args.flags.get('detached-run');
      seen.push({ id, cwd: runtime.cwd, env: runtime.env });
      if (id === BUILD.id) {
        assert.equal(await kit.files.read(parkedPathOf(PARKED, PUSH.id)) === undefined, false, 'the push is still parked while the build runs');
        await kit.clock.sleep(DISPATCH_POLL_MS * 3);
        assert.equal(await kit.files.read(parkedPathOf(PARKED, PUSH.id)) === undefined, false, 'and still after several polls');
        await keepRunEnd(kit.files, DETACHED, { v: RUN_END_FORMAT, id, session: 'alpha', last: 'DONE exit 0', endedAt: new Date(kit.clock.now()).toISOString() });
        ended = true;
      } else {
        assert.equal(ended, true, 'the push starts only after the build ended');
      }
      return EXIT.ok;
    };
    const { lines } = await runDispatcher(kit, run);
    assert.deepEqual(seen.map(({ id }) => id), [BUILD.id, PUSH.id]);
    assert.equal(lines.at(-1), 'dispatcher ends: nothing parked or running');
  });

  it('waits while the run it follows has the record of a live process, and starts once that process is gone', async () => {
    const kit = new CliHarness();
    const sessionProcesses = new FakeSessionProcesses().add({ pid: 5150, parentPid: 1, name: 'node', commandLine: 'node main.js queue --dispatch' });
    await kit.files.write(runRecordPathOf(DETACHED, BUILD.id), formatRunRecord({ v: RUN_RECORD_FORMAT, command: 'queue', id: BUILD.id, team: 'app', session: 'alpha', what: 'build', log: BUILD.log, pid: 5150, startedAt: '2030-01-08T10:00:00.000Z' }));
    await park(kit.files, PARKED, PUSH);
    const start = kit.clock.now();
    const dying = kit.clock.sleep(DISPATCH_POLL_MS * 2).then(() => sessionProcesses.exit(5150));
    const seen: Seen[] = [];
    await runDispatcher(kit, recording(seen), { sessionProcesses });
    await dying;
    assert.deepEqual(seen.map(({ id }) => id), [PUSH.id]);
    assert.ok(kit.clock.now() - start >= DISPATCH_POLL_MS * 2, 'it started only once the live run was gone');
  });

  it('starts at once after a run with no end, parked file or live record: that run itself says it was not run', async () => {
    const kit = new CliHarness();
    await park(kit.files, PARKED, PUSH);
    const seen: Seen[] = [];
    const start = kit.clock.now();
    let startedAfter: number | undefined;
    await runDispatcher(kit, recording(seen, async () => {
      startedAfter = kit.clock.now() - start;
    }));
    assert.deepEqual([seen.map(({ id }) => id), startedAfter], [[PUSH.id], 0]);
  });
});

describe('a dispatcher of another teamrig takes the folder over (T4642)', () => {
  /** The test runtime's own script (`quiet-host.ts`), and other teamrigs' scripts: this release under another install path, an older and a newer one. */
  const MINE = '/opt/teamrig/dist/cli/main.js';
  const SAME_RELEASE = `/kit/plugins/cache/teamrig/${KIT_VERSION}/dist/cli/main.js`;
  const OLDER = '/kit/versions/0.1.0/dist/cli/main.js';
  const NEWER = '/kit/versions/9999.0.0/dist/cli/main.js';
  const [OLDER_RELEASE, NEWER_RELEASE] = ['0.1.0', '9999.0.0'];
  const NEXT = join(DETACHED, DISPATCHER_NEXT);

  /** A dispatcher record; `version` undefined is the record of a teamrig from before T7740. */
  function recordOf(pid: number, script: string, version: string | undefined): string {
    return JSON.stringify({ pid, startedAt: '2030-01-08T09:00:00.000Z', script, version });
  }

  /** Live processes `pids`, each with a teamrig dispatcher's command line. */
  function dispatchers(...pids: number[]): FakeSessionProcesses {
    const processes = new FakeSessionProcesses();
    for (const pid of pids) {
      processes.add({ pid, parentPid: 1, name: 'node', commandLine: `node ${OLDER} queue --dispatch` });
    }
    return processes;
  }

  /** Records a step of the dispatcher `pid` as running in the folder, as its run record says. */
  async function runningStepOf(kit: CliHarness, pid: number): Promise<void> {
    const id = `20300108-090000-${pid}`;
    await kit.files.write(
      runRecordPathOf(DETACHED, id),
      formatRunRecord({ v: RUN_RECORD_FORMAT, command: 'queue', id, team: 'app', session: 'alpha', what: 'build', log: join(DETACHED, `${id}.log`), pid, startedAt: '2030-01-08T09:00:00.000Z' }),
    );
  }

  /** Waits, a poll at a time, until the dispatcher gave its record up; at most 100 polls. */
  async function recordGone(kit: CliHarness): Promise<void> {
    for (let polls = 0; polls < 100 && kit.files.get(RECORD) !== undefined; polls += 1) {
      await kit.clock.sleep(DISPATCH_POLL_MS);
    }
    assert.equal(kit.files.get(RECORD), undefined, 'the holder gave the folder up');
  }

  it('the holder takes no step parked once one waits, gives the folder up and ends once its running steps end', async () => {
    const kit = new CliHarness();
    const sessionProcesses = dispatchers(5200);
    await park(kit.files, PARKED, BUILD);
    const seen: Seen[] = [];
    const gate = async (): Promise<void> => {
      await kit.files.write(NEXT, recordOf(5200, NEWER, NEWER_RELEASE));
      await park(kit.files, PARKED, TEST);
      await recordGone(kit);
      await kit.files.write(RECORD, recordOf(5200, NEWER, NEWER_RELEASE));
    };
    const { code, lines } = await runDispatcher(kit, recording(seen, gate), { sessionProcesses });
    assert.equal(code, EXIT.ok);
    assert.deepEqual(seen.map(({ id }) => id), [BUILD.id], 'the step parked after the taker waited is left for it');
    assert.deepEqual(lines.slice(-2), [`hands ${DETACHED} to dispatcher pid 5200 of ${NEWER}; ends once its 1 running step(s) end`, 'dispatcher ends: handed the folder over']);
    assert.deepEqual([kit.files.get(RECORD), kit.files.get(parkedPathOf(PARKED, TEST.id)) !== undefined], [recordOf(5200, NEWER, NEWER_RELEASE), true]);
  });

  it('the holder takes the folder back and runs on when its taker ended before taking it', async () => {
    const kit = new CliHarness();
    const sessionProcesses = dispatchers(5200);
    await park(kit.files, PARKED, BUILD);
    const seen: Seen[] = [];
    const gate = async (): Promise<void> => {
      if (seen.length === 1) {
        await kit.files.write(NEXT, recordOf(5200, NEWER, NEWER_RELEASE));
        await park(kit.files, PARKED, TEST);
        await recordGone(kit);
        sessionProcesses.exit(5200);
      }
    };
    const { lines } = await runDispatcher(kit, recording(seen, gate), { sessionProcesses });
    assert.deepEqual(seen.map(({ id }) => id), [BUILD.id, TEST.id]);
    assert.deepEqual([lines.at(-1), kit.files.get(RECORD)], ['dispatcher ends: nothing parked or running', undefined]);
  });

  it('a dispatcher finding the folder held by an older teamrig running a step waits as its taker, stopping none, then holds it, recording its script', async () => {
    const kit = new CliHarness();
    const sessionProcesses = dispatchers(5100);
    await kit.files.write(RECORD, recordOf(5100, OLDER, OLDER_RELEASE));
    await runningStepOf(kit, 5100);
    await park(kit.files, PARKED, BUILD);
    const waited: (string | undefined)[] = [];
    const sleep = async (ms: number): Promise<void> => {
      kit.clock.advance(ms);
      waited.push(kit.files.get(NEXT));
      await kit.files.remove(RECORD);
    };
    let held: string | undefined;
    const lines: string[] = [];
    const runtime = kit.runtime({ sessionProcesses, sleep }, { stdout: (line) => lines.push(line), stderr: (line) => lines.push(line) });
    const run = recording([], async () => {
      held = kit.files.get(RECORD);
    });
    assert.equal(await dispatch(runtime, DETACHED, runnersOf(run)), EXIT.ok);
    assert.deepEqual(lines.slice(0, 3), [`dispatcher pid ${CLI_PID} waits for dispatcher pid 5100 of ${OLDER} to hand ${DETACHED} over`, `dispatcher pid ${CLI_PID} for ${DETACHED}`, `running parked step ${BUILD.id}: build`]);
    assert.match(waited[0] ?? '', new RegExp(`^\\{"pid":${CLI_PID},"startedAt":"[^"]+","script":"${MINE}","version":"${KIT_VERSION.replaceAll('.', '\\.')}"\\}\\n$`));
    assert.match(held ?? '', new RegExp(`"script":"${MINE}"`));
    assert.equal(kit.files.get(NEXT), undefined, 'its wait record goes once it holds the folder');
    assert.deepEqual(sessionProcesses.ends, [], 'a dispatcher running a step is never stopped (T7740)');
  });

  it('a waiting dispatcher ends when another waits in its place', async () => {
    const kit = new CliHarness();
    const sessionProcesses = dispatchers(5100, 5300);
    await kit.files.write(RECORD, recordOf(5100, OLDER, OLDER_RELEASE));
    await runningStepOf(kit, 5100);
    await park(kit.files, PARKED, BUILD);
    const sleep = async (ms: number): Promise<void> => {
      kit.clock.advance(ms);
      await kit.files.write(NEXT, recordOf(5300, MINE, KIT_VERSION));
    };
    const lines: string[] = [];
    const seen: Seen[] = [];
    const runtime = kit.runtime({ sessionProcesses, sleep }, { stdout: (line) => lines.push(line), stderr: (line) => lines.push(line) });
    assert.equal(await dispatch(runtime, DETACHED, runnersOf(recording(seen))), EXIT.ok);
    assert.deepEqual([lines.at(-1), seen.length, kit.files.get(RECORD)], [`a dispatcher already runs for ${DETACHED}`, 0, recordOf(5100, OLDER, OLDER_RELEASE)]);
  });

  for (const [label, record] of [
    ['this teamrig', recordOf(5100, MINE, KIT_VERSION)],
    ['this release under another install path (T7740)', recordOf(5100, SAME_RELEASE, KIT_VERSION)],
    ['a newer release (T7740)', recordOf(5100, NEWER, NEWER_RELEASE)],
    ['this teamrig from before T7740, which names no release', recordOf(5100, MINE, undefined)],
    ['a teamrig from before T4642, which names no script', JSON.stringify({ pid: 5100, startedAt: '2030-01-08T09:00:00.000Z' })],
  ] as const) {
    it(`ends at once, waiting for nothing, when the holder runs ${label}`, async () => {
      const kit = new CliHarness();
      await kit.files.write(RECORD, record);
      const { lines } = await runDispatcher(kit, recording([]), { sessionProcesses: dispatchers(5100) });
      assert.deepEqual([lines, kit.files.get(NEXT)], [[`a dispatcher already runs for ${DETACHED}`], undefined]);
    });
  }

  for (const [label, waiter] of [
    ['this release under another install path', recordOf(5300, SAME_RELEASE, KIT_VERSION)],
    ['a newer release', recordOf(5300, NEWER, NEWER_RELEASE)],
  ] as const) {
    it(`ends at once, writing no wait, when a dispatcher of ${label} waits already for an older holder's folder (T7740)`, async () => {
      const kit = new CliHarness();
      await kit.files.write(RECORD, recordOf(5100, OLDER, OLDER_RELEASE));
      await runningStepOf(kit, 5100);
      await kit.files.write(NEXT, waiter);
      const { lines } = await runDispatcher(kit, recording([]), { sessionProcesses: dispatchers(5100, 5300) });
      assert.deepEqual([lines, kit.files.get(NEXT)], [[`a dispatcher already runs for ${DETACHED}`], waiter]);
    });
  }

  for (const [label, waiter] of [
    ['this release under another install path', recordOf(5300, SAME_RELEASE, KIT_VERSION)],
    ['an older release', recordOf(5300, OLDER, OLDER_RELEASE)],
    ['another teamrig from before T7740, which names no release', recordOf(5300, OLDER, undefined)],
  ] as const) {
    it(`the holder hands nothing to a waiting dispatcher of ${label}, and runs every step (T7740)`, async () => {
      const kit = new CliHarness();
      const files = new RemovalCap(kit, RECORD, 3);
      await park(files, PARKED, BUILD);
      await files.write(NEXT, waiter);
      const seen: Seen[] = [];
      const { lines } = await runDispatcher(kit, recording(seen), { files, sessionProcesses: dispatchers(5300) });
      assert.deepEqual(
        [seen.map(({ id }) => id), lines.filter((line) => line.startsWith('hands ')), lines.at(-1)],
        [[BUILD.id], [], 'dispatcher ends: nothing parked or running'],
      );
    });
  }

  it('a holder that handed the folder over leaves it free while its taker lives, rather than take it back at every poll (T7740)', async () => {
    const kit = new CliHarness();
    const files = new RemovalCap(kit, RECORD, 3);
    const taker = recordOf(5200, NEWER, NEWER_RELEASE);
    await park(files, PARKED, TEST);
    await files.write(NEXT, taker);
    const sleep = async (ms: number): Promise<void> => {
      kit.clock.advance(ms);
      await files.write(RECORD, taker);
    };
    const lines: string[] = [];
    const seen: Seen[] = [];
    const runtime = kit.runtime({ files, sessionProcesses: dispatchers(5200), sleep }, { stdout: (line) => lines.push(line), stderr: (line) => lines.push(line) });
    assert.equal(await dispatch(runtime, DETACHED, runnersOf(recording(seen))), EXIT.ok);
    assert.deepEqual(
      [lines.filter((line) => line.startsWith('hands ')), lines.at(-1)],
      [[`hands ${DETACHED} to dispatcher pid 5200 of ${NEWER}; ends once its 0 running step(s) end`], 'dispatcher ends: handed the folder over'],
    );
    assert.deepEqual([seen.length, files.get(parkedPathOf(PARKED, TEST.id)) !== undefined, files.get(RECORD)], [0, true, taker], "the parked step is left for the taker, which holds the folder");
  });

  for (const [label, record] of [
    ['an older release', recordOf(5100, OLDER, OLDER_RELEASE)],
    ['another teamrig from before T7740, which names no release', recordOf(5100, OLDER, undefined)],
  ] as const) {
    it(`stops the folder's holder of ${label} running no step, then holds the folder and runs every step (T7740)`, async () => {
      const kit = new CliHarness();
      const sessionProcesses = dispatchers(5100);
      await kit.files.write(RECORD, record);
      await park(kit.files, PARKED, BUILD);
      const seen: Seen[] = [];
      const { lines } = await runDispatcher(kit, recording(seen), { sessionProcesses });
      assert.deepEqual(
        [sessionProcesses.ends, lines[0], seen.map(({ id }) => id), lines.at(-1)],
        [[{ pid: 5100, how: 'force' }], `stopped dispatcher pid 5100 of ${OLDER}: an older teamrig, running no step`, [BUILD.id], 'dispatcher ends: nothing parked or running'],
      );
    });
  }

  it('stops a dispatcher of an older release that comes to wait for the folder while this one holds it, at its next poll (T7740)', async () => {
    const kit = new CliHarness();
    const sessionProcesses = dispatchers();
    await park(kit.files, PARKED, BUILD);
    const gate = async (): Promise<void> => {
      sessionProcesses.add({ pid: 5300, parentPid: 1, name: 'node', commandLine: `node ${OLDER} queue --dispatch` });
      await kit.files.write(NEXT, recordOf(5300, OLDER, OLDER_RELEASE));
      await kit.clock.sleep(DISPATCH_POLL_MS * 2);
    };
    const { lines } = await runDispatcher(kit, recording([], gate), { sessionProcesses });
    assert.deepEqual(sessionProcesses.ends, [{ pid: 5300, how: 'force' }]);
    assert.deepEqual(
      lines.filter((line) => line.startsWith('stopped ') || line.startsWith('hands ')),
      [`stopped dispatcher pid 5300 of ${OLDER}: an older teamrig, running no step`],
    );
  });

  for (const [label, record, commandLine] of [
    ['this release under another install path', recordOf(5100, SAME_RELEASE, KIT_VERSION), `node ${SAME_RELEASE} queue --dispatch`],
    ['a newer release', recordOf(5100, NEWER, NEWER_RELEASE), `node ${NEWER} queue --dispatch`],
    ["an older release the system shows with no command line, as another user's process", recordOf(5100, OLDER, OLDER_RELEASE), ''],
    ['an older release whose pid a process that is no dispatcher took', recordOf(5100, OLDER, OLDER_RELEASE), `node ${OLDER} queue --detached-run 20300108-090000-1`],
  ] as const) {
    it(`stops no holder of ${label} (T7740)`, async () => {
      const kit = new CliHarness();
      const sessionProcesses = new FakeSessionProcesses().add({ pid: 5100, parentPid: 1, name: 'node', commandLine });
      await kit.files.write(RECORD, record);
      await park(kit.files, PARKED, BUILD);
      const sleep = async (ms: number): Promise<void> => {
        kit.clock.advance(ms);
        sessionProcesses.exit(5100);
      };
      const runtime = kit.runtime({ sessionProcesses, sleep }, { stdout: () => undefined, stderr: () => undefined });
      assert.equal(await dispatch(runtime, DETACHED, runnersOf(recording([]))), EXIT.ok);
      assert.deepEqual(sessionProcesses.ends, []);
    });
  }

  it('tells a failed stop of an older dispatcher once, trying it again at each poll (T7740)', async () => {
    const kit = new CliHarness();
    const sessionProcesses = dispatchers(5100).failEnd(5100, 'access denied');
    await kit.files.write(RECORD, recordOf(5100, OLDER, OLDER_RELEASE));
    await park(kit.files, PARKED, BUILD);
    let polls = 0;
    const sleep = async (ms: number): Promise<void> => {
      kit.clock.advance(ms);
      polls += 1;
      if (polls === 3) {
        sessionProcesses.exit(5100);
      }
    };
    const lines: string[] = [];
    const seen: Seen[] = [];
    const runtime = kit.runtime({ sessionProcesses, sleep }, { stdout: (line) => lines.push(line), stderr: (line) => lines.push(line) });
    assert.equal(await dispatch(runtime, DETACHED, runnersOf(recording(seen))), EXIT.ok);
    assert.deepEqual(lines.filter((line) => line.startsWith('could not stop ')), [`could not stop dispatcher pid 5100 of ${OLDER}, an older teamrig: access denied`]);
    assert.deepEqual([sessionProcesses.ends.length, seen.map(({ id }) => id)], [3, [BUILD.id]], 'tried at its start and at the two polls before the holder ended');
  });

  for (const [label, holder, waiter, starts] of [
    ['an older release holds the folder and no dispatcher waits to take it over', recordOf(5100, OLDER, OLDER_RELEASE), undefined, 1],
    ['an older release holds the folder and a dispatcher of an older release waits', recordOf(5100, OLDER, OLDER_RELEASE), recordOf(5300, OLDER, OLDER_RELEASE), 1],
    ['an older release holds the folder and a dispatcher of a newer release waits (T7740)', recordOf(5100, OLDER, OLDER_RELEASE), recordOf(5300, NEWER, NEWER_RELEASE), 0],
    ['an older release holds the folder and a dispatcher of this teamrig waits already', recordOf(5100, OLDER, OLDER_RELEASE), recordOf(5300, MINE, KIT_VERSION), 0],
    ['an older release holds the folder and this release under another install path waits (T7740)', recordOf(5100, OLDER, OLDER_RELEASE), recordOf(5300, SAME_RELEASE, KIT_VERSION), 0],
    ['this release under another install path holds the folder (T7740)', recordOf(5100, SAME_RELEASE, KIT_VERSION), undefined, 0],
    ['a newer release holds the folder (T7740)', recordOf(5100, NEWER, NEWER_RELEASE), undefined, 0],
  ] as const) {
    it(`a parker starts ${starts === 1 ? 'a dispatcher' : 'none'} when ${label}`, async () => {
      const kit = new CliHarness();
      await kit.files.write(RECORD, holder);
      if (waiter !== undefined) {
        await kit.files.write(NEXT, waiter);
      }
      const processes = new FakeProcesses();
      assert.equal(await ensureDispatcher(kit.runtime({ processes, sessionProcesses: dispatchers(5100, 5300) }), DETACHED), undefined);
      assert.equal(processes.hidden.length, starts);
    });
  }
});

describe('a dispatcher adopts steps another one claims (T7748)', () => {
  const CLAIMS = claimsDirOf(DETACHED);
  const OLDER = '/kit/versions/0.1.0/dist/cli/main.js';
  const NEWER = '/kit/versions/9999.0.0/dist/cli/main.js';
  const SAME_RELEASE = `/kit/plugins/cache/teamrig/${KIT_VERSION}/dist/cli/main.js`;
  /** The test runtime's own script (`quiet-host.ts`). */
  const MINE_SCRIPT = '/opt/teamrig/dist/cli/main.js';
  /** When the older dispatcher took its steps and their runs joined the line: before the harness clock's start. */
  const TAKEN_AT = '2030-01-08T09:30:00.000Z';
  /** When a later one of its steps joined the line. */
  const LATER_AT = '2030-01-08T09:31:00.000Z';
  const LINT = stepOf('20300108-100002-3', 'lint', resolve('/', 'work', 'docs'), '2030-01-08T10:00:02.000Z');

  /** What one run of a step saw of the dispatcher's words: its id, `--claimed` and `--arrived-at`. */
  interface Taken {
    readonly id: string | undefined;
    readonly claimed: boolean;
    readonly arrivedAt: string | undefined;
  }

  /** A step run that records the dispatcher's words it was given, then runs `during`, when given, before it ends. */
  function taking(seen: Taken[], during?: (id: string | undefined) => Promise<void>): StepRun {
    return async (args: ParsedArgs): Promise<ExitCode> => {
      const id = args.flags.get('detached-run');
      seen.push({ id, claimed: args.switches.has('claimed'), arrivedAt: args.flags.get('arrived-at') });
      await during?.(id);
      return EXIT.ok;
    };
  }

  /** The claim of the dispatcher `pid` of `script` and `version` on `step`, taken at `claimedAt`; its path. */
  async function claimOf(files: MemoryFiles, pid: number, script: string, version: string, step: ParkedStep = BUILD, claimedAt: string = TAKEN_AT): Promise<string> {
    return await writeClaim(files, CLAIMS, { v: CLAIM_FORMAT, pid, version, script, claimedAt, step });
  }

  /** The run record of `step` under the dispatcher `pid`, in line since `startedAt`: waiting for its turn, or running when `running`. */
  async function recordOf(files: MemoryFiles, step: ParkedStep, pid: number, running: boolean, startedAt: string = TAKEN_AT): Promise<void> {
    const record = { v: RUN_RECORD_FORMAT, command: 'queue', id: step.id, team: 'app', session: 'alpha', what: step.what, log: step.log, pid, startedAt } as const;
    await files.write(runRecordPathOf(DETACHED, step.id), formatRunRecord(running ? { ...record, runningAt: startedAt } : record));
  }

  /** Live processes, each `[pid, script]` with a teamrig dispatcher's command line. */
  function dispatchersOf(...running: readonly (readonly [number, string])[]): FakeSessionProcesses {
    const processes = new FakeSessionProcesses();
    for (const [pid, script] of running) {
      processes.add({ pid, parentPid: 1, name: 'node', commandLine: `node ${script} queue --dispatch` });
    }
    return processes;
  }

  it('runs a step it took under its claim, `--claimed` and no `--arrived-at`, and removes the claim after the run', async () => {
    const kit = new CliHarness();
    await park(kit.files, PARKED, BUILD);
    const seen: Taken[] = [];
    const held: boolean[] = [];
    const { code } = await runDispatcher(
      kit,
      taking(seen, async () => {
        held.push(kit.files.get(claimPathOf(CLAIMS, BUILD.id, CLI_PID)) !== undefined);
      }),
    );
    assert.equal(code, EXIT.ok);
    assert.deepEqual([seen, held], [[{ id: BUILD.id, claimed: true, arrivedAt: undefined }], [true]]);
    assert.deepEqual(await kit.files.list(CLAIMS), [], 'the claim goes once the run ended');
  });

  it('refuses a parked step that names --claimed, which only the dispatcher sets', async () => {
    const kit = new CliHarness();
    const argv = ['queue', '--detached-run', BUILD.id, '--claimed', '--what', 'build', '--', 'npm', 'run', 'build'];
    await park(kit.files, PARKED, { ...BUILD, argv });
    const seen: Taken[] = [];
    const { code } = await runDispatcher(kit, taking(seen));
    assert.equal(code, EXIT.ok);
    assert.deepEqual(seen, []);
    assert.equal(kit.files.get(BUILD.log), `FAILED a parked step never names --claimed, which only the dispatcher sets: ${argv.join(' ')}\n`);
    assert.deepEqual(await kit.files.list(CLAIMS), []);
  });

  it('runs a step whose claim it cannot write unclaimed, saying so, rather than not at all', async () => {
    const kit = new CliHarness();
    const files = new ClaimWriteFails(kit, CLAIMS);
    await park(files, PARKED, BUILD);
    const seen: Taken[] = [];
    const { code, lines } = await runDispatcher(kit, taking(seen), { files });
    assert.equal(code, EXIT.ok);
    assert.deepEqual(seen, [{ id: BUILD.id, claimed: false, arrivedAt: undefined }]);
    assert.deepEqual(lines.filter((line) => line.startsWith('could not ')), [`could not write the claim on step ${BUILD.id}, which runs unclaimed: disk full`]);
  });

  it("adopts an older live dispatcher's two waiting steps, each at its first arrival, leaves its running one, and stops it once nothing names it", async () => {
    const kit = new CliHarness();
    const sessionProcesses = dispatchersOf([5100, OLDER]);
    await claimOf(kit.files, 5100, OLDER, '0.1.0', BUILD);
    await claimOf(kit.files, 5100, OLDER, '0.1.0', TEST);
    await claimOf(kit.files, 5100, OLDER, '0.1.0', LINT);
    await recordOf(kit.files, BUILD, 5100, false);
    await recordOf(kit.files, TEST, 5100, true);
    await recordOf(kit.files, LINT, 5100, false, LATER_AT);
    const seen: Taken[] = [];
    const run = taking(seen, async (id) => {
      // Each adopted run writes its own record; the older dispatcher's running step ends after the last one did.
      await recordOf(kit.files, id === LINT.id ? LINT : BUILD, CLI_PID, false);
      assert.deepEqual(sessionProcesses.ends, [], 'never stopped while its running step lives');
      if (id === BUILD.id) {
        return;
      }
      await kit.files.remove(claimPathOf(CLAIMS, TEST.id, 5100));
      await kit.files.remove(runRecordPathOf(DETACHED, TEST.id));
      await kit.clock.sleep(DISPATCH_POLL_MS * 3);
    });
    const { code, lines } = await runDispatcher(kit, run, { sessionProcesses });
    assert.equal(code, EXIT.ok);
    assert.deepEqual(
      seen,
      [
        { id: BUILD.id, claimed: true, arrivedAt: String(Date.parse(TAKEN_AT)) },
        { id: LINT.id, claimed: true, arrivedAt: String(Date.parse(LATER_AT)) },
      ],
      'each waiting step once, at its own first place in the line; the running one is left',
    );
    assert.deepEqual(
      lines.filter((line) => line.startsWith('adopted ') || line.startsWith('stopped ')),
      [
        `adopted waiting step ${BUILD.id} from dispatcher pid 5100 of ${OLDER}`,
        `adopted waiting step ${LINT.id} from dispatcher pid 5100 of ${OLDER}`,
        'stopped dispatcher pid 5100, whose waiting steps this one adopted',
      ],
    );
    assert.deepEqual(sessionProcesses.ends, [{ pid: 5100, how: 'force' }]);
    assert.deepEqual(await kit.files.list(CLAIMS), []);
  });

  /** An older live dispatcher, pid 5100, that runs `TEST` while `BUILD` and `LINT` wait in the line. */
  async function olderWithTwoWaiting(kit: CliHarness): Promise<FakeSessionProcesses> {
    for (const step of [BUILD, TEST, LINT]) {
      await claimOf(kit.files, 5100, OLDER, '0.1.0', step);
      await recordOf(kit.files, step, 5100, step === TEST);
    }
    return dispatchersOf([5100, OLDER]);
  }

  it("takes the adopted steps' old copies out of the line at once, their claims gone and before their own runs start, though the older dispatcher still runs a step (T7971)", async () => {
    const kit = new CliHarness();
    const sessionProcesses = await olderWithTwoWaiting(kit);
    const events: string[] = [];
    const leave: LineLeaver = async (runs) => {
      const claimed = runs.filter(({ pid, run }) => kit.files.get(claimPathOf(CLAIMS, run, pid)) !== undefined);
      events.push(`left ${runs.map(({ pid, run }) => `${pid} ${run}`).join(', ')}; ${claimed.length} still claimed`);
    };
    const run = taking([], async (id) => {
      events.push(`ran ${id ?? ''}`);
    });
    const { code } = await runDispatcher(kit, run, { sessionProcesses, leave });
    assert.equal(code, EXIT.ok);
    assert.deepEqual(events, [`left 5100 ${BUILD.id}, 5100 ${LINT.id}; 0 still claimed`, `ran ${BUILD.id}`, `ran ${LINT.id}`]);
    assert.deepEqual(sessionProcesses.ends, [], 'the older dispatcher runs its own step on');
  });

  it('runs the adopted steps all the same, saying why, when their old copies cannot be taken out of the line (T7971)', async () => {
    const kit = new CliHarness();
    const sessionProcesses = await olderWithTwoWaiting(kit);
    const seen: Taken[] = [];
    const leave: LineLeaver = async () => {
      throw new Error('line unreadable');
    };
    const { code, lines } = await runDispatcher(kit, taking(seen), { sessionProcesses, leave });
    assert.deepEqual([code, seen.map(({ id }) => id)], [EXIT.ok, [BUILD.id, LINT.id]]);
    assert.deepEqual(lines.filter((line) => line.startsWith('could not ')), ['could not take 2 adopted step(s) out of their old place in the line: line unreadable']);
  });

  it('leaves the line alone for a step whose dispatcher ended, as its ticket ended with it (T7971)', async () => {
    const kit = new CliHarness();
    await claimOf(kit.files, 5100, OLDER, '0.1.0', BUILD);
    const seen: Taken[] = [];
    let asked = 0;
    const leave: LineLeaver = async () => {
      asked += 1;
    };
    const { code } = await runDispatcher(kit, taking(seen), { sessionProcesses: new FakeSessionProcesses(), leave });
    assert.deepEqual([code, seen.map(({ id }) => id), asked], [EXIT.ok, [BUILD.id], 0]);
  });

  it('runs no step whose older claim another adopter removed first, and drops its own claim', async () => {
    const kit = new CliHarness();
    const old = claimPathOf(CLAIMS, BUILD.id, 5100);
    const files = new LostRemoval(kit, old);
    const sessionProcesses = dispatchersOf([5100, OLDER]);
    await claimOf(files, 5100, OLDER, '0.1.0', BUILD);
    await recordOf(files, BUILD, 5100, false);
    const seen: Taken[] = [];
    const { code, lines } = await runDispatcher(kit, taking(seen), { files, sessionProcesses });
    assert.equal(code, EXIT.ok);
    assert.deepEqual([seen, lines.filter((line) => line.startsWith('adopted ')), sessionProcesses.ends], [[], [], []]);
    assert.deepEqual(await files.list(CLAIMS), [], 'its own claim went with the lost take-over');
  });

  for (const [label, commandLine, script, version] of [
    ['this release under another install path', `node ${SAME_RELEASE} queue --dispatch`, SAME_RELEASE, KIT_VERSION],
    ['a newer release', `node ${NEWER} queue --dispatch`, NEWER, '9999.0.0'],
    ["an older release the system shows with no command line, as another user's process", '', OLDER, '0.1.0'],
  ] as const) {
    it(`adopts no waiting step a live dispatcher of ${label} claims`, async () => {
      const kit = new CliHarness();
      const sessionProcesses = new FakeSessionProcesses().add({ pid: 5100, parentPid: 1, name: 'node', commandLine });
      const claim = await claimOf(kit.files, 5100, script, version, BUILD);
      await recordOf(kit.files, BUILD, 5100, false);
      const seen: Taken[] = [];
      const { code } = await runDispatcher(kit, taking(seen), { sessionProcesses });
      assert.equal(code, EXIT.ok);
      assert.deepEqual([seen, sessionProcesses.ends, kit.files.get(claim) !== undefined], [[], [], true]);
    });
  }

  for (const [label, sessionProcesses] of [
    ['has ended', new FakeSessionProcesses()],
    ['has ended and its pid now runs another program', new FakeSessionProcesses().add({ pid: 5100, parentPid: 1, name: 'node', commandLine: 'node build.js' })],
  ] as const) {
    it(`adopts as new a step whose dispatcher ${label} before its run began: no record and no end name it`, async () => {
      const kit = new CliHarness();
      await claimOf(kit.files, 5100, OLDER, '0.1.0', BUILD);
      const seen: Taken[] = [];
      const { code, lines } = await runDispatcher(kit, taking(seen), { sessionProcesses });
      assert.equal(code, EXIT.ok);
      assert.deepEqual(seen, [{ id: BUILD.id, claimed: true, arrivedAt: undefined }]);
      assert.deepEqual(lines.filter((line) => line.startsWith('adopted ')), [`adopted step ${BUILD.id} of dispatcher pid 5100, which ended before its run began`]);
      assert.deepEqual([sessionProcesses.ends, await kit.files.list(CLAIMS)], [[], []]);
    });
  }

  for (const [label, named] of [
    ['a run record', async (files: MemoryFiles): Promise<void> => await recordOf(files, BUILD, 5100, false)],
    ['a run end', async (files: MemoryFiles): Promise<void> => await keepRunEnd(files, DETACHED, { v: RUN_END_FORMAT, id: BUILD.id, session: 'alpha', last: 'DONE exit 0', endedAt: TAKEN_AT })],
  ] as const) {
    it(`only removes an ended dispatcher's claim on a step ${label} names, which the sweep tells`, async () => {
      const kit = new CliHarness();
      await claimOf(kit.files, 5100, OLDER, '0.1.0', BUILD);
      await named(kit.files);
      const seen: Taken[] = [];
      const { code } = await runDispatcher(kit, taking(seen), { sessionProcesses: new FakeSessionProcesses() });
      assert.equal(code, EXIT.ok);
      assert.deepEqual([seen, await kit.files.list(CLAIMS)], [[], []]);
    });
  }

  it("runs once a step two ended dispatchers claim, as an adopter killed between its two writes leaves, removing both claims", async () => {
    const kit = new CliHarness();
    await claimOf(kit.files, 5100, OLDER, '0.1.0', BUILD, TAKEN_AT);
    await claimOf(kit.files, 5300, MINE_SCRIPT, KIT_VERSION, BUILD, LATER_AT);
    const seen: Taken[] = [];
    const { code } = await runDispatcher(kit, taking(seen), { sessionProcesses: new FakeSessionProcesses() });
    assert.equal(code, EXIT.ok);
    assert.deepEqual([seen.map(({ id }) => id), await kit.files.list(CLAIMS)], [[BUILD.id], []]);
  });

  it("only removes an ended dispatcher's claim on a step a live one claims too, which keeps its own", async () => {
    const kit = new CliHarness();
    await claimOf(kit.files, 5100, OLDER, '0.1.0', BUILD, TAKEN_AT);
    const live = await claimOf(kit.files, 5300, SAME_RELEASE, KIT_VERSION, BUILD, LATER_AT);
    const seen: Taken[] = [];
    const { code } = await runDispatcher(kit, taking(seen), { sessionProcesses: dispatchersOf([5300, SAME_RELEASE]) });
    assert.equal(code, EXIT.ok);
    assert.deepEqual([seen, await kit.files.list(CLAIMS)], [[], [`${BUILD.id}.5300.claim.json`]]);
    assert.notEqual(kit.files.get(live), undefined);
  });
});

describe("a teamrig dispatcher's command line (T7740)", () => {
  for (const [label, commandLine, expected] of [
    ['a Windows line', '"C:\\Program Files\\node\\node.exe" C:\\kit\\versions\\0.597.0\\dist\\cli\\main.js queue --dispatch', true],
    ['a Windows line with a quoted script', '"C:\\node\\node.exe" "C:\\Program Files\\kit\\dist\\cli\\main.js" queue --dispatch', true],
    ['a POSIX line', '/usr/bin/node /opt/teamrig/dist/cli/main.js queue --dispatch', true],
    ['a dispatcher line with more arguments', '/usr/bin/node /opt/teamrig/dist/cli/main.js queue --dispatch --session alpha', false],
    ['a step run', '/usr/bin/node /opt/teamrig/dist/cli/main.js queue --detached-run 20300108-100000-1', false],
    ['another program run as queue --dispatch', '/usr/bin/node /opt/app/main.js queue --dispatch', false],
    ["the empty line the system shows for another user's process", '', false],
  ] as const) {
    it(`${expected ? 'is' : 'is not'} ${label}`, () => {
      assert.equal(isDispatcherLine(commandLine), expected);
    });
  }
});

describe('the dispatcher samples the host lock line (T4266)', () => {
  /** A dispatcher whose step runs until the dispatcher has slept `polls` times, with `sample` given in. */
  async function sampledRun(polls: number, samplerOf: (kit: CliHarness) => LineSampler): Promise<{ kit: CliHarness; lines: string[] }> {
    const kit = new CliHarness();
    const sample = samplerOf(kit);
    await park(kit.files, PARKED, BUILD);
    let slept = 0;
    let release: () => void = () => undefined;
    const done = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    const sleep = async (ms: number): Promise<void> => {
      kit.clock.advance(ms);
      slept += 1;
      if (slept === polls) {
        release();
      }
    };
    const lines: string[] = [];
    const runtime = kit.runtime({ sleep }, { stdout: (line) => lines.push(line), stderr: (line) => lines.push(line) });
    assert.equal(await dispatch(runtime, DETACHED, runnersOf(recording([], () => done)), sample), EXIT.ok);
    return { kit, lines };
  }

  it('samples at its first look and then once a minute, not at every poll', async () => {
    const at: number[] = [];
    let start = 0;
    await sampledRun((LINE_SAMPLE_EVERY_MS * 2 + DISPATCH_POLL_MS * 5) / DISPATCH_POLL_MS, (kit) => {
      start = kit.clock.now();
      return async () => {
        at.push(kit.clock.now() - start);
      };
    });
    assert.deepEqual(at, [0, LINE_SAMPLE_EVERY_MS, LINE_SAMPLE_EVERY_MS * 2], 'at the start, after one minute and after two');
  });

  it("tells only the first failed sample in the dispatcher's log, and still runs the step", async () => {
    let tries = 0;
    const { kit, lines } = await sampledRun((LINE_SAMPLE_EVERY_MS * 2 + DISPATCH_POLL_MS) / DISPATCH_POLL_MS, () => async () => {
      tries += 1;
      throw new Error('disk full');
    });
    assert.equal(tries, 3);
    assert.deepEqual(lines.filter((line) => line.startsWith('line sample')), ['line sample failed, told once: disk full']);
    assert.equal(kit.files.get(BUILD.log), 'ran build\n');
    assert.equal(lines.at(-1), 'dispatcher ends: nothing parked or running');
  });
});

describe('the dispatcher trims the logs of ended runs (T8087)', () => {
  const OLD_LOG = join(DETACHED, '20291201-100000-7.log');
  const LATER_LOG = join(DETACHED, '20291201-100001-8.log');

  /** Files whose `aged` logs were last written long ago, and whose `held` ones cannot be removed. */
  class TrimmedFiles extends MemoryFiles {
    readonly aged = new Set<string>();
    readonly held = new Set<string>();

    async old(path: string): Promise<void> {
      await this.write(path, 'output\n');
      this.aged.add(path);
    }

    override async modifiedAt(path: string): Promise<number | undefined> {
      return this.aged.has(path) ? 0 : super.modifiedAt(path);
    }

    override async remove(path: string): Promise<boolean> {
      if (this.held.has(path)) {
        throw new Error('EPERM: held open');
      }
      return super.remove(path);
    }
  }

  /** Runs one step for `ms` of the dispatcher's polls, calling `atPoll` with the time passed at each. */
  async function runFor(kit: CliHarness, files: TrimmedFiles, ms: number, atPoll: (passed: number) => Promise<void> = async () => undefined): Promise<string[]> {
    await park(files, PARKED, BUILD);
    const start = kit.clock.now();
    let release: () => void = () => undefined;
    const done = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    const sleep = async (slept: number): Promise<void> => {
      kit.clock.advance(slept);
      const passed = kit.clock.now() - start;
      await atPoll(passed);
      if (passed >= ms) {
        release();
      }
    };
    const lines: string[] = [];
    const runtime = kit.runtime({ files, sleep }, { stdout: (line) => lines.push(line), stderr: (line) => lines.push(line) });
    assert.equal(await dispatch(runtime, DETACHED, runnersOf(recording([], () => done))), EXIT.ok);
    assert.equal(files.get(BUILD.log), 'ran build\n', 'the step ran, and its own log stays');
    return lines;
  }

  it('removes an old log while a step still runs, then looks again an hour later, not at every poll', async () => {
    const kit = new CliHarness();
    const files = new TrimmedFiles({}, kit.clock);
    await files.old(OLD_LOG);
    const goneAt = new Map<string, number>();
    const lines = await runFor(kit, files, LOG_TRIM_EVERY_MS + DISPATCH_POLL_MS * 20, async (passed) => {
      if (passed === DISPATCH_POLL_MS * 20) {
        await files.old(LATER_LOG);
      }
      for (const path of files.aged) {
        if (files.get(path) === undefined && !goneAt.has(path)) {
          goneAt.set(path, passed);
        }
      }
    });
    assert.ok((goneAt.get(OLD_LOG) ?? Infinity) < DISPATCH_POLL_MS * 20, 'the first trim runs at the start');
    assert.ok((goneAt.get(LATER_LOG) ?? 0) >= LOG_TRIM_EVERY_MS, 'a log found old later waits for the next hour');
    assert.deepEqual(lines.filter((line) => line.startsWith('removed ')), ['removed 1 log(s) of ended runs, 0.0 MiB', 'removed 1 log(s) of ended runs, 0.0 MiB']);
  });

  it('tells only the first failed trim, and still runs the step', async () => {
    const kit = new CliHarness();
    const files = new TrimmedFiles({}, kit.clock);
    await files.old(OLD_LOG);
    files.held.add(OLD_LOG);
    const lines = await runFor(kit, files, LOG_TRIM_EVERY_MS + DISPATCH_POLL_MS * 20);
    assert.deepEqual(lines.filter((line) => line.startsWith('log trim')), [`log trim failed, told once: ${OLD_LOG}: EPERM: held open`]);
    assert.equal(lines.at(-1), 'dispatcher ends: nothing parked or running');
  });

  it('ends only once a trim under way has ended', async () => {
    const kit = new CliHarness();
    const files = new TrimmedFiles({}, kit.clock);
    await files.old(OLD_LOG);
    const { lines } = await runDispatcher(kit, recording([]), { files });
    assert.equal(files.get(OLD_LOG), undefined);
    assert.deepEqual(lines.slice(-2), ['removed 1 log(s) of ended runs, 0.0 MiB', 'dispatcher ends: nothing parked or running']);
  });
});

describe('parking a step (T4093)', () => {
  it('parks the step and starts a hidden dispatcher with the whole environment in memory', async () => {
    const kit = new CliHarness();
    const processes = new FakeProcesses();
    await parkStep(kit.runtime({ processes, env: { GH_TOKEN: 'parker-token' } }), DETACHED, BUILD);
    assert.equal(kit.files.get(parkedPathOf(PARKED, BUILD.id)) !== undefined, true);
    const [hidden] = processes.hidden;
    assert.deepEqual([processes.hidden.length, hidden?.args, hidden?.log, hidden?.env['GH_TOKEN']], [1, ['/opt/teamrig/dist/cli/main.js', 'queue', '--dispatch'], join(DETACHED, DISPATCHER_LOG), 'parker-token']);
  });

  it('starts no second dispatcher while one runs', async () => {
    const kit = new CliHarness();
    await kit.files.write(RECORD, JSON.stringify({ pid: 5100, startedAt: '2030-01-08T09:00:00.000Z' }));
    const processes = new FakeProcesses();
    const sessionProcesses = new FakeSessionProcesses().add({ pid: 5100, parentPid: 1, name: 'node', commandLine: '' });
    assert.equal(await ensureDispatcher(kit.runtime({ processes, sessionProcesses }), DETACHED), undefined);
    assert.deepEqual(processes.hidden, [], "a process whose command line the system hides is taken for the record's");
  });

  it('takes the step back and refuses when no dispatcher starts', async () => {
    const kit = new CliHarness();
    const processes = new FakeProcesses().onStart('/usr/bin/node', { kind: 'failed', error: 'spawn EPERM' });
    await assert.rejects(parkStep(kit.runtime({ processes }), DETACHED, BUILD), /build did not start detached: spawn EPERM/);
    assert.deepEqual(await kit.files.list(PARKED), []);
  });
});

/** Files that refuse a removal of `path` past `cap` of them, so a dispatcher that gives its folder up and takes it back with no sleep fails rather than spins. */
class RemovalCap extends MemoryFiles {
  private removals = 0;
  private readonly path: string;
  private readonly cap: number;

  constructor(kit: CliHarness, path: string, cap: number) {
    super({}, kit.clock);
    this.path = path;
    this.cap = cap;
  }

  override async remove(path: string): Promise<boolean> {
    if (path === this.path) {
      this.removals += 1;
      if (this.removals > this.cap) {
        throw new Error(`${path} removed ${this.removals} times: the dispatcher gives the folder up and takes it back with no sleep`);
      }
    }
    return await super.remove(path);
  }
}

/** Files where every write into the claims folder `claims` fails, as a full disk. */
class ClaimWriteFails extends MemoryFiles {
  private readonly claims: string;

  constructor(kit: CliHarness, claims: string) {
    super({}, kit.clock);
    this.claims = claims;
  }

  override async write(path: string, text: string): Promise<void> {
    if (path.startsWith(this.claims)) {
      throw new Error('disk full');
    }
    await super.write(path, text);
  }
}

/** Files where the removal of `lost` removes it but reports it gone already, as another adopter that removed it first. */
class LostRemoval extends MemoryFiles {
  private readonly lost: string;

  constructor(kit: CliHarness, lost: string) {
    super({}, kit.clock);
    this.lost = lost;
  }

  override async remove(path: string): Promise<boolean> {
    const removed = await super.remove(path);
    return path === this.lost ? false : removed;
  }
}

/** Files where the first removal of `record` parks `step` right after, as a parker landing after the dispatcher's last look. */
class ParkOnFirstRemove extends MemoryFiles {
  private parked = false;
  private readonly record: string;
  private readonly step: ParkedStep;

  constructor(kit: CliHarness, record: string, step: ParkedStep) {
    super({}, kit.clock);
    this.record = record;
    this.step = step;
  }

  override async remove(path: string): Promise<boolean> {
    const removed = await super.remove(path);
    if (path === this.record && !this.parked) {
      this.parked = true;
      await park(this, PARKED, this.step);
    }
    return removed;
  }
}
