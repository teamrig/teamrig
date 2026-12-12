import { INSTALL_CHECK_BASELINE, type InstallStep, type StepState } from './steps.ts';

/**
 * The team setup flow's checks (T6213): after the install steps, whether the setup the team-setup skill walks through
 * was finished: the team's sessions opened, its budget on, its local rules judged against the core rules, and the
 * released task UI installed. Each is a live look, like an install step, so a step undone later shows at once. The
 * setup flow is older than the check, so each step carries the install check's baseline: no update names one as new.
 */

/**
 * What the task UI looks like on this machine: the docked pane the host installed as a plugin (`version` empty where
 * the plugin list names none), else the released standalone UI of this teamrig.
 */
export type UiLook =
  | { readonly kind: 'docked'; readonly plugin: string; readonly version: string }
  | { readonly kind: 'unreleased' }
  | { readonly kind: 'installed'; readonly version: string }
  | { readonly kind: 'missing'; readonly version: string; readonly why: string };

/** What the setup steps read, each a narrow port so a spec gives fakes and the CLI the team's stores. */
export interface SetupStepDeps {
  /** The CLI's name, for the fix lines. */
  readonly command: string;
  /** The lead's session name, for the fixes only the lead runs. */
  readonly lead: string;
  readonly budgetOn: boolean;
  /** The team's sessions (retired ones left out) that never started a tab: no session record. */
  unopened(): Promise<readonly string[]>;
  /**
   * The local rule lines left to judge, or 0 once the team judged them: a recorded conflict or a cleared line means the
   * scan ran, so a line added later is the next scan's, not a setup step left undone.
   */
  unjudgedRules(): Promise<number>;
  ui(): Promise<UiLook>;
}

export const SESSIONS_OPENED_STEP: InstallStep<SetupStepDeps> = {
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

export const BUDGET_STEP: InstallStep<SetupStepDeps> = {
  id: 'budget',
  title: 'the daily budget on',
  addedIn: INSTALL_CHECK_BASELINE,
  probe: async (deps) =>
    deps.budgetOn
      ? { kind: 'ok', detail: 'the budget is on' }
      : { kind: 'missing', detail: 'the daily budget is off', fix: `${deps.command} budget setup --session ${deps.lead} --over ask-lead, then the same line with --yes` },
};

export const RULES_STEP: InstallStep<SetupStepDeps> = {
  id: 'rules-settled',
  title: 'local rules judged against the core rules',
  addedIn: INSTALL_CHECK_BASELINE,
  probe: async (deps): Promise<StepState> => {
    const open = await deps.unjudgedRules();
    if (open === 0) {
      return { kind: 'ok', detail: 'no local rule line left to judge' };
    }
    return { kind: 'missing', detail: `${open} local rule line(s) never judged against the core rules`, fix: `the lead runs ${deps.command} rules scan (team-setup step 7)` };
  },
};

export const TASK_UI_STEP: InstallStep<SetupStepDeps> = {
  id: 'task-ui',
  title: 'the task UI installed',
  addedIn: INSTALL_CHECK_BASELINE,
  probe: async (deps): Promise<StepState> => {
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
export const SETUP_STEPS: readonly InstallStep<SetupStepDeps>[] = [SESSIONS_OPENED_STEP, BUDGET_STEP, RULES_STEP, TASK_UI_STEP];
