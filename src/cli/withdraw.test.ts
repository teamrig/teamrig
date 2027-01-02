import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { FollowWaiter } from '../delivery/follow-waits.ts';
import type { LockWaiter } from '../delivery/host-lock.ts';
import { KIT_VERSION } from '../core/version.ts';
import { CliHarness, KIT, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { hostTelling, NO_SESSION_HOST } from '../testing/host.ts';
import { JERUSALEM } from '../testing/zone.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { FakeSteps } from '../testing/fake-steps.ts';
import { WakeAsks } from '../wake/asks.ts';
import { withdrawalText } from './commands/withdraw.ts';

const LOCK = join(KIT, 'host.lock');
const QUEUE = `${LOCK}.queue`;
const AFTER = `${LOCK}.after`;
const ME = 4242;
const OTHER = 9001;
const TAB = { CLAUDE_CODE_SESSION_ID: '9f8e7d6c-1111-2222-3333-444455556666' };

/** This process and `OTHER` run, so their tickets are live. */
function running(): FakeSessionProcesses {
  return new FakeSessionProcesses()
    .add({ pid: ME, parentPid: 1, name: 'node', commandLine: 'node cli.ts queue' })
    .add({ pid: OTHER, parentPid: 1, name: 'node', commandLine: 'node cli.ts queue' });
}

/** A step of alpha's in `OTHER` waiting since `arrivedAt`, as an older teamrig queued it: it never looks for its ticket. */
function olderWaiterOf(arrivedAt: string, overrides: Partial<LockWaiter> = {}): LockWaiter {
  return { id: `w${Date.parse(arrivedAt)}`, pid: OTHER, session: 'alpha', purpose: 'heavy: build api', arrivedAt, expiresAt: '2030-01-08T11:00:10.000Z', ...overrides };
}

/** {@link olderWaiterOf} as this teamrig queues it: it names its kit and stops once its ticket is withdrawn. */
function waiterOf(arrivedAt: string, overrides: Partial<LockWaiter> = {}): LockWaiter {
  return { ...olderWaiterOf(arrivedAt, overrides), kit: KIT_VERSION, stopsOnWithdraw: true };
}

function nameOf(waiter: LockWaiter): string {
  return `${String(Date.parse(waiter.arrivedAt)).padStart(15, '0')}-${waiter.id}.json`;
}

/** Writes each waiter's ticket as an older teamrig stored it: the id under `token`, which a reader still takes (T1544). */
async function queued(kit: CliHarness, ...waiters: readonly LockWaiter[]): Promise<void> {
  for (const waiter of waiters) {
    const { id, ...rest } = waiter;
    await kit.files.write(join(QUEUE, nameOf(waiter)), JSON.stringify({ token: id, ...rest }));
  }
}

const BUILD = waiterOf('2030-01-08T09:58:00.000Z');
const SPECS = waiterOf('2030-01-08T09:59:00.000Z', { purpose: 'heavy: specs' });
const THEIRS = waiterOf('2030-01-08T09:57:00.000Z', { session: 'bravo', purpose: 'heavy: build web' });

describe('teamrig withdraw', () => {
  it("withdraws the session's waiting steps whose purpose holds --what, leaving the rest of the line", async () => {
    const kit = new CliHarness(TEAM);
    await queued(kit, BUILD, SPECS, THEIRS);
    const result = await kit.run(['withdraw', '--session', 'alpha', '--what', 'build'], { sessionProcesses: running() });
    assert.deepEqual(result, { code: 0, stdout: ['WITHDRAWN heavy: build api, waiting since 2030-01-08 09:58 UTC: it stops at its next look'], stderr: [] });
    assert.deepEqual(await kit.files.list(QUEUE), [nameOf(THEIRS), nameOf(SPECS)]);
  });

  it("withdraws each with --all, keeping one an older teamrig queued since its step runs anyway, and exits 1", async () => {
    const kit = new CliHarness(TEAM);
    const older = olderWaiterOf('2030-01-08T09:56:00.000Z', { purpose: 'merge app' });
    await queued(kit, older, BUILD, THEIRS);
    const result = await kit.run(['withdraw', '--session', 'alpha', '--all'], { sessionProcesses: running() });
    assert.deepEqual(result, {
      code: 1,
      stdout: [
        'KEPT merge app, waiting since 2030-01-08 09:56 UTC: an older teamrig queued it and runs it anyway (pid 9001)',
        'WITHDRAWN heavy: build api, waiting since 2030-01-08 09:58 UTC: it stops at its next look',
      ],
      stderr: [],
    });
    assert.deepEqual(await kit.files.list(QUEUE), [nameOf(older), nameOf(THEIRS)]);
  });

  it("lists the session's waiting steps on the team's clock and is refused, withdrawing nothing, when none is chosen", async () => {
    const kit = new CliHarness(TEAM);
    await queued(kit, BUILD, SPECS, THEIRS);
    const result = await kit.run(['withdraw', '--session', 'alpha'], { sessionProcesses: running(), timeZone: 'Asia/Jerusalem' });
    assert.deepEqual(result, {
      code: 2,
      stdout: [
        'WAITING heavy: build api, waiting since 2030-01-08 11:58 IST (pid 9001)',
        'WAITING heavy: specs, waiting since 2030-01-08 11:59 IST (pid 9001)',
        'REFUSED name the steps to withdraw: --what <text in their purpose, or a detached run id> or --all',
      ],
      stderr: [],
    });
    assert.equal((await kit.files.list(QUEUE)).length, 3);
  });

  it('says NONE and exits 0 when no step of the session waits, chosen or not', async () => {
    const kit = new CliHarness(TEAM);
    await queued(kit, BUILD, THEIRS);
    const listed = await kit.run(['withdraw', '--session', 'bravo', '--what', 'lint'], { sessionProcesses: running() });
    const none = await kit.run(['withdraw', '--session', 'lead'], { sessionProcesses: running() });
    assert.deepEqual(
      [listed, none],
      [
        { code: 0, stdout: ['NONE no step of bravo waits for the host lock or on the tasks it follows with "lint" in its purpose or as its detached run'], stderr: [] },
        { code: 0, stdout: ['NONE no step of lead waits for the host lock or on the tasks it follows'], stderr: [] },
      ],
    );
    assert.equal((await kit.files.list(QUEUE)).length, 2);
  });

  it('lists and withdraws a step still waiting on the tasks it follows, leaving another session’s (T3461)', async () => {
    const kit = new CliHarness(TEAM);
    const ours: FollowWaiter = { id: 'f1', pid: OTHER, session: 'alpha', purpose: 'merge app', arrivedAt: '2030-01-08T09:55:00.000Z', follows: ['T12', 'T15'] };
    const theirs: FollowWaiter = { ...ours, id: 'f2', session: 'bravo' };
    for (const waiter of [ours, theirs]) {
      await kit.files.write(join(AFTER, `${waiter.id}.json`), JSON.stringify(waiter));
    }
    await queued(kit, BUILD);
    const listed = await kit.run(['withdraw', '--session', 'alpha'], { sessionProcesses: running() });
    const withdrawn = await kit.run(['withdraw', '--session', 'alpha', '--what', 'merge'], { sessionProcesses: running() });
    assert.deepEqual(
      [listed, withdrawn],
      [
        {
          code: 2,
          stdout: [
            'WAITING heavy: build api, waiting since 2030-01-08 09:58 UTC (pid 9001)',
            'WAITING merge app, on T12, T15, waiting since 2030-01-08 09:55 UTC (pid 9001)',
            'REFUSED name the steps to withdraw: --what <text in their purpose, or a detached run id> or --all',
          ],
          stderr: [],
        },
        { code: 0, stdout: ['WITHDRAWN merge app, on T12, T15, waiting since 2030-01-08 09:55 UTC: it stops at its next look'], stderr: [] },
      ],
    );
    assert.deepEqual([await kit.files.list(AFTER), (await kit.files.list(QUEUE)).length], [['f2.json'], 1]);
  });

  it('lists a step by its detached run, and withdraws the one step of the run id given, in line or following tasks (T7088)', async () => {
    const kit = new CliHarness(TEAM);
    const asked = { kind: 'test', task: 'T5', priority: 1, class: 'Roadmap', classPct: 60, needMb: 0, heavy: true, exclusive: false } as const;
    const inLine = waiterOf('2030-01-08T09:58:00.000Z', { request: { ...asked, run: '20300108-095800-1' } });
    const twin = waiterOf('2030-01-08T09:59:00.000Z', { request: { ...asked, run: '20300108-095900-2' } });
    const following: FollowWaiter = { id: 'f1', pid: OTHER, session: 'alpha', purpose: 'heavy: specs', arrivedAt: '2030-01-08T09:55:00.000Z', follows: ['T12'], run: '20300108-095500-3' };
    await queued(kit, inLine, twin);
    await kit.files.write(join(AFTER, 'f1.json'), JSON.stringify(following));
    const listed = await kit.run(['withdraw', '--session', 'alpha'], { sessionProcesses: running() });
    assert.deepEqual(listed.stdout.slice(0, 3), [
      'WAITING heavy: build api, waiting since 2030-01-08 09:58 UTC (detached run 20300108-095800-1)',
      'WAITING heavy: build api, waiting since 2030-01-08 09:59 UTC (detached run 20300108-095900-2)',
      'WAITING heavy: specs, on T12, waiting since 2030-01-08 09:55 UTC (detached run 20300108-095500-3)',
    ]);
    const first = await kit.run(['withdraw', '--session', 'alpha', '--what', '20300108-095900-2'], { sessionProcesses: running() });
    assert.deepEqual([first.stdout.length, await kit.files.list(QUEUE), await kit.files.list(AFTER)], [1, [nameOf(inLine)], ['f1.json']]);
    const second = await kit.run(['withdraw', '--session', 'alpha', '--what', '20300108-095500-3'], { sessionProcesses: running() });
    assert.deepEqual([second.stdout.length, await kit.files.list(QUEUE), await kit.files.list(AFTER)], [1, [nameOf(inLine)], []]);
  });

  it("takes the session this tab is bound to, and refuses another session's steps from it", async () => {
    const kit = new CliHarness(TEAM);
    await queued(kit, BUILD, THEIRS);
    await kit.run(['inbox', 'read', '--session', 'alpha'], { env: TAB });
    const theirs = await kit.run(['withdraw', '--session', 'bravo', '--all'], { env: TAB, sessionProcesses: running() });
    const own = await kit.run(['withdraw', '--all'], { env: TAB, sessionProcesses: running() });
    assert.deepEqual(
      [theirs, own.stdout],
      [{ code: 2, stdout: ["REFUSED this tab is alpha's: a session runs teamrig's writes only as itself, not as bravo"], stderr: [] }, ['WITHDRAWN heavy: build api, waiting since 2030-01-08 09:58 UTC: it stops at its next look']],
    );
    assert.deepEqual(await kit.files.list(QUEUE), [nameOf(THEIRS)]);
  });

  it("takes the tab's id from the host, and no tab where the host tells none, whatever the environment holds", async () => {
    const kit = new CliHarness(TEAM);
    await queued(kit, BUILD, THEIRS);
    const told = { host: hostTelling({ sessionId: TAB.CLAUDE_CODE_SESSION_ID }) };
    await kit.run(['inbox', 'read', '--session', 'alpha'], told);
    const own = await kit.run(['withdraw', '--all'], { ...told, sessionProcesses: running() });
    assert.deepEqual(own.stdout, ['WITHDRAWN heavy: build api, waiting since 2030-01-08 09:58 UTC: it stops at its next look']);
    const untold = await kit.run(['withdraw', '--all'], { env: TAB, host: NO_SESSION_HOST, sessionProcesses: running() });
    assert.equal(untold.code, 64, 'no tab is told, so a session must be named');
  });

  it('is a usage error given both --what and --all, a blank --what, or no session outside a bound tab', async () => {
    const kit = new CliHarness(TEAM);
    const codes = [
      (await kit.run(['withdraw', '--session', 'alpha', '--what', 'build', '--all'])).code,
      (await kit.run(['withdraw', '--session', 'alpha', '--what', ' '])).code,
      (await kit.run(['withdraw', '--all'], { env: TAB })).code,
    ];
    assert.deepEqual(codes, [64, 64, 64]);
  });

  it("wakes the session with what a shell outside its tab withdrew, and posts nothing for the session's own (T7861)", async () => {
    const asksOf = async (kit: CliHarness): Promise<unknown[]> => (await new WakeAsks(kit.files, join(TEAM_HOME, 'state', 'wake-asks')).read('alpha')).map(({ ask }) => ask?.text);
    const outside = new CliHarness(TEAM);
    await queued(outside, BUILD, SPECS, THEIRS);
    await outside.run(['withdraw', '--session', 'alpha', '--all'], { host: NO_SESSION_HOST, sessionProcesses: running() });
    const own = new CliHarness(TEAM);
    await queued(own, BUILD);
    await own.run(['inbox', 'read', '--session', 'alpha'], { env: TAB });
    await own.run(['withdraw', '--session', 'alpha', '--all'], { env: TAB, sessionProcesses: running() });
    const none = new CliHarness(TEAM);
    await none.run(['withdraw', '--session', 'alpha', '--all'], { host: NO_SESSION_HOST, sessionProcesses: running() });
    assert.deepEqual(
      [await asksOf(outside), await asksOf(own), await own.files.list(QUEUE), await asksOf(none)],
      [['teamrig withdraw, run outside your tab, took these waiting steps of yours out, so none of them runs: heavy: build api; heavy: specs'], [], [], []],
    );
  });

  it('stops a queued step waiting for the lock, which then runs and records nothing', async () => {
    const kit = new CliHarness(TEAM);
    const steps = new FakeSteps(kit.clock);
    const held = JSON.stringify({ token: 'other', pid: OTHER, session: 'bravo', purpose: 'heavy: build web', kit: KIT_VERSION, acquiredAt: '2030-01-08T09:50:00.000Z', expiresAt: '2030-01-08T12:20:00.000Z' });
    await kit.files.write(LOCK, held);
    let withdrew: readonly string[] = [];
    const sleep = async (ms: number): Promise<void> => {
      await kit.clock.sleep(ms);
      if (withdrew.length === 0) {
        withdrew = (await kit.run(['withdraw', '--session', 'alpha', '--what', 'build api'], { sessionProcesses: running() })).stdout;
      }
    };
    const result = await kit.run(['queue', '--session', 'alpha', '--what', 'build api', '--', 'npm', 'run', 'build'], { steps, sessionProcesses: running(), sleep });
    assert.deepEqual(withdrew, ['WITHDRAWN heavy: build api, waiting since 2030-01-08 10:00 UTC: it stops at its next look']);
    assert.deepEqual([result.code, result.stdout.at(-1), steps.ran, kit.files.get(LOCK), await kit.files.list(QUEUE)], [
      2,
      "REFUSED withdrawn from the host lock's line (teamrig withdraw): build api did not run",
      [],
      held,
      [],
    ]);
  });
  it('lists a --small step waiting in its line as small, the weight it was queued with (#1511)', async () => {
    const kit = new CliHarness(TEAM);
    const steps = new FakeSteps(kit.clock);
    const held = JSON.stringify({ token: 'other', pid: OTHER, session: 'bravo', purpose: 'heavy: build web', kit: KIT_VERSION, acquiredAt: '2030-01-08T09:50:00.000Z', expiresAt: '2030-01-08T12:20:00.000Z' });
    await kit.files.write(LOCK, held);
    let listed: readonly string[] = [];
    const sleep = async (ms: number): Promise<void> => {
      await kit.clock.sleep(ms);
      if (listed.length === 0) {
        listed = (await kit.run(['withdraw', '--session', 'alpha'], { sessionProcesses: running() })).stdout;
        await kit.run(['withdraw', '--session', 'alpha', '--all'], { sessionProcesses: running() });
      }
    };
    await kit.run(['queue', '--session', 'alpha', '--what', 'specs', '--small', '--', 'npm', 'test'], { steps, sessionProcesses: running(), sleep });
    assert.deepEqual(listed, ['WAITING small: specs, waiting since 2030-01-08 10:00 UTC (pid 4242)', 'REFUSED name the steps to withdraw: --what <text in their purpose, or a detached run id> or --all']);
  });
});

describe('withdrawalText', () => {
  it('names a step that went first, running or gone, and the process of one that runs', () => {
    assert.deepEqual(
      [withdrawalText({ kind: 'running', waiter: BUILD }, JERUSALEM), withdrawalText({ kind: 'left', waiter: BUILD }, JERUSALEM)],
      ['RUNNING heavy: build api: it took its turn first and runs (pid 9001)', 'LEFT heavy: build api: it left the line first, having run or given up'],
    );
  });

  it("shows a withdrawn or kept step's wait on the zone's clock", () => {
    assert.deepEqual(
      [withdrawalText({ kind: 'withdrawn', waiter: BUILD }, JERUSALEM), withdrawalText({ kind: 'kept', waiter: BUILD }, JERUSALEM)],
      [
        'WITHDRAWN heavy: build api, waiting since 2030-01-08 11:58 IST: it stops at its next look',
        'KEPT heavy: build api, waiting since 2030-01-08 11:58 IST: an older teamrig queued it and runs it anyway (pid 9001)',
      ],
    );
  });
});
