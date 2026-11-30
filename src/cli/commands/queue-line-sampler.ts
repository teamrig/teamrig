import type { HostLock } from '../../delivery/host-lock.ts';
import { lineSampleOf, type LineSampleCaps } from '../../delivery/line-sample.ts';
import { LineSamples } from '../../delivery/line-samples.ts';
import { deliveryPlaces } from '../../delivery/places.ts';
import type { KitConfig } from '../../config/types.ts';
import { hostLockOf, teamAdmissionOf } from '../delivery-ports.ts';
import { reloadTeamConfig, teamZone, type Kit } from '../kit.ts';
import type { CliRuntime } from '../runtime.ts';
import type { LineSampler } from './queue-dispatch.ts';

/** What one sample reads: the host lock's line, and the clock it is stamped by. */
export interface LineSamplePorts {
  readonly lock: Pick<HostLock, 'state' | 'shares' | 'line'>;
  readonly samples: Pick<LineSamples, 'add'>;
  readonly caps: LineSampleCaps;
  now(): number;
}

/** A sampler that reads the lock's state, shares and line, in that order as `teamrig pipeline` does, and stores their sample. */
export function lineSamplerOver(ports: LineSamplePorts): LineSampler {
  return async () => {
    const state = await ports.lock.state();
    const shares = await ports.lock.shares();
    const line = await ports.lock.line();
    await ports.samples.add(lineSampleOf({ state, shares, line }, ports.caps, ports.now()));
  };
}

/**
 * The dispatcher's sampler for the team `kit` (T4266): the host lock the team's steps queue on, its samples in the
 * team's delivery folder, told against the team's `delivery.queue.maxHeavyParallel` and `maxSmallParallel`.
 */
export function teamLineSampler(runtime: CliRuntime, kit: Kit, config: KitConfig): LineSampler {
  const places = deliveryPlaces(config.delivery, kit.paths);
  const { queue } = config.delivery;
  const admission = teamAdmissionOf(config, () => reloadTeamConfig(runtime, kit));
  return lineSamplerOver({
    lock: hostLockOf(runtime, places.hostLock, queue, config.open.headroom, admission, teamZone(config, runtime)),
    samples: new LineSamples(runtime.files, places.lineSamples, places.lineSamplesRolled),
    caps: { heavy: queue.maxHeavyParallel, small: queue.maxSmallParallel },
    now: () => runtime.clock.now(),
  });
}
