import { previewRunLogs, RUN_LOG_MAX_KEEP_MS, RUN_LOG_MIN_KEEP_MS, RUN_LOGS_MAX_BYTES, type LogGroup } from '../../delivery/detached-logs.ts';
import { detachedDirOf } from '../../delivery/places.ts';
import type { TimeZone } from '../../core/zone.ts';
import type { ParsedArgs } from '../args.ts';
import { openTeamKit, requireConfig, teamZone } from '../kit.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';

const BYTES_PER_MIB = 1024 * 1024;
const HOUR_MS = 60 * 60 * 1_000;
const DAY_MS = 24 * HOUR_MS;

function groupText({ count, bytes, oldestAt }: LogGroup, zone: TimeZone): string {
  const size = `${count} log${count === 1 ? '' : 's'}, ${(bytes / BYTES_PER_MIB).toFixed(1)} MiB`;
  return oldestAt === undefined ? size : `${size}, the oldest last written ${zone.minute(new Date(oldestAt))}`;
}

/**
 * `teamrig queue logs`: what the dispatcher's next trim of the ended detached runs' logs would remove and what it
 * would keep, by the trim's own choice (detached-logs.ts). Read only; exit 0, or 1 when a log could not be looked at.
 */
export async function queueLogs(_args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const zone = teamZone(config, runtime);
  const dir = detachedDirOf(config.delivery, kit.paths);
  const { trimmed, kept, failure } = await previewRunLogs(runtime.files, dir, runtime.clock.now());
  runtime.out.stdout(`LOGS ${dir}`);
  runtime.out.stdout(`WOULD REMOVE ${groupText(trimmed, zone)}`);
  runtime.out.stdout(`WOULD KEEP ${groupText(kept, zone)}`);
  runtime.out.stdout(
    `nothing was removed: the queue's dispatcher trims once an hour while it runs, logs last written over ${RUN_LOG_MAX_KEEP_MS / DAY_MS} days ago, then the oldest past ${RUN_LOGS_MAX_BYTES / BYTES_PER_MIB} MiB in all, never one written to in the last ${RUN_LOG_MIN_KEEP_MS / HOUR_MS} hours or of a run not ended`,
  );
  if (failure !== undefined) {
    runtime.out.stderr(`not looked at, so counted as kept: ${failure}`);
    return EXIT.failed;
  }
  return EXIT.ok;
}
