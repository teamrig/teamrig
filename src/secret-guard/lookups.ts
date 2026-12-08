import { DISK_GIT_PICKS, NO_GIT_PICKS, type GitPicks } from './git-picks.ts';
import { DISK_FOLDERS, NO_FOLDERS, type GuardFolders } from './glob-files.ts';

/**
 * What the secret guard may look up on this host to judge a glob by the files it really picks rather than by its text
 * alone. Each lookup that cannot settle leaves the text rule to decide, so a lookup only ever lets more through where
 * it proves no secret file is picked.
 */
export interface GuardLookups {
  /** Lists the folders a Grep glob picks files in (glob-files.ts). */
  readonly folders: GuardFolders;
  /** Asks git which tracked files a `git grep` pathspec picks (git-picks.ts). */
  readonly gitPicks: GitPicks;
}

/** For a call whose files are not on this host: every glob is judged by its text. */
export const NO_LOOKUPS: GuardLookups = { folders: NO_FOLDERS, gitPicks: NO_GIT_PICKS };

/** This host's disk and git. */
export const DISK_LOOKUPS: GuardLookups = { folders: DISK_FOLDERS, gitPicks: DISK_GIT_PICKS };
