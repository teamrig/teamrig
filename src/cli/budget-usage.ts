import { formatW } from '../budget/format.ts';
import { modelWeightOf } from '../budget/weights.ts';
import { rollupDayOf, type TeamDayRollup, type UseRow } from '../budget/rollup-file.ts';
import { groupUse, taskUse, useTable, weighedDays, type GroupUse, type SessionPart, type SessionUse, type TaskSpan, type UseFilter, type UseTable } from '../budget/use-table.ts';
import { ownLaunchOf } from '../config/launch.ts';
import { formatAddress } from '../core/address.ts';
import { homeRelative } from '../core/paths.ts';
import { formatUtcDay, MS_PER_DAY } from '../core/time.ts';
import { STATS_RANGE_DAYS, type StatsRange } from '../register/stats.ts';
import { UsageError, type ParsedArgs } from './args.ts';
import { ownRegister } from './commands/register.ts';
import { rangeOf } from './commands/stats.ts';
import { callerOf } from './inputs.ts';
import { sessionIdOf } from './kit.ts';
import { rollUp, type RolledTeam } from './roll-up.ts';
import { EXIT, type CliRuntime, type ExitCode } from './runtime.ts';
import { rolledDays } from './stats-use.ts';
import { readWPerPct } from './stored-week.ts';

/**
 * `teamrig budget --usage --by session|folder|task` (#3114): where the W of a range of days went, from the daily
 * rollups, against the same number of days before: per session, per project folder or per task. A range of up to a
 * week prices each row in percent of one account's week; a longer one gives each row's share of the range, as a
 * week's percent says little there. Read-only: it reads the rollup files and the week's rate, never a transcript.
 */

/** The cuts `--by` takes. */
export const USAGE_CUTS = ['session', 'folder', 'task'] as const;
export type UsageCut = (typeof USAGE_CUTS)[number];

/** What the `folder` cut was called before (#4023): refused with its new name, never taken as an alias. */
const RENAMED_CUT = 'project';

/** The longest range whose rows are priced in percent of the account's week. */
const WEEK_PRICED_DAYS = 7;

const SECONDS_PER_MINUTE = 60;

/** The most rows a cut lists; the rest fold into its one `other` row, so the table, lines and JSON alike, stays bounded. */
export const USAGE_ROWS_MAX = 20;

/** The rows a cut folded past `USAGE_ROWS_MAX`: how many, and their W and active time summed. */
export interface UsageOther {
  readonly rows: number;
  readonly w: number;
  readonly seconds: number;
}

/** `budget --usage --json`: the table with its span, its rows under the cut's own key. */
export interface UsageJson extends Omit<UseTable, 'sessions'> {
  /** The rows past `USAGE_ROWS_MAX`, folded; null when the cut has no more. */
  readonly other: UsageOther | null;
  readonly by: UsageCut;
  readonly first: string;
  readonly last: string;
  readonly days: number;
  readonly rolledUp: number;
  readonly previousRolledUp: number;
  /** W per percent of the account's week, on a range of up to a week; null on a longer one or while no rate is known. */
  readonly wPerPct: number | null;
  readonly sessions?: readonly SessionUse[];
  readonly folders?: readonly GroupUse[];
  readonly tasks?: readonly TaskSpan[];
}

/** `budget [<id|name>] --usage --by <cut> [--range <range>] [--tree] [--json]`. */
export async function budgetUsage(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const other = [...['day', 'task'].filter((flag) => args.flags.has(flag)), ...['loops', 'burn', 'misses', 'all'].filter((flag) => args.switches.has(flag))];
  if (other.length > 0) {
    throw new UsageError(`--usage is a table of its own: give no --${other.join(', --')} with it`);
  }
  const by = cutOf(args.flags.get('by'));
  const range = rangeOf(args.flags.get('range'));
  const [target, extra] = args.positionals;
  if (extra !== undefined) {
    throw new UsageError(`unexpected "${extra}"`);
  }
  const tree = args.switches.has('tree');
  if (tree && target !== undefined) {
    throw new UsageError('--tree reads every team under yours: give no session with it');
  }
  const rolled = tree ? await rollUp(runtime, callerOf(args.flags, runtime.env)) : await ownRegister(runtime);
  const { own } = rolled;
  const filter: UseFilter | undefined = target === undefined ? undefined : { team: own.team, session: sessionIdOf(own.roster, target) };
  const now = runtime.clock.now();
  const days = await rangeDaysOf(runtime, rolled.teams, range, now);
  const cuts = await usageCutsOf(runtime, rolled.teams, days, filter);
  const usage = usageJsonOf(cuts, by, await weekRateOf(runtime, own, days.length, now));
  (args.switches.has('json') ? [JSON.stringify(usage, null, 2)] : usageLines(usage, tree)).forEach((line) => runtime.out.stdout(line));
  return EXIT.ok;
}

