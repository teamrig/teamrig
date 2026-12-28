import { PARKED_VARIABLES, TEAMRIG_VARIABLE_PREFIX } from './child-env.ts';
import { SECRET_ENV_LIMITS } from './secret-env-limits.ts';

/**
 * The variables a terminal host says hold a secret of its own (`secretEnv` in its capabilities): which names teamrig
 * takes from it. A name taken only ever leaves a variable out of the team's commands teamrig starts, so a name the
 * system, teamrig or an AI CLI works by is never taken, whatever a host says: a command started without it would fail
 * or run elsewhere.
 */

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The system's variables beside `PARKED_VARIABLES`: where its programs, libraries and folders are and which shell it
 * runs. One list for every system, as a team's config may be read on another one than it was written on.
 */
export const SYSTEM_VARIABLES: readonly string[] = [
  // Windows
  'COMSPEC',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
  'SYSTEMDRIVE',
  'PROGRAMFILES',
  'PROGRAMW6432',
  'COMMONPROGRAMFILES',
  'COMMONPROGRAMW6432',
  'PROGRAMDATA',
  'ALLUSERSPROFILE',
  'PUBLIC',
  'APPDATA',
  'LOCALAPPDATA',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'PSMODULEPATH',
  // macOS and Linux
  'HOME',
  'SHELL',
  'PWD',
  'OLDPWD',
  'LD_LIBRARY_PATH',
  'DYLD_LIBRARY_PATH',
  'DYLD_FALLBACK_LIBRARY_PATH',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'XDG_STATE_HOME',
  'XDG_RUNTIME_DIR',
  'XDG_CONFIG_DIRS',
  'XDG_DATA_DIRS',
];

/**
 * The variables under other names than its own that teamrig reads for its work: the options its Node.js runs with,
 * the config, server and repository of a gh call, the terminal's kind, and the folders Windows moves a person's
 * documents to. The host and terminal adapters declare those of their own (`ReliedVariables`).
 */
export const OWN_VARIABLES: readonly string[] = [
  'NODE_OPTIONS',
  'NODE_COMPILE_CACHE',
  'GH_CONFIG_DIR',
  'GH_HOST',
  'GH_REPO',
  'TERM',
  'COLORTERM',
  'LANGUAGE',
  'ONEDRIVE',
  'ONEDRIVECONSUMER',
  'ONEDRIVECOMMERCIAL',
];

/**
 * The beginnings of names never taken: teamrig's own variables, git's and the locale's. Git's pick its repository, its
 * config and its ssh command, so a hook that ran without one could work on another repository.
 */
const NEVER_TAKEN_PREFIXES: readonly string[] = [TEAMRIG_VARIABLE_PREFIX, 'GIT_', 'LC_'];

/** Why a name is not taken: it is no variable name, something works by it, or the list is full. */
export type SecretEnvDrop = 'name' | 'needed' | 'count';

export interface TakenSecretEnv {
  readonly taken: readonly string[];
  readonly dropped: readonly { readonly name: string; readonly why: SecretEnvDrop }[];
}

/** The variables the adapters declare, which are never taken either. */
export interface ReliedVariables {
  /** Those the AI CLI hosts set or read, each by its whole name. */
  readonly names: readonly string[];
  /**
   * Those a terminal tells its panes by. Each also covers the names that begin with it and `_`, as a terminal may set
   * more variables of that name beside the declared one, such as the pane's own id.
   */
  readonly terminals: readonly string[];
}

/** Whether an upper-case name is never taken, `relied` being what the adapters declare; names compare without case. */
function neverTaken(relied: ReliedVariables): (upper: string) => boolean {
  const terminals = relied.terminals.map((name) => name.toUpperCase());
  const names = new Set([...[...SYSTEM_VARIABLES, ...OWN_VARIABLES, ...PARKED_VARIABLES, ...relied.names].map((name) => name.toUpperCase()), ...terminals]);
  const prefixes = [...NEVER_TAKEN_PREFIXES, ...terminals.map((name) => `${name}_`)];
  return (upper) => names.has(upper) || prefixes.some((prefix) => upper.startsWith(prefix));
}

/**
 * What teamrig takes of the `names` one host gives: the first `SECRET_ENV_LIMITS.names` good ones, each once whatever
 * its case. The others are dropped with why, and use up no place.
 */
export function takenSecretEnv(names: readonly string[], relied: ReliedVariables): TakenSecretEnv {
  const needed = neverTaken(relied);
  const taken = new Map<string, string>();
  const dropped: { name: string; why: SecretEnvDrop }[] = [];
  for (const name of names) {
    const upper = name.toUpperCase();
    if (name.length > SECRET_ENV_LIMITS.nameLength || !VARIABLE_NAME.test(name)) {
      dropped.push({ name, why: 'name' });
    } else if (needed(upper)) {
      dropped.push({ name, why: 'needed' });
    } else if (taken.has(upper)) {
      continue;
    } else if (taken.size === SECRET_ENV_LIMITS.names) {
      dropped.push({ name, why: 'count' });
    } else {
      taken.set(upper, name);
    }
  }
  return { taken: [...taken.values()], dropped };
}

/**
 * The names in force of the pinned hosts' `lists`, each once. A stored list is checked again here, silently: the names
 * never taken may have grown since the owner pinned it.
 */
export function secretEnvInForce(lists: readonly (readonly string[])[], relied: ReliedVariables): readonly string[] {
  const needed = neverTaken(relied);
  const names = new Map<string, string>();
  for (const name of lists.flat()) {
    const upper = name.toUpperCase();
    if (!needed(upper) && !names.has(upper)) {
      names.set(upper, name);
    }
  }
  return [...names.values()];
}
