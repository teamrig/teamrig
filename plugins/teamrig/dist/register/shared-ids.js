import { taskNumber } from "./fold.js";
/**
 * The task ids two or more registers of one tree hold (T7157). One numbering per tree keeps new ids apart (T1139), but
 * teams that numbered apart and joined later, such as under a parent whose config came after them, can each hold one
 * id; a bare id then reads the first holder from the root, so a wait meant for another register reads the wrong task.
 * `registers` comes in the tree's walk order, which each id's teams keep; the ids come lowest first.
 */
export function sharedTaskIds(registers) {
    const holders = new Map();
    for (const { team, ids } of registers) {
        for (const id of ids) {
            const teams = holders.get(id);
            if (teams === undefined) {
                holders.set(id, [team]);
            }
            else if (!teams.includes(team)) {
                teams.push(team);
            }
        }
    }
    return [...holders]
        .filter(([, teams]) => teams.length > 1)
        .map(([id, teams]) => ({ id, teams }))
        .sort((a, b) => taskNumber(a.id) - taskNumber(b.id));
}
