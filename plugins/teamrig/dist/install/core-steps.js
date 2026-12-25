import { posix, win32 } from 'node:path';
import { KIT_NAME } from "../core/home.js";
import { findProgram, WINDOWS_COMMAND_EXTENSIONS } from "../core/path-search.js";
import { MIN_NODE, versionText } from "../requirements/requirements.js";
import { INSTALL_CHECK_BASELINE } from "./steps.js";
/**
 * The state of `requirement` from the requirements check: unknown when its check failed, the first problem `wrong`
 * reads as a state, else ok with `ok` as the detail.
 */
async function requirementState(deps, requirement, wrong, ok) {
    for (const problem of await deps.requirements.problems()) {
        if (problem.kind === 'check-failed' && problem.requirement === requirement) {
            return { kind: 'unknown', why: problem.reason };
        }
        const state = wrong(problem);
        if (state !== undefined) {
            return state;
        }
    }
    return { kind: 'ok', detail: ok };
}
export const NODE_STEP = {
    id: 'node',
    addedIn: INSTALL_CHECK_BASELINE,
    title: `Node.js ${versionText(MIN_NODE)} or later`,
    probe: (deps) => requirementState(deps, 'Node.js', (problem) => problem.kind === 'node-old'
        ? { kind: 'missing', detail: `Node.js ${problem.running} runs ${KIT_NAME}`, fix: `install the current Node.js LTS from nodejs.org, then start a new session` }
        : undefined, `Node.js ${versionText(MIN_NODE)} or later runs ${KIT_NAME}`),
};
export const GIT_STEP = {
    id: 'git',
    addedIn: INSTALL_CHECK_BASELINE,
    title: 'git on PATH',
    probe: (deps) => requirementState(deps, 'git', (problem) => problem.kind === 'git-missing' ? { kind: 'missing', detail: 'no git on PATH', fix: 'install git from git-scm.com, then start a new session' } : undefined, 'git is on PATH'),
};
/**
 * Whether the node or git step shows `problem` as missing or unknown, so the status line already names it and the
 * session start's requirements note need not say it again (T6213). Every other kind, a host's own version among them,
 * stays in the note; the default keeps this core file free of host names, and the spec checks each kind against the
 * steps' own probes.
 */
export function shownByInstallSteps(problem) {
    switch (problem.kind) {
        case 'git-missing':
        case 'node-old':
            return true;
        case 'check-failed':
            return problem.requirement === 'git' || problem.requirement === 'Node.js';
        default:
            return false;
    }
}
/** The path helpers of the platform the paths come from. */
function pathsOf(platform) {
    return platform === 'win32' ? win32 : posix;
}
/** The plugin folder a CLI file sits in: `<plugin>` of `<plugin>/bin/teamrig` (1 level up) or of `<plugin>/dist/cli/main.js` (2). */
function pluginFolderOf(path, levels, platform) {
    const paths = pathsOf(platform);
    let folder = paths.dirname(path);
    for (let level = 0; level < levels; level += 1) {
        folder = paths.dirname(folder);
    }
    return folder;
}
/** Whether two folders are one: Windows paths ignore case. */
function sameFolder(a, b, platform) {
    const paths = pathsOf(platform);
    const [left, right] = [paths.resolve(a), paths.resolve(b)];
    return platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}
/**
 * The fix for a `teamrig` missing from PATH or another install's: a new session, whose start puts the installed
 * plugin's bin folder on its own PATH and, in the default kit home, the kit's launcher folder on the user's. It names
 * no folder to add by hand: the plugin's bin folder is named by version, so the next update replaces it.
 */
const NEW_SESSION_FIX = `start a new session of a host with the ${KIT_NAME} plugin enabled`;
/** The team's `cliOnPath.enabled`, or the key's default (on) where no config loaded, as a session start reads it then. */
function cliOnPathEnabled(team) {
    return team.kind === 'found' && team.load.status === 'loaded' ? team.load.config.cliOnPath.enabled : true;
}
/**
 * Why no session start puts the kit launcher's folder on the user's PATH: a kit home other than the default one,
 * whatever the switch, else `cliOnPath.enabled` off. Undefined where a start does.
 */
function launcherOffPathWhy({ defaultHome, team }) {
    if (!defaultHome) {
        return "a session start adds only the default kit home's folder to your PATH";
    }
    return cliOnPathEnabled(team) ? undefined : 'cliOnPath.enabled is false';
}
/**
 * The CLI step's fix: a new session, and where no session start puts the launcher on the user's PATH, doctor's
 * `cli-path` finding for a terminal of the user's own.
 */
function cliFix(deps) {
    const why = launcherOffPathWhy(deps);
    return why === undefined ? NEW_SESSION_FIX : `${NEW_SESSION_FIX}; ${why}, so for a terminal of your own follow ${KIT_NAME} doctor's cli-path finding`;
}
/**
 * The `teamrig` a shell runs is this install's: its shim on PATH is the kit's own launcher in `kitBin`, which runs the
 * installed plugin's CLI, or sits in the bin folder of the plugin this CLI runs from. A shim anywhere else is an older
 * or newer teamrig answering every command typed, as after an update in a session that started before it.
 */
export const CLI_STEP = {
    id: 'cli',
    addedIn: INSTALL_CHECK_BASELINE,
    title: `the ${KIT_NAME} command on PATH`,
    async probe(deps) {
        const shim = await findProgram(KIT_NAME, deps, WINDOWS_COMMAND_EXTENSIONS);
        if (shim === undefined) {
            return { kind: 'missing', detail: `no ${KIT_NAME} on PATH`, fix: cliFix(deps) };
        }
        const folder = pathsOf(deps.platform).dirname(shim);
        if (sameFolder(folder, deps.kitBin, deps.platform)) {
            return { kind: 'ok', detail: `${shim}, the kit launcher` };
        }
        if (!sameFolder(pluginFolderOf(shim, 1, deps.platform), pluginFolderOf(deps.script, 2, deps.platform), deps.platform)) {
            return { kind: 'missing', detail: `the ${KIT_NAME} on PATH (${shim}) is another install than this one (${deps.script})`, fix: cliFix(deps) };
        }
        return { kind: 'ok', detail: shim };
    },
};
export const TEAM_STEP = {
    id: 'team',
    addedIn: INSTALL_CHECK_BASELINE,
    title: 'a team whose config loads',
    async probe({ team }) {
        if (team.kind === 'none') {
            return { kind: 'missing', detail: 'no team found from here', fix: team.why };
        }
        const { load } = team;
        switch (load.status) {
            case 'missing':
                return { kind: 'missing', detail: `no config at ${load.path}`, fix: `${KIT_NAME} team create ${team.team} --sessions <id,id>` };
            case 'unreadable':
                return { kind: 'missing', detail: `the config at ${load.path} cannot be read: ${load.issue.message}`, fix: `correct ${load.path}, then run ${KIT_NAME} config validate` };
            case 'loaded':
                return load.issues.length === 0
                    ? { kind: 'ok', detail: `team ${team.team}, config ${load.path}` }
                    : { kind: 'missing', detail: `the config at ${load.path} has ${load.issues.length} problem(s), defaults used`, fix: `${KIT_NAME} config validate` };
        }
    },
};
/** The shared steps in install order. */
export const CORE_STEPS = [NODE_STEP, GIT_STEP, CLI_STEP, TEAM_STEP];
