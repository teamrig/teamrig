import { chmod, lstat, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { retryUnanswered } from "../core/git-run.js";
/** The mode a new hook script gets: git runs only a script its owner may execute. */
export const NEW_SCRIPT_MODE = 0o755;
/** `git config --get` exits 1 for a key no config sets. */
const UNSET = 1;
/** The permission bits of a file's mode. */
const PERMISSION_BITS = 0o7777;
function failure(args, status, stderr, unanswered) {
    return `git ${args.join(' ')} ${unanswered ?? `exited ${String(status)}${stderr.trim() === '' ? '' : `: ${stderr.trim()}`}`}`;
}
/** The hooks place of the repository `dir` is in, read with `run`; each query asked again once when git stalled. */
export function hooksPlaceOf(run, dir) {
    const ask = retryUnanswered(run);
    const hooksPathArgs = ['config', '--get', 'core.hooksPath'];
    const hooksPath = ask(dir, hooksPathArgs);
    if (hooksPath.status === 0) {
        // --git-path prints the folder git runs hooks from, a relative core.hooksPath already taken from the top folder.
        const pathArgs = ['rev-parse', '--git-path', 'hooks'];
        const path = ask(dir, pathArgs);
        const printed = path.stdout.trim();
        return path.status === 0 && printed !== '' ? { kind: 'elsewhere', dir: resolve(dir, printed) } : { kind: 'unreadable', reason: failure(pathArgs, path.status, path.stderr, path.unanswered) };
    }
    if (hooksPath.status !== UNSET || hooksPath.unanswered !== undefined) {
        return { kind: 'unreadable', reason: failure(hooksPathArgs, hooksPath.status, hooksPath.stderr, hooksPath.unanswered) };
    }
    const commonArgs = ['rev-parse', '--git-common-dir'];
    const common = ask(dir, commonArgs);
    const printed = common.stdout.trim();
    return common.status === 0 && printed !== '' ? { kind: 'git', dir: join(resolve(dir, printed), 'hooks') } : { kind: 'unreadable', reason: failure(commonArgs, common.status, common.stderr, common.unanswered) };
}
/** The git hooks reads over the git CLI `run` and the machine's files. */
export function gitHooksOf(run) {
    return {
        place: (dir) => Promise.resolve(hooksPlaceOf(run, dir)),
        mode: async (path) => {
            try {
                return (await stat(path)).mode & PERMISSION_BITS;
            }
            catch {
                return undefined;
            }
        },
        setMode: async (path, mode) => {
            try {
                await chmod(path, mode);
                return true;
            }
            catch {
                return false;
            }
        },
        isLink: async (path) => {
            try {
                return (await lstat(path)).isSymbolicLink();
            }
            catch {
                return false;
            }
        },
    };
}
