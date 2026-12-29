import { teamPlace } from "../delivery/places.js";
import { branchTaskOf } from "../worktree/branch-task.js";
/** The team's `delivery.repos`, each with its main checkout as a place (a relative one is in the team's folder). */
export function teamReposOf(repos, paths) {
    return Object.entries(repos).map(([name, config]) => ({ name, mainDir: teamPlace(paths, config.mainCheckout) }));
}
/** The committed paths of the HEAD at `top`, from `cache` when that head was read before against `base`. */
function committedOf(git, cache, top, head, base) {
    const cached = head === undefined ? undefined : cache.get(base, head);
    if (cached !== undefined) {
        return cached;
    }
    const paths = git.committedPaths(top, base);
    if (paths !== undefined && head !== undefined) {
        cache.set(base, head, paths);
    }
    return paths;
}
/**
 * The files each task of `ask.ids` changes on the branches named for it (`branchTaskOf`), in every worktree of each
 * repo. Committed paths come from `cache` for a head read before, so only moved heads cost a git read; `git status`
 * runs only for the tasks of `ask.withUncommitted`, one worktree each, not for the whole team: two git reads per
 * worktree of a team with hundreds of them added seconds to every start. A repository whose `origin` is on no known
 * code host goes by its `delivery.repos` name, so only globs of every repository hold its paths. A task with no worktree has no files. Once every repository was listed,
 * `cache` keeps only heads some task worktree still has checked out.
 */
export function taskFilesOf(repos, ask, git, cache) {
    const files = new Map();
    const unread = [];
    const live = [];
    let listedAll = true;
    for (const repo of repos) {
        const worktrees = git.worktrees(repo.mainDir);
        const base = git.defaultBase(repo.mainDir);
        if (worktrees === undefined || base === undefined) {
            unread.push(`${repo.name}: its worktrees or default branch could not be read`);
            listedAll = false;
            continue;
        }
        const name = git.hostRepo(repo.mainDir) ?? repo.name;
        for (const worktree of worktrees) {
            const id = branchTaskOf(worktree.branch);
            if (id === undefined) {
                continue;
            }
            if (worktree.head !== undefined) {
                live.push({ base, head: worktree.head });
            }
            if (!ask.ids.has(id)) {
                continue;
            }
            const committed = committedOf(git, cache, worktree.path, worktree.head, base);
            const uncommitted = ask.withUncommitted.has(id) ? git.uncommittedPaths(worktree.path) : [];
            if (committed === undefined || uncommitted === undefined) {
                unread.push(`${id}: the changes of ${worktree.path} could not be read`);
                continue;
            }
            files.set(id, [...(files.get(id) ?? []), { repo: name, paths: [...new Set([...committed, ...uncommitted])] }]);
        }
    }
    if (listedAll) {
        cache.keepOnly(live);
    }
    return { files, unread };
}
