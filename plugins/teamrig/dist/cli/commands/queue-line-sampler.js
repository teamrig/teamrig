import { lineSampleOf } from "../../delivery/line-sample.js";
import { LineSamples } from "../../delivery/line-samples.js";
import { deliveryPlaces } from "../../delivery/places.js";
import { hostLockOf } from "../delivery-ports.js";
import { lineAdmissionOf } from "../line-admission.js";
import { teamZone } from "../kit.js";
/** A sampler that reads the lock's state, shares and line, in that order as `teamrig pipeline` does, and stores their sample. */
export function lineSamplerOver(ports) {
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
export function teamLineSampler(runtime, kit, config) {
    const places = deliveryPlaces(config.delivery, kit.paths);
    const { queue } = config.delivery;
    const admission = lineAdmissionOf(runtime, kit, config);
    return lineSamplerOver({
        lock: hostLockOf(runtime, places.hostLock, queue, config.open.headroom, admission, teamZone(config, runtime)),
        samples: new LineSamples(runtime.files, places.lineSamples, places.lineSamplesRolled),
        caps: { heavy: queue.maxHeavyParallel, small: queue.maxSmallParallel },
        now: () => runtime.clock.now(),
    });
}
