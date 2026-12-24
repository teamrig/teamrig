import { isRecord, type JsonRecord } from '../core/guards.ts';
import { formatUtcDay, parseUtcDay } from '../core/time.ts';
import { DEFAULT_WATCH_SCOPE, isWatchScopeWord, WATCH_SCOPE_WORDS, type WatchScope } from '../sweeps/scope.ts';
import type { WatchRole } from '../sweeps/holders.ts';
import { DEFAULT_WATCH_ROLES } from './defaults.ts';
import { CONFIG_LIMITS } from './limits.ts';
import { ConfigReader, describe, isRepoName, shortLine, type Check } from './reader.ts';
import type { WatchRoleConfig, WatchRolesConfig, WatchScheduleConfig } from './types.ts';

/** Below this, a probe every few seconds would spend tracker calls for nothing a tracker shows that fast. */
export const MIN_WATCH_POLL_SECONDS = 30;

const SCOPE_RULE = `expected one of ${WATCH_SCOPE_WORDS.join(', ')}, or an object with repos or with projects`;

const isLocalTime: Check<string> = (time) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? undefined : 'expected a time as HH:MM');

/** A real calendar day as `YYYY-MM-DD`: `2026-02-30` is refused, not rolled into March. */
const isDay: Check<string> = (text) => {
  const day = parseUtcDay(text);
  return day !== undefined && formatUtcDay(day) === text ? undefined : 'expected a day as YYYY-MM-DD';
};

/** `watchRoles` (#2325): each role's sweep times, fast probe and scope, a missing one taking its default. */
export function parseWatchRoles(read: ConfigReader, raw: JsonRecord): WatchRolesConfig {
  const role = (name: WatchRole): WatchRoleConfig => parseWatchRole(read, read.section(raw, name, 'watchRoles'), name);
  return { board: role('board'), delivery: role('delivery') };
}

function parseWatchRole(read: ConfigReader, raw: JsonRecord, role: WatchRole): WatchRoleConfig {
  const path = `watchRoles.${role}`;
  const fallback = DEFAULT_WATCH_ROLES[role];
  return {
    schedule: parseSchedule(read, read.section(raw, 'schedule', path), `${path}.schedule`, fallback.schedule),
    pollSeconds: readPollSeconds(read, raw, path, fallback.pollSeconds),
    scope: readScope(read, raw['scope'], `${path}.scope`),
  };
}

function parseSchedule(read: ConfigReader, raw: JsonRecord, path: string, fallback: WatchScheduleConfig): WatchScheduleConfig {
  const timesLocal = read.stringList(raw, 'timesLocal', path, fallback.timesLocal, isLocalTime, CONFIG_LIMITS.watchTimesLocal.maxItems);
  if (new Set(timesLocal).size !== timesLocal.length) {
    read.report(`${path}.timesLocal`, 'lists a time more than once');
  }
  const maxDailyW = read.optionalInteger(raw, 'maxDailyW', path, CONFIG_LIMITS.watchMaxDailyW);
  const stopAt = read.optionalString(raw, 'stopAt', path, isDay);
  return {
    timesLocal,
    ...(maxDailyW === undefined ? {} : { maxDailyW }),
    ...(stopAt === undefined ? {} : { stopAt }),
  };
}

/** 0 turns the probe off, else MIN_WATCH_POLL_SECONDS to its limit; a value between is reported and reads as the default. */
function readPollSeconds(read: ConfigReader, raw: JsonRecord, path: string, fallback: number): number {
  const seconds = read.integer(raw, 'pollSeconds', path, fallback, CONFIG_LIMITS.watchPollSeconds);
  if (seconds > 0 && seconds < MIN_WATCH_POLL_SECONDS) {
    read.report(`${path}.pollSeconds`, `expected 0 (no probe) or at least ${MIN_WATCH_POLL_SECONDS}, got ${seconds}`);
    return fallback;
  }
  return seconds;
}

/** A scope word, or an object naming exactly one of `repos` (owner/name each) or `projects`, a non-empty list. */
function readScope(read: ConfigReader, value: unknown, path: string): WatchScope {
  if (value === undefined) {
    return DEFAULT_WATCH_SCOPE;
  }
  if (typeof value === 'string' && isWatchScopeWord(value)) {
    return value;
  }
  if (!isRecord(value)) {
    read.report(path, `${SCOPE_RULE}, got ${describe(value)}`);
    return DEFAULT_WATCH_SCOPE;
  }
  const keys = Object.keys(value);
  const [key] = keys;
  if (keys.length !== 1 || (key !== 'repos' && key !== 'projects')) {
    read.report(path, `${SCOPE_RULE}, got the keys ${describe(keys)}`);
    return DEFAULT_WATCH_SCOPE;
  }
  const { maxItems, maxLength } = CONFIG_LIMITS.watchScopeItems;
  const check = key === 'repos' ? shortLine(maxLength, isRepoName) : shortLine(maxLength);
  const issues = read.issues.length;
  const names = read.stringList(value, key, path, [], check, maxItems);
  if (read.issues.length > issues) {
    return DEFAULT_WATCH_SCOPE;
  }
  if (names.length === 0) {
    read.report(`${path}.${key}`, 'expected at least one name');
    return DEFAULT_WATCH_SCOPE;
  }
  return key === 'repos' ? { repos: names } : { projects: names };
}
