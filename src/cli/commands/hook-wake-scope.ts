import type { Roster } from '../../config/roster.ts';
import type { KitConfig } from '../../config/types.ts';
import { openKit, rosterOf, type Kit } from '../kit.ts';
import type { CliRuntime } from '../runtime.ts';
import { sessionTeam, teamSessionOf, type HookOrigin } from './hook-input.ts';

/**
 * The team session a hook's tab is, apart from hook-wake.ts, so the hooks that only need it (a tool's end, the
 * meeting's and the hand step's hooks) load the config and the roster without the wake's whole graph (T6807).
 */

/** Where the check stands: the team session the tab is, and the kit it is in, found from the pointer `from`. */
export type WakeScope =
  | { readonly kind: 'found'; readonly kit: Kit; readonly config: KitConfig; readonly roster: Roster; readonly id: string; readonly tab: string; readonly from: string }
  | { readonly kind: 'off'; readonly why: string };

/** The scope of the call `origin` names: the hook event's, or the mod's own request; undefined when the input was no JSON record. */
export async function wakeScopeOf(runtime: CliRuntime, origin: HookOrigin | undefined, needsWake: boolean): Promise<WakeScope> {
  const tab = origin?.session;
  if (origin === undefined || tab === undefined) {
    return { kind: 'off', why: 'no session id' };
  }
  const found = await sessionTeam(origin.cwd, runtime);
  if (found.kind !== 'team') {
    return { kind: 'off', why: 'not in a team' };
  }
  const kit = await openKit(runtime, found.team);
  if (kit.load.status !== 'loaded') {
    return { kind: 'off', why: 'the team config does not load' };
  }
  const { config } = kit.load;
  if (needsWake && !config.wake.enabled) {
    return { kind: 'off', why: 'wake.enabled is false' };
  }
  const roster = await rosterOf(runtime, kit, config);
  const id = await teamSessionOf(runtime, kit, roster, tab);
  return id === undefined ? { kind: 'off', why: 'this tab is not a team session' } : { kind: 'found', kit, config, roster, id, tab, from: found.from };
}

/** The session a wake is decided for: a found scope, less the folder its team was found from, which only the idle pass reads. */
export type WakeTarget = Omit<Extract<WakeScope, { kind: 'found' }>, 'from'>;
