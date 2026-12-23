import { serviceRoleGuardReply } from "../../hooks/service-role-guard.js";
import { fileRoutesOf } from "../host.js";
import { guardHook } from "./hook-guard-command.js";
/**
 * The service-role guard's reply (T2984): a refusal of a session's `roles grant` or `revoke`, and of its own write of
 * an owner-gated key in any team's config, a team's exec audit log or its terminal host copies; none when it lets the
 * call go. The config path comes from the kit even
 * when its config cannot be loaded, so a broken config is no way around it; the file is read again at each call.
 */
export function serviceRoleGuardReplyOf(runtime, guard, event) {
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
