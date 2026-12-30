import { OWNER_GATED_KEYS } from './owner-gated.ts';
import type { ConfigIssue } from './reader.ts';

/**
 * Keys whose change is an owner gate (core rule 6), named with their gate: the budget, what spends more of it, the
 * host's shared resources, and everything that grants, guards or takes away what a session may do. A path matches its
 * own entry or the nearest one above it; every top-level `<name>Guard` is a permissions gate too (GUARD_KEY), and so is
 * every key the config guard refuses (OWNER_GATED_KEYS) that this map does not name. Only the gate's name rests on
 * this map: a key on neither it nor LEAD_KEYS is the owner's all the same.
 */
const GATED_KEYS: ReadonlyMap<string, string> = new Map([
  ['budget', 'budget'],
  ['priorities.allocation', 'budget'],
  // Whether a class past its share may take the share no other class of its owner's work uses (#2769).
  ['priorities.allocationPolicy', 'budget'],
  ['burst', 'budget'],
  ['hiring.policy', 'budget'],
  // The model and effort range sets what each session's turns cost (T391).
  ['policy', 'budget'],
  ['permissions', 'permissions'],
  ['prompts', 'permissions'],
  ['exec', 'permissions'],
  ['readonlyShell', 'permissions'],
  ['leadBoundary', 'permissions'],
  ['ownerGates', 'permissions'],
  ['securityGates', 'permissions'],
  ['register.ownerSource', 'permissions'],
  ['register.secretPatterns', 'permissions'],
  ['skills.forbidFrontmatter', 'permissions'],
  ['commits.gate', 'permissions'],
  // Every value but refuse lets a change reach a main branch with no work item (T3316).
  ['linkedWork', 'permissions'],
  // A program and its arguments that teamrig runs after a restart ends a session.
  ['refresh.endCommand', 'permissions'],
  // Where the owner's pages go and after how long: a change can silence the pager (core rule 12).
  ['alerts', 'permissions'],
  // The host lock every team shares, its memory gate and admission order, and the memory a new session may take.
  ['delivery.queue', 'resource changes'],
  ['open.headroom', 'resource changes'],
  ['open.idle', 'resource changes'],
  // The sandbox and approval each session starts under: a looser one widens what the session may do (T6012).
  ['open.restriction', 'permissions'],
]);

const GUARD_KEY = /^[a-z][A-Za-z]*Guard$/;

/**
 * Whether a problem in the team config stops every write until it is fixed: one on a key that grants, guards or takes
 * away what a session may do, whose default might be looser than what the owner meant. A problem elsewhere, a budget
 * or resource key among them, reads as its default with a warning, so one typo never locks the team out of recording
 * its work or messaging (#3768).
 */
export function blocksWrites(issue: ConfigIssue): boolean {
  return gateOf(issue.path.replace(/\[\d+\]/g, '')) === 'permissions';
}

/** The owner gate a change of the key at `path` falls under, or undefined for a key no gate holds. */
export function gateOf(path: string): string | undefined {
  const parts = path.split('.');
  if (GUARD_KEY.test(parts[0] ?? '')) {
    return 'permissions';
  }
  for (let length = parts.length; length > 0; length -= 1) {
    const gate = GATED_KEYS.get(parts.slice(0, length).join('.'));
    if (gate !== undefined) {
      return gate;
    }
  }
  // A key the config guard refuses a session writing is a permission, by the guard's own list (#1470).
  return OWNER_GATED_KEYS.some((keyPath) => keyPath.every((part, index) => parts[index] === part)) ? 'permissions' : undefined;
}
