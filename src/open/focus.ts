import { terminalPortOf } from '../composition/terminal-ports.ts';
import type { TerminalChoice } from '../config/types.ts';
import { sessionDisplay } from '../core/ids.ts';
import type { PaneAnswer, TerminalDeclaration, TerminalPort } from '../plugin-api/index.ts';
import { candidatesOf, type OpenTabDeps } from './open-tab.ts';
import { paneLabel } from './terminal-places.ts';
import type { Terminal } from './terminals.ts';

/**
 * Bringing a running session's tab to the front (T1358 `meeting start`). The tab is the one titled with the session
 * (`[<team>] <name>`, sessionDisplay), which is the pane id the built-in terminals answer `open` with, or with the
 * session's name (`app-bravo`) where the host wrote its own title over that one (sessionTabTitles). Each terminal's
 * port does the focus. A terminal whose port serves no focus is named with its own `pane.focus` notice, which says why
 * (and, for headless, how to watch the session instead); one whose row claims a focus it did not serve is only named
 * among those that cannot select a tab by its title.
 */

/** What a terminal's own declaration says in place of a focus; undefined for one whose row claims it. */
function unservedNotice(declaration: TerminalDeclaration): string | undefined {
  const focus = declaration.manifest['pane.focus'];
  return focus.kind === 'unsupported' ? focus.notice : undefined;
}

/** The tab brought to the front, the tab selected behind another app's window, or none, with why. */
export type FocusOutcome =
  | { readonly kind: 'focused'; readonly terminal: Terminal; readonly label: string }
  | { readonly kind: 'behind'; readonly terminal: Terminal; readonly label: string }
  | { readonly kind: 'none'; readonly reasons: readonly string[] };

/**
 * What bringing a session to the front came to, wherever it runs: a tab found by its title, or a pane of an outside
 * terminal host. `by` names what kept another window in front where that is not Windows.
 */
export type SessionFocus =
  | { readonly kind: 'focused'; readonly label: string }
  | { readonly kind: 'behind'; readonly label: string; readonly by?: 'the system' }
  | { readonly kind: 'none'; readonly reasons: readonly string[] };

/** The titles a tab is looked up by, the one shown to a person first. */
export type TabTitles = readonly [string, ...string[]];

/**
 * The titles a session's tab may carry, the most exact first: `[<team>] <name>` (sessionDisplay), which `open` gives
 * the tab and tab status writes, then the session's name alone. A host that writes the tab's title of its own, as
 * Claude Code does until its title switch is set (hook-tab-status.ts), titles it after the host session's name, which
 * teamrig sets to the session's name (`--name`, tabTitleFor), with its own mark before it: `✳ <name>` (T6868).
 */
export function sessionTabTitles(team: string, name: string): TabTitles {
  const display = sessionDisplay(team, name);
  return display === name ? [display] : [display, name];
}

/** What a terminal's port answers for the first of `titles` it finds a tab for; gone when it finds none. */
async function focusFirst(port: TerminalPort, titles: readonly string[]): Promise<PaneAnswer> {
  for (const title of titles) {
    const answer = await port.focus(title);
    if (answer.kind !== 'gone') {
      return answer;
    }
  }
  return { kind: 'gone' };
}

/** Brings the tab titled with the first of `titles` one has to the front in the chosen terminal, or the first `auto` finds that has one. */
export async function focusTab(deps: OpenTabDeps, choice: TerminalChoice, titles: readonly string[]): Promise<FocusOutcome> {
  const reasons: string[] = [];
  const titleless: Terminal[] = [];
  const terminalDeps = { env: deps.env, platform: deps.platform, processes: deps.processes, cwd: deps.cwd };
  for (const terminal of await candidatesOf(choice, deps)) {
    const reach = await terminalPortOf(terminal, terminalDeps, deps.importer);
    if (reach.kind === 'refused') {
      reasons.push(`${terminal}: ${reach.why}`);
      continue;
    }
    const answer = await focusFirst(reach.port, titles);
    switch (answer.kind) {
      case 'done':
        return { kind: 'focused', terminal, label: paneLabel(reach.declaration) };
      case 'selected':
        return { kind: 'behind', terminal, label: paneLabel(reach.declaration) };
      case 'gone':
        reasons.push(`${terminal} has no tab titled ${titles.join(' or ')}`);
        break;
      case 'unserved': {
        const notice = unservedNotice(reach.declaration);
        if (notice === undefined) {
          titleless.push(terminal);
        } else {
          reasons.push(`${terminal}: ${notice}`);
        }
        break;
      }
      case 'failed':
        reasons.push(`${terminal}: ${answer.why}`);
        break;
    }
  }
  if (titleless.length > 0) {
    reasons.push(`${titleless.join(', ')} cannot select a tab by its title`);
  }
  return { kind: 'none', reasons: reasons.length === 0 ? ['the terminal setting is print'] : reasons };
}
