import { SecretShapes } from '../core/secret-shapes.ts';
import { EnvAssignments } from './env-assignments.ts';
import { FormFields } from './form-fields.ts';
import { DEFAULT_SECRET_ENV_NAMES, SecretNames } from './names.ts';
import type { SecretFinder } from './redactor.ts';
import type { SecretRules } from './rules.ts';

/**
 * What finds a secret in text no hook judged as it was written, a tool's output or a file: the write-time shapes, the
 * value of a variable the rules call secret, and the value of a password-like field in a form dump. `hook
 * secret-redact` and `teamrig redact-exec` redact by them, so both paths redact the exact same secret shapes, variable
 * assignments and password-field values.
 */
export function secretFindersOf(rules: Pick<SecretRules, 'shapes' | 'names'>): readonly SecretFinder[] {
  return [rules.shapes, new EnvAssignments(rules.names), new FormFields()];
}

/**
 * The finders for files several teams hold (a team export, T6722): {@link secretFindersOf} with each team's
 * `register.secretPatterns` added to the shapes and its `secretGuard.envNames` to the default secret names. The
 * register's broad `password: x` shape stays out, as a doc comment or a note naming a variable is prose, not a secret.
 */
export function fileSecretFindersOf(secretPatterns: readonly string[], envNames: readonly string[]): readonly SecretFinder[] {
  return secretFindersOf({ shapes: new SecretShapes(secretPatterns), names: new SecretNames([...DEFAULT_SECRET_ENV_NAMES, ...envNames]) });
}
