import type { KitConfig } from '../config/types.ts';
import type { Task } from '../register/fold.ts';
import { LOCAL_REF_PREFIX } from '../register/model.ts';
import { isCritical } from '../register/review.ts';

/** The team settings that keep a task local, never on a public issue, by what it is: the security reviewer and the critical owners. */
export interface LocalOnlyRule {
  /** `roles.securityReviewer`: a task it owns never gets a public issue. */
  readonly securityReviewer: string | undefined;
  /** `register.review.criticalOwners`: every reviewed item these sessions own is critical. */
  readonly criticalOwners: readonly string[];
}

/** The rule as the team's config sets it. */
export function localOnlyRuleOf(config: Pick<KitConfig, 'roles' | 'register'>): LocalOnlyRule {
  return { securityReviewer: config.roles.securityReviewer, criticalOwners: config.register.review.criticalOwners };
}

/** What decides whether a task's work may go on a public issue at all, whatever its wording. */
export type LocalOnlyFacts = Pick<Task, 'owner' | 'type' | 'critical' | 'ref'>;

/**
 * Why a task never gets a public issue, or undefined when its wording decides (T3349). The wording check
 * (`publicIssueText`, migrate.ts) catches a secret's shape and private data, not a security hole told in plain words,
 * so the tasks likeliest to hold one stay local by what they are: one whose ref says why it stays local, a
 * critical item (review.ts `isCritical`), and one the security reviewer owns. Nothing overrides the last two; a local
 * ref gives way only once its owner clears it (`update --ref none`), a choice made on the task, never by an issue
 * command.
 */
export function localOnlyReason(task: LocalOnlyFacts, rule: LocalOnlyRule): string | undefined {
  if (task.ref?.startsWith(LOCAL_REF_PREFIX) === true) {
    return 'its ref keeps it local; clear that ref first (update --ref none) once it may be public';
  }
  if (isCritical(task, rule.criticalOwners)) {
    return 'it is critical, and its issue could tell a security hole';
  }
  if (rule.securityReviewer !== undefined && task.owner === rule.securityReviewer) {
    return `the security reviewer (${rule.securityReviewer}) owns it`;
  }
  return undefined;
}
