import { SecretScanner } from '../../core/secrets.ts';
import { conversationsBody } from '../../interface/index.ts';
import { layoutPaths } from '../../register/layout.ts';
import { workMarksOf } from '../../register/work-marks.ts';
import type { TurnLogEntry } from '../../turn-log/entry.ts';
import { eventsSinceOf, stampsOf, type DocumentSource, type ReadScope } from './read-source.ts';
import { keptTurnLogOf } from './read-turn-log.ts';

/**
 * `conversations`: each session's conversations in the hours the turn log is kept (`turnLog.keepHours`), with how each
 * opened and the tasks it worked; `--owner` keeps one session's. It reads the config, the turn log's files of those
 * hours, and the register's snapshot and events, the archive too when the hours reach past the working set. Its
 * revision covers those files by their stamps, never the clock: `validUntil` tells a reader when a line leaves the
 * kept hours. With the log off it serves none, whatever an earlier setting left on the disk.
 */
export function conversationsSource(scope: ReadScope): DocumentSource {
  const { runtime, kit, config, owner } = scope;
  const kept = keptTurnLogOf(scope, 'conversations');
  const layout = layoutPaths(kit.paths.events);
  const isServed = (session: string): boolean => owner === null || session === owner;
  return {
    async parts() {
      const since = kept.since();
      const stamps: (string | null)[] = [
        ...(await stampsOf(runtime, [kit.load.path, layout.snapshot, layout.tail])),
        // A segment is written once and counts by name, as in `tasks`.
        (await runtime.files.list(layout.archive)).join(','),
      ];
      const sessions = await kept.sessions();
      for (const session of sessions.filter(isServed)) {
        const hours = await kept.hourFiles(session, since);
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
      const since = kept.since();
      const logged = await kept.sessions();
      const sessions = new Map<string, readonly TurnLogEntry[]>();
      for (const session of logged.filter(isServed)) {
        const entries: TurnLogEntry[] = [];
        for (const file of await kept.hourFiles(session, since)) {
          entries.push(...(await kept.log.entries(file, since)).map(({ entry }) => entry));
        }
        sessions.set(session, entries);
      }
      const register = await eventsSinceOf(runtime, kit.paths, layout, since);
      const body = conversationsBody({
        keepHours: config.turnLog.keepHours,
        sessions,
        marks: workMarksOf(register.events, since, register.atStart),
        missing: kept.missing(logged),
        shapes: new SecretScanner(config.register.secretPatterns),
      });
      return { body, problems: register.problems };
    },
  };
}
