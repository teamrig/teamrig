/**
 * The names of why a call was made, apart from `reason.ts` that reads them from calls: the rollup file parses them on
 * the read side (`src/read`), which must reach no `node:` module, and the shell parser behind `reason.ts` does.
 */

/** The reasons, strongest first: a call with several signals takes the first one here. */
export const REASONS = [
  'review:lead-approval',
  'review:security',
  'review:outside-pr',
  'review:own-pr',
  'review:ci',
  'review:external-tool',
  'review:re-review',
  'rerun',
  'wait',
  'wake',
  'refresh',
  'coordination',
  'work',
] as const;
export type Reason = (typeof REASONS)[number];
