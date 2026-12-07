/**
 * The move files port: which of a host's own files a team's move carries from one machine to the next (T6608), and
 * where each lands. It only names folders: the core walks them without following a link, reads and scans each file,
 * and writes it at the same place below the folder this port names on the new machine. A folder of the host's
 * settings, logins, transcripts, plans or plugins is never one it names.
 */
/** The kinds of a host's files a move carries. */
export const HOST_MOVE_KINDS = ['project-memory', 'team-skill'];
export function isHostMoveKind(value) {
    return HOST_MOVE_KINDS.some((kind) => kind === value);
}
