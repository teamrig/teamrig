import type { HintContext } from '../register/feature-hint.ts';
import { testConfig } from './config.ts';

/** When a test hint context is read: an hour after `testTask` creates and changes its task. */
export const HINT_NOW = Date.parse('2030-01-07T10:00:00.000Z');

/**
 * What a probe reads for the one team of a machine, with no task, no usage reading and no open tab, in a terminal that
 * names no window, with any field overridden.
 */
export function hintContext(overrides: Partial<HintContext> = {}): HintContext {
  return {
    team: 'app',
    config: testConfig(),
    tasks: [],
    otherTeams: [],
    now: HINT_NOW,
    usedPct: undefined,
    openTabs: [],
    day: undefined,
    machineTeams: 1,
    namesWindows: false,
    ...overrides,
  };
}
