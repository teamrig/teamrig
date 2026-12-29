import type { KitConfig } from '../config/types.ts';
import { idlePctOver } from '../delivery/cpu.ts';
import { deliveryPlaces } from '../delivery/places.ts';
import type { HostLoad } from '../inbox/wake-now.ts';
import { hostLockOf } from './delivery-ports.ts';
import { openKit, teamZone } from './kit.ts';
import { lineAdmissionOf } from './line-admission.ts';
import type { CliRuntime } from './runtime.ts';

/** What `read` gives; undefined when it fails, as a warning's read never fails the command it warns in. */
async function readOrNone<T>(read: () => T | Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch {
    return undefined;
  }
}

/** The steps waiting for the host in the line `team` queues in, read as `teamrig pipeline` reads it. */
async function waitingOf(runtime: CliRuntime, team: string, config: KitConfig): Promise<number> {
  const kit = await openKit(runtime, team);
  const places = deliveryPlaces(config.delivery, kit.paths);
  const lock = hostLockOf(runtime, places.hostLock, config.delivery.queue, config.open.headroom, lineAdmissionOf(runtime, kit, config), teamZone(config, runtime));
  return (await lock.line()).length;
}

/**
 * How loaded the host is now, for a wake to several sessions of `team`'s sender to say (T7734): its idle CPU over one
 * read gap, its free memory and the steps waiting. Takes and changes nothing; a part that cannot be read is left out.
 * `delivery.queue.heavyIdleCpuPct` 0 turns the CPU checks off, so it leaves the CPU unread.
 */
export async function readHostLoad(runtime: CliRuntime, team: string, config: KitConfig): Promise<HostLoad> {
  const idleCpuPct = config.delivery.queue.heavyIdleCpuPct === 0 ? undefined : await readOrNone(() => idlePctOver(runtime.cpu, runtime.sleep));
  const freeMb = await readOrNone(() => runtime.memory.freeMb());
  const waiting = await readOrNone(() => waitingOf(runtime, team, config));
  return {
    ...(idleCpuPct === undefined ? {} : { idleCpuPct }),
    ...(freeMb === undefined ? {} : { freeMb }),
    ...(waiting === undefined ? {} : { waiting }),
  };
}
