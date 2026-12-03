import * as nodePath from 'node:path';
const CHANGE_DIR = {
    bash: new Set(['cd']),
    powershell: new Set(['cd', 'chdir', 'sl', 'set-location']),
    cmd: new Set(['cd', 'chdir']),
};
const PUSH_DIR = {
    bash: new Set(['pushd']),
    powershell: new Set(['pushd', 'push-location']),
    cmd: new Set(['pushd']),
};
const POP_DIR = {
    bash: new Set(['popd']),
    powershell: new Set(['popd', 'pop-location']),
    cmd: new Set(['popd']),
};
/** PowerShell location parameters whose value is the target folder; `-StackName` never reaches them (see Location.apply). */
const PS_PATH_PARAMETERS = new Set(['-path', '-literalpath', '-lp', '-pspath']);
/** Whether a bash `pushd` or `popd` takes `-n`, which changes only the stack and leaves the folder where it is. */
function onlyStack(args) {
    const end = args.findIndex((word) => word.text === '--');
    return (end < 0 ? args : args.slice(0, end)).some((word) => !word.dynamic && word.text === '-n');
}
/**
 * Where a `cd` target leads from `current`; `~` is the home folder. A path with a drive letter resolves by
 * Windows rules on every host (see {@link pathRules}), any other by `host`'s, the host's own unless a test
 * names another. Undefined when `current` is unknown and the target is relative.
 *
 * A target is resolved from `current` even when absolute: a Windows path rooted without a drive (`\x`, `/c/x` in
 * PowerShell) is on the current folder's drive, which resolving it alone would take from the guard process's own
 * folder instead (another drive, or none on a POSIX host).
 */
export function resolveDir(current, target, home, host = nodePath) {
    const expanded = target === '~' || /^~[\\/]/.test(target) ? pathRules(host, home).join(home, target.slice(1)) : target;
    const rules = pathRules(host, current, expanded);
    if (current !== undefined) {
        return rules.resolve(current, expanded);
    }
    return rules.isAbsolute(expanded) ? rules.resolve(expanded) : undefined;
}
/** A Bash path as Windows names it on a Windows host (whose home names a drive): Git Bash's `/c/x` is `C:/x`; any other path as it is. */
export function bashDrivePath(path, home) {
    const drive = /^[A-Za-z]:/.test(home) ? /^\/([A-Za-z])(\/|$)/.exec(path) : null;
    return drive === null ? path : `${(drive[1] ?? '').toUpperCase()}:/${path.slice(drive[0].length)}`;
}
/**
 * An argument as Git Bash hands it to a Windows program such as git: MSYS turns a word naming `/c/x`, or an option's
 * `=/c/x` value, into `C:/x`, so `git -C /c/x push` runs in `C:\x` (T2764). A word only known when it runs stays as it is.
 */
export function bashNativeWord(word, home) {
    if (word.dynamic) {
        return word;
    }
    const option = /^(--?[\w-]+=)(.*)$/s.exec(word.text);
    const text = option === null ? bashDrivePath(word.text, home) : `${option[1] ?? ''}${bashDrivePath(option[2] ?? '', home)}`;
    return text === word.text ? word : { text, dynamic: false };
}
/**
 * The rules that resolve `paths`: Windows rules when any of them names a drive or a `\\` share or device root, since
 * only Windows writes one (so `cd /d D:\x` leads to `D:\x` on every host, and a file in the `\\host\share\` that
 * `cd //host/share` reached from a drive stays in it rather than under the guard's own folder), and the host's
 * rules otherwise.
 */
function pathRules(host, ...paths) {
    return paths.some((path) => driveOf(path) !== undefined || path?.startsWith('\\\\') === true) ? nodePath.win32 : host;
}
/** `dir` resolved and normalised, so a folder the line never leaves compares equal to one it returns to. */
function absoluteDir(dir, host) {
    return pathRules(host, dir).resolve(dir);
}
/**
 * A folder command's target as its shell reads it: PowerShell and cmd take `\` as a separator on every host
 * (PowerShell on Linux too), while in bash it is part of a name, and Git Bash's `/c/x` is `C:/x` on Windows
 * (read as `C:\c\x`, git finds no repository there and the push guard asks, T2764).
 */
