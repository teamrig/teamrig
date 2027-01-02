import { queueGuardReply, unqueuedOf } from '../../hooks/queue-guard.ts';
import type { HookEvent, HookReply } from '../../ports/host/index.ts';
import type { CliRuntime } from '../runtime.ts';
import { guardHook } from './hook-guard-command.ts';
import type { GuardLoad } from './hook-guard-load.ts';
import { tabIdentityOf } from './hook-tab-identity.ts';

/**
 * The queue guard's reply (T838): under `delivery.queue.unqueued: deny` it refuses a test or a build outside the host
 * lock and names the `teamrig queue` call that runs it, for the tab's own session when the tab is bound to one; none
 * when it lets the call go.
 */
export function queueGuardReplyOf(runtime: CliRuntime, guard: GuardLoad, event: HookEvent): Promise<HookReply | undefined> {
  return queueGuardReply(event, {
    cwd: runtime.cwd,
    home: runtime.userHome,
    unqueued: unqueuedOf(guard.load),
    session: async () => {
      const identity = await tabIdentityOf(runtime, guard.kit, event.session ?? null);
      return identity.kind === 'bound' ? identity.session : undefined;
    },
  });
}

/**
 * PreToolUse on Bash and PowerShell: under `delivery.queue.unqueued: deny`, refuses a test or a build outside the host
 * lock and names the `teamrig queue` call that runs it.
 */
export const queueGuard = guardHook(queueGuardReplyOf);
