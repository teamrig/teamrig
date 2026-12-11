import { dbWriteGuardOf, dbWriteGuardReply } from '../../hooks/db-write-guard.ts';
import type { HookEvent, HookReply } from '../../ports/host/index.ts';
import type { CliRuntime } from '../runtime.ts';
import { guardHook } from './hook-guard-command.ts';
import type { GuardLoad } from './hook-guard-load.ts';

/**
 * The db-write guard's reply: it asks about, or refuses as `dbWriteGuard.writes` says, a line that writes to a database
 * by hand, so the owner sees counts or a preview first; none when it lets the call go.
 */
export function dbWriteGuardReplyOf(runtime: CliRuntime, guard: GuardLoad, event: HookEvent): Promise<HookReply | undefined> {
  return dbWriteGuardReply(event, {
    ...dbWriteGuardOf(guard.load),
    cwd: runtime.cwd,
    home: runtime.userHome,
    files: runtime.files,
  });
}

/**
 * PreToolUse on Bash and PowerShell: asks about, or refuses as the team set, a line that writes to a database by hand
 * (a SQL client, a database program or Node client module the team names, a team entrypoint run with its apply flag).
 */
export const dbWriteGuard = guardHook(dbWriteGuardReplyOf);
