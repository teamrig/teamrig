import { KIT_NAME } from '../core/home.ts';
import type { AdminRoleRead } from './admin-role.ts';

/**
 * Who may write on an issue or pull request of the team's repositories (T2705): the team's issue admin on any, every
 * other session only on its own. A thread is a session's own when one of its tasks has it as its ref, when the
 * session owes its reply (the reply clock's answerer, which `replies assign` hands on), or, for a pull request, when
 * its branch is one of the team's own authors' `t<id>-` branches in the repository itself and task <id> is the
 * session's: a fork's branch, or an outside author's, is theirs to name, so it never makes a thread a session's.
 */

/** The fields of a task the rule reads. */
export interface OwnedTask {
  readonly id: string;
  readonly owner: string;
  readonly ref: string | null;
}

/** What the rule decided: the caller may write, and why; or it may not, and why. */
export type WriteRight = { readonly kind: 'allowed'; readonly why: string } | { readonly kind: 'refused'; readonly reason: string };

/** What the rule reads. The admin role is read only when the rest does not decide, as it reads the credential store. */
export interface RightFacts {
  readonly caller: string;
  /** The thread as a person reads it, `owner/name#n`. */
  readonly shown: string;
  /** The ref a task holding the thread has, `gh:owner/name#n`. */
  readonly ref: string;
  readonly tasks: Iterable<OwnedTask>;
  /** The session that owes the thread's reply now, undefined when no reply waits on it. */
  readonly answerer: string | undefined;
  /** For a pull request, the task its own branch names (sync/pull-news.ts ownBranchTask); undefined otherwise. */
  readonly branchTask: string | undefined;
  readonly admin: () => Promise<AdminRoleRead>;
}

/** Decides whether `facts.caller` may write on the thread. */
export async function writeRight(facts: RightFacts): Promise<WriteRight> {
  const { caller, shown, branchTask } = facts;
  const ref = facts.ref.toLowerCase();
  const tasks = [...facts.tasks];
  const ownTask = tasks.find((task) => task.owner === caller && task.ref?.toLowerCase() === ref);
  if (ownTask !== undefined) {
    return { kind: 'allowed', why: `${ownTask.id} of ${caller} has it as its ref` };
  }
  if (facts.answerer === caller) {
    return { kind: 'allowed', why: `${caller} owes its reply` };
  }
  if (branchTask !== undefined && tasks.some((task) => task.id === branchTask && task.owner === caller)) {
    return { kind: 'allowed', why: `its branch is one of ${branchTask} of ${caller}` };
  }
  const admin = await facts.admin();
  if (admin.kind === 'admin' && admin.role.session === caller) {
    return { kind: 'allowed', why: `${caller} is the issue admin` };
  }
  return {
    kind: 'refused',
    reason: `${caller} writes only on its own issues and pull requests, and ${shown} is not one: no task of ${caller} has it as its ref, ${caller} owes no reply on it${branchTask === undefined ? '' : `, and its branch names ${branchTask}, which is not ${caller}'s`}; ${adminText(admin)}`,
  };
}

/** How a refusal names the issue admin, who writes where the caller may not. */
export function adminText(admin: AdminRoleRead): string {
  switch (admin.kind) {
    case 'admin':
      return `the issue admin, ${admin.role.session}, writes on the rest`;
    case 'none':
      return `the issue admin writes on the rest, and none is set: the owner names one with ${KIT_NAME} owner issue-admin <session>`;
    case 'broken':
      return `the issue admin writes on the rest, and the role reads broken (${admin.reason}): the owner sets it again with ${KIT_NAME} owner issue-admin <session>`;
  }
}
