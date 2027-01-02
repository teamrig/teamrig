import { resolveKitHome } from "../core/home.js";
import { callRefusalOf } from "../hooks/call-refusal.js";
import { carryFolder, hasCarried, HookCarry, joinCarried, PromptCarry } from "../hooks/hook-carry.js";
import { hooksIfRun, hostIdOf } from "./host.js";
import { writeReply } from "./hook-reply.js";
import { EXIT } from "./runtime.js";
/**
 * The longest a refusal's report may add to a hook's run. The AI CLI takes a hook's answer when its process ends, and
 * a refusing hook past its timeout (in Claude Code's hooks.json) is, on Claude Code, a non-blocking error, so the
 * refused call would run: past this the report is dropped and the hook returns, well inside that timeout on a slow host
 * too.
 */
export const REPORT_DEADLINE_MS = 2_500;
/** `work`, settled or dropped at `ms`, whichever comes first; it never rejects. */
async function withinDeadline(work, ms) {
    let timer;
    const deadline = new Promise((resolve) => {
        timer = setTimeout(resolve, ms);
    });
    try {
        await Promise.race([work.catch(() => undefined), deadline]);
    }
    finally {
        clearTimeout(timer);
    }
}
/** Loaded only once a hook refused, so a hook that passes, as nearly every call does, never loads the team's inbox code. */
async function reportByTeam(runtime, input, refusal) {
    const { reportRefusal } = await import("./hook-refusal-report.js");
    await reportRefusal(runtime, input, refusal);
}
/** `work`'s result, or undefined when it fails: a lost carried hint never breaks a hook (T5583). */
async function quietly(work) {
    try {
        return await work();
    }
    catch {
        return undefined;
    }
}
/**
 * The carry of a hook run on a host whose tool-end reply has no room for text (`toolEndText: 'next-prompt'`), read
 * from the hook's input; undefined on any other host, or when the input names no session.
 */
async function runCarryOf(runtime, readStdin) {
    const bridge = hooksIfRun(runtime);
    if (bridge?.toolEndText !== 'next-prompt') {
        return undefined;
    }
    const text = await quietly(readStdin);
    const event = text === undefined ? undefined : bridge.parse(text, runtime.hostEvent);
    if (event?.session === undefined) {
        return undefined;
    }
    const folder = carryFolder(resolveKitHome(runtime.env, runtime.userHome), hostIdOf(runtime));
    return { store: new HookCarry(runtime.files, folder, () => runtime.newId(), runtime.clock), session: event.session, on: event.name };
}
/**
 * After a prompt hook: text taken for its reply that no reply gave goes out alone when the hook passed with nothing to
 * say, else back to the store for the next prompt.
 */
async function settlePrompt(carry, taken, given, code) {
    if (taken.state === 'open' && code === EXIT.ok) {
        writeReply(given, 'prompt', undefined);
    }
    if (taken.state !== 'given') {
        await quietly(() => carry.store.keep(carry.session, taken.carried));
    }
}
/** Whether a command is one of the hooks an AI CLI runs (`hook <name>`). */
export function isHookCommand(command) {
    return command.startsWith('hook ');
}
/**
 * Runs a hook command and, once it replied with a refusal of a tool call (callRefusalOf), reports the first one
 * through `report`. The hook's replies reach this through `runtime.replied` (writeReply, hook-reply.ts), in the
 * core's terms, so no host's output format is read; the listener given replaces any outer one, so a hook run inside
 * another is reported once. The hook reads its stdin through a copy kept for the report. A report that fails, throws
 * or outlasts `deadlineMs` is dropped: the hook's answer and exit code stand either way.
 *
 * On a host whose tool-end reply has no room for text (`toolEndText: 'next-prompt'`, T5583), a tool-end or
 * tool-failed reply's context and notice are kept for the session, and a prompt hook's reply gives them first, once
 * (`runtime.carried`, hook-reply.ts). A run inside another prompt run leaves the take to the outer one. A run that
 * may not act once (`runtime.mayActOnce`) keeps none, so no text is kept twice.
 */
export async function runHook(command, args, runtime, report = reportByTeam, deadlineMs = REPORT_DEADLINE_MS) {
    let input;
    const readStdin = () => (input ??= runtime.readStdin());
    const carry = await runCarryOf(runtime, readStdin);
    const takes = carry?.on === 'prompt' && runtime.carried === undefined;
    const taken = takes ? await quietly(() => carry.store.take(carry.session)) : undefined;
    if (takes) {
        await quietly(() => carry.store.sweep());
    }
    const ownCarry = taken === undefined ? undefined : new PromptCarry(taken);
    const carried = ownCarry ?? runtime.carried;
    let refusal;
    let toolEnd;
    const replied = (on, reply) => {
        refusal ??= callRefusalOf(on, reply);
        if (carry !== undefined && (on === 'tool-end' || on === 'tool-failed')) {
            toolEnd = joinCarried(toolEnd, { context: reply.context, notice: reply.notice });
        }
    };
    const given = { ...runtime, readStdin, replied, carried };
    let code;
    try {
        code = await command(args, given);
    }
    finally {
        if (carry !== undefined && ownCarry !== undefined) {
            await settlePrompt(carry, ownCarry, given, code);
        }
        const kept = toolEnd;
        // Asked last, so a tool end with no text to keep stays with the run that answers it.
        if (carry !== undefined && hasCarried(kept) && runtime.mayActOnce()) {
            await quietly(() => carry.store.keep(carry.session, kept));
        }
    }
    const found = refusal;
    if (found !== undefined) {
        await withinDeadline(readStdin().then((text) => report(runtime, text, found)), deadlineMs);
    }
    return code;
}
