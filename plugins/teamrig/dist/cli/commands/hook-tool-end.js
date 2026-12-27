import { noPositionals } from "../args.js";
import { EXIT } from "../runtime.js";
import { deliverAskedLines } from "./hook-asked-lines.js";
import { readHookInput } from "./hook-input.js";
import { writeReply } from "../hook-reply.js";
import { trackRestore } from "./hook-restore-track.js";
import { recordTabNeed } from "./hook-tab-need.js";
import { tabStatusTitleOf } from "./hook-tab-status.js";
/**
 * PostToolUse and PostToolUseFailure, every tool: the tab's title (`hook tab-status`), the session's restore entry
 * (`hook restore-track`) and, once a wake ask waits for the session, its new inbox lines (hook-asked-lines.ts), from
 * one process, since a tool's end is the most frequent hook event. The entry is written at most every few minutes
 * (`TOOL_END_WRITE_MS`), so through a long turn it shows the session's hooks still run. The lines come last, once
 * nothing else is left to wait on, since a run the host cuts must not have recorded lines it never printed (#4003). It
 * answers once, with the tab's title and the lines, or prints nothing, and on any error exits 0: it never holds up a
 * turn.
 */
export async function toolEnd(args, runtime) {
    noPositionals(args);
    const { event } = await readHookInput(runtime);
    if (event === undefined) {
        return EXIT.ok;
    }
    const [tabTitle] = await Promise.all([
        tabStatusTitleOf(runtime, event).catch(() => undefined),
        trackRestore(event, runtime).catch(() => undefined),
        recordTabNeed(runtime, event).catch(() => undefined),
    ]);
    let replied = false;
    const reply = (context) => {
        replied = true;
        writeReply(runtime, event.name === 'tool-failed' ? 'tool-failed' : 'tool-end', { tabTitle, context });
    };
    await deliverAskedLines(runtime, event, reply).catch(() => undefined);
    if (!replied) {
        reply();
    }
    return EXIT.ok;
}
