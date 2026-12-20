import { githubAdvisoriesOf } from '../adapters/connectors/github/advisories.ts';
import type { CredentialStore, Env, ProgramRunner, SecretScanner } from '../plugin-api/index.ts';
import type { Advisories } from '../issues/advisories.ts';

/**
 * The private security advisories `advisory collaborators` changes (T7373). Only GitHub's adapter keeps them, so this
 * picks it here rather than in the command: the command reaches the port, never the adapter.
 */
export function advisoriesOf(run: ProgramRunner, credentials: CredentialStore, env: Env, scanner: SecretScanner): Advisories {
  return githubAdvisoriesOf(run, credentials, env, scanner);
}
