import { EnvAssignments } from './env-assignments.ts';
import type { SecretFinder } from './redactor.ts';
import type { SecretRules } from './rules.ts';

/**
 * What finds a secret in text no hook judged as it was written, a tool's output or a file: the write-time shapes and
 * the value of a variable the rules call secret. `hook secret-redact` and `teamrig redact-exec` redact by them, so both
 * paths redact the exact same secret shapes and variable assignments.
 */
export function secretFindersOf(rules: Pick<SecretRules, 'shapes' | 'names'>): readonly SecretFinder[] {
  return [rules.shapes, new EnvAssignments(rules.names)];
}
