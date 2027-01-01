import { isRecord, isStringArray } from '../core/guards.ts';

/**
 * Which of a client's variables a hook call to a resident teamrig carries into the run (T7567, tr-security's M2): a
 * closed allowlist, never the client's whole environment, so a call cannot hand a run what changes how its code loads
 * (`NODE_OPTIONS`) or a secret the hook never reads.
 */

/** Every variable teamrig itself reads, by its prefix. */
export const TEAMRIG_VARIABLE_PREFIX = 'TEAMRIG_';

/** How a variable that holds a secret is named, in any case: the prefix alone lets none of these through (T7732, S2). */
const SECRET_NAME = /_(?:TOKEN|KEY|SECRET|PASSWORD)$/i;

/**
 * What the system tells a program of its user, folders and language, which a hook or what it starts (git, a host's
 * program, the shell) reads: the home and temporary folders, the program search path, on Windows the system folder
 * and command shell a program start needs; and `CDPATH`, by which the push guard reads a relative `cd`. None is a secret.
 */
export const SYSTEM_VARIABLES: readonly string[] = [
  'PATH',
  'CDPATH',
  'PATHEXT',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'ProgramData',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'SystemRoot',
  'SystemDrive',
  'windir',
  'ComSpec',
  'TEMP',
  'TMP',
  'TMPDIR',
  'USER',
  'USERNAME',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'TERM',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
  'XDG_RUNTIME_DIR',
];

/**
 * The allowlist as the service publishes it beside the hook key (T7731, C1): the names it lets through besides
 * teamrig's own, the prefix of those, and whether a name is read in any case. The client filters its variables with
 * it before a call, so a secret the service would drop never leaves the client's process.
 */
export interface HookEnvList {
  readonly names: readonly string[];
  readonly prefix: string;
  readonly foldCase: boolean;
}

/**
 * The list for a service on `platform`: the system's variables and `named` (the hosts' and terminals' declared
 * variables), teamrig's own by their prefix. Windows reads a variable's name in any case, so there the list does too.
 */
export function hookEnvListOf(named: readonly string[], platform: NodeJS.Platform): HookEnvList {
  return { names: [...new Set([...SYSTEM_VARIABLES, ...named])], prefix: TEAMRIG_VARIABLE_PREFIX, foldCase: platform === 'win32' };
}

/**
 * Whether `list` lets a variable named `name` through: one of its names, or a longer name with its prefix that is not
 * named as a secret. A hook that needs a secret-named variable has it declared, so the list names it.
 */
export function hookEnvAllows(list: HookEnvList): (name: string) => boolean {
  const fold = list.foldCase ? (name: string): string => name.toUpperCase() : (name: string): string => name;
  const allowed = new Set(list.names.map(fold));
  const prefix = fold(list.prefix);
  return (name) => allowed.has(fold(name)) || (fold(name).startsWith(prefix) && name.length > prefix.length && !SECRET_NAME.test(name));
}

/**
 * Whether a variable of the client's may reach the run: teamrig's own, the system's, or one of `named` (the hosts'
 * and terminals' declared variables); a client's `Path` on Windows passes as `PATH` would.
 */
export function hookEnvAllowlist(named: readonly string[], platform: NodeJS.Platform): (name: string) => boolean {
  return hookEnvAllows(hookEnvListOf(named, platform));
}

/** The list `value` holds; undefined for anything else, so a client with no readable list sends no variable. */
export function parseHookEnvList(value: unknown): HookEnvList | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { names, prefix, foldCase } = value;
  if (!isStringArray(names) || names.some((name) => name === '') || typeof prefix !== 'string' || prefix === '' || typeof foldCase !== 'boolean') {
    return undefined;
  }
  return { names, prefix, foldCase };
}