/**
 * The closed UTC days of `range`, through yesterday, oldest first, as the rollups are kept by UTC day; `all` starts at
 * the oldest day any of the teams has a rollup of. Today is left out: it has no rollup until it closes, and a range
 * holding it would set one day fewer against the span before, so every trend would read about a day's share low.
 */
export async function rangeDaysOf(runtime: CliRuntime, teams: readonly Pick<RolledTeam, 'paths'>[], range: StatsRange, now: number): Promise<string[]> {
  const yesterday = formatUtcDay(new Date(now - MS_PER_DAY));
  return range === 'all' ? daysFrom((await oldestRollup(runtime, teams)) ?? yesterday, yesterday) : lastDays(yesterday, STATS_RANGE_DAYS[range]);
}

/** W per percent of the account's week as `budget` reads it, for a range of up to a week; null past that or while none is known. */
export async function weekRateOf(runtime: CliRuntime, { paths, config }: Pick<RolledTeam, 'paths' | 'config'>, days: number, now: number): Promise<number | null> {
  return days <= WEEK_PRICED_DAYS ? ((await readWPerPct(runtime, paths, config, now)) ?? null) : null;
}

/** The flags only `--usage` reads, refused on a `budget` run without it. */
export function usageOnlyFlags(args: ParsedArgs): void {
  for (const flag of ['by', 'range'] as const) {
    if (args.flags.has(flag)) {
      throw new UsageError(`--${flag} cuts the usage table: add --usage`);
    }
  }
  for (const flag of ['json', 'tree'] as const) {
    if (args.switches.has(flag)) {
      throw new UsageError(`--${flag} is a --usage switch: add --usage --by session, folder or task`);
    }
  }
}

function cutOf(value: string | undefined): UsageCut {
  if (value === undefined) {
    throw new UsageError('--usage needs --by session, folder or task');
  }
  if (value === RENAMED_CUT) {
    throw new UsageError(`--by ${RENAMED_CUT} is now --by folder`);
  }
  const cut = USAGE_CUTS.find((each) => each === value);
  if (cut === undefined) {
    throw new UsageError(`--by takes ${USAGE_CUTS.join(', ')}, not ${value}`);
  }
  return cut;
}

/** The `count` UTC days before `first`, oldest first. */
function daysBefore(first: string, count: number): string[] {
  const start = Date.parse(`${first}T00:00:00.000Z`);
  return Array.from({ length: count }, (_, index) => new Date(start - (count - index) * MS_PER_DAY).toISOString().slice(0, 10));
}

/** The last `count` days through `last`, oldest first. */
function lastDays(last: string, count: number): string[] {
  return [...daysBefore(last, count - 1), last];
}

/** The days from `first` through `last`, oldest first; `last` alone when `first` is later. */
function daysFrom(first: string, last: string): string[] {
  const span = Math.round((Date.parse(`${last}T00:00:00.000Z`) - Date.parse(`${first}T00:00:00.000Z`)) / MS_PER_DAY);
  return lastDays(last, Math.max(0, span) + 1);
}

/** The oldest day any of the teams has a rollup file of, for `--range all`. */
async function oldestRollup(runtime: CliRuntime, teams: readonly Pick<RolledTeam, 'paths'>[]): Promise<string | undefined> {
  const days: string[] = [];
  for (const team of teams) {
    for (const name of await runtime.files.list(team.paths.rollup)) {
      const day = rollupDayOf(name);
      if (day !== undefined) {
        days.push(day);
      }
    }
  }
  return days.sort()[0];
}

/** The range's three cuts with its span, before a cut is picked and priced. */
export interface UsageCuts extends Omit<UseTable, 'sessions'> {
  readonly first: string;
  readonly last: string;
  readonly days: number;
  readonly rolledUp: number;
  readonly previousRolledUp: number;
  readonly sessions: readonly SessionUse[];
  readonly folders: readonly GroupUse[];
  readonly tasks: readonly TaskSpan[];
}

