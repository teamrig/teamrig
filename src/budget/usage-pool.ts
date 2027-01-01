import type { HostPaths } from '../ports/host/index.ts';
import { accountKeyOf } from './account-key.ts';

/**
 * A usage pool: the plan's week and five-hour window one login of one AI CLI draws on. Two logins in one teamrig home
 * save their readings in one snapshot folder by default, so each snapshot names its pool and each pool keeps its own
 * summaries there, `<summary file>.<host>.<login>`. A reading that names none, as an older teamrig or another make of
 * status line writes, goes in the summary file with no suffix.
 */
export interface UsagePool {
  /** The AI CLI's id, as `--host` takes it. */
  readonly host: string;
  /** The opaque key of the login's folder (`accountKeyOf`): the writer knows its folder, not the account's name. */
  readonly login: string;
}

const HOST_ID = /^[a-z0-9-]+$/;
const LOGIN_KEY = /^[0-9a-f]{16}$/;
/** A pool's summary file, whole: a write's temporary sibling carries more after the login key, so it is none. */
const POOL_SUMMARY = /^\.(?:week|five-hour)\.([a-z0-9-]+)\.([0-9a-f]{16})$/;

/**
 * The folder that stands for the login a process runs on: its host's own, which one account signs in. A host that
 * tells none of its folders (`paths` undefined) gives the person's home folder, so its sessions read as one login.
 */
export function loginFolderIn(paths: Pick<HostPaths, 'home'> | undefined, userHome: string): string {
  return paths?.home(userHome) ?? userHome;
}

/** The pool of the login in `loginFolder` on the AI CLI `host`. */
export function usagePoolOf(host: string, loginFolder: string): UsagePool {
  return { host, login: accountKeyOf(loginFolder) };
}

/** The pool a snapshot file's two fields name; null when either is missing or unsafe as part of a file name. */
export function storedPoolOf(host: unknown, login: unknown): UsagePool | null {
  return typeof host === 'string' && typeof login === 'string' && HOST_ID.test(host) && LOGIN_KEY.test(login) ? { host, login } : null;
}

/** Whether two readings are of one pool; two that name none are taken as one. */
export function isSamePool(a: UsagePool | null, b: UsagePool | null): boolean {
  return a === null || b === null ? a === b : a.host === b.host && a.login === b.login;
}

/** The name of the file that keeps `summary` (`.week` or `.five-hour`) for `pool`, null for readings that name none. */
export function summaryFileOf(summary: string, pool: UsagePool | null): string {
  return pool === null ? summary : `${summary}.${pool.host}.${pool.login}`;
}

/** The pool whose summary the file `name` is; undefined for any other file, the summaries with no pool among them. */
export function poolOfSummary(name: string): UsagePool | undefined {
  const [, host, login] = POOL_SUMMARY.exec(name) ?? [];
  return host === undefined || login === undefined ? undefined : { host, login };
}

/** Whether the file `name` keeps `summary` (`.week` or `.five-hour`), of a pool or of the readings that name none. */
export function isSummaryOf(summary: string, name: string): boolean {
  const pool = poolOfSummary(name);
  return name === summary || (pool !== undefined && name === summaryFileOf(summary, pool));
}

/** What a team may count of the readings in the home's snapshot folders: its own account's, on its own AI CLI. */
export interface UsagePools {
  readonly host: string;
  /** The login keys of its account (`UsagePool.login`), the login it runs on always among them. */
  readonly logins: ReadonlySet<string>;
  /** The snapshot folders a team on another account writes in: a reading there that names no pool may be that team's. */
  readonly mixedFolders: ReadonlySet<string>;
}

/** The team that asks: the login folder it runs on, its AI CLI and its account (`accountsOf`, budget/account.ts). */
export interface PoolAsker {
  readonly team: string;
  readonly host: string;
  readonly loginFolder: string;
  readonly account: string;
}

/** A team of the home: its account, the login folder it last ran on, undefined when none is recorded, and its snapshot folder. */
export interface PoolTeam {
  readonly account: string;
  readonly loginFolder: string | undefined;
  readonly snapshotDir: string;
}

/**
 * The pools `asker` may count: its own login's always, and another login folder's when every team recorded on it is on
 * the asker's account, since one login signs in one account and a folder whose teams name two belongs to neither for
 * sure. Its own entry in `teams` is passed over: it is on the login it runs on now, whatever was recorded before. A
 * team with no recorded login is taken to be on the asker's, as `accountsOf` takes it, so it makes no folder mixed.
 */
export function usagePoolsOf(asker: PoolAsker, teams: ReadonlyMap<string, PoolTeam>): UsagePools {
  const others = [...teams].flatMap(([team, { account, loginFolder, snapshotDir }]) => (team === asker.team || loginFolder === undefined ? [] : [{ account, loginFolder, snapshotDir }]));
  const foreign = new Set(others.filter((team) => team.account !== asker.account).map((team) => team.loginFolder));
  foreign.delete(asker.loginFolder);
  const counted = [asker.loginFolder, ...others.map((team) => team.loginFolder).filter((folder) => !foreign.has(folder))];
  return {
    host: asker.host,
    logins: new Set(counted.map(accountKeyOf)),
    mixedFolders: new Set(others.filter((team) => foreign.has(team.loginFolder)).map((team) => team.snapshotDir)),
  };
}

/**
 * The pools whose summaries a reader with `pools` counts in the snapshot folder `dir` holding the files `names`: each
 * of its own found there, then null, the readings that name no pool, unless another account's may be among them: a team
 * on another account writes there, or a summary of a pool outside the reader's stands there.
 */
export function countedPoolsIn(pools: UsagePools, dir: string, names: readonly string[]): readonly (UsagePool | null)[] {
  const found = new Map<string, UsagePool>();
  for (const name of names) {
    const pool = poolOfSummary(name);
    if (pool !== undefined) {
      found.set(summaryFileOf('', pool), pool);
    }
  }
  const own = [...found.values()].filter((pool) => pool.host === pools.host && pools.logins.has(pool.login));
  return own.length === found.size && !pools.mixedFolders.has(dir) ? [...own, null] : own;
}
