import { query } from "../core/git-run.js";
import { GIT_PULLS } from "../sync/pull-conflicts.js";
import { GIT_WORKTREES, parseStatus } from "../worktree/git.js";
/** The git CLI. Apart from task-files.ts, since every CLI start and guard run loads it and only a few commands gather the files. */
export const GIT_TASK_FILES = {
    worktrees: (dir) => GIT_WORKTREES.worktrees(dir),
    defaultBase: (dir) => GIT_WORKTREES.defaultBase(dir),
    // The pull-request read parses the remote URL by its code host already: one parser, outside this host-neutral module.
    hostRepo: (dir) => GIT_PULLS.remoteRepo(dir, 'origin'),
    committedPaths(top, base) {
        // Three dots: what HEAD changes since it left base, not what base gained since.
        const committed = query(top, ['diff', '--name-only', '-z', '--no-renames', '--end-of-options', `${base}...HEAD`]);
        return committed?.split('\0').filter((path) => path !== '');
    },
    uncommittedPaths(top) {
        const status = query(top, ['status', '--porcelain=v1', '-z', '--untracked-files=normal']);
        return status === undefined ? undefined : parseStatus(status);
    },
};
