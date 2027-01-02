import { ENV } from "../core/home.js";
import { SecretScanner } from "../core/secrets.js";
import { ciRepeatIn, parseLocalWhy } from "../delivery/ci-repeats.js";
import { deliveryPlaces, teamPlace } from "../delivery/places.js";
import { LOCAL_WHY_MAX_LENGTH, LOCAL_WHY_REASONS } from "../delivery/process-request.js";
import { recordRefusalAlways } from "../delivery/recorded-step.js";
import { startedByGit } from "../delivery/starter-watch.js";
import { WaitLog } from "../delivery/wait-log.js";
import { UsageError } from "./args.js";
import { RefusedError } from "./runtime.js";
import { sameRepository } from "./ship-role-check.js";
/** `--local-why "<reason>: <text>"`: why a step runs here a check its repository's CI repeats. */
export const LOCAL_WHY_FLAG = 'local-why';
/**
 * `args` with the reason of `$TEAMRIG_LOCAL_WHY` as its `--local-why`, where the line gives none: `teamrig test` hands
 * its reason to the queue so, as its command is one shell line that would read the text's `%` and quotes. A detached
 * run takes none: it inherits its dispatcher's variables, which hold the reason of whichever step started that one.
 */
export function withLocalWhy(args, env) {
    const text = env[ENV.localWhy];
    if (text === undefined || args.flags.has(LOCAL_WHY_FLAG) || args.flags.has('detached-run')) {
        return args;
    }
    return { ...args, flags: new Map([...args.flags, [LOCAL_WHY_FLAG, text]]) };
}
/** `env` less `$TEAMRIG_LOCAL_WHY`, for a step's processes: the reason is that step's own, not one of what it starts. */
export function withoutLocalWhy(env) {
    return Object.fromEntries(Object.entries(env).filter(([name]) => name !== ENV.localWhy));
}
/** `--local-why`, read; undefined when not given. The usage error never prints the text, which no secret scan has read yet. */
export function localWhyOf(args) {
    const text = args.flags.get(LOCAL_WHY_FLAG);
    if (text === undefined) {
        return undefined;
    }
    const why = parseLocalWhy(text);
    if (why === undefined) {
        throw new UsageError(`--${LOCAL_WHY_FLAG} is "<reason>: <text>", the reason one of ${LOCAL_WHY_REASONS.join(', ')} and the text one line of 1 to ${LOCAL_WHY_MAX_LENGTH} characters`);
    }
    return why;
}
/** Refuses a reason that looks like it holds a secret, before anything writes or prints it. */
export function refuseSecretWhy(config, why) {
    const refusal = why === undefined ? undefined : new SecretScanner(config.register.secretPatterns).refusal(`--${LOCAL_WHY_FLAG}`, why.text);
    if (refusal !== undefined) {
        throw new RefusedError(refusal);
    }
}
/**
 * The CI check `step` repeats, of the repository its folder is in; undefined when it repeats none, or git cannot tell
 * the repository. Git is read only for a repository whose `ciRepeats` the step matches, so a team without the key pays nothing.
 */
function repeatedCheckOf(runtime, kit, config, step) {
    for (const [name, repo] of Object.entries(config.delivery.repos)) {
        const repeat = repo.ciRepeats === undefined ? undefined : ciRepeatIn(repo.ciRepeats, step.request.kind, step.words);
        if (repeat !== undefined && sameRepository(runtime.mergeGit, step.folder, teamPlace(kit.paths, repo.mainCheckout))) {
            return { repo: name, repeat };
        }
    }
    return undefined;
}
/** Whether a git command started this process, as a hook's checks: looked up once, the watch closed at once. */
async function gitStartedThis(runtime) {
    const watching = await runtime.starters.watch();
    try {
        return startedByGit(watching.starters);
    }
    finally {
        watching.close();
    }
}
function refusalText(what, { repo, repeat }) {
    const check = repeat.by === 'kind' ? `is a ${repeat.name} step` : `runs the package script ${repeat.name}`;
    return (`${what} ${check}, which CI runs on the change request of ${repo} (delivery.repos.${repo}.ciRepeats): ` +
        `push and read its checks, or say why it must run here: --${LOCAL_WHY_FLAG} "<${LOCAL_WHY_REASONS.join('|')}>: <text>"`);
}
/**
 * Refuses a step that runs here a check its repository's CI runs again (`delivery.repos.<name>.ciRepeats`, T8429),
 * before it joins the line, and records the refusal. A step with a reason goes on, its reason a claim kept in its
 * records that nothing reads as an approval; so does a git hook's, as a refusal there would block the commit or push.
 */
export async function refuseCiRepeat(runtime, kit, config, step, why) {
    if (why !== undefined) {
        return;
    }
    const repeated = repeatedCheckOf(runtime, kit, config, step);
    if (repeated === undefined || (await gitStartedThis(runtime))) {
        return;
    }
    const { session, what, request } = step;
    const { ledger } = deliveryPlaces(config.delivery, kit.paths);
    const waits = new WaitLog(runtime.clock, runtime.memory.freeMb());
    throw new RefusedError(await recordRefusalAlways(runtime, ledger, waits, { session, ...request, what, outcome: 'refused', reason: refusalText(what, repeated) }));
}
