import { githubAdvisoriesOf } from '../adapters/connectors/github/advisories.ts';
import type { CredentialStore, Env, ProgramRunner, SecretScanner } from '../plugin-api/index.ts';
import type { Advisories } from '../issues/advisories.ts';
import { heldAdvisories } from '../outside-text/held-advisories.ts';

/**
 * The private security advisories `advisory collaborators` changes (T7373). Only GitHub's adapter keeps them, so this
 * picks it here rather than in the command: the command reaches the port, never the adapter. It is
 * handed on checked, as a tracker and a code host are: a summary or a thread's comment that is not held fails the read.
 */
export function advisoriesOf(run: ProgramRunner, credentials: CredentialStore, env: Env, scanner: SecretScanner): Advisories {
  return heldAdvisories('GitHub', githubAdvisoriesOf(run, credentials, env, scanner));
}
