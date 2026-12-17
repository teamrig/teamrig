import { DISK_GIT_PICKS, NO_GIT_PICKS } from "./git-picks.js";
import { DISK_FOLDERS, NO_FOLDERS } from "./glob-files.js";
/** For a call whose files are not on this host: every glob is judged by its text. */
export const NO_LOOKUPS = { folders: NO_FOLDERS, gitPicks: NO_GIT_PICKS };
/** This host's disk and git. */
export const DISK_LOOKUPS = { folders: DISK_FOLDERS, gitPicks: DISK_GIT_PICKS };
