import { MS_PER_HOUR } from '../../core/time.ts';
import type { DocumentName, NoTurnsReason } from '../../interface/index.ts';
import { TurnLog, type HourFile } from '../../turn-log/store.ts';
import { UsageError } from '../args.ts';
import type { ReadScope } from './read-source.ts';

/** The asking team's own turn log, as the documents served from it read it. */
export interface KeptTurnLog {
  readonly log: TurnLog;
  /**
   * The moment the kept hours open now (epoch ms). A follower keeps one source for hours, so a source asks it at each
   * read and never holds it.
   */
  since(): number;
  /** The sessions with a folder in the log; none with the log off, whatever an earlier setting left on the disk. */
  sessions(): Promise<readonly string[]>;
  /** The session's hour files that hold any of the kept hours, oldest first; none with the log off. */
  hourFiles(session: string, since: number): Promise<readonly HourFile[]>;
  /** Why the log holds nothing to read at all, given its `sessions`; null when it has a session's folder. */
  missing(sessions: readonly string[]): NoTurnsReason | null;
}

/**
 * The turn log `document` is served from. It holds people's own words, so it is the asking team's alone: a team above
 * is refused, as `inbox` refuses it.
 */
export function keptTurnLogOf({ runtime, kit, config, own }: ReadScope, document: DocumentName): KeptTurnLog {
  if (kit.paths.team !== own) {
    throw new UsageError(`${document} serves people's own words, to their own team alone (${own}): ask for it without --team`);
  }
  const { enabled, keepHours } = config.turnLog;
  const log = new TurnLog(runtime.files, kit.paths.turnLog);
  return {
    log,
    since: () => runtime.clock.now() - keepHours * MS_PER_HOUR,
    sessions: async () => (enabled ? log.sessions() : []),
    hourFiles: async (session, since) => (enabled ? log.hourFiles(session, since) : []),
    missing: (sessions) => {
      if (!enabled) {
        return 'log-off';
      }
      return sessions.length === 0 ? 'no-log' : null;
    },
  };
}
