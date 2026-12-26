import type { Files } from '../../core/files.ts';
import { parseRunRecord, runRecordPathOf } from '../../delivery/detached-runs.ts';
import { DETACHED_RUN_ID } from '../../delivery/ledger.ts';
import { parkedDirOf, parkedPathOf, parseParked } from '../../delivery/parked.ts';
import { passed, readRunEnd } from '../../delivery/run-ends.ts';
import { UsageError, type ParsedArgs } from '../args.ts';

/** The flag that queues a detached step after another detached run of its session (T7656). */
export const AFTER_RUN_FLAG = 'after-run';

/**
 * `--after-run <id>`: the detached run this step waits for, or undefined when not given. It holds a parked step, so it
 * goes with `--detach` (or the `--detached-run` that one starts), and names a run id as `--detach` prints it.
 */
export function afterRunOf(args: ParsedArgs): string | undefined {
  const id = args.flags.get(AFTER_RUN_FLAG);
  if (id === undefined) {
    return undefined;
  }
  if (!args.switches.has('detach') && !args.flags.has('detached-run')) {
    throw new UsageError('--after-run holds a detached step until that run ends: give it with --detach');
  }
  if (!DETACHED_RUN_ID.test(id)) {
    throw new UsageError(`--after-run takes the id a detached run printed (QUEUED <id>), such as 20300108-100000-4242: ${id}`);
  }
  return id;
}

/**
 * The session of detached run `id` in the detached folder `dir`, read from what it leaves at each stage: its end
 * record once it ended, its run record while it runs, its parked file while it waits; undefined when none is there.
 */
async function sessionOfRun(files: Pick<Files, 'read'>, dir: string, id: string): Promise<string | undefined> {
  const end = await readRunEnd(files, dir, id);
  if (end !== undefined) {
    return end.session;
  }
  const record = await files.read(runRecordPathOf(dir, id));
  const running = record === undefined ? undefined : parseRunRecord(record);
  if (running !== undefined) {
    return running.session;
  }
  const parked = await files.read(parkedPathOf(parkedDirOf(dir), id));
  return parked === undefined ? undefined : parseParked(parked)?.session;
}

/**
 * Refuses `--after-run <id>` at queue time unless `id` is a run of `session` that waits, runs or ended within the end
 * records' day: a step queued after a run no one knows would wait for nothing, and one after another session's run
 * would tie two sessions' steps.
 */
export async function refuseUnknownRun(files: Pick<Files, 'read'>, dir: string, id: string, session: string): Promise<void> {
  const owner = await sessionOfRun(files, dir, id);
  if (owner === undefined) {
    throw new UsageError(`--after-run ${id}: no detached run has that id, waiting, running or ended in the last day; queue it without --after-run`);
  }
  if (owner !== session) {
    throw new UsageError(`--after-run ${id}: that run is ${owner}'s, and a step follows only a run of its own session (${session})`);
  }
}

/** Why a step queued after a run is not run, and whether that run was quiet, so its own end woke no one. */
export interface NotRun {
  readonly reason: string;
  readonly unwoken: boolean;
}

/**
 * Why the detached step queued after run `id` must not run, or undefined when it may: that run passed. One with no end
 * record died with none, so whether it passed is unknown, and the step does not run. Its run record, there until a sweep
 * tells the death, says whether it was quiet; the sweep keeps an end record for a quiet one before it removes that. So
 * the run record is read first: with a sweep between the two reads, one of them still says it.
 */
export async function afterRunRefusal(files: Pick<Files, 'read'>, dir: string, id: string): Promise<NotRun | undefined> {
  const record = await files.read(runRecordPathOf(dir, id));
  const end = await readRunEnd(files, dir, id);
  if (end === undefined) {
    return { reason: `${id} ended with no end recorded`, unwoken: record !== undefined && parseRunRecord(record)?.quiet === true };
  }
  return passed(end) ? undefined : { reason: `${id} ended ${end.last}`, unwoken: end.quiet === true };
}
