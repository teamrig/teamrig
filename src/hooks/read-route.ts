import type { FileRoutes } from '../ports/host/index.ts';

/**
 * How a guard that refuses a call reaching a place it keeps names the read left open (T7703): `teamrig view`, which runs
 * on every AI CLI and which the guards let name their places, then the host's own file read tool where it has one. A
 * refusal naming one host's tool sends a session on another host to a tool it cannot call.
 */
export function readRouteOf(routes: FileRoutes | undefined): string {
  const view = '`teamrig view <path>`';
  return routes === undefined ? view : `${view} or ${routes.read}`;
}

/**
 * How a guard that refuses only file-tool writes names the read left open (T7703): the host's own file read tool where
 * it has one, else a shell read, which such a guard never refuses. Its place is none of `teamrig view`'s, which reads
 * only where a guard keeps a shell line from, so naming `view` here would send the session to a refusal.
 */
export function openReadRouteOf(routes: FileRoutes | undefined): string {
  return routes?.read ?? 'a shell read (cat, Get-Content)';
}

/**
 * How a guard names the search left open for files outside the places it keeps (T7703): the host's own content search
 * where it has one, else a shell search, which such a guard lets run as long as the line names none of its places.
 */
export function searchRouteOf(routes: FileRoutes | undefined): string {
  return routes?.search ?? 'a shell search (rg, grep, Select-String) that names none of them';
}
