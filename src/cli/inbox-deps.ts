import type { TeamPaths } from '../core/home.ts';
import type { InboxDeps } from '../inbox/inbox.ts';
import { inboxMarkLogOf, InboxDir, JsonlMarkLog } from '../inbox/store.ts';
import { agedLogOf } from './aged-logs.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * A team's inbox stores on the runtime's files. Apart from the `inbox` command, so the hooks that read or post a line
 * (a tool's end, the wake, the meeting's) load the stores without the command's graph (T6807).
 */
export function inboxDepsOf(runtime: CliRuntime, paths: TeamPaths): InboxDeps {
  return {
    inboxes: new InboxDir(runtime.files, paths.inbox),
    marks: inboxMarkLogOf(runtime.files, paths.inboxMarks),
    shown: new JsonlMarkLog(agedLogOf(runtime, paths, 'inbox-shown')),
  };
}
