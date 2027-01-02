import type { HintContext } from '../register/feature-hint.ts';
import { testConfig } from './config.ts';

/** When a test hint context is read: an hour after `testTask` creates and changes its task. */
export const HINT_NOW = Date.parse('2030-01-07T10:00:00.000Z');

/** What a probe reads for a team on its own with no task and no usage reading, with any field overridden. */
export function hintContext(overrides: Partial<HintContext> = {}): HintContext {
  return { config: testConfig(), tasks: [], otherTeams: [], now: HINT_NOW, usedPct: undefined, ...overrides };
}
