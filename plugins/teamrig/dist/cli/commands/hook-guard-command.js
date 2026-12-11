import { noPositionals } from "../args.js";
import { writeReply } from "../hook-reply.js";
import { EXIT } from "../runtime.js";
import { guardLoadOf, hookTeam } from "./hook-guard-load.js";
import { readHookInput } from "./hook-input.js";
/**
 * The hook of a guard that reads the team's config load: outside a team's projects, or for input that is no hook
 * payload, it prints nothing.
 */
export function guardHook(replyOf) {
    return async (args, runtime) => {
        noPositionals(args);
        const { event } = await readHookInput(runtime);
        const guard = await guardLoadOf(event?.cwd, runtime);
        if (guard === undefined || event === undefined) {
            return EXIT.ok;
        }
        writeReply(runtime, 'tool-start', await replyOf(runtime, guard, event));
        return EXIT.ok;
    };
}
/**
 * The hook of a guard that only needs the call to come from a team's projects, never its config load, so a broken or
 * missing config is no way around it; elsewhere, or for input that is no hook payload, it prints nothing.
 */
export function teamGuardHook(replyOf) {
    return async (args, runtime) => {
        noPositionals(args);
        const { event } = await readHookInput(runtime);
        if (event === undefined || (await hookTeam(event.cwd, runtime)).kind === 'none') {
            return EXIT.ok;
        }
        writeReply(runtime, 'tool-start', await replyOf(runtime, event));
        return EXIT.ok;
    };
}
