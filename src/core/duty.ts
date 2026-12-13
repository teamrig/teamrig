/**
 * The duty flags `check` prints under DUTIES: a role's recurring job come due, such as the security reviewer's stack
 * check (src/security/stack-check.ts). Each is on the session that does the job, so its own `start` shows it.
 */

/** Each duty a flag can name; `tools/docs/check-flags-doc.test.ts` holds the guide's table to this list. */
export const DUTY_FLAG_KINDS = ['STACK-CHECK-DUE'] as const;
export type DutyFlagKind = (typeof DUTY_FLAG_KINDS)[number];

export interface DutyFlag {
  readonly kind: DutyFlagKind;
  /** The session the duty falls to. */
  readonly session: string;
  readonly detail: string;
  /** What clears it, with the command. */
  readonly action: string;
}

/** One flag as `check` prints it, with what clears it. */
export function formatDutyFlag(flag: DutyFlag): string {
  return `DUTY ${flag.kind} (${flag.detail}) ${flag.session}: ${flag.action}`;
}
