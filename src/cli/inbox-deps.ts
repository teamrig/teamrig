import type { TeamPaths } from '../core/home.ts';
import { PlainLogFile } from '../core/log-file.ts';
import type { InboxDeps } from '../inbox/inbox.ts';
import { InboxDir, JsonlMarkLog } from '../inbox/store.ts';
import { hookLogOf } from './hook-logs.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * A team's inbox stores: the inbox files, the read marks and the shown marks the reminder hook keeps. Its own module,
 * apart from the inbox command, so a hook that only reads a mark loads these stores and not the command's graph (T6351).
 */
export function inboxDepsOf(runtime: CliRuntime, paths: TeamPaths): InboxDeps {
  return {
    inboxes: new InboxDir(runtime.files, paths.inbox),
    marks: new JsonlMarkLog(new PlainLogFile(runtime.files, paths.inboxMarks)),
    shown: new JsonlMarkLog(hookLogOf(runtime, paths, 'inbox-shown')),
  };
}
