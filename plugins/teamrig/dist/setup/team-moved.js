import { isRecord } from "../core/guards.js";
/**
 * The team config's record with `team.moved` set (T6037): a config with no `team` section gets one naming the team, as
 * `team.id` is required once the section is there; any mark it held before is replaced.
 */
export function withMoved(record, team, moved) {
    const section = record['team'];
    const link = isRecord(section) ? section : { id: team };
    return { ...record, team: { ...link, moved: { to: moved.to, at: moved.at } } };
}
/** The team config's record with `team.moved` dropped, the rest of its `team` section as it was; undefined when it holds no mark. */
export function withoutMoved(record) {
    const section = record['team'];
    if (!isRecord(section) || !('moved' in section)) {
        return undefined;
    }
    const link = Object.fromEntries(Object.entries(section).filter(([key]) => key !== 'moved'));
    return { ...record, team: link };
}
