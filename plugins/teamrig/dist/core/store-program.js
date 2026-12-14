import { posix, win32 } from 'node:path';
import { envVariable, programFolders } from "./path-search.js";
/** Both writers, each found with the deps `depsNow` gives when a write needs it, so the current folder is read then. */
export function storeWriters(depsNow) {
    return { prompting: () => storeWriter(depsNow()), input: () => storeInputWriter(depsNow()) };
}
/** Both writers for a running process (`process`), each lookup reading its current folder then, as `storeWriters` does. */
export function processStoreWriters(running, probe) {
    return storeWriters(() => ({ env: running.env, platform: running.platform, probe, cwd: running.cwd() }));
}
/** The tool each store saves and removes a secret with: the one that asks for the key, so it is never run by bare name. */
export const STORE_WRITERS = { win32: 'cmdkey.exe', darwin: 'security', linux: 'secret-tool' };
/** macOS ships `security` here, in the sealed system volume. */
const MACOS_SECURITY = '/usr/bin/security';
/** Windows PowerShell 5.1 under `%SystemRoot%`, which writes the store from stdin through CredWriteW: cmdkey takes a secret only in its argv or from a person. */
const WINDOWS_POWERSHELL = ['System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'];
/**
 * The absolute path of the program that saves and removes the store's secrets. Started by a bare name, Windows looks
 * in the current folder before PATH, so a `cmdkey.exe` planted in a repo would ask for the key in its place: Windows
 * takes `%SystemRoot%\System32\cmdkey.exe`, macOS `/usr/bin/security`, and Linux `secret-tool` from PATH's absolute
 * folders only. A path inside the current folder, or the repo or worktree holding it, is refused.
 */
export async function storeWriter(deps) {
    return outsideWorkTree(deps, await candidate(deps, ['System32', STORE_WRITERS.win32]));
}
/**
 * The absolute path of the program that writes a secret given on its stdin, with no person at a prompt: Windows
 * PowerShell from `%SystemRoot%`, and on macOS and Linux the same tool `storeWriter` finds, under the same refusals.
 */
export async function storeInputWriter(deps) {
    return outsideWorkTree(deps, await candidate(deps, WINDOWS_POWERSHELL));
}
async function outsideWorkTree(deps, found) {
    if (found.kind === 'refused')
        return found;
    const path = deps.platform === 'win32' ? win32 : posix;
    for (const folder of [deps.cwd, await workTreeOf(deps)]) {
        if (folder !== undefined && inside(path, folder, found.path, deps.platform === 'win32')) {
            return { kind: 'refused', reason: `${found.path} is inside ${folder}, where a session could have put it; teamrig runs the store's tool only from outside it` };
        }
    }
    return found;
}
/** The program on this platform; on Windows, the one at the path `windows` under `%SystemRoot%`. */
async function candidate(deps, windows) {
    switch (deps.platform) {
        case 'win32': {
            const root = envVariable(deps.env, 'SYSTEMROOT', 'win32');
            const program = windows.at(-1) ?? '';
            if (root === undefined || !win32.isAbsolute(root))
                return { kind: 'refused', reason: `SystemRoot is not an absolute folder, so ${program} cannot be found under it` };
            return isFile(deps, win32.join(root, ...windows));
        }
        case 'darwin':
            return isFile(deps, MACOS_SECURITY);
        default: {
            for (const folder of programFolders(deps.env, deps.platform)) {
                const found = await isFile(deps, posix.join(folder, STORE_WRITERS.linux));
                if (found.kind === 'found')
                    return found;
            }
            return { kind: 'refused', reason: `${STORE_WRITERS.linux} is in none of PATH's absolute folders: install libsecret's tools` };
        }
    }
}
async function isFile(deps, path) {
    return (await deps.probe.kind(path)) === 'file' ? { kind: 'found', path } : { kind: 'refused', reason: `${path} is not there` };
}
/** The nearest folder at or above the current one holding a `.git` file or folder: the repo or worktree, if any. */
async function workTreeOf(deps) {
    const path = deps.platform === 'win32' ? win32 : posix;
    let folder = path.resolve(deps.cwd);
    for (;;) {
        if ((await deps.probe.kind(path.join(folder, '.git'))) !== 'none')
            return folder;
        const parent = path.dirname(folder);
        if (parent === folder)
            return undefined;
        folder = parent;
    }
}
function inside(path, folder, file, ignoreCase) {
    const [from, to] = ignoreCase ? [folder.toLowerCase(), file.toLowerCase()] : [folder, file];
    const relative = path.relative(from, to);
    return relative !== '' && relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative);
}
