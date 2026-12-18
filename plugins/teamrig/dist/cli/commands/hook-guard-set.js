import { errorMessage } from "../../core/guards.js";
import { combinedGuardReply } from "../../hooks/guard-set.js";
import { refusalOf } from "../../ports/host/index.js";
import { EXIT } from "../runtime.js";
import { guardLoadOf } from "./hook-guard-load.js";
import { membersNamed } from "./hook-set-names.js";
import { readHookInput } from "./hook-input.js";
import { writeReply } from "../hook-reply.js";
const guardMember = (reply) => ({ reply, onThrow: 'refuse' });
const passMember = (reply) => ({ reply, onThrow: 'pass' });
/**
 * The hooks a set may name, each with its reply and failure mode. guard-runner.ts `SET_GUARDS` names the same
 * (hook-guard-set.test.ts holds the two equal), since the runner may import nothing.
 */
export function setMembersOf(deps) {
    return new Map([
        ['push-guard', guardMember(async (...call) => (await import("./hook-push-guard.js")).pushGuardReplyOf(...call))],
        ['package-guard', guardMember(async (...call) => (await import("./hook-package-guard.js")).packageGuardReplyOf(...call))],
        ['secret-guard', guardMember(async (...call) => (await import("./hook-secret-guard.js")).secretGuardReplyOf(...call))],
        ['db-write-guard', guardMember(async (...call) => (await import("./hook-db-write-guard.js")).dbWriteGuardReplyOf(...call))],
        ['exec-guard', guardMember(async (...call) => (await import("./hook-exec-guard.js")).execGuardReplyOf(...call))],
        [
            'pass-record-guard',
            guardMember(async (runtime, guard, event) => (await import("./hook-pass-record-guard.js")).passRecordGuardReplyOf(runtime, event, () => Promise.resolve(guard))),
        ],
        ['install-guard', guardMember(async (runtime, guard, event) => (await import("./hook-install-guard.js")).installGuardReplyOf(runtime, event, () => Promise.resolve(guard)))],
        ['service-role-guard', guardMember(async (...call) => (await import("./hook-service-role-guard.js")).serviceRoleGuardReplyOf(...call))],
        ['picker-guard', passMember(async (runtime, _guard, event) => (await import("./hook-picker-guard.js")).pickerGuardReplyOf(runtime, event))],
        ['readonly-allow', passMember(async (runtime, _guard, event) => (await import("./hook-readonly-allow.js")).readonlyAllowReplyOf(runtime, event))],
        ['route-allow', passMember(async (runtime, _guard, event) => (await import("./hook-route-allow.js")).routeAllowReplyOf(runtime, event, deps))],
        [
            'sandbox-writer',
            {
                reply: async (runtime, guard, event) => (await import("./hook-sandbox-writer.js")).sandboxWriterReplyOf(runtime, guard, event, deps),
                onThrow: 'refuse',
                stage: 'after',
                outside: async (runtime, event) => (await import("./hook-sandbox-writer.js")).sandboxBootstrapReplyOf(runtime, event, deps),
            },
        ],
    ]);
}
/**
 * One member's answer: what it replied, or why it could not, a throw caught so the other members still answer. A
 * `pass` member's throw is no answer.
 */
async function answerOf(name, member, reply) {
    try {
        return { guard: name, kind: 'replied', reply: await reply() };
    }
    catch (error) {
        if (member.onThrow === 'pass') {
            return { guard: name, kind: 'replied', reply: undefined };
        }
        return { guard: name, kind: 'failed', cause: errorMessage(error).split(/\r?\n/u, 1)[0] ?? '' };
    }
}
/**
 * PreToolUse on the tools the named members watch: runs them on the one call and prints their combined reply. Outside
 * a team's projects only the members with an `outside` reply answer, so a set of guards alone prints nothing there, as
 * each guard's own hook does; for input that is no hook payload it prints nothing.
 */
export function guardSet(deps) {
    return guardSetOf(setMembersOf(deps));
}
/** The set over the given members, for a spec of a member's failure mode; `guardSet` gives it the shipped ones. */
export function guardSetOf(members) {
    return async (args, runtime) => {
        const named = membersNamed(args, members, 'guard');
        const { event } = await readHookInput(runtime);
        if (event === undefined) {
            return EXIT.ok;
        }
        const guard = await guardLoadOf(event.cwd, runtime);
        if (guard === undefined) {
            const outside = named.flatMap(([name, member]) => {
                const reply = member.outside;
                return reply === undefined ? [] : [answerOf(name, member, () => reply(runtime, event))];
            });
            writeReply(runtime, 'tool-start', combinedGuardReply(await Promise.all(outside)));
            return EXIT.ok;
        }
        const answersOf = (stage) => Promise.all(named.filter(([, member]) => member.stage === stage).map(([name, member]) => answerOf(name, member, () => member.reply(runtime, guard, event))));
        const first = await answersOf(undefined);
        const refused = refusalOf(combinedGuardReply(first)?.verdict) !== undefined;
        const after = refused ? [] : await answersOf('after');
        writeReply(runtime, 'tool-start', combinedGuardReply([...first, ...after]));
        return EXIT.ok;
    };
}
