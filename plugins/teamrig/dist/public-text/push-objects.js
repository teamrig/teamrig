import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { unansweredOf } from "../core/git-run.js";
import { nodeProgramRunner, ProgramOutputCapError } from "../core/program-runner.js";
/**
 * Four times the 4 MB of text one push is read for. The rest is what git writes around that text: the headers of files
 * and hunks, and the lines a commit takes away.
 */
const MAX_PRINTED_BYTES = 16 * 1024 * 1024;
/** What git needs of its caller: where programs are, what Windows starts one with, and the temp folder. */
const PASSED_VARIABLES = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR']);
const ALTERNATES = 'GIT_ALTERNATE_OBJECT_DIRECTORIES';
const unread = (why, shallow = false) => ({ kind: 'unreadable', why, shallow });
const NO_TIME = unread('the time for the check ran out');
const NO_ANSWER = unread('git gave no answer');
const TOO_MUCH = unread('the push holds more than the check reads');
/** Where the clone in `dir` keeps its objects, and how it names them. */
async function objectsOf(dir, git) {
    const { status, stdout } = await git(dir, ['rev-parse', '--is-shallow-repository', '--show-object-format', '--git-path', 'objects']);
    // An older git writes an option it does not know as it came, which is neither format.
    const [, shallow, format, path] = /^(true|false)\r?\n(sha1|sha256)\r?\n([^]+?)\r?\n$/.exec(stdout) ?? [];
    if (status !== 0 || path === undefined) {
        return undefined;
    }
    // The path may be relative to the folder git was asked in.
    return { folder: resolve(dir, path), format: format === 'sha256' ? 'sha256' : 'sha1', shallow: shallow === 'true' };
}
/** The bare repository's config. The commit-graph lies among the objects, and could name other parents than a commit does. */
function configFor(format) {
    const core = (version) => `[core]\n\trepositoryformatversion = ${version}\n\tbare = true\n\tcommitGraph = false\n`;
    return format === 'sha1' ? core(0) : `${core(1)}[extensions]\n\tobjectFormat = sha256\n`;
}
/**
 * The environment of the reads, built from what is let in. The opposite of what `lineReads` runs with: that one asks
 * what the push process will see, so it keeps the environment of the push, while the push packs the objects themselves,
 * whatever a setting makes git show in their place.
 */
function environmentOf(env, gitDir, home, objects) {
    return {
        ...Object.fromEntries(Object.entries(env).filter(([name]) => PASSED_VARIABLES.has(name.toUpperCase()))),
        GIT_DIR: gitDir,
        GIT_OBJECT_DIRECTORY: objects,
        HOME: home,
        XDG_CONFIG_HOME: home,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_ATTR_NOSYSTEM: '1',
        GIT_NO_REPLACE_OBJECTS: '1',
        // The bare repository has no remote to fetch from either, which holds for a git that does not know this one.
        GIT_NO_LAZY_FETCH: '1',
        GIT_TERMINAL_PROMPT: '0',
        GIT_ASKPASS: '',
    };
}
/** Writes the bare repository by hand: a git command that makes one also copies the user's template into it. */
async function writeBare(gitDir, format) {
    await mkdir(join(gitDir, 'refs'), { recursive: true });
    await mkdir(join(gitDir, 'objects'));
    // A branch that does not exist: newer git reads attributes from the tree of a bare repository's HEAD.
    await writeFile(join(gitDir, 'HEAD'), 'ref: refs/heads/none\n');
    await writeFile(join(gitDir, 'config'), configFor(format));
}
/**
 * What `use` makes of the objects of the clone in `dir`; `shallow` tells it that the clone is a shallow one, for a git
 * that names a missing object and still ends well. The bare repository is gone when it answers or throws.
 */
export async function withPushObjects(dir, deps, use) {
    const { env, deadline, tempRoot = tmpdir(), maxBytes = MAX_PRINTED_BYTES, runnerOf = nodeProgramRunner } = deps;
    // More folders of objects, named by the caller: git reads a relative one from a folder that is not known here.
    if (Object.entries(env).some(([name, value]) => name.toUpperCase() === ALTERNATES && value !== undefined && value !== '')) {
        return unread('a variable adds more folders of objects');
    }
    const objects = await objectsOf(dir, deps.git);
    if (deadline.left() === 0) {
        return NO_TIME;
    }
    if (objects === undefined) {
        return NO_ANSWER;
    }
    const root = await mkdtemp(join(tempRoot, 'teamrig-objects-')).catch(() => undefined);
    if (root === undefined) {
        return unread('the temp folder takes no new folder');
    }
    try {
        const [gitDir, home] = [join(root, 'git'), join(root, 'home')];
        try {
            await writeBare(gitDir, objects.format);
            await mkdir(home);
        }
        catch {
            return unread('the temp folder takes no new file');
        }
        const runEnv = environmentOf(env, gitDir, home, objects.folder);
        let room = maxBytes;
        return await use(async (args, input) => {
            const left = Math.ceil(deadline.left());
            if (left === 0) {
                return NO_TIME;
            }
            try {
                const request = { program: 'git', args, cwd: gitDir, env: runEnv, stdoutAs: 'latin1', ...(input === undefined ? {} : { input }) };
                const { end, stdout, cut } = await runnerOf(left, room)(request);
                if (cut !== undefined) {
                    return NO_TIME;
                }
                if (end.kind === 'signal' || unansweredOf({ status: end.code, signal: null }) !== undefined) {
                    return NO_ANSWER;
                }
                room -= stdout.length;
                return end.code === 0 ? { kind: 'read', bytes: Buffer.from(stdout, 'latin1') } : unread('git could not read every object the check needs', objects.shallow);
            }
            catch (error) {
                return error instanceof ProgramOutputCapError ? TOO_MUCH : NO_ANSWER;
            }
        }, objects.shallow);
    }
    finally {
        // Again for a while: on Windows a git that was just stopped can still hold the folder. What stays then is empty of text.
        await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => undefined);
    }
}
