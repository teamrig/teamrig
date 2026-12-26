import type { KitConfig } from '../../config/types.ts';
import { deliveryPlaces } from '../../delivery/places.ts';
import { hostLockOf } from '../delivery-ports.ts';
import { teamZone, type Kit } from '../kit.ts';
import { lineAdmissionOf } from '../line-admission.ts';
import type { CliRuntime } from '../runtime.ts';
import type { LineLeaver } from './queue-dispatch.ts';

/**
 * What the dispatcher of the team `kit` takes an adopted step's old copy out of the line with (T7971): the host lock the
 * team's steps queue on. A copy that got its turn first is left to let it go itself.
 */
export function teamLineLeaver(runtime: CliRuntime, kit: Kit, config: KitConfig): LineLeaver {
  const { delivery, open } = config;
  const lock = hostLockOf(runtime, deliveryPlaces(delivery, kit.paths).hostLock, delivery.queue, open.headroom, lineAdmissionOf(runtime, kit, config), teamZone(config, runtime));
  return async (runs) => {
    await lock.withdrawRuns(runs);
  };
}
