import { passRecordGuardReply } from "../../hooks/pass-record-guard.js";
import { fileRoutesOf } from "../host.js";
import { dbWriteGuardReplyOf } from "./hook-db-write-guard.js";
import { execGuardReplyOf } from "./hook-exec-guard.js";
import { installGuardReplyOf } from "./hook-install-guard.js";
import { packageGuardReplyOf } from "./hook-package-guard.js";
import { pushGuardReplyOf } from "./hook-push-guard.js";
import { secretGuardReplyOf } from "./hook-secret-guard.js";
import { serviceRoleGuardReplyOf } from "./hook-service-role-guard.js";
/**
 * Every Bash guard's answer for one call, as plugins/teamrig/hooks/hooks.json runs them on PreToolUse Bash: push,
 * package, exec, db-write, service-role, install, secret and pass-record, each built as its own hook builds it
 * (`hook-<guard>.ts`). One list, so a check that must know they all passed (the route allow, a queued step's re-check)
 * never misses a guard its hook runs.
 */
export async function bashGuardAnswersOf(runtime, guard, event) {
    const answers = await Promise.all([
        pushGuardReplyOf(runtime, guard, event),
        packageGuardReplyOf(runtime, guard, event),
        execGuardReplyOf(runtime, guard, event),
        dbWriteGuardReplyOf(runtime, guard, event),
        serviceRoleGuardReplyOf(runtime, guard, event),
        installGuardReplyOf(runtime, event, () => Promise.resolve(guard)),
    ]);
    return [...answers, secretGuardReplyOf(runtime, guard, event), passRecordGuardReply(event, runtime.userHome, fileRoutesOf(runtime))];
}
