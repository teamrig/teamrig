import { join } from 'node:path';
import type { TeamPaths } from '../core/home.ts';
import { writePlaceOf, type StateWriteSet } from '../core/write-places.ts';

/** The team's chat state folder: the outbox, its lock and the notice table. */
export function chatDirOf(paths: Pick<TeamPaths, 'state'>): string {
  return join(paths.state, 'chat');
}

/**
 * The chat's places in the state write guard (#2806): the whole folder {@link chatDirOf} names, so the outbox, the
 * notice table, the lock, its takeover file and a file added later are all held, and the folder's own name too. What
 * the outbox holds is sent to the user in the lead's name, so only teamrig may write an entry.
 */
export function chatWritePlacesOf(paths: Pick<TeamPaths, 'state'>): StateWriteSet {
  const dir = writePlaceOf(chatDirOf(paths));
  return {
    guard: 'chat guard',
    what: "a file of a team's chat notices",
    why:
      "Only the teamrig CLI writes a team's chat folder (the outbox, its lock, the notice table): what the outbox holds " +
      "goes to the user in the lead's name. A worker reaches the user through its leader, and the lead's own commands send " +
      'its notices. Read a file with a read tool. Do not retry this or route around it: a file that looks wrong goes to ' +
      'the lead.',
    folders: [dir],
    files: [dir],
    stems: [],
  };
}
