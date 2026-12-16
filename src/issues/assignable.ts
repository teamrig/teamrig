import type { Assignees, IssueTarget } from './host.ts';

/** How to fix a design assignee the repository refused, the end of each UNASSIGNED line about one. */
export const DESIGN_ASSIGNEE_FIX = 'name a login that may under github.designAssignees';

/** Which of some logins a repository may assign: each that may, as the host spells it, and each that may not. */
export type AssignableRead =
  | { readonly kind: 'read'; readonly spelled: ReadonlyMap<string, string>; readonly unassignable: readonly string[] }
  | { readonly kind: 'failed'; readonly reason: string };

/**
 * Reads once each whether `logins` may be assigned in `repo`, stopping at the first failed read. An assign goes out
 * only for a login that may, as the host spells it: the host silently drops an assign of a login that may not, or one in
 * another case than its own, so it would be sent again on every run.
 */
export async function readAssignable(host: Assignees, repo: string, logins: Iterable<string>): Promise<AssignableRead> {
  const spelled = new Map<string, string>();
  const unassignable: string[] = [];
  for (const login of new Set(logins)) {
    const found = await host.assigneeExists(repo, login);
    if (found.kind === 'failed') {
      return { kind: 'failed', reason: found.reason };
    }
    if (found.kind === 'missing') {
      unassignable.push(login);
    } else {
      spelled.set(login, found.login);
    }
  }
  return { kind: 'read', spelled, unassignable };
}

/** The logins of `logins` the repository may assign, each as the host spells it, in their order. */
export function assignableOf(logins: readonly string[], read: { readonly spelled: ReadonlyMap<string, string> }): string[] {
  return logins.flatMap((login) => {
    const spelled = read.spelled.get(login);
    return spelled === undefined ? [] : [spelled];
  });
}

/**
 * Assigns a design issue just opened to each design assignee that may be assigned there, as the host spells it, in
 * one write. The lines say how it went, each naming `which` (the issue, with its task when it has one); none when no
 * one is named. A failure stops nothing, as the issue is open: each UNASSIGNED line about a failed read or assign ends
 * with `later`, what assigns it instead (the status push for a task's issue, a hand assign for one with no task).
 */
export async function assignDesign(host: Assignees, target: IssueTarget, designAssignees: readonly string[], which: string, later: string): Promise<string[]> {
  if (designAssignees.length === 0) {
    return [];
  }
  const read = await readAssignable(host, target.repo, designAssignees);
  if (read.kind === 'failed') {
    return [`UNASSIGNED ${which}: ${read.reason}; ${later}`];
  }
  const lines = read.unassignable.map((login) => `UNASSIGNED ${which}: ${login} may not be assigned there (not a person with access to it); ${DESIGN_ASSIGNEE_FIX}`);
  const logins = assignableOf(designAssignees, read);
  if (logins.length === 0) {
    return lines;
  }
  const assigned = await host.assign(target, logins);
  return [...lines, assigned.kind === 'failed' ? `UNASSIGNED ${which}: ${assigned.reason}; ${later}` : `ASSIGNED ${which} to ${logins.join(', ')}`];
}
