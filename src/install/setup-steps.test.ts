import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Sleep } from '../core/lock.ts';
import { BUDGET_STEP, RULES_STEP, SESSIONS_OPENED_STEP, SETUP_STEPS, TASK_UI_STEP, type SetupStepDeps, type UiLook } from './setup-steps.ts';
import { checkInstall, type ProbeLimit } from './steps.ts';

const neverEnds: Sleep = () => new Promise<void>(() => undefined);
const NO_TIMEOUT: ProbeLimit = { timeoutMs: 2_000, sleep: neverEnds };

/** A team whose setup finished: every session opened, budget on, rules judged, the UI installed. */
function deps(change: Partial<{ unopened: readonly string[]; budgetOn: boolean; unjudged: number; ui: UiLook }> = {}): SetupStepDeps {
  return {
    command: 'teamrig',
    lead: 'lead',
    budgetOn: change.budgetOn ?? true,
    unopened: async () => change.unopened ?? [],
    unjudgedRules: async () => change.unjudged ?? 0,
    ui: async () => change.ui ?? { kind: 'installed', version: '0.89.0' },
  };
}

describe('SETUP_STEPS (T6213)', () => {
  it('passes every step for a finished setup, in the setup flow order', async () => {
    const results = await checkInstall(SETUP_STEPS, deps(), NO_TIMEOUT);
    assert.deepEqual(
      results.map((result) => [result.id, result.state.kind]),
      [
        ['sessions-opened', 'ok'],
        ['budget', 'ok'],
        ['rules-settled', 'ok'],
        ['task-ui', 'ok'],
      ],
    );
  });

  it('names each session never opened, with the open line for each', async () => {
    assert.deepEqual(await SESSIONS_OPENED_STEP.probe(deps({ unopened: ['api', 'web'] })), {
      kind: 'missing',
      detail: 'session(s) api, web never opened',
      fix: 'teamrig open api; teamrig open web',
    });
  });

  it("names a budget left off, with the lead's setup line", async () => {
    assert.deepEqual(await BUDGET_STEP.probe(deps({ budgetOn: false })), {
      kind: 'missing',
      detail: 'the daily budget is off',
      fix: 'teamrig budget setup --session lead --over ask-lead, then the same line with --yes',
    });
  });

  it('names rule lines never judged, with the scan', async () => {
    assert.deepEqual(await RULES_STEP.probe(deps({ unjudged: 3 })), {
      kind: 'missing',
      detail: '3 local rule line(s) never judged against the core rules',
      fix: 'the lead runs teamrig rules scan (team-setup step 7)',
    });
  });

  it('names a task UI not installed, with the line that installs it', async () => {
    assert.deepEqual(await TASK_UI_STEP.probe(deps({ ui: { kind: 'missing', version: '0.89.0', why: 'is not installed' } })), {
      kind: 'missing',
      detail: 'task UI 0.89.0 is not installed',
      fix: 'teamrig ui',
    });
  });

  it('passes the UI step on the docked pane, naming it, its version left out where the list names none (T6964)', async () => {
    assert.deepEqual(await TASK_UI_STEP.probe(deps({ ui: { kind: 'docked', plugin: 'teamrig-ui', version: '0.9.0' } })), { kind: 'ok', detail: 'the docked pane teamrig-ui 0.9.0 installed' });
    assert.deepEqual(await TASK_UI_STEP.probe(deps({ ui: { kind: 'docked', plugin: 'teamrig-pane', version: '' } })), { kind: 'ok', detail: 'the docked pane teamrig-pane installed' });
  });

  it('passes the UI step where this version ships no released UI', async () => {
    assert.deepEqual(await TASK_UI_STEP.probe(deps({ ui: { kind: 'unreleased' } })), { kind: 'ok', detail: 'no released task UI in this version' });
  });
});
