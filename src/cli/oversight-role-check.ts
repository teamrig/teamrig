import { ANCESTOR_ROLES, roleHolderOf, type AncestorRole } from '../config/roster.ts';
import { describeTreeProblem, type TeamTree } from '../config/tree.ts';
import type { HiringPolicy } from '../config/types.ts';
import { formatAddress, type SessionAddress } from '../core/address.ts';
import { KIT_NAME } from '../core/home.ts';
import { OVERSIGHT_ROLES, oversightWordOf } from '../hiring/oversight.ts';
import type { UnownedWarning } from './unowned.ts';

/** The session holding `role` on the team above `team`, as a child team may name it (`<team>/<id>`); undefined when none does. */
function parentHolderOf(tree: TeamTree, team: string, role: AncestorRole): SessionAddress | undefined {
  const parent = tree.parentOf(team);
  const parentNode = parent === undefined ? undefined : tree.node(parent);
  if (parent === undefined || parentNode === undefined) {
    return undefined;
  }
  const holder = roleHolderOf(parentNode.roles, role, parent);
  // Only a session that holds the role on its own team is a holder a child may name (the tree's tree-role check).
  return holder !== undefined && tree.node(holder.team)?.roles[role] === holder.id ? holder : undefined;
}

/**
 * The hire a ROLE-MISSING warning names, as the team's `hiring.policy` takes it: under `owner` it carries the owner's
 * yes (`--approved-by`), and under `off` no hire by command is taken at all.
 */
function hireFix(role: AncestorRole, policy: HiringPolicy): string {
  const hire = `${KIT_NAME} hire <id> --role ${oversightWordOf(role)}`;
  switch (policy) {
    case 'off':
      return 'hiring.policy is off, so the team takes no hire by command: the owner turns hiring on first, then hire one';
    case 'owner':
      return `hire one with an id not on the team, once the owner says yes (${hire} --approved-by "<who>" --yes)`;
    case 'lead':
    case 'automatic':
      return `hire one with an id not on the team (${hire} --yes)`;
  }
}

/**
 * The text of a ROLE-MISSING warning: which role the team lacks, why it needs one, and the fix. The fix is only ever
 * `hire --role` with an id not on the team: `config set` refuses every roster key, and no command yet gives the role to
 * a session the team has or to a parent's holder (T6358), so the parent's holder is named without a command.
 */
export function roleMissingText(team: string, role: AncestorRole, parentHolder: SessionAddress | undefined, policy: HiringPolicy): string {
  const { title } = OVERSIGHT_ROLES[oversightWordOf(role)];
  const hire = hireFix(role, policy);
  const fix = parentHolder === undefined ? hire : `${hire}; the parent's ${formatAddress(parentHolder)} holds it, but no command names it here yet`;
  return `ROLE-MISSING team ${team} has no ${title} (roles.${role}), so no session takes that oversight: ${fix}`;
}

/**
 * ROLE-MISSING and ROLE-UNREACHABLE (T5477), for `check`: every team needs a security reviewer and a delivery owner,
 * and one of `missingFrom` sessions or more a performance owner (T8466), its own or one on a team above it. A role no
 * one holds leaves privileged commands, hand steps, the delivery flow or what the team's work costs to run with no one
 * over it, and the team config is no one session's but the lead's, so each warning goes to the lead. A role
 * left to a team above counts only while that team is in the tree and the session named holds the role there: the
 * tree's own `tree-role` problems say when it does not. Each key names the team and the role, so the lead is told
 * once while it stands.
 */
export function oversightRoleWarnings(tree: TeamTree, team: string, policy: HiringPolicy): UnownedWarning[] {
  const node = tree.node(team);
  if (node === undefined) {
    return [];
  }
  const source = `the oversight role check of team ${team} (roles)`;
  const unreachable = tree.problemsOf(team).flatMap((problem): UnownedWarning[] =>
    problem.kind === 'tree-role' && problem.team === team
      ? [{ key: `role-unreachable ${team} ${problem.role}`, source, text: `ROLE-UNREACHABLE ${describeTreeProblem(problem, KIT_NAME)}` }]
      : [],
  );
  const missing = ANCESTOR_ROLES.flatMap((role): UnownedWarning[] =>
    roleHolderOf(node.roles, role, team) === undefined && node.sessions.length >= OVERSIGHT_ROLES[oversightWordOf(role)].missingFrom
      ? [{ key: `role-missing ${team} ${role}`, source, text: roleMissingText(team, role, parentHolderOf(tree, team, role), policy) }]
      : [],
  );
  return [...missing, ...unreachable];
}
