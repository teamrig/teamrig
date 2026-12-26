import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { formatRunRecord, RUN_RECORD_FORMAT, runRecordPathOf } from '../../delivery/detached-runs.ts';
import { park, PARKED_FORMAT, parkedDirOf } from '../../delivery/parked.ts';
import { keepRunEnd, RUN_END_FORMAT, runEndPathOf } from '../../delivery/run-ends.ts';
import { MemoryFiles } from '../../testing/memory-files.ts';
import { parseArgs, UsageError, type ParsedArgs } from '../args.ts';
import { QUEUE_FLAGS, QUEUE_SWITCHES } from './queue-args.ts';
import { afterRunOf, afterRunRefusal, refuseUnknownRun } from './queue-after-run.ts';

const DIR = resolve('/', 'deploys', 'detached');
const RUN = '20300108-100000-4242';

/** The parsed arguments of a queue call with `flags` and `switches`, as the CLI reads them. */
function argsOf(flags: Record<string, string>, switches: readonly string[] = []): ParsedArgs {
  const words = [...Object.entries(flags).flatMap(([name, value]) => [`--${name}`, value]), ...switches.map((name) => `--${name}`)];
  return parseArgs(['queue', ...words, '--', 'npm', 'test'], { queue: QUEUE_FLAGS }, { queue: QUEUE_SWITCHES }, {}, new Set(['queue']));
}

describe('--after-run (T7656)', () => {
  it('reads the run id with --detach or --detached-run, and nothing when not given', () => {
    assert.deepEqual(
      [afterRunOf(argsOf({ 'after-run': RUN }, ['detach'])), afterRunOf(argsOf({ 'after-run': RUN, 'detached-run': '20300108-100500-4343' })), afterRunOf(argsOf({}, ['detach']))],
      [RUN, RUN, undefined],
    );
  });

  for (const [why, args, message] of [
    ['without --detach', argsOf({ 'after-run': RUN }), /give it with --detach/],
    ['an id that is no run id', argsOf({ 'after-run': 'build' }, ['detach']), /takes the id a detached run printed/],
  ] as const) {
    it(`refuses ${why}`, () => {
      assert.throws(() => afterRunOf(args), (error: unknown) => error instanceof UsageError && message.test(error.message));
    });
  }
});

describe('refuseUnknownRun (T7656)', () => {
  it("takes a run of the session parked, running or ended, and refuses one no folder knows or another session's", async () => {
    const files = new MemoryFiles();
    await assert.rejects(refuseUnknownRun(files, DIR, RUN, 'alpha'), /no detached run has that id/);
    const parked = { v: PARKED_FORMAT, id: RUN, team: 'app', session: 'alpha', what: 'build', log: join(DIR, `${RUN}.log`), argv: [], cwd: DIR, env: {}, parkedAt: '2030-01-08T10:00:00.000Z' } as const;
    await park(files, parkedDirOf(DIR), parked);
    await refuseUnknownRun(files, DIR, RUN, 'alpha');
    await assert.rejects(refuseUnknownRun(files, DIR, RUN, 'beta'), /that run is alpha's/);
    const running = new MemoryFiles();
    await running.write(runRecordPathOf(DIR, RUN), formatRunRecord({ v: RUN_RECORD_FORMAT, command: 'queue', id: RUN, team: 'app', session: 'alpha', what: 'build', log: parked.log, pid: 5150, startedAt: parked.parkedAt }));
    await refuseUnknownRun(running, DIR, RUN, 'alpha');
    const ended = new MemoryFiles();
    await keepRunEnd(ended, DIR, { v: RUN_END_FORMAT, id: RUN, session: 'alpha', last: 'DONE exit 0', endedAt: parked.parkedAt });
    await refuseUnknownRun(ended, DIR, RUN, 'alpha');
  });
});

describe('afterRunRefusal (T7656)', () => {
  it('lets the step run only after a pass, naming the last line or the missing end otherwise', async () => {
    const files = new MemoryFiles();
    const none = await afterRunRefusal(files, DIR, RUN);
    await keepRunEnd(files, DIR, { v: RUN_END_FORMAT, id: RUN, session: 'alpha', last: 'FAILED exit 3', endedAt: '2030-01-08T10:00:00.000Z' });
    const failed = await afterRunRefusal(files, DIR, RUN);
    await keepRunEnd(files, DIR, { v: RUN_END_FORMAT, id: RUN, session: 'alpha', last: 'DONE exit 0', endedAt: '2030-01-08T10:00:00.000Z' });
    assert.deepEqual(
      [none, failed, await afterRunRefusal(files, DIR, RUN)],
      [{ reason: `${RUN} ended with no end recorded`, unwoken: false }, { reason: `${RUN} ended FAILED exit 3`, unwoken: false }, undefined],
    );
  });

  it('says a failed quiet run woke no one, so a loud step after it must', async () => {
    const files = new MemoryFiles();
    await files.write(runEndPathOf(DIR, RUN), JSON.stringify({ v: 2, id: RUN, session: 'alpha', last: 'FAILED exit 3', endedAt: '2030-01-08T10:00:00.000Z', quiet: true }));
    assert.deepEqual(await afterRunRefusal(files, DIR, RUN), { reason: `${RUN} ended FAILED exit 3`, unwoken: true });
  });

  it('reads from the record a dead run left whether it was quiet, also when a sweep takes that record meanwhile', async () => {
    const loud = { v: RUN_RECORD_FORMAT, command: 'queue', id: RUN, team: 'app', session: 'alpha', what: 'build', log: join(DIR, `${RUN}.log`), pid: 5150, startedAt: '2030-01-08T10:00:00.000Z' };
    const quiet = JSON.stringify({ ...loud, v: 4, quiet: true });
    const record = runRecordPathOf(DIR, RUN);
    const reason = `${RUN} ended with no end recorded`;
    assert.deepEqual(await afterRunRefusal(new MemoryFiles({ [record]: JSON.stringify(loud) }), DIR, RUN), { reason, unwoken: false });
    assert.deepEqual(await afterRunRefusal(new MemoryFiles({ [record]: quiet }), DIR, RUN), { reason, unwoken: true });
    const files = new MemoryFiles({ [record]: quiet });
    let reads = 0;
    const swept = {
      read: async (path: string): Promise<string | undefined> => {
        const text = await files.read(path);
        reads += 1;
        if (reads === 1) {
          await files.write(runEndPathOf(DIR, RUN), JSON.stringify({ v: 2, id: RUN, session: 'alpha', last: 'DIED with no end of its own', endedAt: '2030-01-08T10:00:00.000Z', quiet: true }));
          await files.remove(record);
        }
        return text;
      },
    };
    assert.equal((await afterRunRefusal(swept, DIR, RUN))?.unwoken, true, 'a sweep between its two reads');
  });
});
