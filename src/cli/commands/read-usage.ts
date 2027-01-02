import { join } from 'node:path';
import { rollupFileName } from '../../budget/rollup-file.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { once } from '../../core/once.ts';
import { MS_PER_DAY } from '../../core/time.ts';
import { usageBody } from '../../interface/index.ts';
import { accountWeekOn } from '../account-teams.ts';
import { capped, NO_FOLDER, rangeDaysOf, usageCutsOf, weekRateOf } from '../budget-usage.ts';
import { stampsOf, type DocumentSource, type ReadScope } from './read-source.ts';

/** What the versioned document calls {@link NO_FOLDER}: a text it already serves, so a rename in the CLI leaves it. */
const SERVED_NO_FOLDER = 'no project';

/**
 * `usage`: where the W of `--range` went, from the team's daily rollups, cut by session, project folder and task at
 * once, as `teamrig budget --usage` shows each cut, so a view switches cuts with no second read. `--owner` keeps one
 * session's rows. Only the asked team is counted, as in `stats`.
 *
 * Its revision covers the team config (the project folders), the rollup folder's listing and each rollup file of the
 * range and the days before, and the account's meter log, which the week's rate is learned from. A rate read from the
 * stored week's estimate, while the meter log has too few readings to learn one, can lag the answer by a turn's W; a
 * reader that prices with it gets the next one on the next change of the files above. The clock moves the range at
 * the UTC day's end, which `validUntil` gives.
 */
export function usageSource(scope: ReadScope): DocumentSource {
  const { runtime, kit, config, roster, range, owner } = scope;
  const now = runtime.clock.now();
  const team = { team: kit.paths.team, config, paths: kit.paths, roster };
  const days = once(async () => rangeDaysOf(runtime, [team], range, now));
  const meterLog = once(async () => (await accountWeekOn(runtime, config.budget, kit.paths, now)).paths.meterLog);
  return {
    async parts() {
      const read = await days();
      const first = read[0] ?? '';
      const before = Array.from({ length: read.length }, (_, index) => new Date(Date.parse(first) - (read.length - index) * MS_PER_DAY).toISOString().slice(0, 10));
      const files = [...before, ...read].map((day) => join(kit.paths.rollup, rollupFileName(day)));
      return {
        document: 'usage',
        args: [
          ['team', kit.paths.team],
          ['owner', owner],
          ['range', range],
          ['first', first],
        ],
        stamps: [(await runtime.files.list(kit.paths.rollup)).join(','), ...(await stampsOf(runtime, [kit.load.path, ...files, await meterLog()]))],
      };
    },
    async build() {
      const read = await days();
      const cuts = await usageCutsOf(runtime, [team], read, owner === null ? undefined : { team: kit.paths.team, session: owner });
      const { first, last, days: count, rolledUp, previousRolledUp, ...rest } = cuts;
      // Each cut at most USAGE_ROWS_MAX rows and one folded rest, as budget --usage shows it, so the served rows stay bounded.
      const { sessions: allSessions, folders: allFolders, tasks: allTasks, ...table } = rest;
      const [sessions, folders, tasks] = [capped(allSessions), capped(allFolders), capped(allTasks)];
      const body = usageBody({
        table,
        first,
        last,
        days: count,
        rolledUp,
        previousRolledUp,
        wPerPct: await weekRateOf(runtime, team, count, now),
        sessions: sessions.rows,
        projects: folders.rows.map((row) => (row.group === NO_FOLDER ? { ...row, group: SERVED_NO_FOLDER } : row)),
        tasks: tasks.rows,
        other: { sessions: sessions.other, projects: folders.other, tasks: tasks.other },
        validUntil: (Math.floor(now / MS_PER_DAY) + 1) * MS_PER_DAY,
        shapes: new SecretScanner(config.register.secretPatterns),
      });
      return { body, problems: [] };
    },
  };
}
