import { licensesOf, packageGuardOf, packageGuardReply } from '../../hooks/package-guard.ts';
import type { HookEvent, HookReply } from '../../ports/host/index.ts';
import type { CliRuntime } from '../runtime.ts';
import { guardHook } from './hook-guard-command.ts';
import type { GuardLoad } from './hook-guard-load.ts';

/**
 * The package guard's reply: it refuses, or asks about, a package runner that would fetch and run a package ad hoc,
 * an install of a version the registry does not vouch for, and a package-manager call that would rewrite node_modules
 * through a link; none when it lets the call go.
 */
export function packageGuardReplyOf(runtime: CliRuntime, guard: GuardLoad, event: HookEvent): Promise<HookReply | undefined> {
  return packageGuardReply(event, {
    ...packageGuardOf(guard.load),
    licenses: licensesOf(guard.load),
    cwd: runtime.cwd,
    home: runtime.userHome,
    files: runtime.files,
    tree: runtime.worktrees.files,
    registry: runtime.packageRegistry,
    clock: runtime.clock,
  });
}

/**
 * PreToolUse on Bash and PowerShell: refuses, or asks about, a package runner that would fetch and run a package ad hoc,
 * and an install of a version the registry does not vouch for (too young, with an advisory, under a license the team does not allow, or not exact); refuses a
 * package-manager call that would rewrite node_modules through a link (a worktree's junction to the main checkout's).
 */
export const packageGuard = guardHook(packageGuardReplyOf);
