import { errorMessage } from "../core/guards.js";
import { findProgram } from "../core/path-search.js";
/**
 * The oldest Node.js teamrig supports: package.json's `engines.node`. No older one is tested (the tests run
 * on Node.js 22 and 24); the built CLI may still start on one.
 */
export const MIN_NODE = { major: 22, minor: 18, patch: 0 };
/**
 * The oldest git teamrig runs on: the secret scan reads what a merge's resolution added with
 * `git log --diff-merges=remerge` (git 2.36), and every checkout read runs `git rev-parse --path-format` (git 2.31).
 * Below it each git read fails its own way, so the requirements check names it once, up front (#1566).
 */
export const MIN_GIT = { major: 2, minor: 36, patch: 0 };
/** `22.18`, `v22.19.0` or `2.1.300` as a version; undefined for anything else. */
export function parseVersion(text) {
    const match = /^v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(text.trim());
    return match === null ? undefined : { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3] ?? '0') };
}
export function versionText(version) {
    return `${version.major}.${version.minor}.${version.patch}`;
}
export function isOlder(version, minimum) {
    const order = version.major - minimum.major || version.minor - minimum.minor || version.patch - minimum.patch;
    return order < 0;
}
/** A version under its minimum as a problem; none when the version is unknown. */
function tooOld(running, minimum, problem) {
    return running === undefined || !isOlder(running, minimum) ? undefined : problem(versionText(running));
}
/**
 * The running AI CLI under its adapter's floor; none when no adapter names it, it declares no floor or it tells no
 * running version. A floor that is no version is the adapter's fault, so the check fails and says so.
 */
function hostTooOld(host, env) {
    const floor = host?.steps?.version;
    if (host === undefined || host.steps === undefined || floor === undefined) {
        return undefined;
    }
    const minimum = parseVersion(floor.minimum);
    if (minimum === undefined) {
        throw new Error(`${host.name}'s adapter names ${JSON.stringify(floor.minimum)} as its oldest version, which is no version`);
    }
    const update = host.steps.updateHost;
    return tooOld(parseVersion(floor.running(env) ?? ''), minimum, (running) => ({ kind: 'host-old', host: host.name, running, minimum: versionText(minimum), update }));
}
const CHECKS = [
    ['git', async (deps) => ((await findProgram('git', deps)) === undefined ? { kind: 'git-missing' } : tooOld(parseVersion((await deps.gitVersion()) ?? ''), MIN_GIT, (running) => ({ kind: 'git-old', running })))],
    ['the AI CLI', async (deps) => hostTooOld(deps.host(), deps.env)],
    ['Node.js', async (deps) => tooOld(parseVersion(deps.nodeVersion), MIN_NODE, (running) => ({ kind: 'node-old', running }))],
];
/**
 * What is missing or too old, each check on its own: one that throws is a `check-failed` problem and the
 * others still run. It reads variables and stats files on PATH; the only process it starts is `git version`, and
 * only when git is on PATH.
 */
export async function requirementProblems(deps) {
    const found = await Promise.all(CHECKS.map(async ([requirement, check]) => {
        try {
            return await check(deps);
        }
        catch (error) {
            return { kind: 'check-failed', requirement, reason: errorMessage(error) };
        }
    }));
    return found.filter((problem) => problem !== undefined);
}
export function requirementsCheck(deps) {
    return { problems: () => requirementProblems(deps) };
}
/**
 * The step that makes a fix reach teamrig: the AI CLI started teamrig's processes with the PATH it had, so a program
 * installed since is seen only after it restarts; with no AI CLI known, a new terminal reads the new PATH.
 */
function restartStep(host) {
    return host === undefined ? 'open a new terminal' : `restart ${host}`;
}
/** One plain line: what is wrong, then how to fix it. */
export function describeRequirement(problem, words) {
    const { command } = words;
    const restart = restartStep(words.host);
    switch (problem.kind) {
        case 'git-missing':
            return `git is not installed or not on PATH, and ${command} needs it: install it from git-scm.com, then ${restart}.`;
        case 'git-old':
            return `git ${problem.running} is older than ${command} needs (${versionText(MIN_GIT)} or later): install a newer git from git-scm.com, then ${restart}.`;
        case 'host-old':
            return `${problem.host} ${problem.running} is older than ${command} needs (${problem.minimum} or later): run ${problem.update}, then ${restartStep(problem.host)}.`;
        case 'node-old':
            return `Node.js ${problem.running} is older than ${command} supports (${versionText(MIN_NODE)} or later): install the current LTS from nodejs.org, then ${restart}.`;
        case 'check-failed':
            return `The ${command} check for ${problem.requirement} failed (${problem.reason}).`;
    }
}
