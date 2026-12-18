import { formatW } from "../budget/format.js";
import { modelWeightOf } from "../budget/weights.js";
import { rollupDayOf } from "../budget/rollup-file.js";
import { groupUse, taskUse, useTable, weighedDays } from "../budget/use-table.js";
import { ownLaunchOf } from "../config/launch.js";
import { formatAddress } from "../core/address.js";
import { homeRelative } from "../core/paths.js";
import { formatUtcDay, MS_PER_DAY } from "../core/time.js";
import { STATS_RANGE_DAYS } from "../register/stats.js";
import { UsageError } from "./args.js";
import { ownRegister } from "./commands/register.js";
import { rangeOf } from "./commands/stats.js";
import { callerOf } from "./inputs.js";
import { sessionIdOf } from "./kit.js";
import { rollUp } from "./roll-up.js";
import { EXIT } from "./runtime.js";
import { rolledDays } from "./stats-use.js";
import { readWPerPct } from "./stored-week.js";
/**
 * `teamrig budget --usage --by session|project|task` (#3114): where the W of a range of days went, from the daily
 * rollups, against the same number of days before: per session, per project folder or per task. A range of up to a
 * week prices each row in percent of one account's week; a longer one gives each row's share of the range, as a
 * week's percent says little there. Read-only: it reads the rollup files and the week's rate, never a transcript.
 */
