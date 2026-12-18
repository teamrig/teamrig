import { ServedText } from "./text.js";
/** The `usage` document's body. A project folder is the team's own text, scanned for a secret's shape as any. */
export function usageBody(input) {
    const served = new ServedText(input.shapes);
    const parts = (top) => top.map(({ team, session, w }) => ({ team, session, w }));
    return {
        first: input.first,
        last: input.last,
        days: input.days,
        rolledUp: input.rolledUp,
        previousRolledUp: input.previousRolledUp,
        wPerPct: input.wPerPct,
        w: input.table.w,
        seconds: input.table.seconds,
        turns: input.table.turns,
        previousW: input.table.previousW,
        // Each field by name: one added to SessionUse reaches the document only with a doc line and a minor raise.
        sessions: input.sessions.map((use) => ({
            team: use.team,
            session: use.session,
            w: use.w,
            seconds: use.seconds,
            turns: use.turns,
            taskW: use.taskW,
            noTaskW: use.noTaskW,
            previousW: use.previousW,
            tasks: use.tasks.map(({ task, w, seconds }) => ({ task, w, seconds })),
        })),
        projects: input.projects.map((use, index) => ({
            project: served.plain(`project ${index + 1}`, 'project', use.group),
            w: use.w,
            seconds: use.seconds,
            turns: use.turns,
            previousW: use.previousW,
            sessions: use.sessions,
            top: parts(use.top),
        })),
        tasks: input.tasks.map((use) => ({ team: use.team, task: use.task, w: use.w, seconds: use.seconds, previousW: use.previousW, top: parts(use.top) })),
        other: { sessions: input.other.sessions, projects: input.other.projects, tasks: input.other.tasks },
        validUntil: new Date(input.validUntil).toISOString(),
        cuts: served.cuts,
    };
}
