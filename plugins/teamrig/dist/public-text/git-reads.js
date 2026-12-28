import { GIT_HARDENING_ARGS, withoutPrompts, unansweredOf } from "../core/git-run.js";
import { onLocalDrive } from "../core/local-drive.js";
import { nodeProgramRunner } from "../core/program-runner.js";
import { scaledLimitMs } from "../core/time-limit.js";
/** The most one line's check takes: a listing of a large repository takes some seconds on a slow line. */
const LINE_MS = 6_000;
/** The time the check of one line has, with `answerSeconds` what the guards of a hook may take together. */
export function lineLimitMs(answerSeconds, env) {
    return scaledLimitMs(Math.min(LINE_MS, (answerSeconds * 1_000) / 2), env);
}
/** A deadline `limitMs` from now, by a clock that a change of the host's time does not move. */
export function deadlineIn(limitMs, now = () => performance.now()) {
    const end = now() + limitMs;
    const left = () => Math.max(0, end - now());
    return { left, part: (share) => deadlineIn(left() * share, now) };
}
/** The most one query may print: the refs of a clone with a hundred thousand of them. */
const MAX_PRINTED_BYTES = 16 * 1024 * 1024;
const NO_ANSWER = { status: null, stdout: '' };
const UNANSWERED = 'git gave no answer';
const HEADS = 'refs/heads/';
/**
 * What every read sets: git fetches no object a partial clone lacks, and reads each object itself, not one that a
 * replacement ref names in its place, as a push sends the object itself.
 */
const READ_SETTINGS = { GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' };
/** The variables no read takes over: those set here, and the one that has `git config` alone read another file than the push goes by. */
const NOT_TAKEN = new Set([...Object.keys(READ_SETTINGS), 'GIT_CONFIG']);
/** The first release that can keep from such a fetch, and the fix releases of older lines that can, each line with its first one. */
const KNOWN_FROM_MINOR = 45;
const KNOWN_FROM_PATCH = new Map([[39, 4], [40, 2], [41, 1], [42, 2], [43, 4], [44, 1]]);
/** The config keys that have git fetch an object the clone lacks. */
const LAZY_KEYS = /^(?:extensions\.partialclone|remote\.[^]*\.(?:promisor|partialclonefilter))$/;
function knowsNoLazyFetch({ status, stdout }) {
    const [, major, minor, patch] = /^git version (\d+)\.(\d+)\.(\d+)/.exec(stdout) ?? [];
    if (status !== 0 || major === undefined) {
        return false;
    }
    const [line, fix] = [Number(minor), Number(patch)];
    return Number(major) > 2 || (Number(major) === 2 && (line >= KNOWN_FROM_MINOR || fix >= (KNOWN_FROM_PATCH.get(line) ?? Number.POSITIVE_INFINITY)));
}
/**
 * The environment of the push itself, with prompts off and {@link READ_SETTINGS} on. Not `gitEnvironment`, which drops
 * the variables that point git at another repository: the push keeps them, so without them the check would read a clone
 * the push does not send from.
 */
function readEnvironment(env) {
    const kept = Object.entries(withoutPrompts(env)).filter(([name]) => !NOT_TAKEN.has(name.toUpperCase()));
    return { ...Object.fromEntries(kept), ...READ_SETTINGS };
}
function configFrom(listed) {
    return new Map(listed.split('\0').filter((entry) => entry !== '').map((entry) => {
        const end = entry.indexOf('\n');
        // A key with no value reads as an empty line, as `git config --get` writes it.
        return end === -1 ? [entry, ''] : [entry.slice(0, end), entry.slice(end + 1)];
    }));
}
/** `key` as git writes it: only the part between its first and last dot keeps its case. */
function canonical(key) {
    const [first, last] = [key.indexOf('.'), key.lastIndexOf('.')];
    return key.slice(0, first).toLowerCase() + key.slice(first, last) + key.slice(last).toLowerCase();
}
/** The reads of one line's pushes. */
export function lineReads({ env, deadline, platform = process.platform, runnerOf = (limitMs) => nodeProgramRunner(limitMs, MAX_PRINTED_BYTES) }) {
    const runEnv = readEnvironment(env);
    const configs = new Map();
    let version;
    const run = async (dir, args, input) => {
        const left = Math.ceil(deadline.left());
        if (left === 0) {
            return NO_ANSWER;
        }
        try {
            const { end, stdout, cut } = await runnerOf(left)({ program: 'git', args: [...GIT_HARDENING_ARGS, ...args], cwd: dir, env: runEnv, ...(input === undefined ? {} : { input }) });
            return cut === undefined && end.kind === 'exited' && unansweredOf({ status: end.code, signal: null }) === undefined ? { status: end.code, stdout } : NO_ANSWER;
        }
        catch {
            return NO_ANSWER;
        }
    };
    /** The config of `dir`, a read that needs no object; undefined where git may not be asked anything else. */
    const readConfig = async (dir) => {
        if (!onLocalDrive(dir, platform)) {
            return undefined;
        }
        const { status, stdout } = await run(dir, ['config', '-z', '--list']);
        if (status !== 0) {
            return undefined;
        }
        const config = configFrom(stdout);
        if (![...config.keys()].some((key) => LAZY_KEYS.test(key))) {
            return config;
        }
        // An older git takes no notice of the variable, so it may still fetch.
        version ??= run(dir, ['version']).then(knowsNoLazyFetch);
        return (await version) ? config : undefined;
    };
    const configOf = (dir) => {
        const config = configs.get(dir) ?? readConfig(dir);
        configs.set(dir, config);
        return config;
    };
    const git = async (dir, args, input) => ((await configOf(dir)) === undefined ? NO_ANSWER : run(dir, args, input));
    return {
        git,
        repoIn: async (dirs) => {
            const known = [...new Set(dirs)].filter((dir) => dir !== undefined);
            const read = await Promise.all(known.map(async (dir) => ({ dir, config: await configOf(dir), head: await git(dir, ['symbolic-ref', '-q', 'HEAD']) })));
            const folders = new Map(read.map(({ dir, ...folder }) => [dir, folder]));
            return {
                branch: (dir) => {
                    const head = folders.get(dir)?.head ?? NO_ANSWER;
                    const name = head.status === 0 ? head.stdout.trim() : '';
                    // The full name, cut here: git's own short one is longer where a tag has the same name.
                    return head.status === null ? { ok: false, reason: UNANSWERED } : { ok: true, value: name.startsWith(HEADS) ? name.slice(HEADS.length) : undefined };
                },
                config: (dir, key) => {
                    const config = folders.get(dir)?.config;
                    const value = config?.get(canonical(key));
                    return config === undefined ? { kind: 'unreadable', reason: UNANSWERED } : value === undefined ? { kind: 'unset' } : { kind: 'set', value };
                },
            };
        },
    };
}
