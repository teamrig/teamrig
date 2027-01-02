import { tasksIn } from '../../budget/line.ts';
import type { KitConfig } from '../../config/types.ts';
import { LeadTurnStore } from '../../hooks/lead-turn.ts';
import type { HookEvent } from '../../ports/host/index.ts';
import type { Kit } from '../kit.ts';
import type { CliRuntime } from '../runtime.ts';

/**
 * Starts the record the lead-boundary line counts by, at a prompt of the lead's tab on an AI CLI whose hooks name no
 * transcript (T8318); `session` is the tab's team session. Nothing is written for another session, a helper's prompt,
 * a host that names its transcript or with `leadBoundary` off.
 */
export async function startLeadTurn(runtime: CliRuntime, kit: Kit, config: KitConfig, session: string | undefined, event: HookEvent): Promise<void> {
  if (event.session === undefined || event.transcript !== undefined || event.helper !== undefined) {
    return;
  }
  if (!config.leadBoundary.enabled || session !== config.roles.lead) {
    return;
  }
  await new LeadTurnStore(runtime.files, kit.paths.leadTurn).start(event.session, tasksIn(event.prompt ?? ''));
}
