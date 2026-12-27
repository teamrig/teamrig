import { deliveryPlaces } from "../../delivery/places.js";
import { hostLockOf } from "../delivery-ports.js";
import { teamZone } from "../kit.js";
import { lineAdmissionOf } from "../line-admission.js";
/**
 * What the dispatcher of the team `kit` takes an adopted step's old copy out of the line with (T7971): the host lock the
 * team's steps queue on. A copy that got its turn first is left to let it go itself.
 */
export function teamLineLeaver(runtime, kit, config) {
    const { delivery, open } = config;
    const lock = hostLockOf(runtime, deliveryPlaces(delivery, kit.paths).hostLock, delivery.queue, open.headroom, lineAdmissionOf(runtime, kit, config), teamZone(config, runtime));
    return async (runs) => {
        await lock.withdrawRuns(runs);
    };
}
