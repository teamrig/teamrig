import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { formatRunRecord, RUN_RECORD_FORMAT, type DetachedRunRecord } from '../delivery/detached-runs.ts';
import type { HostShare, LockWaiter, TicketRequest } from '../delivery/host-lock.ts';
import type { LedgerRecord } from '../delivery/ledger.ts';
import { isRecord } from '../core/guards.ts';
import { CliHarness, KIT, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import type { ParsedArgs } from './args.ts';
import { LEDGER_TAIL_BYTES, refuseStepWords } from './commands/queue-json.ts';

const LOCK = join(KIT, 'host.lock');
const DEPLOYS = join(TEAM_HOME, 'state', 'deploys');
const LEDGER = join(DEPLOYS, 'ledger.jsonl');
const DETACHED = join(DEPLOYS, 'detached');
const RUN = '20300108-095000-9002';
const MERGER = 9002;
const WAITER = 9003;

function slashed(path: string): string {
  return path.replaceAll('\\', '/');
}

/** Each of `pids` runs, so a share, ticket or run record naming it is live. */
function running(...pids: readonly number[]): FakeSessionProcesses {
  return pids.reduce((processes, pid) => processes.add({ pid, parentPid: 1, name: 'node', commandLine: 'node cli.ts queue' }), new FakeSessionProcesses());
}

const MERGE_REQUEST: TicketRequest = { kind: 'merge', task: 'T7', priority: 1, class: 'Maintenance', classPct: 25, needMb: 2048, heavy: true, exclusive: false, maxRunMinutes: 45 };

/** alpha's T7 merge, sharing the host since 09:51 UTC. */
const MERGE: HostShare = { id: 'm1', pid: MERGER, session: 'alpha', purpose: 'heavy: T7 merge', acquiredAt: '2030-01-08T09:51:00.000Z', expiresAt: '2030-01-08T12:21:00.000Z', reserveMb: 2048, heavy: true, request: MERGE_REQUEST };

/** bravo's test, in line since 09:55 UTC behind the merge. */
const TESTS: LockWaiter = { id: 'w1', pid: WAITER, session: 'bravo', purpose: 'heavy: npm test', arrivedAt: '2030-01-08T09:55:00.000Z', expiresAt: '2030-01-08T10:55:00.000Z', waitingOn: { reason: 'heavyCap', text: 'the heavy steps running', since: '2030-01-08T09:55:00.000Z' } };

const MERGE_RUN: DetachedRunRecord = { v: RUN_RECORD_FORMAT, command: 'merge', id: RUN, team: 'app', session: 'alpha', what: 'T7 merge', log: join(DETACHED, `${RUN}.log`), pid: MERGER, startedAt: '2030-01-08T09:50:00.000Z', runningAt: '2030-01-08T09:51:00.000Z' };

const STATUS = { merge: { pr: 12, url: 'https://example.test/pull/12', repo: 'org/app', head: 'abc123', checkedAt: '2030-01-08T09:59:00.000Z', checks: [], verdict: 'waiting' } };

async function write(kit: CliHarness, dir: string, id: string, value: object): Promise<void> {
  await kit.files.write(join(dir, `${id}.json`), JSON.stringify(value));
}

async function ledger(kit: CliHarness, records: readonly LedgerRecord[], lead = ''): Promise<void> {
  await kit.files.write(LEDGER, lead + records.map((record) => `${JSON.stringify(record)}\n`).join(''));
}

/** The one line `queue --json` printed, read as JSON. */
function viewOf(stdout: readonly string[]): Record<string, unknown> {
  assert.equal(stdout.length, 1);
  const view: unknown = JSON.parse(stdout[0] ?? '');
  assert.ok(isRecord(view));
  return view;
}

describe('teamrig queue --json (T3364)', () => {
  it('prints an empty queue as one JSON line, at the time it is printed', async () => {
    const result = await new CliHarness(TEAM).run(['queue', '--json']);
    assert.deepEqual([result.code, result.stderr], [0, []]);
    assert.deepEqual(viewOf(result.stdout), { version: 1, at: '2030-01-08T10:00:00.000Z', running: [], waiting: [], finished: [] });
  });

  it("joins a running merge to its ledger record, its live detached run and its status file, shows the line, and the ended steps with their log's end line", async () => {
    const kit = new CliHarness(TEAM);
    const { id, ...share } = MERGE;
    await write(kit, `${LOCK}.shared`, id, { token: id, ...share });
    const { id: waiterId, ...waiter } = TESTS;
    await kit.files.write(join(`${LOCK}.queue`, `${String(Date.parse(TESTS.arrivedAt)).padStart(15, '0')}-${waiterId}.json`), JSON.stringify({ token: waiterId, ...waiter }));
    await write(kit, `${LOCK}.status`, 'm1', STATUS);
    await kit.files.write(join(DETACHED, `${RUN}.run.json`), formatRunRecord(MERGE_RUN));
    await kit.files.write(join(DETACHED, 'gone.run.json'), formatRunRecord({ ...MERGE_RUN, id: '20300108-080000-1', pid: 1 }));
    await kit.files.write(join(DETACHED, '20300108-090000-5.log'), 'built\nDONE exit 0\n');
    await ledger(kit, [
      { type: 'heavy', id: 'b1', session: 'bravo', what: 'T8 build', kind: 'build', run: '20300108-090000-5', startedAt: '2030-01-08T09:00:00.000Z', endedAt: '2030-01-08T09:10:00.000Z', exitCode: 0 },
      { type: 'heavy', id: 'm1', session: 'alpha', what: 'T7 merge', kind: 'merge', task: 'T7', priority: 1, run: RUN, startedAt: '2030-01-08T09:51:00.000Z', endedAt: null, exitCode: null },
    ]);
    const result = await kit.run(['queue', '--json'], { sessionProcesses: running(MERGER, WAITER) });
    assert.deepEqual([result.code, result.stderr], [0, []]);
    const view = viewOf(result.stdout);
    assert.deepEqual(view['running'], [
      {
        id: 'm1',
        session: 'alpha',
        team: 'app',
        task: 'T7',
        priority: 1,
        kind: 'merge',
        what: 'T7 merge',
        run: RUN,
        log: slashed(join(DETACHED, `${RUN}.log`)),
        merge: { ...STATUS.merge },
        startedAt: '2030-01-08T09:51:00.000Z',
        holdsShipSlot: true,
        limitAt: '2030-01-08T10:36:00.000Z',
        estimateMs: null,
        lane: 'heavy',
        aside: false,
      },
    ]);
    assert.deepEqual(view['waiting'], [
      { id: 'w1', session: 'bravo', team: null, task: null, priority: null, kind: 'other', what: 'npm test', run: null, log: null, merge: null, position: 1, arrivedAt: '2030-01-08T09:55:00.000Z', waitingOn: { reason: 'heavy-cap', text: 'the heavy steps running', since: '2030-01-08T09:55:00.000Z' } },
    ]);
    assert.deepEqual(view['finished'], [
      { id: 'b1', session: 'bravo', team: null, task: null, priority: null, kind: 'build', what: 'T8 build', run: '20300108-090000-5', log: slashed(join(DETACHED, '20300108-090000-5.log')), merge: null, startedAt: '2030-01-08T09:00:00.000Z', endedAt: '2030-01-08T09:10:00.000Z', exitCode: 0, outcome: 'passed', reason: 'DONE exit 0' },
    ]);
  });

  it("shows a set-aside merge as not holding the ship slot, and reads only the ledger's tail, dropping its torn first line", async () => {
    const kit = new CliHarness(TEAM);
    const { id, ...share } = MERGE;
    await write(kit, `${LOCK}.away`, id, { token: id, ...share });
    const old: LedgerRecord = { type: 'heavy', id: 'old', session: 'bravo', what: 'x'.repeat(LEDGER_TAIL_BYTES), startedAt: '2030-01-08T08:00:00.000Z', endedAt: '2030-01-08T08:05:00.000Z', exitCode: 0 };
    const recent: LedgerRecord = { type: 'heavy', id: 'new', session: 'bravo', what: 'T9 test', kind: 'test', startedAt: '2030-01-08T09:00:00.000Z', endedAt: '2030-01-08T09:05:00.000Z', exitCode: 2 };
    await ledger(kit, [old, recent]);
    const view = viewOf((await kit.run(['queue', '--json'], { sessionProcesses: running(MERGER) })).stdout);
    const [aside] = Array.isArray(view['running']) ? view['running'] : [];
    assert.ok(isRecord(aside));
    assert.deepEqual([aside['id'], aside['aside'], aside['holdsShipSlot']], ['m1', true, false]);
    const finished = Array.isArray(view['finished']) ? view['finished'] : [];
    assert.deepEqual(finished.map((step) => (isRecord(step) ? [step['id'], step['outcome']] : step)), [['new', 'failed']]);
  });

  it("refuses a step's flags or a command beside --json: it runs nothing", async () => {
    for (const words of [['--what', 'build'], ['--detach'], ['--', 'npm', 'test']]) {
      const result = await new CliHarness(TEAM).run(['queue', '--json', ...words]);
      assert.equal(result.code, 64, words.join(' '));
      assert.match(result.stderr.join('\n'), /--json prints the queue and runs nothing/);
    }
  });

  it('refuses any flag but the caller beside --json, a step flag queue gains later too', () => {
    const argsOf = (flags: [string, string][], switches: string[]): ParsedArgs => ({
      command: 'queue',
      positionals: [],
      flags: new Map(flags),
      switches: new Set(['json', ...switches]),
      rest: [],
      help: false,
      common: new Map(),
    });
    assert.doesNotThrow(() => refuseStepWords(argsOf([['session', 'dev']], [])));
    assert.throws(() => refuseStepWords(argsOf([['retries', '2']], [])), /runs nothing: drop --retries/);
    assert.throws(() => refuseStepWords(argsOf([], ['quiet'])), /runs nothing: drop --quiet/);
  });
});
