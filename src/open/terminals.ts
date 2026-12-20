import type { TabProfiles, TabShells, TerminalChoice } from '../config/types.ts';

/** A terminal `teamrig open` can start a tab in. */
export type Terminal = Exclude<TerminalChoice, 'auto' | 'print'>;

/**
 * Whether a new tab takes the focus or leaves it where it was (T2510): only a tab the human asked for takes it, so a
 * restart, reopen or hire never pulls the owner away from the tab they are reading or their meeting.
 */
export type TabFocus = 'take' | 'keep';

/** The tab to open: its title, its folder, the command it runs, as an argument list, the window it opens in and its focus. */
export interface TabRequest {
  readonly title: string;
  readonly folder: string;
  readonly argv: readonly string[];
  /** The named window the tab opens in, made when none of that name is open (`teamWindowOf`); undefined: the most recent one. Only a terminal whose adapter supports `pane.window` names one; the others open as before. */
  readonly window: string | undefined;
  /** How each terminal keeps the focus is its adapter's own; the Linux terminals have no call for it. */
  readonly focus: TabFocus;
  /**
   * The profile each terminal opens the tab in (`open.tabProfile`), read for the terminal that opens it; absent, or no
   * row for that terminal: its default profile. A tab of no team's (the UI, the restore tab) names none.
   */
  readonly profiles?: TabProfiles;
  /**
   * The shell each terminal keeps the tab open in once `argv` ends (`open.tabShell`), read for the terminal that opens
   * it; absent, or no row for that terminal: the tab runs `argv` alone and ends with it.
   */
  readonly shells?: TabShells;
}

/** The window of a team's own its tabs open in when `open.teamWindow` is on, apart from other teams' tabs (T1427). */
export function teamWindowOf(teamWindow: boolean, team: string): string | undefined {
  return teamWindow ? `teamrig-${team}` : undefined;
}

