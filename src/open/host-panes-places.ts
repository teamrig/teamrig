import type { TeamPaths } from '../core/home.ts';
import { writePlaceOf, type StateWriteSet } from '../core/write-places.ts';

/**
 * A team's record of host panes and its lock in the state write guard, which reads every team's own paths: it holds the
 * record where a config moves the state folder too. Its usual place is the install guard's as well, shell lines included.
 */
export function hostPanesWritePlacesOf(paths: Pick<TeamPaths, 'hostPanes' | 'hostPanesLock'>): StateWriteSet {
  return {
    guard: 'host pane guard',
    what: "a team's record of its sessions' panes in terminal hosts",
    why:
      'Only the teamrig CLI writes it: teamrig focuses and closes the panes it names. Read it with a read tool. Do not ' +
      'retry this or route around it: a record that looks wrong goes to your leader.',
    folders: [],
    files: [],
    stems: [paths.hostPanes, paths.hostPanesLock].map(writePlaceOf),
  };
}
