import { win32 } from 'node:path';
import type { Env } from './home.ts';
import { envVariable, isFullWindowsPath } from './path-search.ts';

/** Where Windows is installed when the environment names no folder teamrig can use. */
const DEFAULT_SYSTEM_ROOT = 'C:\\Windows';

/** A variable's value when it is a full path; `name` is in upper case, as `envVariable` takes it. */
function fullPathIn(env: Env, name: string): string | undefined {
  const value = (envVariable(env, name, 'win32') ?? '').trim();
  return isFullWindowsPath(value) ? value : undefined;
}

/**
 * The full path of a program Windows ships in System32. Windows looks for a program started by its bare name in the
 * current folder before its own, and teamrig starts programs in a project's folder.
 */
export function systemProgram(env: Env, file: string): string {
  return win32.join(fullPathIn(env, 'SYSTEMROOT') ?? DEFAULT_SYSTEM_ROOT, 'System32', file);
}

/** The full path of the command interpreter: the one `ComSpec` names by a full path, else cmd.exe in System32. */
export function commandInterpreter(env: Env): string {
  return fullPathIn(env, 'COMSPEC') ?? systemProgram(env, 'cmd.exe');
}
