import { errorMessage } from "../core/guards.js";
import { KIT_NAME } from "../core/home.js";
import { taskViewSections } from "../overlay/task-view.js";
import { readLiveTree } from "./commands/live-tasks.js";
/** Session `id`'s task view, read from its team's register at each open, its times in the team's `zone`. */
export function registerOverlayView(runtime, paths, config, id, zone) {
    const title = `${KIT_NAME} · ${id}`;
    return {
        async read() {
            try {
                const { tasks, tree } = await readLiveTree(runtime, paths, config, zone);
                return { title, sections: taskViewSections({ tasks, owner: id, tree }) };
            }
            catch (error) {
                return { title, sections: [], notice: `${KIT_NAME} could not read the register (${errorMessage(error)}); run \`${KIT_NAME} list --session ${id}\`.` };
            }
        },
    };
}
