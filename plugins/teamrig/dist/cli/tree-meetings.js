import { MeetingSchedule } from "../meeting/schedule.js";
import { MeetingStore } from "../meeting/state.js";
import { loadTree } from "./tree.js";
/**
 * The meetings of every other team in `team`'s tree (T4299): the owner meets one at a time, the tree over. Read
 * without their locks, as a start or a notice only reads them; a team whose config did not load is left out, as
 * loadTree does. The files let a tab watch them (T6141).
 */
export async function otherTeamsMeetingsRead(runtime, team) {
    const { tree, teams } = await loadTree(runtime);
    const others = [];
    const files = [];
    for (const [other, { kit }] of teams) {
        if (other !== team && tree.sameTree(other, team)) {
            const booked = (await new MeetingSchedule(runtime.files, kit.paths.meetings).read()).meetings;
            others.push({ team: other, booked, daily: await new MeetingStore(runtime.files, kit.paths.meeting).read() });
            files.push(kit.paths.meetings, kit.paths.meeting);
        }
    }
    return { teams: others, files };
}
/** The meetings of every other team in `team`'s tree, as otherTeamsMeetingsRead reads them. */
export async function otherTeamsMeetingsOf(runtime, team) {
    return [...(await otherTeamsMeetingsRead(runtime, team)).teams];
}
