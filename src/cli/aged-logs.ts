import { ACT_LOG_AGE } from '../acts/act-log.ts';
import { DEFAULT_LOCK } from '../config/defaults.ts';
import { AgedLogFile, HOOK_LOG_AGE, STATE_LOG_AGE, type AgePolicy } from '../core/aged-log.ts';
import type { TeamPaths } from '../core/home.ts';
import type { CliRuntime } from './runtime.ts';
import { fileLockOf } from './file-locks.ts';

/**
 * The hooks' aged logs: what they showed each Claude Code session, so each inbox line or hint is shown once
 * (inbox-shown, bind-hints), and how the prompt refusal answered each prompt (prompt-answers).
 */
const HOOK_LOGS = ['inbox-shown', 'bind-hints', 'prompt-answers'] as const;

/**
 * The team's logs whose writes move their old records to the state archive: the hooks', the act log, and the wake and
 * idle-pass logs (T4689).
 */
export const AGED_LOGS = [...HOOK_LOGS, 'acts', 'wakes', 'idle-pass'] as const;
export type AgedLog = (typeof AGED_LOGS)[number];

/** The team paths the aged logs live at. */
export type AgedLogTeamPaths = Pick<
  TeamPaths,
  | 'archive'
  | 'inboxShown'
  | 'inboxShownLock'
  | 'bindHints'
  | 'bindHintsLock'
  | 'promptAnswers'
  | 'promptAnswersLock'
  | 'acts'
  | 'actsLock'
  | 'wakeLog'
  | 'wakeLogLock'
  | 'idlePassLog'
  | 'idlePassLogLock'
>;

/** Where an aged log lives, the lock every write of it takes, and how long it keeps a record in place. */
export interface AgedLogSpec {
  readonly live: string;
  readonly lock: string;
  readonly policy: AgePolicy;
}

export function agedLogSpec(paths: AgedLogTeamPaths, log: AgedLog): AgedLogSpec {
  switch (log) {
    case 'inbox-shown':
      return { live: paths.inboxShown, lock: paths.inboxShownLock, policy: HOOK_LOG_AGE };
    case 'bind-hints':
      return { live: paths.bindHints, lock: paths.bindHintsLock, policy: HOOK_LOG_AGE };
    case 'prompt-answers':
      return { live: paths.promptAnswers, lock: paths.promptAnswersLock, policy: HOOK_LOG_AGE };
    case 'acts':
      return { live: paths.acts, lock: paths.actsLock, policy: ACT_LOG_AGE };
    case 'wakes':
      return { live: paths.wakeLog, lock: paths.wakeLogLock, policy: STATE_LOG_AGE };
    case 'idle-pass':
      return { live: paths.idlePassLog, lock: paths.idlePassLogLock, policy: STATE_LOG_AGE };
  }
}

/**
 * An aged log, locked on every write and archived by age (core/aged-log.ts, T336). Its lock keeps the default
 * timings, not the team's `lock`: the session-start hook writes bind-hints and a run logs its act when no config
 * loads, and every writer of one lock must agree on when a held lock is stale.
 */
export function agedLogOf(runtime: CliRuntime, paths: AgedLogTeamPaths, log: AgedLog): AgedLogFile {
  const { files, clock } = runtime;
  const { live, lock, policy } = agedLogSpec(paths, log);
  return new AgedLogFile({ files, clock, mutex: fileLockOf(runtime, lock, DEFAULT_LOCK) }, { live, archive: paths.archive, name: log }, policy);
}
