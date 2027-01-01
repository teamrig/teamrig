import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { countedPoolsIn, isSamePool, isSummaryOf, loginFolderIn, poolOfSummary, storedPoolOf, summaryFileOf, usagePoolOf, usagePoolsOf, type PoolAsker, type PoolTeam, type UsagePools } from './usage-pool.ts';

const HOME_LOGIN = join('/', 'u', '.login');
const WORK_LOGIN = join('/', 'u', '.login-work');
const LIVE = join('/', 'kit', 'usage', 'live');
const WEB_LIVE = join('/', 'kit', 'teams', 'web', 'live');
const HOST = 'host-a';
const HOME = usagePoolOf(HOST, HOME_LOGIN);
const WORK = usagePoolOf(HOST, WORK_LOGIN);

describe('loginFolderIn', () => {
  it("is the host's own folder, and the person's home folder for a host that tells none of its folders", () => {
    const userHome = join('/', 'u');
    assert.equal(loginFolderIn({ home: (home) => join(home, '.login') }, userHome), HOME_LOGIN);
    assert.equal(loginFolderIn(undefined, userHome), userHome);
  });
});

describe('a usage pool', () => {
  it('names the login by an opaque key, never by its folder', () => {
    assert.match(HOME.login, /^[0-9a-f]{16}$/);
    assert.notEqual(HOME.login, WORK.login);
  });

  it('is read back from the two fields a snapshot stores, and from neither alone nor one unsafe in a file name', () => {
    assert.deepEqual(storedPoolOf(HOME.host, HOME.login), HOME);
    const unsafe: readonly (readonly [unknown, unknown])[] = [[undefined, HOME.login], [HOST, null], ['../up', HOME.login], ['Host', HOME.login], [HOST, 'home'], [HOST, `${HOME.login}0`]];
    for (const [host, login] of unsafe) {
      assert.equal(storedPoolOf(host, login), null, `${String(host)} ${String(login)}`);
    }
  });

  it('is the same one only on the same AI CLI and login, and no pool is the same as none', () => {
    assert.equal(isSamePool(HOME, { ...HOME }), true);
    assert.equal(isSamePool(HOME, WORK), false);
    assert.equal(isSamePool(HOME, { ...HOME, host: 'host-b' }), false);
    assert.equal(isSamePool(HOME, null), false);
    assert.equal(isSamePool(null, null), true);
  });

  it('keeps its summaries in files of its own, the readings that name none in the plain one', () => {
    assert.equal(summaryFileOf('.week', null), '.week');
    for (const summary of ['.week', '.five-hour']) {
      assert.deepEqual(poolOfSummary(summaryFileOf(summary, HOME)), HOME);
    }
  });

  it("takes no other file for a pool's summary, a write's temporary sibling among them", () => {
    const file = summaryFileOf('.week', HOME);
    for (const name of ['.week', '.five-hour', '.pruned', `${file}.4120.tmp`, `${file}.4120.7.tmp`, `${file}.json`, `x${file}`]) {
      assert.equal(poolOfSummary(name), undefined, name);
    }
  });
});

describe('isSummaryOf', () => {
  it("takes the plain summary and each pool's, and neither the other window's nor a write's temporary sibling", () => {
    const week = summaryFileOf('.week', HOME);
    assert.deepEqual(
      ['.week', week, '.five-hour', summaryFileOf('.five-hour', HOME), `${week}.4242.1.tmp`, '.weekly'].filter((name) => isSummaryOf('.week', name)),
      ['.week', week],
    );
  });
});

describe('usagePoolsOf', () => {
  const ASKER: PoolAsker = { team: 'app', host: HOST, loginFolder: HOME_LOGIN, account: HOME_LOGIN };

  function teamsOf(teams: Readonly<Record<string, Partial<PoolTeam>>>): ReadonlyMap<string, PoolTeam> {
    return new Map(Object.entries(teams).map(([team, facts]) => [team, { account: HOME_LOGIN, loginFolder: HOME_LOGIN, snapshotDir: LIVE, ...facts }]));
  }

  it('counts one login in a home with one, and holds no folder mixed', () => {
    assert.deepEqual(usagePoolsOf(ASKER, teamsOf({ app: {}, web: {} })), { host: HOST, logins: new Set([HOME.login]), mixedFolders: new Set() });
  });

  it("leaves out another account's login, and holds the folder its team writes in as mixed", () => {
    const pools = usagePoolsOf(ASKER, teamsOf({ app: {}, web: { account: WORK_LOGIN, loginFolder: WORK_LOGIN }, ops: { account: 'ops', loginFolder: join('/', 'u', '.ops'), snapshotDir: WEB_LIVE } }));
    assert.deepEqual(pools, { host: HOST, logins: new Set([HOME.login]), mixedFolders: new Set([LIVE, WEB_LIVE]) });
  });

  it('counts each login whose teams name its account', () => {
    const pools = usagePoolsOf({ ...ASKER, account: 'mine' }, teamsOf({ app: { account: 'mine' }, web: { account: 'mine', loginFolder: WORK_LOGIN } }));
    assert.deepEqual(pools, { host: HOST, logins: new Set([HOME.login, WORK.login]), mixedFolders: new Set() });
  });

  it('counts no other login whose teams name two accounts', () => {
    const pools = usagePoolsOf({ ...ASKER, account: 'mine' }, teamsOf({ web: { account: 'mine', loginFolder: WORK_LOGIN }, ops: { account: 'ops', loginFolder: WORK_LOGIN } }));
    assert.deepEqual(pools.logins, new Set([HOME.login]));
  });

  it('counts the login it runs on even when another team there names another account', () => {
    const pools = usagePoolsOf(ASKER, teamsOf({ web: { account: 'work' } }));
    assert.deepEqual(pools, { host: HOST, logins: new Set([HOME.login]), mixedFolders: new Set() });
  });

  it('takes its own login from where it runs, not from its record, and a team with none recorded as on it', () => {
    const pools = usagePoolsOf(ASKER, teamsOf({ app: { account: WORK_LOGIN, loginFolder: WORK_LOGIN }, web: { loginFolder: undefined } }));
    assert.deepEqual(pools, { host: HOST, logins: new Set([HOME.login]), mixedFolders: new Set() });
  });
});

describe('countedPoolsIn', () => {
  const POOLS: UsagePools = { host: HOST, logins: new Set([HOME.login]), mixedFolders: new Set([WEB_LIVE]) };
  const week = summaryFileOf('.week', HOME);

  it('counts its own pool once, and the readings that name none beside it', () => {
    assert.deepEqual(countedPoolsIn(POOLS, LIVE, ['.week', week, summaryFileOf('.five-hour', HOME), 'a.json']), [HOME, null]);
    assert.deepEqual(countedPoolsIn(POOLS, LIVE, []), [null]);
  });

  it("drops the readings that name none beside another login's summary, or another AI CLI's", () => {
    assert.deepEqual(countedPoolsIn(POOLS, LIVE, [week, summaryFileOf('.week', WORK)]), [HOME]);
    assert.deepEqual(countedPoolsIn(POOLS, LIVE, [week, summaryFileOf('.week', { ...HOME, host: 'host-b' })]), [HOME]);
  });

  it('drops them in a folder a team on another account writes in, before it wrote a summary there', () => {
    assert.deepEqual(countedPoolsIn(POOLS, WEB_LIVE, ['.week', week]), [HOME]);
  });
});
