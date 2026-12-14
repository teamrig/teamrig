import { roleHolderOf } from '../config/roster.ts';
import type { RolesConfig } from '../config/types.ts';
import type { DutyFlag } from '../core/duty.ts';
import { KIT_NAME } from '../core/home.ts';
import { formatUtcDay } from '../core/time.ts';
import { isStackCheckDue, nextDueDay, type StackCheckRun } from './stack-check.ts';

/**
 * Who runs a team's stack check: its own security reviewer, else its lead. A child team that leaves the reviewer's role
 * to a team above it (`<team>/<id>`) checks its own stack under its own lead, who runs it or hands it on, since the
 * reviewer above reads a different team's `check`.
 */
export function stackCheckHolder(roles: RolesConfig, team: string): string {
  const reviewer = roleHolderOf(roles, 'securityReviewer', team);
  return reviewer === undefined || reviewer.team !== team ? roles.lead : reviewer.id;
}

export interface StackCheckFlagInput {
  readonly holder: string;
  /** `stackCheck.everyDays`; 0 turns the flag off. */
  readonly everyDays: number;
  readonly last: StackCheckRun | undefined;
  readonly now: Date;
}

/** STACK-CHECK-DUE on the holder once `everyDays` passed since the last recorded run, or at once when none was recorded. */
export function stackCheckFlag(input: StackCheckFlagInput): DutyFlag | undefined {
  const { holder, everyDays, last, now } = input;
  const due = nextDueDay(last, everyDays, now);
  if (due === undefined || !isStackCheckDue(last, everyDays, now)) {
    return undefined;
  }
  const detail = last === undefined ? 'no run recorded yet' : `last run ${formatUtcDay(new Date(last.at))}, due ${due}`;
  const action = `run the security skill's Monthly stack check, then record it (${KIT_NAME} stack-check --done --findings <T<id>,...|none>)`;
  return { kind: 'STACK-CHECK-DUE', session: holder, detail, action };
}