function shellPath(text, dialect, home) {
    return dialect === 'bash' ? bashDrivePath(text, home) : text.replaceAll('\\', '/');
}
/** The drive letter a Windows path names, lower case, if any. */
function driveOf(path) {
    return /^([A-Za-z]):/.exec(path ?? '')?.[1]?.toLowerCase();
}
/**
 * The folder a command line's commands run in, as `cd`, `pushd`, `popd`, `Set-Location`, `Push-Location`
 * and `Pop-Location` move it. Each bash subshell (`( )`, `$( )`) gets its own copy, so a `cd` inside one never
 * moves the commands after it; a nested shell (`bash -c`) starts from a {@link child}. Every folder it gives,
 * the start folder and home included, is resolved and normalised.
 */
export class Location {
    frames;
    /** The folder `~` names. */
    home;
    /** The path rules of the host the line runs on, for every path that names no drive. */
    host;
    constructor(dir, home, host = nodePath) {
        this.host = host;
        this.frames = [{ id: undefined, dir: dir === undefined ? undefined : absoluteDir(dir, host), previous: undefined, stack: [] }];
        this.home = absoluteDir(home, host);
    }
    /** The folder the next command runs in; undefined when it is only known when the line runs. */
    get dir() {
        return this.top.dir;
    }
    get top() {
        const top = this.frames[this.frames.length - 1];
        if (top === undefined) {
            throw new Error('a location always keeps its top-level frame');
        }
        return top;
    }
    /** Steps into the subshells a command runs in, outermost first, leaving any subshell it is no longer in. */
    enter(subshells) {
        let shared = 0;
        while (shared < subshells.length && this.frames[shared + 1]?.id === subshells[shared]) {
            shared += 1;
        }
        this.frames = this.frames.slice(0, shared + 1);
        for (const id of subshells.slice(shared)) {
            const { dir, previous, stack } = this.top;
            this.frames.push({ id, dir, previous, stack: [...stack] });
        }
    }
    /** A location for a nested shell started here, such as `bash -c`: it starts in this folder and moves on its own. */
    child() {
        return new Location(this.dir, this.home, this.host);
    }
    /** Takes on where a script run in this same shell (`eval`, `Invoke-Expression`) left its location. */
    adopt(child) {
        const [root] = child.frames;
        if (root !== undefined) {
            Object.assign(this.top, { dir: root.dir, previous: root.previous, stack: [...root.stack] });
        }
    }
    /** Moves to a folder a launcher in a `dialect` line names, such as `env -C dir` or `-WorkingDirectory dir`. */
    moveTo(target, dialect) {
        this.change(target.dynamic ? undefined : resolveDir(this.dir, shellPath(target.text, dialect, this.home), this.home, this.host));
    }
    /** Applies a command if it changes the folder; false for any other command. */
    apply(words, dialect) {
        const head = words[0];
        if (head === undefined || head.dynamic) {
            return false;
        }
        const name = head.text.toLowerCase();
        const args = words.slice(1);
        if (dialect === 'bash' && name === 'dirs') {
            // `dirs -c` empties the stack, so a later popd stays where it is; dirs starts its own program run all the same.
            if (args.some((word) => /^-[a-z]*c/.test(word.text))) {
                this.top.stack = [];
            }
            return false;
        }
        const folderCommand = CHANGE_DIR[dialect].has(name) || PUSH_DIR[dialect].has(name) || POP_DIR[dialect].has(name);
        if (folderCommand && dialect === 'powershell' && args.some((word) => word.text.length >= 2 && '-stackname'.startsWith(word.text.toLowerCase()))) {
            // A named stack (`-StackName`, or any prefix PowerShell takes for it) is one the guard does not follow, and
            // Set-Location -StackName makes it the stack later Push-Location and Pop-Location use.
            this.lose();
            return true;
        }
        if (CHANGE_DIR[dialect].has(name)) {
            this.changeDir(args, dialect);
        }
        else if (PUSH_DIR[dialect].has(name)) {
            this.pushDir(args, dialect);
        }
        else if (POP_DIR[dialect].has(name)) {
            this.popDir(args, dialect);
        }
        else {
            return false;
        }
        return true;
    }
    change(dir) {
        const top = this.top;
        top.previous = top.dir;
        top.dir = dir;
    }
    /**
     * Stops trusting the folder and every folder it could return to: after a stack change the guard does not follow, a
     * `popd` or `cd -` that read a stale entry would name a known folder the line is not in.
     */
    lose() {
        const top = this.top;
        top.dir = undefined;
        top.previous = undefined;
        top.stack = top.stack.map(() => undefined);
    }
    /** The target folder of a `cd`-like command; `null` when there is none, so the command keeps or resets the folder. */
    target(args, dialect) {
        const operands = [];
        let options = true;
        for (let index = 0; index < args.length; index += 1) {
            const word = args[index];
            if (word === undefined) {
                break;
            }
            const lower = word.text.toLowerCase();
            if (options && dialect === 'powershell' && PS_PATH_PARAMETERS.has(lower)) {
                return args[index + 1] ?? null;
            }
            if (options && word.text === '--') {
                options = false;
            }
            else if (options && !word.dynamic && (dialect === 'cmd' ? /^\/[A-Za-z]$/ : /^-[A-Za-z@]/).test(word.text)) {
                continue;
            }
            else {
                operands.push(word);
            }
        }
        if (operands.length === 0) {
            return null;
        }
        // cmd's cd joins its operands, so `cd Program Files` needs no quotes.
        return dialect === 'cmd' ? { text: operands.map((word) => word.text).join(' '), dynamic: operands.some((word) => word.dynamic) } : (operands[0] ?? null);
    }
    resolveTarget(target, dialect) {
        if (target.dynamic) {
            return undefined;
        }
        if (target.text === '-') {
            return this.top.previous;
        }
        return resolveDir(this.dir, shellPath(target.text, dialect, this.home), this.home, this.host);
    }
    changeDir(args, dialect) {
        const target = this.target(args, dialect);
        if (target === null) {
            // A bare `cd` goes home in bash; PowerShell's and cmd's keep (or only print) the folder.
            if (dialect === 'bash') {
                this.change(this.home);
            }
            return;
        }
        if (target.text === '+' && dialect === 'powershell') {
            this.change(undefined);
            return;
        }
        const explicitDrive = args.some((word) => word.text.toLowerCase() === '/d');
        const drive = driveOf(target.text);
        if (dialect === 'cmd' && !target.dynamic && drive !== undefined && drive !== driveOf(this.dir) && !explicitDrive) {
            // Without /d, cmd's cd only sets that drive's folder and stays where it is.
            return;
        }
        this.change(this.resolveTarget(target, dialect));
    }
    pushDir(args, dialect) {
        const top = this.top;
        const target = this.target(args, dialect);
        if (target === null) {
            // A bare pushd swaps the top two folders in bash, saves the folder in PowerShell, and only prints in cmd.
            if (dialect === 'bash' && onlyStack(args)) {
                this.lose();
            }
            else if (dialect === 'powershell') {
                top.stack.push(top.dir);
            }
            else if (dialect === 'bash' && top.stack.length > 0) {
                const other = top.stack.pop();
                top.stack.push(top.dir);
                this.change(other);
            }
            return;
        }
        if (dialect === 'bash' && /^[+-]\d+$/.test(target.text)) {
            // pushd +N and -N rotate the stack, which the guard does not track.
            this.lose();
            return;
        }
        const dir = this.resolveTarget(target, dialect);
        if (dialect === 'bash' && onlyStack(args)) {
            // `pushd -n dir` adds dir under the current folder and stays where it is.
            top.stack.push(dir);
            return;
        }
        top.stack.push(top.dir);
        this.change(dir);
    }
    popDir(args, dialect) {
        const top = this.top;
        if (this.target(args, dialect) !== null) {
            // `popd +N` / `-N` drops an entry and may move; the guard stops trusting the folder.
            this.lose();
            return;
        }
        if (dialect === 'bash' && onlyStack(args)) {
            // `popd -n` drops the entry under the current folder and stays where it is.
            top.stack.pop();
            return;
        }
        if (top.stack.length > 0) {
            this.change(top.stack.pop());
        }
    }
}
