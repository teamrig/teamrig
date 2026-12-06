import { packageGuardOf, packageGuardReply } from '../../hooks/package-guard.ts';
import type { HookEvent, HookReply } from '../../ports/host/index.ts';
import type { CliRuntime } from '../runtime.ts';
import type { GuardLoad } from './hook-guard-load.ts';

/**
 * The package guard's reply: it refuses, or asks about, a package runner that would fetch and run a package ad hoc,
 * an install of a version the registry does not vouch for, and a package-manager call that would rewrite node_modules
 * through a link; none when it lets the call go.
 */
export function packageGuardReplyOf(runtime: CliRuntime, guard: GuardLoad, event: HookEvent): Promise<HookReply | undefined> {
  return packageGuardReply(event, {
    ...packageGuardOf(guard.load),
    cwd: runtime.cwd,
    home: runtime.userHome,
    files: runtime.files,
    tree: runtime.worktrees.files,
    registry: runtime.packageRegistry,
    clock: runtime.clock,
  });
}
