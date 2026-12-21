/**
 * Which of a client's variables a hook call to a resident teamrig carries into the run (T7567, tr-security's M2): a
 * closed allowlist, never the client's whole environment, so a call cannot hand a run what changes how its code loads
 * (`NODE_OPTIONS`) or a secret the hook never reads.
 */

/** Every variable teamrig itself reads, by its prefix. */
export const TEAMRIG_VARIABLE_PREFIX = 'TEAMRIG_';

/**
 * What the system tells a program of its user, folders and language, which a hook or what it starts (git, a host's
 * program, the shell) reads: the home and temporary folders, the program search path, on Windows the system folder
 * and command shell a program start needs. None is a secret.
 */
export const SYSTEM_VARIABLES: readonly string[] = [
  'PATH',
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
 * Whether a variable of the client's may reach the run: teamrig's own, the system's, or one of `named` (the hosts'
 * and terminals' declared variables). Windows reads a variable's name in any case, so there the allowlist does too,
 * and a client's `Path` passes as `PATH` would.
 */
export function hookEnvAllowlist(named: readonly string[], platform: NodeJS.Platform): (name: string) => boolean {
  const fold = platform === 'win32' ? (name: string): string => name.toUpperCase() : (name: string): string => name;
  const allowed = new Set([...SYSTEM_VARIABLES, ...named].map(fold));
  const prefix = fold(TEAMRIG_VARIABLE_PREFIX);
  return (name) => allowed.has(fold(name)) || (fold(name).startsWith(prefix) && name.length > prefix.length);
}
