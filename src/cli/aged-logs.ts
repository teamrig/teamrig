import { ACT_LOG_AGE } from '../acts/act-log.ts';
import { DEFAULT_LOCK } from '../config/defaults.ts';
import { AgedLogFile, BY_AGE, byAge, HOOK_LOG_AGE, STATE_LOG_AGE, type AgePolicy, type AgeRule, type RecordKey } from '../core/aged-log.ts';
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
const HOOK_LOGS = ['inbox-shown', 'bind-hints', 'prompt-answers', 'hand-trace'] as const;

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
  | 'handTraceLog'
  | 'handTraceLock'
  | 'acts'
  | 'actsLock'
  | 'wakeLog'
  | 'wakeLogLock'
  | 'idlePassLog'
  | 'idlePassLogLock'
>;

/**
 * Where an aged log lives, the lock every write of it takes, how long it keeps a record in place, and the rule that
 * picks what an archive run moves.
 */
export interface AgedLogSpec {
  readonly live: string;
  readonly lock: string;
  readonly policy: AgePolicy;
  readonly rule: AgeRule;
}

/**
 * The key inbox/shown.ts takes a shown mark's newest by: its inbox and host session. A mark naming no session
 * is no key's, so it stays until it ages out; `lastShownOf` (newest on an inbox, any session) still finds its own.
 */
export const shownMarkKey: RecordKey = (record) => {
  const area = stringField(record, 'area');
  const hostSession = markHostSessionOf(record);
  return area === undefined || typeof hostSession !== 'string' ? undefined : JSON.stringify([area, hostSession]);
};

/** inbox-shown's rule: by age, and each mark a newer one of its inbox and session supersedes. */
const SHOWN_MARKS: AgeRule = byAge(shownMarkKey);

export function agedLogSpec(paths: AgedLogTeamPaths, log: AgedLog): AgedLogSpec {
  switch (log) {
    case 'inbox-shown':
      return { live: paths.inboxShown, lock: paths.inboxShownLock, policy: HOOK_LOG_AGE, rule: SHOWN_MARKS };
    case 'bind-hints':
      return { live: paths.bindHints, lock: paths.bindHintsLock, policy: HOOK_LOG_AGE, rule: BY_AGE };
    case 'prompt-answers':
      return { live: paths.promptAnswers, lock: paths.promptAnswersLock, policy: HOOK_LOG_AGE, rule: BY_AGE };
    case 'hand-trace':
      return { live: paths.handTraceLog, lock: paths.handTraceLock, policy: HOOK_LOG_AGE, rule: BY_AGE };
    case 'acts':
      return { live: paths.acts, lock: paths.actsLock, policy: ACT_LOG_AGE, rule: BY_AGE };
    case 'wakes':
      return { live: paths.wakeLog, lock: paths.wakeLogLock, policy: STATE_LOG_AGE, rule: BY_AGE };
    case 'idle-pass':
      return { live: paths.idlePassLog, lock: paths.idlePassLogLock, policy: STATE_LOG_AGE, rule: BY_AGE };
  }
}

/**
 * An aged log, locked on every write and archived by age (core/aged-log.ts, T336); inbox-shown also archives each
 * mark a newer one for its inbox and session supersedes, one per prompt that showed lines, once the newer one is a day
 * old. Its lock keeps the default timings, not the team's `lock`: the session-start hook writes bind-hints and a run
 * logs its act when no config loads, and every writer of one lock must agree on when a held lock is stale.
 */
export function agedLogOf(runtime: CliRuntime, paths: AgedLogTeamPaths, log: AgedLog): AgedLogFile {
  const { files, clock } = runtime;
  const { live, lock, policy, rule } = agedLogSpec(paths, log);
  return new AgedLogFile({ files, clock, mutex: fileLockOf(runtime, lock, DEFAULT_LOCK) }, { live, archive: paths.archive, name: log }, policy, rule);
}
