import type { Assignment } from './launchers.ts';
import type { ShellWord } from './tokenizer.ts';

/**
 * The git settings a command line may set that let a run's credentials reach something other than the remote it names
 * (T5110): TLS checks off, a proxy, CA list or address that redirects or re-trusts the connection, wire tracing that
 * writes the Authorization header out unredacted, or a credential helper of the line's own, which git hands every key
 * it gets. A config file of the line's choosing counts too, since it may set any of them: an `include.path`, an
 * `includeIf.<condition>.path`, or a variable that moves where git finds its global or system file. A user's own
 * config and environment stay theirs: only what the line sets counts.
 */

/** `http[.<url>].<name>` keys, matched lowercased, that turn TLS checks off or redirect the connection. */
const HTTP_KEY = /^http\.(?:.+\.)?(sslverify|proxy|sslcainfo|sslcapath|curloptresolve)$/;
/**
 * `credential[.<url>].helper`, a remote's own `remote.<name>.proxy`, and the include keys that read another config
 * file, matched lowercased: each exposes for any value but an empty one.
 */
const LIST_KEY = /^(?:credential\.(?:.+\.)?helper|remote\..+\.proxy|include\.path|includeif\..+\.path)$/;
/** The same keys anywhere in a `GIT_CONFIG_PARAMETERS` or `GIT_CONFIG_KEY_<n>` value, matched lowercased. */
const KEY_IN_TEXT =
  /\bhttp\.(?:\S*\.)?(?:sslverify|proxy|sslcainfo|sslcapath|curloptresolve)\b|\bcredential\.(?:\S*\.)?helper\b|\bremote\.\S+\.proxy\b|\binclude\.path\b|\bincludeif\.\S+\.path\b/;
/** Git's true words for a boolean; `-c http.sslVerify` with no `=` is true as well. */
const GIT_TRUE = /^(?:true|yes|on|1)$/i;
/** Git's false words for a boolean, the empty value among them. */
const GIT_FALSE = /^(?:|false|no|off|0)$/i;

/** True when `-c <key>=<value>` (no `=`: `value` undefined) sets a key that may expose a credential; `key` lowercased. */
export function exposingConfig(key: string, value: ShellWord | undefined): boolean {
  const http = HTTP_KEY.exec(key)?.[1];
  if (http === undefined && !LIST_KEY.test(key)) {
    return false;
  }
  if (value === undefined) {
    return http !== 'sslverify';
  }
  if (value.dynamic) {
    return true;
  }
  // An empty value resets a proxy, CA list or helper list and includes nothing; sslVerify stays on only when true.
  return http === 'sslverify' ? !GIT_TRUE.test(value.text) : value.text !== '';
}

/** How each variable's value decides whether it exposes a credential, when written out. */
type VariableRule = 'any' | 'non-empty' | 'trace-on' | 'redaction-off' | 'names-key';

const VARIABLE_RULES: readonly (readonly [RegExp, VariableRule])[] = [
  // git turns TLS checks and curl's verbose output on whenever these are set, whatever the value.
  [/^(?:GIT_SSL_NO_VERIFY|GIT_CURL_VERBOSE)$/i, 'any'],
  // Where git finds its global and system config: a file of the line's choosing may set any key above.
  [/^(?:GIT_CONFIG_GLOBAL|GIT_CONFIG_SYSTEM|HOME|XDG_CONFIG_HOME)$/i, 'any'],
  [/^(?:GIT_SSL_CAINFO|GIT_SSL_CAPATH|HTTPS_PROXY|ALL_PROXY|SSL_CERT_FILE|SSL_CERT_DIR)$/i, 'non-empty'],
  [/^GIT_TRACE_CURL$/i, 'trace-on'],
  [/^GIT_TRACE_REDACT$/i, 'redaction-off'],
  [/^(?:GIT_CONFIG_PARAMETERS|GIT_CONFIG_KEY_\d+)$/i, 'names-key'],
];

function ruleOf(name: string): VariableRule | undefined {
  return VARIABLE_RULES.find(([pattern]) => pattern.test(name))?.[1];
}

function exposes(rule: VariableRule, text: string): boolean {
  switch (rule) {
    case 'any':
      return true;
    case 'non-empty':
      return text !== '';
    case 'trace-on':
      // git's trace is off for an empty value, 0 and false (any case); a path or any other word turns it on.
      return !/^(?:|0|false)$/i.test(text);
    case 'redaction-off':
      return GIT_FALSE.test(text);
    case 'names-key':
      return KEY_IN_TEXT.test(text.toLowerCase());
  }
}

/** A launcher's variable as written (`NAME=value`) when it may expose a credential; one only known when it runs does. */
export function exposingVariable({ name, value }: Assignment): string | undefined {
  const rule = ruleOf(name);
  if (rule === undefined) {
    return undefined;
  }
  return value.dynamic || exposes(rule, value.text) ? `${name}=${value.text}` : undefined;
}

/** The first of `env` that may expose a credential; see {@link exposingVariable}. */
export function exposingVariableOf(env: readonly Assignment[]): string | undefined {
  return env.map(exposingVariable).find((setting) => setting !== undefined);
}

/** True for a variable that may expose a credential when set in the shell, whose value the guard does not follow. */
export function isExposureVariable(name: string): boolean {
  return ruleOf(name) !== undefined;
}
