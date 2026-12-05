import { DEFAULT_LOCK } from '../config/defaults.ts';
import { AgedLogFile, type RecordKey } from '../core/aged-log.ts';
import { stringField } from '../core/guards.ts';
import type { TeamPaths } from '../core/home.ts';
import { markHostSessionOf } from '../inbox/marks.ts';
import type { CliRuntime } from './runtime.ts';
import { fileLockOf } from './file-locks.ts';

/**
 * The hooks' aged logs: what they showed each Claude Code session, so each inbox line or hint is shown once
 * (inbox-shown, bind-hints), how the prompt refusal answered each prompt (prompt-answers), and each mod hand's tick
 * that threw or stalled (hand-trace, #1818).
 */
export const HOOK_LOGS = ['inbox-shown', 'bind-hints', 'prompt-answers', 'hand-trace'] as const;
export type HookLog = (typeof HOOK_LOGS)[number];

function filesOf(paths: TeamPaths, log: HookLog): { readonly live: string; readonly lock: string } {
  switch (log) {
    case 'inbox-shown':
      return { live: paths.inboxShown, lock: paths.inboxShownLock };
    case 'bind-hints':
      return { live: paths.bindHints, lock: paths.bindHintsLock };
    case 'prompt-answers':
      return { live: paths.promptAnswers, lock: paths.promptAnswersLock };
    case 'hand-trace':
      return { live: paths.handTraceLog, lock: paths.handTraceLock };
  }
}

/**
 * The key inbox/shown.ts takes a shown mark's newest by: its inbox and host session. A mark naming no session
 * is no key's, so it stays until it ages out; `lastShownOf` (newest on an inbox, any session) still finds its own.
 */
const shownMarkKey: RecordKey = (record) => {
  const area = stringField(record, 'area');
  const hostSession = markHostSessionOf(record);
  return area === undefined || typeof hostSession !== 'string' ? undefined : JSON.stringify([area, hostSession]);
};

/**
 * A hook's log, locked on every write and archived by age (core/aged-log.ts, T336); inbox-shown also archives each
 * mark a newer one for its inbox and session supersedes, one per prompt that showed lines. Its lock keeps the default
 * timings, not the team's `lock`: the session-start hook writes bind-hints when no config loads, and every writer
 * of one lock must agree on when a held lock is stale.
 */
export function hookLogOf(runtime: CliRuntime, paths: TeamPaths, log: HookLog): AgedLogFile {
  const { files, clock } = runtime;
  const { live, lock } = filesOf(paths, log);
  const keyOf = log === 'inbox-shown' ? shownMarkKey : undefined;
  return new AgedLogFile({ files, clock, mutex: fileLockOf(runtime, lock, DEFAULT_LOCK) }, { live, archive: paths.archive, name: log }, undefined, keyOf);
}
