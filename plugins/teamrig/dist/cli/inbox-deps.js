import { inboxMarkLogOf, InboxDir, JsonlMarkLog } from "../inbox/store.js";
import { agedLogOf } from "./aged-logs.js";
/**
 * A team's inbox stores on the runtime's files. Apart from the `inbox` command, so the hooks that read or post a line
 * (a tool's end, the wake, the meeting's) load the stores without the command's graph (T6807).
 */
export function inboxDepsOf(runtime, paths) {
    return {
        inboxes: new InboxDir(runtime.files, paths.inbox),
        marks: inboxMarkLogOf(runtime.files, paths.inboxMarks),
        shown: new JsonlMarkLog(agedLogOf(runtime, paths, 'inbox-shown')),
    };
}
