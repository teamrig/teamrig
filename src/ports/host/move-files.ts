/**
 * The move files port: which of a host's own files a team's move carries from one machine to the next (T6608), and
 * where each lands. It only names folders: the core walks them without following a link, reads and scans each file,
 * and writes it at the same place below the folder this port names on the new machine. A folder of the host's
 * settings, logins, transcripts, plans or plugins is never one it names.
 */

/** The kinds of a host's files a move carries. */
export const HOST_MOVE_KINDS = ['project-memory', 'team-skill'] as const;
export type HostMoveKind = (typeof HOST_MOVE_KINDS)[number];

export function isHostMoveKind(value: string): value is HostMoveKind {
  return HOST_MOVE_KINDS.some((kind) => kind === value);
}

/** What a move covers on one machine: the person, the team's projects and the team's own skill names. */
export interface MoveScope {
  /** The person's home folder on this machine. */
  readonly userHome: string;
  /** Each project of the team by its name in the team's config, to its folder on this machine. */
  readonly projects: ReadonlyMap<string, string>;
  /** The starts of the names of the team's own skills: a skill whose folder name starts with none is the person's. */
  readonly skillPrefixes: readonly string[];
}

/** One folder whose files a move carries. */
export interface HostMoveFolder {
  readonly kind: HostMoveKind;
  /** The project's name for a project's files; undefined for the person's own. */
  readonly project: string | undefined;
  /** The folder on this machine; each file keeps its path below it. */
  readonly folder: string;
  /**
   * The starts of the names an entry right below the folder must have to be carried; undefined carries every entry,
   * an empty list none.
   */
  readonly namePrefixes: readonly string[] | undefined;
}

export interface HostMoveFiles {
  /**
   * The folders of `scope` whose files a move carries: on the old machine the ones it reads, on the new one, given
   * the new machine's scope, the ones it writes. A project or kind the host keeps no folder for has none.
   */
  folders(scope: MoveScope): readonly HostMoveFolder[];
  /**
   * The name the host gives a folder of its own for a path, when it names folders so (one per project, say): a moved
   * file may hold that name, so a move rewrites it for the new machine's path as it does the path. Omitted when the
   * host names no folder after a path.
   */
  folderName?(path: string): string;
}
