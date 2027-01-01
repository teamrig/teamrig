import { join } from 'node:path';
import { parseRunRecord, RUN_RECORD_SUFFIX, type DetachedRunRecord } from '../../delivery/detached-runs.ts';
import { parseLedger } from '../../delivery/ledger.ts';
import { deliveryPlaces, detachedDirOf, detachedLogOf } from '../../delivery/places.ts';
import { finishedRecordsOf, LOG_TAIL_BYTES, queueView, type QueueView } from '../../delivery/queue-view.ts';
import { UsageError, type ParsedArgs } from '../args.ts';
import { hostLockOf } from '../delivery-ports.ts';
import { lineAdmissionOf } from '../line-admission.ts';
import { openTeamKit, requireConfig, teamZone } from '../kit.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';

/**
 * The ledger's last bytes `--json` reads: the ledger only grows, and its tail holds the records the view joins (the
 * running steps' starts, the newest ends and the runs an estimate reads) many times over. A torn first line is dropped.
 */
export const LEDGER_TAIL_BYTES = 512 * 1024;

/**
 * The only words `--json` takes beside itself: the caller. Every other flag is a queued step's, as it prints the
 * queue and runs nothing; an allow-list, so a step flag added to `queue` later is refused here without a second list.
 */
const JSON_FLAGS: ReadonlySet<string> = new Set(['session']);
const JSON_SWITCH = 'json';

export function refuseStepWords(args: ParsedArgs): void {
  const given = [...[...args.flags.keys()].filter((flag) => !JSON_FLAGS.has(flag)), ...[...args.switches].filter((name) => name !== JSON_SWITCH)];
  if (given.length > 0 || args.rest.length > 0) {
    throw new UsageError(`--json prints the queue and runs nothing: drop ${given.length > 0 ? given.map((name) => `--${name}`).join(', ') : 'the command after --'}`);
  }
}

/** The JSON in `text`, or undefined for none or a damaged file. */
function jsonOf(text: string | undefined): unknown {
  if (text === undefined) {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return undefined;
  }
}

/** The detached runs whose process still runs, every team's: a run the pane shows beside its step. */
async function liveRunsOf(runtime: CliRuntime, dir: string): Promise<DetachedRunRecord[]> {
  const runs: DetachedRunRecord[] = [];
  for (const name of await runtime.files.list(dir)) {
    if (!name.endsWith(RUN_RECORD_SUFFIX)) {
      continue;
    }
    const text = await runtime.files.read(join(dir, name));
    const record = text === undefined ? undefined : parseRunRecord(text);
    if (record !== undefined && runtime.sessionProcesses.alive(record.pid)) {
      runs.push(record);
    }
  }
  return runs;
}

/**
 * `teamrig queue --json`: the host queue as one JSON object (docs/queue-json.md), read from the host lock, its shares
 * and line, the detached runs, the ledger's tail, the running steps' status files and the finished runs' log tails.
 * Read only; exit 0.
 */
export async function queueJson(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  refuseStepWords(args);
  const at = runtime.clock.now();
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const { delivery } = config;
  const places = deliveryPlaces(delivery, kit.paths);
  const zone = teamZone(config, runtime);
  const lock = hostLockOf(runtime, places.hostLock, delivery.queue, config, lineAdmissionOf(runtime, kit, config), zone);
  const [state, shares, aside, line] = [await lock.state(), await lock.shares(), await lock.asideShares(), await lock.places()];
  const ledger = parseLedger((await runtime.files.readTail(places.ledger, LEDGER_TAIL_BYTES)) ?? '');
  const ids = [...(state.kind === 'held' ? [state.info.id] : []), ...shares.map((share) => share.id), ...aside.map((share) => share.id), ...line.map(({ waiter }) => waiter.id)];
  const statuses = new Map<string, unknown>();
  for (const id of ids) {
    const status = jsonOf(await runtime.files.read(lock.statusPathOf(id)));
    if (status !== undefined) {
      statuses.set(id, status);
    }
  }
  const logOf = (run: string): string => detachedLogOf(delivery, kit.paths, run);
  const logTails = new Map<string, string>();
  for (const record of finishedRecordsOf(ledger)) {
    const tail = record.run === undefined ? undefined : await runtime.files.readTail(logOf(record.run), LOG_TAIL_BYTES);
    if (record.run !== undefined && tail !== undefined) {
      logTails.set(record.run, tail);
    }
  }
  const runs = await liveRunsOf(runtime, detachedDirOf(delivery, kit.paths));
  const view: QueueView = queueView({ at, lock: state, shares, aside, line, zone, runs, ledger, statuses, logTails, logOf });
  runtime.out.stdout(JSON.stringify(view));
  return EXIT.ok;
}
