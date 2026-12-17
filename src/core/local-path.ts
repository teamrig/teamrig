import { posix, win32 } from 'node:path';

/** `path` with every backslash turned to a slash, so one pattern reads a Windows and a POSIX spelling alike. */
export function slashed(path: string): string {
  return path.replaceAll('\\', '/');
}

/**
 * `path` as a check may open it: slashes turned, `.` and `..` resolved, and absolute on a drive (`C:/`) or a single
 * root (`/`); undefined for any other. A UNC or device path (`//host/share`, `//?/UNC/`, `//./pipe/`) would open the
 * share, sending the user's NTLM hash to the host the text names, and an import with enough `..` and backslashes left
 * one (T1401's security review). A drive path whose `..` pops past its drive turns relative, and would read under the cwd.
 * Any path read from text a session can write (a SKILL.md, the delegations log) goes through it before it is opened.
 */
export function localPath(path: string): string | undefined {
  const turned = slashed(path);
  // Before normalising, which reads a leading `//` as one root and would read `//host/s` as the local `/host/s`.
  if (turned.startsWith('//')) {
    return undefined;
  }
  const normal = posix.normalize(turned);
  const absolute = /^(?:[A-Za-z]:\/|\/(?!\/))/.test(normal);
  return absolute && !/^[\\/]{2}/.test(win32.resolve(normal)) ? normal : undefined;
}
