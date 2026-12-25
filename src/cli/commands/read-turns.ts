import { SecretScanner } from '../../core/secrets.ts';
import { turnsBody, type HourEntries } from '../../interface/index.ts';
import type { HourFile } from '../../turn-log/store.ts';
import { UsageError } from '../args.ts';
import { stampsOf, type DocumentSource, type ReadScope } from './read-source.ts';
import { keptTurnLogOf } from './read-turn-log.ts';

/**
 * `turns`: the lines of the one conversation `--turns-of` names, inside the hours the turn log is kept
 * (`turnLog.keepHours`). It reads the config and that session's hour files, never the register. The page asked is no
 * part of the revision, as in `tasks`: a reader paging back through a talk that goes on sees it moved between pages.
 * A session or a conversation the log holds nothing of is answered empty, since a run answers every document asked
 * or none.
 */
export function turnsSource(scope: ReadScope): DocumentSource {
  const { runtime, kit, config, turnsOf } = scope;
  const kept = keptTurnLogOf(scope, 'turns');
  if (turnsOf === null) {
    throw new UsageError('turns is one conversation\'s: name it with --turns-of <session>/<conversation id>');
  }
  const { session, conversation } = turnsOf;
  // The session is matched against the log's own folders first, so no text typed is ever joined into a path.
  const hourFilesOf = async (sessions: readonly string[], since: number): Promise<readonly HourFile[]> =>
    sessions.includes(session) ? kept.hourFiles(session, since) : [];
  return {
    async parts() {
      const sessions = await kept.sessions();
      const files = await hourFilesOf(sessions, kept.since());
      return {
        document: 'turns',
        args: [
          ['team', kit.paths.team],
          ['session', session],
          ['conversation', conversation],
          ['log', kept.missing(sessions)],
        ],
        stamps: [
          ...(await stampsOf(runtime, [kit.load.path])),
          files.map(({ hour }) => hour).join(','),
          ...(await stampsOf(runtime, files.map(({ path }) => path))),
        ],
      };
    },
    async build() {
      const since = kept.since();
      const sessions = await kept.sessions();
      const hours: HourEntries[] = [];
      for (const file of await hourFilesOf(sessions, since)) {
        hours.push({ hour: file.hour, entries: await kept.log.entries(file, since) });
      }
      const body = turnsBody({
        session,
        conversation,
        keepHours: config.turnLog.keepHours,
        hours,
        page: scope.page,
        missing: kept.missing(sessions),
        shapes: new SecretScanner(config.register.secretPatterns),
      });
      return { body, problems: [] };
    },
  };
}
