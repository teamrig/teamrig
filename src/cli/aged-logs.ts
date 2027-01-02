import { ACT_LOG_AGE } from '../acts/act-log.ts';
import { DEFAULT_LOCK } from '../config/defaults.ts';
import { AgedLogFile, BY_AGE, byAge, HOOK_LOG_AGE, STATE_LOG_AGE, supersededBefore, type AgePolicy, type AgeRule, type RecordKey } from '../core/aged-log.ts';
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
 * The team's logs whose writes move their old records to the state archive: the hooks', the act log, the wake and
 * idle-pass logs, and the inbox read marks (T4689).
 */
export const AGED_LOGS = [...HOOK_LOGS, 'acts', 'wakes', 'idle-pass', 'inbox-marks'] as const;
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
  | 'inboxMarks'
  | 'inboxMarksLock'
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

/**
 * The key of a read mark (inbox/marks.ts): its area and host session, or none. Every reader takes an area's newest
 * mark, a tab's newest, or the set of areas a tab marked (soleAreaOf, security condition C1), and the newest of each
 * pair keeps all three; a mark whose session is neither a string nor null has no key and stays.
 */
export const readMarkKey: RecordKey = (record) => {
  const area = stringField(record, 'area');
  const hostSession = markHostSessionOf(record);
  return area === undefined || (hostSession !== null && typeof hostSession !== 'string') ? undefined : JSON.stringify([area, hostSession]);
};

/**
 * inbox-marks' rule: no mark ages out, as a tab's areas and an area's last read count at any age; only an old mark a
 * newer old one of its area and tab supersedes moves (T4689).
 */
const READ_MARKS: AgeRule = supersededBefore(readMarkKey, 'area and session');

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
    case 'inbox-marks':
      return { live: paths.inboxMarks, lock: paths.inboxMarksLock, policy: STATE_LOG_AGE, rule: READ_MARKS };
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
