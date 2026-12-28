import type { CredentialAsk } from './git-credential.ts';

/**
 * Whether git runs a credential helper in a plain context: no command-line config beyond a few harmless settings, one
 * helper for the URL, TLS checks on, and no trace. Provider-neutral and pure: the caller reads git's effective settings
 * ({@link effectiveGitSettings} in git-run.ts) and its environment, and gives no key when a reason comes back.
 */

/** One entry of git's effective config: the scope it came from, its key as git prints it, and its value. */
export interface GitSetting {
  readonly scope: string;
  readonly key: string;
  /** Undefined for a key written with no `=`, which git reads as true. */
  readonly value: string | undefined;
}

/** What a helper sees of the git that runs it. */
export interface GitContext {
  /** The output of `git config -z --show-scope --list` where git runs; undefined when it could not be read. */
  readonly settings: string | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** Reads `git config -z --show-scope --list`: `scope NUL key LF value NUL` for each entry; undefined for any other shape. */
export function parseGitSettings(text: string): readonly GitSetting[] | undefined {
  const fields = text.split('\0');
  // The text ends with a NUL, so the last field is empty; before it stand pairs.
  if (fields.pop() !== '' || fields.length % 2 !== 0) {
    return undefined;
  }
  const settings: GitSetting[] = [];
  for (let at = 0; at < fields.length; at += 2) {
    const scope = fields[at];
    const entry = fields[at + 1];
    if (scope === undefined || entry === undefined || scope === '' || entry === '') {
      return undefined;
    }
    const end = entry.indexOf('\n');
    settings.push(end < 0 ? { scope, key: entry, value: undefined } : { scope, key: entry.slice(0, end), value: entry.slice(end + 1) });
  }
  return settings;
}

/** A setting's key in its parts: `http.<pattern>.sslverify`, or no pattern for `http.sslverify`. */
interface KeyParts {
  readonly section: string;
  readonly pattern: string | undefined;
  readonly name: string;
}

function partsOf(key: string): KeyParts {
  const first = key.indexOf('.');
  const last = key.lastIndexOf('.');
  // git prints the section and the name in lowercase already; the pattern between them keeps its case.
  return { section: key.slice(0, Math.max(first, 0)).toLowerCase(), pattern: first === last ? undefined : key.slice(first + 1, last), name: key.slice(last + 1).toLowerCase() };
}

/** A key as a message names it: a URL pattern can hold a user name or a key, so it is never repeated. */
function shownKey(key: string): string {
  const { section, pattern, name } = partsOf(key);
  return pattern === undefined ? `${section}.${name}` : `${section}.<pattern>.${name}`;
}

interface PlainUrl {
  readonly scheme: string;
  readonly host: string;
  readonly port: string;
  readonly path: string;
}

/** A URL with a scheme and a literal host: no user, wildcard or escape, whose meaning git and this reader could differ on. */
const PLAIN_URL = /^(?<scheme>[a-z][a-z0-9+.-]*):\/\/(?<host>[a-z0-9.-]+)(?::(?<port>\d+))?(?<path>\/.*)?$/iu;
const HTTPS_PORT = '443';

function plainUrlOf(text: string): PlainUrl | undefined {
  const groups = PLAIN_URL.exec(text)?.groups;
  if (groups === undefined) {
    return undefined;
  }
  return { scheme: (groups['scheme'] ?? '').toLowerCase(), host: (groups['host'] ?? '').toLowerCase(), port: groups['port'] ?? HTTPS_PORT, path: groups['path'] ?? '/' };
}

/**
 * How a config pattern meets the URL asked for: `yes` for no pattern or the host itself, `no` for a plain URL of another
 * scheme, host or port, and `maybe` for the rest (a path, a user, a wildcard, no scheme), which git may well match.
 */
type Match = 'yes' | 'no' | 'maybe';

function matchOf(pattern: string | undefined, target: PlainUrl): Match {
  if (pattern === undefined) {
    return 'yes';
  }
  const url = plainUrlOf(pattern);
  if (url === undefined) {
    return 'maybe';
  }
  if (url.scheme !== target.scheme || url.host !== target.host || url.port !== target.port) {
    return 'no';
  }
  return url.path === '/' ? 'yes' : 'maybe';
}

/** The scope git gives a setting from `-c`, `--config-env` or the GIT_CONFIG_COUNT variables. */
const COMMAND_SCOPE = 'command';

/** Command-line settings that change no transfer: teamrig's own git runs pass the first two (git-run.ts). */
function isHarmless({ key, value }: GitSetting): boolean {
  const name = key.toLowerCase();
  return (name === 'core.fsmonitor' && value === 'false') || name === 'core.quotepath' || name.startsWith('advice.');
}

const TRUE_WORDS: ReadonlySet<string> = new Set(['true', 'yes', 'on', '1']);

function isClearlyTrue(value: string | undefined): boolean {
  return value === undefined || TRUE_WORDS.has(value.toLowerCase());
}

/** Whether `setting` may turn off the TLS check for `target`; a later setting that turns it on again does not clear it. */
function mayDropTls(setting: GitSetting, target: PlainUrl): boolean {
  const { section, pattern, name } = partsOf(setting.key);
  return section === 'http' && name === 'sslverify' && !isClearlyTrue(setting.value) && matchOf(pattern, target) !== 'no';
}

/**
 * How many helpers git may ask for `target`: every one whose pattern may match, counted from the last reset (an empty
 * value) that surely applies.
 */
function helperCount(settings: readonly GitSetting[], target: PlainUrl): number {
  let count = 0;
  for (const { key, value } of settings) {
    const { section, pattern, name } = partsOf(key);
    const match = section === 'credential' && name === 'helper' ? matchOf(pattern, target) : 'no';
    if (match === 'no') {
      continue;
    }
    if (value !== '') {
      count += 1;
    } else if (match === 'yes') {
      count = 0;
    }
  }
  return count;
}

/** The variable that turns git's TLS check off by being there, whatever its value. */
const NO_VERIFY = 'GIT_SSL_NO_VERIFY';

/** A variable that starts a git trace or shapes one, such as `GIT_TRACE`, `GIT_TRACE_CURL` or `GIT_TRACE2_EVENT`. */
const TRACE_VARIABLE = /^GIT_TRACE2?(?:_\w*)?$/u;
/** What git itself hands each program it starts while a trace2 target is on, in its config too: they start no trace. */
const TRACE_PARENTS: ReadonlySet<string> = new Set(['GIT_TRACE2_PARENT_SID', 'GIT_TRACE2_PARENT_NAME']);
/** The values git reads as no trace; any other names a target, or is one git does not know. */
const TRACE_OFF: ReadonlySet<string> = new Set(['', '0', 'false']);
/** Keeps credentials out of a trace unless it is turned off. */
const TRACE_REDACT = 'GIT_TRACE_REDACT';
/** Traces the transfer by being there: git reads no value of it, an empty one and `0` included. */
const CURL_VERBOSE = 'GIT_CURL_VERBOSE';

function mayTrace(name: string, value: string): boolean {
  if (name === CURL_VERBOSE) {
    return true;
  }
  if (name === TRACE_REDACT) {
    return !isClearlyTrue(value);
  }
  return TRACE_VARIABLE.test(name) && !TRACE_PARENTS.has(name) && !TRACE_OFF.has(value.toLowerCase());
}

/** The first variable of `env` with which git may write what it sends to a trace, its name in capitals. */
function traceVariable(env: GitContext['env']): string | undefined {
  for (const [key, value] of Object.entries(env)) {
    const name = key.toUpperCase();
    if (value !== undefined && mayTrace(name, value)) {
      return name;
    }
  }
  return undefined;
}

/** Why a helper must give git no key for `ask` in this context, or undefined when the context is plain. */
export function gitContextProblem(ask: CredentialAsk, context: GitContext): string | undefined {
  if (ask.protocol !== 'https') {
    return `teamrig answers https only, not ${ask.protocol ?? 'no protocol'}`;
  }
  const target = plainUrlOf(`https://${ask.host ?? ''}`);
  if (target === undefined) {
    return 'the request names no plain host';
  }
  if (Object.entries(context.env).some(([name, value]) => name.toUpperCase() === NO_VERIFY && value !== undefined)) {
    return `${NO_VERIFY} is set, which turns git's TLS check off: unset it`;
  }
  const traced = traceVariable(context.env);
  if (traced !== undefined) {
    return `${traced} is set so that git may write the key to a trace: unset it`;
  }
  const settings = context.settings === undefined ? undefined : parseGitSettings(context.settings);
  if (settings === undefined) {
    return "git's effective config could not be read";
  }
  const given = settings.find((setting) => setting.scope === COMMAND_SCOPE && !isHarmless(setting));
  if (given !== undefined) {
    return `git runs with ${shownKey(given.key)} set on its command line or in its environment: run it without`;
  }
  const untrusted = settings.find((setting) => mayDropTls(setting, target));
  if (untrusted !== undefined) {
    return `${shownKey(untrusted.key)} in git's ${untrusted.scope} config is not true, so git may skip its TLS check: remove it`;
  }
  const helpers = helperCount(settings, target);
  return helpers === 1 ? undefined : `git has ${helpers} credential helpers for this host, and teamrig answers only as the one`;
}
