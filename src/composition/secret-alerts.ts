import { githubSecretAlertsOf } from '../adapters/connectors/github/secret-alerts.ts';
import type { CredentialStore, Env, ProgramRunner, SecretScanner } from '../plugin-api/index.ts';
import type { SecretAlerts } from '../issues/secret-alerts.ts';

/**
 * The secret-scanning alerts the watch's security read tells of (T7083). Only GitHub's adapter keeps them, so this
 * picks it here rather than in the command: the command reaches the port, never the adapter.
 */
export function secretAlertsOf(run: ProgramRunner, credentials: CredentialStore, env: Env, scanner: SecretScanner): SecretAlerts {
  return githubSecretAlertsOf(run, credentials, env, scanner);
}
