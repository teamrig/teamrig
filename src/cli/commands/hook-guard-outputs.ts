import type { HookEvent, HookReply } from '../../ports/host/index.ts';
import { passRecordGuardReply } from '../../hooks/pass-record-guard.ts';
import { fileRoutesOf } from '../host.ts';
import type { CliRuntime } from '../runtime.ts';
import { dbWriteGuardReplyOf } from './hook-db-write-guard.ts';
import { execGuardReplyOf } from './hook-exec-guard.ts';
import type { GuardLoad } from './hook-guard-load.ts';
import { installGuardReplyOf } from './hook-install-guard.ts';
import { packageGuardReplyOf } from './hook-package-guard.ts';
import { pushGuardReplyOf } from './hook-push-guard.ts';
import { secretGuardReplyOf } from './hook-secret-guard.ts';
import { serviceRoleGuardReplyOf } from './hook-service-role-guard.ts';

/**
 * Every Bash guard's answer for one call, as plugins/teamrig/hooks/hooks.json runs them on PreToolUse Bash: push,
 * package, exec, db-write, service-role, install, secret and pass-record, each built as its own hook builds it
 * (`hook-<guard>.ts`). One list, so a check that must know they all passed (the route allow, a queued step's re-check)
 * never misses a guard its hook runs.
 */
export async function bashGuardAnswersOf(runtime: CliRuntime, guard: GuardLoad, event: HookEvent): Promise<readonly (HookReply | undefined)[]> {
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
