import { JsonlEventLog } from "../register/store.js";
import { lineFrontPath, LineFrontStore } from "./line-front-store.js";
import { lineRequestOf } from "./process-request.js";
/**
 * The line requests of one team's steps as they stand at each read (T4082): the priority and class of the task each
 * names, by `taskOf`, the team's front, read from `front` every time, and its rush in force from `rush` (T2839), so a
 * task raised, put at the front, or made rush work while its step waits moves that step at its next read.
 */
export function requestSourceOf(taskOf, front, focus, rush) {
    return {
        async current(request) {
            const [fronted, rushing] = await Promise.all([front.read(), rush?.current()]);
            return lineRequestOf(request, taskOf, focus, { front: fronted, rush: rushing });
        },
    };
}
/**
 * The line requests of the team at `paths`: its register's tasks, read again at each call, the front its lead put
 * in its state folder (`teamrig pipeline front`) and the rush `rush` reads. Each team reads only its own register,
 * front and rush, so a lead fronts, and a rush marks, only its own team's tasks.
 */
export function teamRequestsOf(files, paths, focus, rush) {
    const register = new JsonlEventLog(files, paths.events);
    return requestSourceOf(async (id) => (await register.read()).state.tasks.get(id), new LineFrontStore(files, lineFrontPath(paths.state)), focus, rush);
}
