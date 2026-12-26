import type { TurnFailure } from '../../../plugin-api/index.ts';

/**
 * The class of each error Claude Code's StopFailure hook names (code.claude.com/docs/en/hooks). `server_error` covers
 * any 5xx answer, a timeout and a dropped connection; `overloaded` is an older version's word for a 529, which newer
 * ones report as `server_error`. `unknown` is left to the default, as it names no reason.
 */
const FAILURES: ReadonlyMap<string, TurnFailure> = new Map([
  ['server_error', 'transient'],
  ['overloaded', 'transient'],
  ['rate_limit', 'usage-limit'],
  ['authentication_failed', 'login'],
  ['max_output_tokens', 'too-long'],
  ['oauth_org_not_allowed', 'lasting'],
  ['account_on_hold', 'lasting'],
  ['billing_error', 'lasting'],
  ['invalid_request', 'lasting'],
  ['model_not_found', 'lasting'],
  ['cloud_credential_error', 'lasting'],
]);

/** The class of a failed turn's error; `unnamed` for none and for a word a later Claude Code may add. */
export function turnFailureOf(error: string | undefined): TurnFailure {
  return (error === undefined ? undefined : FAILURES.get(error)) ?? 'unnamed';
}
