import { INSTALL_CHECK_BASELINE } from "./steps.js";
export const SESSIONS_OPENED_STEP = {
    id: 'sessions-opened',
    title: "every team session opened once",
    addedIn: INSTALL_CHECK_BASELINE,
    probe: async (deps) => {
        const unopened = await deps.unopened();
        if (unopened.length === 0) {
            return { kind: 'ok', detail: 'every session of the team has opened' };
        }
        return { kind: 'missing', detail: `session(s) ${unopened.join(', ')} never opened`, fix: unopened.map((id) => `${deps.command} open ${id}`).join('; ') };
    },
};
export const BUDGET_STEP = {
    id: 'budget',
    title: 'the daily budget on',
    addedIn: INSTALL_CHECK_BASELINE,
    probe: async (deps) => deps.budgetOn
        ? { kind: 'ok', detail: 'the budget is on' }
        : { kind: 'missing', detail: 'the daily budget is off', fix: `${deps.command} budget setup --session ${deps.lead} --over ask-lead, then the same line with --yes` },
};
export const RULES_STEP = {
    id: 'rules-settled',
    title: 'local rules judged against the core rules',
    addedIn: INSTALL_CHECK_BASELINE,
    probe: async (deps) => {
        const open = await deps.unjudgedRules();
        if (open === 0) {
            return { kind: 'ok', detail: 'no local rule line left to judge' };
        }
        return { kind: 'missing', detail: `${open} local rule line(s) never judged against the core rules`, fix: `the lead runs ${deps.command} rules scan (team-setup step 7)` };
    },
};
export const TASK_UI_STEP = {
    id: 'task-ui',
    title: 'the task UI installed',
    addedIn: INSTALL_CHECK_BASELINE,
    probe: async (deps) => {
        const ui = await deps.ui();
        switch (ui.kind) {
            case 'docked':
                return { kind: 'ok', detail: `the docked pane ${[ui.plugin, ui.version].filter((word) => word !== '').join(' ')} installed` };
            case 'unreleased':
                return { kind: 'ok', detail: 'no released task UI in this version' };
            case 'installed':
                return { kind: 'ok', detail: `task UI ${ui.version} installed` };
            case 'missing':
                return { kind: 'missing', detail: `task UI ${ui.version} ${ui.why}`, fix: `${deps.command} ui` };
        }
    },
};
/** The setup steps in the order the team-setup skill runs them. */
export const SETUP_STEPS = [SESSIONS_OPENED_STEP, BUDGET_STEP, RULES_STEP, TASK_UI_STEP];
