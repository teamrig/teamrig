import type { KitConfig, TerminalChoice } from '../config/types.ts';
import { plainLine } from '../core/printable.ts';
import { focusTab, sessionTabTitles, type SessionFocus } from '../open/focus.ts';
import { focusHosted } from '../open/host-focus.ts';
import { NO_HOST_SESSION } from '../open/host-panes.ts';
import { hostPanesOf } from './host-panes.ts';
import { hostOpenDepsOf } from './host-sessions.ts';
import type { Kit } from './kit.ts';
import type { CliRuntime } from './runtime.ts';

/** The running session to bring to the front: its id, its name in the team and the terminal its tab is looked for in. */
export interface FocusedSession {
  readonly id: string;
  readonly name: string;
  readonly terminal: TerminalChoice;
}

/**
 * Brings a running session to the front: the pane the team's record names, through the outside terminal host it is in,
 * else its tab by its title. A session whose pane is gone from its host may have been started again by hand, so its tab
 * is looked for then too. A record that does not read may name a pane, so nothing is searched on it.
 */
export async function focusSession(runtime: CliRuntime, kit: Pick<Kit, 'paths'>, config: KitConfig, { id, name, terminal }: FocusedSession): Promise<SessionFocus> {
  const record = await hostPanesOf(runtime, kit.paths).read();
  if (record.kind === 'unreadable') {
    return { kind: 'none', reasons: [plainLine(record.why)] };
  }
  const hosted = await focusHosted(hostOpenDepsOf(runtime, kit.paths, config), record.sessions.get(id) ?? NO_HOST_SESSION);
  if (hosted.kind !== 'elsewhere') {
    return hosted;
  }
  const tab = await focusTab(runtime, terminal, sessionTabTitles(kit.paths.team, name));
  return tab.kind === 'none' ? { kind: 'none', reasons: [...hosted.reasons, ...tab.reasons] } : tab;
}
