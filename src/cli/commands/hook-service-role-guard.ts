import { serviceRoleGuardReply } from '../../hooks/service-role-guard.ts';
import type { HookEvent, HookReply } from '../../ports/host/index.ts';
import { fileRoutesOf } from '../host.ts';
import type { CliRuntime } from '../runtime.ts';
import { guardHook } from './hook-guard-command.ts';
import type { GuardLoad } from './hook-guard-load.ts';

/**
 * The service-role guard's reply (T2984): a refusal of a session's `roles grant` or `revoke`, and of its own write of
 * an owner-gated key in any team's config, a team's exec audit log or its terminal host copies, or of a shell line on its
 * chat folder or owner proof files; none when it lets the call go. The config path comes from the kit even
 * when its config cannot be loaded, so a broken config is no way around it; the file is read again at each call.
 */
export function serviceRoleGuardReplyOf(runtime: CliRuntime, guard: GuardLoad, event: HookEvent): Promise<HookReply | undefined> {
  return serviceRoleGuardReply(event, {
    cwd: runtime.cwd,
    home: runtime.userHome,
    platform: runtime.platform,
    configPath: guard.kit?.load.path,
    readConfig: (path) => runtime.files.read(path),
    canonical: (path) => runtime.worktrees.files.canonical(path),
    fileRoutes: fileRoutesOf(runtime),
  });
}

/** PreToolUse on Bash, PowerShell and the file-writing tools: asks the owner before a session's `roles grant` or `revoke`, and refuses its own write of `serviceRoles`. */
export const serviceRoleGuard = guardHook(serviceRoleGuardReplyOf);