/** The group of the sessions that neither their own `launch` nor their team gives a folder. */
export const NO_FOLDER = 'no folder';

/** The folder a session works in: its own `launch` project, else its team's, as `teamrig open` starts it. */
function folderOf(teams: readonly Pick<RolledTeam, 'team' | 'config'>[], userHome: string, { team, session }: SessionUse): string {
  const config = teams.find((each) => each.team === team)?.config;
  const folder = config === undefined ? undefined : (ownLaunchOf(config, session).project ?? config.team?.project);
  if (folder === undefined) {
    return NO_FOLDER;
  }
  // homeRelative tells the home folder on every OS; a folder outside it stays as the config writes it.
  const shown = userHome === '' ? folder : homeRelative(folder, userHome);
  return shown.startsWith('~') ? shown : folder;
}

/**
 * The usage of `days` against the same number of days before, from the daily rollups of `teams`, cut by session,
 * folder and task; `filter` keeps one session's rows.
 */
export async function usageCutsOf(runtime: CliRuntime, teams: readonly Pick<RolledTeam, 'team' | 'config' | 'paths'>[], days: readonly string[], filter?: UseFilter): Promise<UsageCuts> {
  const first = days[0] ?? '';
  const inRange = new Set(days);
  const before = new Set(first === '' ? [] : daysBefore(first, days.length));
  const now: TeamDayRollup[] = [];
  const previous: TeamDayRollup[] = [];
  for (const team of teams) {
    // The rollup holds raw W and the week's rate is learned from weighted W: weigh first, so a row prices right.
    const { modelWeights, subagentWeight } = team.config.budget;
    const weightOf = (row: UseRow): number => modelWeightOf(row.model ?? undefined, modelWeights) * (row.useClass === 'helper' ? subagentWeight : 1);
    now.push(...weighedDays(await rolledDays(runtime, team, inRange, 'USAGE lines'), weightOf));
    previous.push(...weighedDays(await rolledDays(runtime, team, before, 'USAGE lines'), weightOf));
  }
  const { sessions, ...table } = useTable(now, previous, filter);
  const count = (read: readonly TeamDayRollup[]): number => new Set(read.map((day) => day.day)).size;
  return {
    first,
    last: days.at(-1) ?? '',
    days: days.length,
    rolledUp: count(now),
    previousRolledUp: count(previous),
    ...table,
    sessions,
    folders: groupUse({ ...table, sessions }, (use) => folderOf(teams, runtime.userHome, use)),
    tasks: taskUse(now, previous, filter),
  };
}

/** The first `USAGE_ROWS_MAX` rows, most W first as they come, and the rest folded into one. */
export function capped<T extends { readonly w: number; readonly seconds: number }>(rows: readonly T[]): { readonly rows: readonly T[]; readonly other: UsageOther | null } {
  const rest = rows.slice(USAGE_ROWS_MAX);
  const other = rest.length === 0 ? null : { rows: rest.length, w: rest.reduce((sum, row) => sum + row.w, 0), seconds: rest.reduce((sum, row) => sum + row.seconds, 0) };
  return { rows: rows.slice(0, USAGE_ROWS_MAX), other };
}

/** The table `budget --usage --json` prints: the span, the rate, and the rows of the one cut asked, at most `USAGE_ROWS_MAX` and `other`. */
export function usageJsonOf({ sessions, folders, tasks, ...span }: UsageCuts, by: UsageCut, wPerPct: number | null): UsageJson {
  const head = { by, ...span, wPerPct };
  switch (by) {
    case 'session': {
      const { rows, other } = capped(sessions);
      return { ...head, other, sessions: rows };
    }
    case 'folder': {
      const { rows, other } = capped(folders);
      return { ...head, other, folders: rows };
    }
    case 'task': {
      const { rows, other } = capped(tasks);
      return { ...head, other, tasks: rows };
    }
  }
}

function percent(part: number, whole: number): string {
  return `${whole === 0 ? 0 : Math.round((part / whole) * 100)}%`;
}

/** A row's share: of the account's week when the table is priced, else of the table. */
function shareText(w: number, usage: UsageJson): string {
  return usage.wPerPct === null ? percent(w, usage.w) : `${(w / usage.wPerPct).toFixed(1)}% of a week`;
}