/** The cuts `--by` takes. */
export const USAGE_CUTS = ['session', 'project', 'task'];
/** The longest range whose rows are priced in percent of the account's week. */
const WEEK_PRICED_DAYS = 7;
const SECONDS_PER_MINUTE = 60;
/** The most rows a cut lists; the rest fold into its one `other` row, so the table, lines and JSON alike, stays bounded. */
export const USAGE_ROWS_MAX = 20;
/** `budget [<id|name>] --usage --by <cut> [--range <range>] [--tree] [--json]`. */
export async function budgetUsage(args, runtime) {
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
    const filter = target === undefined ? undefined : { team: own.team, session: sessionIdOf(own.roster, target) };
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
export async function rangeDaysOf(runtime, teams, range, now) {
    const yesterday = formatUtcDay(new Date(now - MS_PER_DAY));
    return range === 'all' ? daysFrom((await oldestRollup(runtime, teams)) ?? yesterday, yesterday) : lastDays(yesterday, STATS_RANGE_DAYS[range]);
}
/** W per percent of the account's week as `budget` reads it, for a range of up to a week; null past that or while none is known. */
export async function weekRateOf(runtime, { paths, config }, days, now) {
    return days <= WEEK_PRICED_DAYS ? ((await readWPerPct(runtime, paths, config, now)) ?? null) : null;
}
/** The flags only `--usage` reads, refused on a `budget` run without it. */
export function usageOnlyFlags(args) {
    for (const flag of ['by', 'range']) {
        if (args.flags.has(flag)) {
            throw new UsageError(`--${flag} cuts the usage table: add --usage`);
        }
    }
    for (const flag of ['json', 'tree']) {
        if (args.switches.has(flag)) {
            throw new UsageError(`--${flag} is a --usage switch: add --usage --by session, project or task`);
        }
    }
}
function cutOf(value) {
    if (value === undefined) {
        throw new UsageError('--usage needs --by session, project or task');
    }
    const cut = USAGE_CUTS.find((each) => each === value);
    if (cut === undefined) {
        throw new UsageError(`--by takes ${USAGE_CUTS.join(', ')}, not ${value}`);
    }
    return cut;
}
/** The `count` UTC days before `first`, oldest first. */
function daysBefore(first, count) {
    const start = Date.parse(`${first}T00:00:00.000Z`);
    return Array.from({ length: count }, (_, index) => new Date(start - (count - index) * MS_PER_DAY).toISOString().slice(0, 10));
}
/** The last `count` days through `last`, oldest first. */
function lastDays(last, count) {
    return [...daysBefore(last, count - 1), last];
}
/** The days from `first` through `last`, oldest first; `last` alone when `first` is later. */
function daysFrom(first, last) {
    const span = Math.round((Date.parse(`${last}T00:00:00.000Z`) - Date.parse(`${first}T00:00:00.000Z`)) / MS_PER_DAY);
    return lastDays(last, Math.max(0, span) + 1);
}
/** The oldest day any of the teams has a rollup file of, for `--range all`. */
async function oldestRollup(runtime, teams) {
    const days = [];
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
/** The folder a session works in: its own `launch` project, else its team's, as `teamrig open` starts it. */
function projectOf(teams, userHome, { team, session }) {
    const config = teams.find((each) => each.team === team)?.config;
    const folder = config === undefined ? undefined : (ownLaunchOf(config, session).project ?? config.team?.project);
    if (folder === undefined) {
        return 'no project';
    }
    // homeRelative tells the home folder on every OS; a folder outside it stays as the config writes it.
    const shown = userHome === '' ? folder : homeRelative(folder, userHome);
    return shown.startsWith('~') ? shown : folder;
}
/**
 * The usage of `days` against the same number of days before, from the daily rollups of `teams`, cut by session,
 * project and task; `filter` keeps one session's rows.
 */
export async function usageCutsOf(runtime, teams, days, filter) {
    const first = days[0] ?? '';
    const inRange = new Set(days);
    const before = new Set(first === '' ? [] : daysBefore(first, days.length));
    const now = [];
    const previous = [];
    for (const team of teams) {
        // The rollup holds raw W and the week's rate is learned from weighted W: weigh first, so a row prices right.
        const { modelWeights, subagentWeight } = team.config.budget;
        const weightOf = (row) => modelWeightOf(row.model ?? undefined, modelWeights) * (row.useClass === 'helper' ? subagentWeight : 1);
        now.push(...weighedDays(await rolledDays(runtime, team, inRange, 'USAGE lines'), weightOf));
        previous.push(...weighedDays(await rolledDays(runtime, team, before, 'USAGE lines'), weightOf));
    }
    const { sessions, ...table } = useTable(now, previous, filter);
    const count = (read) => new Set(read.map((day) => day.day)).size;
    return {
        first,
        last: days.at(-1) ?? '',
        days: days.length,
        rolledUp: count(now),
        previousRolledUp: count(previous),
        ...table,
        sessions,
        projects: groupUse({ ...table, sessions }, (use) => projectOf(teams, runtime.userHome, use)),
        tasks: taskUse(now, previous, filter),
    };
}
/** The first `USAGE_ROWS_MAX` rows, most W first as they come, and the rest folded into one. */
export function capped(rows) {
    const rest = rows.slice(USAGE_ROWS_MAX);
    const other = rest.length === 0 ? null : { rows: rest.length, w: rest.reduce((sum, row) => sum + row.w, 0), seconds: rest.reduce((sum, row) => sum + row.seconds, 0) };
    return { rows: rows.slice(0, USAGE_ROWS_MAX), other };
}
/** The table `budget --usage --json` prints: the span, the rate, and the rows of the one cut asked, at most `USAGE_ROWS_MAX` and `other`. */
export function usageJsonOf({ sessions, projects, tasks, ...span }, by, wPerPct) {
    const head = { by, ...span, wPerPct };
    switch (by) {
        case 'session': {
            const { rows, other } = capped(sessions);
            return { ...head, other, sessions: rows };
        }
        case 'project': {
            const { rows, other } = capped(projects);
            return { ...head, other, projects: rows };
        }
        case 'task': {
            const { rows, other } = capped(tasks);
            return { ...head, other, tasks: rows };
        }
    }
}
function percent(part, whole) {
    return `${whole === 0 ? 0 : Math.round((part / whole) * 100)}%`;
}
/** A row's share: of the account's week when the table is priced, else of the table. */
function shareText(w, usage) {
    return usage.wPerPct === null ? percent(w, usage.w) : `${(w / usage.wPerPct).toFixed(1)}% of a week`;
}
function minutes(seconds) {
    return `${Math.round(seconds / SECONDS_PER_MINUTE)} min`;
}
function turnsText(turns) {
    return `${turns} ${turns === 1 ? 'turn' : 'turns'}`;
}
/** A change against the span before: `+50%`, `new` when there was none, nothing when no day before is rolled up. */
function trendText(w, previousW) {
    if (previousW === null) {
        return undefined;
    }
    if (previousW === 0) {
        return 'new';
    }
    const change = Math.round(((w - previousW) / previousW) * 100);
    return `${change >= 0 ? '+' : ''}${change}%`;
}
function sessionLine(use, usage, tree) {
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
function partsText(parts, tree) {
    return parts.map((part) => `${tree ? formatAddress({ team: part.team, id: part.session }) : part.session} ${formatW(part.w)} W`).join(', ');
}
function groupLine(use, usage, tree) {
    const trend = trendText(use.w, use.previousW);
    return [
        `USAGE ${use.group}: ${formatW(use.w)} W (${shareText(use.w, usage)}), ${minutes(use.seconds)}, ${turnsText(use.turns)}, ${use.sessions} ${use.sessions === 1 ? 'session' : 'sessions'}`,
        ...(trend === undefined ? [] : [trend]),
        `top ${partsText(use.top, tree)}`,
    ].join('; ');
}
function taskLine(use, usage, tree) {
    const trend = trendText(use.w, use.previousW);
    const name = tree ? `${use.team}/${use.task}` : use.task;
    return [`USAGE ${name}: ${formatW(use.w)} W (${shareText(use.w, usage)}), ${minutes(use.seconds)}`, ...(trend === undefined ? [] : [trend]), `by ${partsText(use.top, tree)}`].join('; ');
}
/** The lines of `budget --usage`: the span's total and trend, then a line per session, project or task, most W first. */
export function usageLines(usage, tree) {
    const span = `USAGE ${usage.first}..${usage.last}, ${usage.rolledUp} of ${usage.days} days rolled up`;
    const priced = usage.wPerPct === null ? '' : ` (${shareText(usage.w, usage)})`;
    const trend = trendText(usage.w, usage.previousW);
    const against = trend === undefined ? `no day of the ${usage.days} before rolled up` : trend === 'new' ? `none the ${usage.days} days before` : `${trend} on the ${usage.days} days before`;
    const rows = [
        ...(usage.sessions ?? []).map((use) => sessionLine(use, usage, tree)),
        ...(usage.projects ?? []).map((use) => groupLine(use, usage, tree)),
        ...(usage.tasks ?? []).map((use) => taskLine(use, usage, tree)),
    ];
    const other = usage.other === null ? [] : [`USAGE other: ${usage.other.rows} more ${usage.by === 'session' ? 'sessions' : usage.by === 'project' ? 'projects' : 'tasks'}, ${formatW(usage.other.w)} W (${shareText(usage.other.w, usage)}), ${minutes(usage.other.seconds)}`];
    return [`${span}: ${formatW(usage.w)} W${priced}, ${minutes(usage.seconds)}, ${turnsText(usage.turns)}; ${against}`, ...rows, ...other];
}
