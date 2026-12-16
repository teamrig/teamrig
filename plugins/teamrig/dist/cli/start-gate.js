import { readSpentClasses } from "./class-share.js";
import { KitTreeGoals } from "./tree-goals.js";
const NONE_SPENT = new Set();
/**
 * The WIP rule's start gate as a start reads it (cli/commands/register.ts): the classes past their share of the week,
 * read only while the rule is on, and the tree's goal records, read only when a task carries a prep marker.
 */
export async function readStartGate(runtime, paths, config, tasks, now) {
    const on = config.priorities.startHold.mode !== 'off';
    const spentClasses = on ? await readSpentClasses(runtime, paths, config, tasks.values(), now) : NONE_SPENT;
    const prepared = on && [...tasks.values()].some((task) => task.prepares !== null);
    const goals = prepared ? await new KitTreeGoals(runtime, paths, config).sliced() : undefined;
    return { focus: config.priorities, ownerSource: config.register.ownerSource, spentClasses, goals };
}