function minutes(seconds: number): string {
  return `${Math.round(seconds / SECONDS_PER_MINUTE)} min`;
}

function turnsText(turns: number): string {
  return `${turns} ${turns === 1 ? 'turn' : 'turns'}`;
}

/** A change against the span before: `+50%`, `new` when there was none, nothing when no day before is rolled up. */
function trendText(w: number, previousW: number | null): string | undefined {
  if (previousW === null) {
    return undefined;
  }
  if (previousW === 0) {
    return 'new';
  }
  const change = Math.round(((w - previousW) / previousW) * 100);
  return `${change >= 0 ? '+' : ''}${change}%`;
}

function sessionLine(use: SessionUse, usage: UsageJson, tree: boolean): string {
  const name = tree ? formatAddress({ team: use.team, id: use.session }) : use.session;
  const perTurn = use.turns === 0 ? 0 : use.w / use.turns;
  const tasks = use.tasks.length === 0 ? 'no task named' : `top ${use.tasks.map((task) => `${task.task} ${formatW(task.w)} W`).join(', ')}`;
  const trend = trendText(use.w, use.previousW);
  return [
    `USAGE ${name}: ${formatW(use.w)} W (${shareText(use.w, usage)}), ${minutes(use.seconds)}, ${turnsText(use.turns)}, ${formatW(perTurn)} W a turn`,
    `coordination ${percent(use.w - use.taskW, use.w)}, no task ${percent(use.noTaskW, use.taskW)}`,
    ...(trend === undefined ? [] : [trend]),
    tasks,
  ].join('; ');
}

function partsText(parts: readonly SessionPart[], tree: boolean): string {
  return parts.map((part) => `${tree ? formatAddress({ team: part.team, id: part.session }) : part.session} ${formatW(part.w)} W`).join(', ');
}

function groupLine(use: GroupUse, usage: UsageJson, tree: boolean): string {
  const trend = trendText(use.w, use.previousW);
  return [
    `USAGE ${use.group}: ${formatW(use.w)} W (${shareText(use.w, usage)}), ${minutes(use.seconds)}, ${turnsText(use.turns)}, ${use.sessions} ${use.sessions === 1 ? 'session' : 'sessions'}`,
    ...(trend === undefined ? [] : [trend]),
    `top ${partsText(use.top, tree)}`,
  ].join('; ');
}

function taskLine(use: TaskSpan, usage: UsageJson, tree: boolean): string {
  const trend = trendText(use.w, use.previousW);
  const name = tree ? `${use.team}/${use.task}` : use.task;
  return [`USAGE ${name}: ${formatW(use.w)} W (${shareText(use.w, usage)}), ${minutes(use.seconds)}`, ...(trend === undefined ? [] : [trend]), `by ${partsText(use.top, tree)}`].join('; ');
}

/** The lines of `budget --usage`: the span's total and trend, then a line per session, folder or task, most W first. */
export function usageLines(usage: UsageJson, tree: boolean): string[] {
  const span = `USAGE ${usage.first}..${usage.last}, ${usage.rolledUp} of ${usage.days} days rolled up`;
  const priced = usage.wPerPct === null ? '' : ` (${shareText(usage.w, usage)})`;
  const trend = trendText(usage.w, usage.previousW);
  const against = trend === undefined ? `no day of the ${usage.days} before rolled up` : trend === 'new' ? `none the ${usage.days} days before` : `${trend} on the ${usage.days} days before`;
  const rows = [
    ...(usage.sessions ?? []).map((use) => sessionLine(use, usage, tree)),
    ...(usage.folders ?? []).map((use) => groupLine(use, usage, tree)),
    ...(usage.tasks ?? []).map((use) => taskLine(use, usage, tree)),
  ];
  const other = usage.other === null ? [] : [`USAGE other: ${usage.other.rows} more ${usage.by === 'session' ? 'sessions' : usage.by === 'folder' ? 'folders' : 'tasks'}, ${formatW(usage.other.w)} W (${shareText(usage.other.w, usage)}), ${minutes(usage.other.seconds)}`];
  return [`${span}: ${formatW(usage.w)} W${priced}, ${minutes(usage.seconds)}, ${turnsText(usage.turns)}; ${against}`, ...rows, ...other];
}
