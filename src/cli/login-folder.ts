import { loginFolderIn } from '../budget/usage-pool.ts';
import { pathsIfKnown } from './host.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * The folder that stands for the login this run is on (`loginFolderIn`, budget/usage-pool.ts). On a host that tells none
 * of its folders it is the person's home folder: its teams, which record none, read as one login, and a team recorded
 * in another host's folder as another. Kept apart from host.ts, which every guard's start loads (T6807).
 */
export function loginFolderOf(runtime: Pick<CliRuntime, 'host' | 'env' | 'platform' | 'userHome'>): string {
  return loginFolderIn(pathsIfKnown(runtime), runtime.userHome);
}
