import { runGit } from "../core/git-run.js";
import { normalisePath } from "./paths.js";
/** For a line not run on this host: no pick settles, so the guard reads a pathspec's text alone. */
export const NO_GIT_PICKS = { files: () => undefined };
/**
 * `picks`, asked only while `allowed` holds; `allowed` is asked once, at the first pick, so a line with no pathspec to
 * settle spends no git call on it. Where it does not hold, no pick settles and the text rule decides.
 */
export function gatedGitPicks(picks, allowed) {
    let open;
    return {
        files(dir, search) {
            open ??= allowed();
            return open ? picks.files(dir, search) : undefined;
        },
    };
}
/** Well inside a guard's time limit, as `gitWorkTree` (credential-reads.ts); a slower git leaves the text rule to decide. */
export const GIT_PICKS_TIMEOUT_MS = 3_000;
/**
 * Asks git which tracked files a `git grep` reads: the same search with an empty pattern, which every file with a line
 * fits, listing names only (`-l -z --full-name`), made absolute from the work tree's top. git matches the pathspecs
 * itself (`git ls-tree` would not: it reads them as plain paths), so no glob of ours can differ from git's. None of
 * the line's own options are passed, as some start a program (`-O`); the search then lists every file the line's
 * could read, and more. A file with no line prints nothing and is left out. Exit 1 with nothing said is "no file";
 * anything else git does not answer, or a name not under a searched tree, settles nothing.
 */
export function gitPicksOf(run = runGit) {
    return {
        files(dir, search) {
            const top = run(dir, ['rev-parse', '--show-toplevel'], GIT_PICKS_TIMEOUT_MS);
            const root = answered(top) && top.status === 0 ? normalisePath(top.stdout.trim()) : '';
            if (root === '') {
                return undefined;
            }
            const args = ['grep', '-l', '-z', '--full-name', ...(search.cached ? ['--cached'] : []), '-e', '', ...search.trees, '--', ...search.pathspecs];
            const listed = run(dir, args, GIT_PICKS_TIMEOUT_MS);
            if (!answered(listed)) {
                return undefined;
            }
            if (listed.status === 1 && listed.stdout === '' && listed.stderr.trim() === '') {
                return [];
            }
            if (listed.status !== 0) {
                return undefined;
            }
            const names = listed.stdout.split('\0').filter((name) => name !== '');
            const paths = names.map((name) => pathIn(name, search.trees));
            return paths.every((path) => path !== undefined) ? paths.map((path) => `${root}/${path}`) : undefined;
        },
    };
}
/** True when git ran and exited by itself (git-run.ts `unansweredOf`). */
function answered(run) {
    return run.unanswered === undefined;
}
/** A listed name's path from the top: as listed for the work tree or index, after its `<tree>:` for a tree. */
function pathIn(name, trees) {
    if (trees.length === 0) {
        return name;
    }
    const tree = trees.find((one) => name.startsWith(`${one}:`));
    return tree === undefined ? undefined : name.slice(tree.length + 1);
}
/** This host's git. */
export const DISK_GIT_PICKS = gitPicksOf();
