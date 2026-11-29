/**
 * The Windows folder the Windows Hello adapter takes PowerShell from (T5967, security read T5962 N1). Only a
 * drive-letter folder is accepted, and the folder is read from the system modules this process loaded, not from the
 * environment.
 */

/** A folder name Windows allows in a path: none of `\ / : * ? " < > |` nor a control character. */
const SEGMENT = /^[^\\/:*?"<>|\u0000-\u001f]+$/u;

/** Why root is not `<letter>:\folder[\folder...]`, or undefined when it is. A trailing backslash is allowed. */
export function driveFolderProblem(root: string): string | undefined {
  const drive = /^[A-Za-z]:\\(.+)$/u.exec(root);
  if (drive === null) return 'it is not a folder on a drive letter';
  const segments = drive[1]?.replace(/\\$/u, '').split('\\') ?? [];
  if (segments.length === 0 || segments.some((segment) => !SEGMENT.test(segment))) return 'it holds a folder name Windows does not allow';
  // `.`, `..` and a name Windows trims (one ending in a dot or a space) never name the folder they spell.
  if (segments.some((segment) => segment.endsWith('.') || segment.endsWith(' '))) return 'it holds a relative or trimmed folder name';
  return undefined;
}

const NTDLL = /^(.+)\\system32\\ntdll\.dll$/iu;

/**
 * The Windows folder above `System32\ntdll.dll` among the modules this process loaded: the operating system's loader
 * maps ntdll from its own System32, whatever the environment says. Undefined when no module or more than one folder
 * names it, or the folder is not a drive-letter folder.
 */
export function systemRootOfLoadedModules(paths: readonly string[]): string | undefined {
  const roots = new Map<string, string>();
  for (const path of paths) {
    const root = NTDLL.exec(path)?.[1];
    if (root !== undefined) roots.set(root.toLowerCase(), root);
  }
  const [only, ...others] = [...roots.values()];
  if (only === undefined || others.length > 0) return undefined;
  return driveFolderProblem(only) === undefined ? only : undefined;
}
