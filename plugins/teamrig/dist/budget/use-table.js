import { TASK_WORK_CLASSES } from "./rollup-file.js";
/**
 * `days` with their W weighed as `budget` counts it: each use row's W times `weightOf`, and each task row's, which
 * names no model or class, scaled by its session-day's weighted to raw ratio over the task-work classes, an estimate.
 */
export function weighedDays(days, weightOf) {
    return days.map((day) => {
        const raw = new Map();
        const weighed = new Map();
        const rows = day.rows.map((row) => {
            const w = Math.round(row.w * weightOf(row));
            if (TASK_WORK_CLASSES.has(row.useClass)) {
                raw.set(row.session, (raw.get(row.session) ?? 0) + row.w);
                weighed.set(row.session, (weighed.get(row.session) ?? 0) + w);
            }
            return { ...row, w };
        });
        const ratioOf = (session) => {
            const before = raw.get(session) ?? 0;
            return before === 0 ? 1 : (weighed.get(session) ?? 0) / before;
        };
        return { ...day, rows, tasks: day.tasks.map((task) => ({ ...task, w: Math.round(task.w * ratioOf(task.session)) })) };
    });
}
/** The most tasks a session's row names. */
export const TOP_TASKS = 3;
const keyOf = (team, session) => `${team}\u0000${session}`;
function tallies(days, filter) {
    const by = new Map();
    const tallyOf = (team, session) => {
        if (filter !== undefined && (filter.team !== team || filter.session !== session)) {
            return undefined;
        }
        const key = keyOf(team, session);
        const found = by.get(key);
        if (found !== undefined) {
            return found;
        }
        const made = { w: 0, seconds: 0, turns: 0, taskW: 0, noTaskW: 0, tasks: new Map() };
        by.set(key, made);
        return made;
    };
    for (const day of days) {
        for (const row of day.rows) {
            const tally = tallyOf(day.team, row.session);
            if (tally === undefined) {
                continue;
            }
            tally.w += row.w;
            tally.seconds += row.seconds;
            tally.turns += row.turns;
            if (TASK_WORK_CLASSES.has(row.useClass)) {
                tally.taskW += row.w;
            }
        }
        for (const row of day.tasks) {
            const tally = tallyOf(day.team, row.session);
            if (tally === undefined) {
                continue;
            }
            if (row.task === null) {
                tally.noTaskW += row.w;
                continue;
            }
            const task = tally.tasks.get(row.task) ?? { w: 0, seconds: 0 };
            task.w += row.w;
            task.seconds += row.seconds;
            tally.tasks.set(row.task, task);
        }
    }
    return by;
}
/**
 * The table of `days`, against `previous`, the rollups of the span before of the same length; `previous` empty means
 * none of that span is rolled up, so no session has a trend.
 */
export function useTable(days, previous, filter) {
    const now = tallies(days, filter);
    const before = previous.length === 0 ? undefined : tallies(previous, filter);
    const sessions = [...now.entries()].map(([key, tally]) => {
        const [team = '', session = ''] = key.split('\u0000');
        const tasks = [...tally.tasks.entries()]
            .map(([task, use]) => ({ task, w: use.w, seconds: use.seconds }))
            .sort((a, b) => b.w - a.w || a.task.localeCompare(b.task))
            .slice(0, TOP_TASKS);
        return { team, session, w: tally.w, seconds: tally.seconds, turns: tally.turns, taskW: tally.taskW, noTaskW: tally.noTaskW, previousW: before === undefined ? null : (before.get(key)?.w ?? 0), tasks };
    });
    sessions.sort((a, b) => b.w - a.w || a.team.localeCompare(b.team) || a.session.localeCompare(b.session));
    const sum = (field) => sessions.reduce((total, row) => total + row[field], 0);
    const previousW = before === undefined ? null : [...before.values()].reduce((total, tally) => total + tally.w, 0);
    return { w: sum('w'), seconds: sum('seconds'), turns: sum('turns'), previousW, sessions };
}
const byW = (rows, name) => [...rows].sort((a, b) => b.w - a.w || name(a).localeCompare(name(b)));
/**
 * The table's sessions grouped by `groupOf`, each group's W, time, turns and trend the sum of its sessions'. The span
 * before counts a session in the group it is in now, as `previousW` is per session.
 */
export function groupUse(table, groupOf) {
    const groups = new Map();
    for (const use of table.sessions) {
        const group = groupOf(use);
        groups.set(group, [...(groups.get(group) ?? []), use]);
    }
    const rows = [...groups.entries()].map(([group, uses]) => {
        const sum = (field) => uses.reduce((total, use) => total + use[field], 0);
        const previousW = table.previousW === null ? null : uses.reduce((total, use) => total + (use.previousW ?? 0), 0);
        const top = uses.slice(0, TOP_TASKS).map(({ team, session, w }) => ({ team, session, w }));
        return { group, w: sum('w'), seconds: sum('seconds'), turns: sum('turns'), previousW, sessions: uses.length, top };
    });
    return byW(rows, (row) => row.group);
}
/** Each task's W over `days`, most first, against `previous` as in `useTable`; work that named no task is left out. */
export function taskUse(days, previous, filter) {
    const fold = (read) => {
        const by = new Map();
        for (const day of read) {
            for (const row of day.tasks) {
                if (row.task === null || (filter !== undefined && (filter.team !== day.team || filter.session !== row.session))) {
                    continue;
                }
                const key = keyOf(day.team, row.task);
                const task = by.get(key) ?? { w: 0, seconds: 0, parts: new Map() };
                task.w += row.w;
                task.seconds += row.seconds;
                task.parts.set(row.session, (task.parts.get(row.session) ?? 0) + row.w);
                by.set(key, task);
            }
        }
        return by;
    };
    const now = fold(days);
    const before = previous.length === 0 ? undefined : fold(previous);
    const rows = [...now.entries()].map(([key, use]) => {
        const [team = '', task = ''] = key.split('\u0000');
        const parts = byW([...use.parts.entries()].map(([session, w]) => ({ team, session, w })), (part) => part.session).slice(0, TOP_TASKS);
        return { team, task, w: use.w, seconds: use.seconds, previousW: before === undefined ? null : (before.get(key)?.w ?? 0), top: parts };
    });
    return byW(rows, (row) => `${row.team}\u0000${row.task}`);
}
