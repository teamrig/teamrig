import { SecretScanner } from '../../core/secrets.ts';
import { MS_PER_HOUR } from '../../core/time.ts';
import { conversationsBody, type NoTurnsReason } from '../../interface/index.ts';
import { layoutPaths } from '../../register/layout.ts';
import { workMarksOf } from '../../register/work-marks.ts';
import type { TurnLogEntry } from '../../turn-log/entry.ts';
import { TurnLog } from '../../turn-log/store.ts';
import { eventsSinceOf, stampsOf, type DocumentSource, type ReadScope } from './read-source.ts';

/**
 * `conversations`: each session's conversations in the hours the turn log is kept (`turnLog.keepHours`), with how each
 * opened and the tasks it worked; `--owner` keeps one session's. It reads the config, the turn log's files of those
 * hours, and the register's snapshot and events, the archive too when the hours reach past the working set. Its
 * revision covers those files by their stamps, never the clock: `validUntil` tells a reader when a line leaves the
 * kept hours. With the log off it serves none, whatever an earlier setting left on the disk.
 */
export function conversationsSource(scope: ReadScope): DocumentSource {
  const { runtime, kit, config, owner } = scope;
  const { enabled, keepHours } = config.turnLog;
  const since = runtime.clock.now() - keepHours * MS_PER_HOUR;
  const log = new TurnLog(runtime.files, kit.paths.turnLog);
  const layout = layoutPaths(kit.paths.events);
  const sessionsKept = async (): Promise<readonly string[]> => (enabled ? log.sessions() : []);
  const isServed = (session: string): boolean => owner === null || session === owner;
  return {
    async parts() {
      const stamps: (string | null)[] = [
        ...(await stampsOf(runtime, [kit.load.path, layout.snapshot, layout.tail])),
        // A segment is written once and counts by name, as in `tasks`.
        (await runtime.files.list(layout.archive)).join(','),
      ];
      const sessions = await sessionsKept();
      for (const session of sessions.filter(isServed)) {
        const hours = await log.hourFiles(session, since);
        stamps.push(`${session}:${hours.map(({ hour }) => hour).join(',')}`, ...(await stampsOf(runtime, hours.map(({ path }) => path))));
      }
      return {
        document: 'conversations',
        args: [
          ['team', kit.paths.team],
          ['owner', owner],
          // With no folder at all the answer names another reason than with none of the owner's.
          ['log', sessions.length > 0 ? 'kept' : null],
        ],
        stamps,
      };
    },
    async build() {
      const kept = await sessionsKept();
      const sessions = new Map<string, readonly TurnLogEntry[]>();
      for (const session of kept.filter(isServed)) {
        const entries: TurnLogEntry[] = [];
        for (const file of await log.hourFiles(session, since)) {
          entries.push(...(await log.entries(file, since)).map(({ entry }) => entry));
        }
        sessions.set(session, entries);
      }
      const register = await eventsSinceOf(runtime, kit.paths, layout, since);
      const body = conversationsBody({
        keepHours,
        sessions,
        marks: workMarksOf(register.events, since, register.atStart),
        missing: missingOf(enabled, kept),
        shapes: new SecretScanner(config.register.secretPatterns),
      });
      return { body, problems: register.problems };
    },
  };
}

/** Why the log holds nothing to read at all; null when it has a session's folder. */
function missingOf(enabled: boolean, kept: readonly string[]): NoTurnsReason | null {
  if (!enabled) {
    return 'log-off';
  }
  return kept.length === 0 ? 'no-log' : null;
}
