import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonRecord } from '../core/guards.ts';
import { DEFAULT_WATCH_ROLES } from './defaults.ts';
import { parseConfig } from './parse.ts';
import type { ConfigIssue } from './reader.ts';

const ROSTER = { sessions: ['alpha', 'bravo'], roles: { lead: 'alpha' } };

function parseWatch(watchRoles: JsonRecord): ReturnType<typeof parseConfig> {
  return parseConfig({ ...ROSTER, watchRoles });
}

function paths(issues: readonly ConfigIssue[]): string[] {
  return issues.map((issue) => issue.path);
}

describe('parseWatchRoles', () => {
  it('gives each role its default when watchRoles is absent', () => {
    const { config, issues } = parseConfig(ROSTER);
    assert.deepEqual(issues, []);
    assert.deepEqual(config.watchRoles, DEFAULT_WATCH_ROLES);
    assert.equal(config.watchRoles.board.scope, 'mine');
  });

  it('reads times, a daily cap, a stop day, a probe and each kind of scope', () => {
    const { config, issues } = parseWatch({
      board: { schedule: { timesLocal: ['07:30', '19:00'], maxDailyW: 5000, stopAt: '2026-12-31' }, pollSeconds: 0, scope: { repos: ['teamrig/teamrig'] } },
      delivery: { pollSeconds: 120, scope: { projects: ['Web'] } },
    });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.watchRoles.board, {
      schedule: { timesLocal: ['07:30', '19:00'], maxDailyW: 5000, stopAt: '2026-12-31' },
      pollSeconds: 0,
      scope: { repos: ['teamrig/teamrig'] },
    });
    assert.deepEqual(config.watchRoles.delivery, { schedule: DEFAULT_WATCH_ROLES.delivery.schedule, pollSeconds: 120, scope: { projects: ['Web'] } });
    assert.equal(parseWatch({ board: { scope: 'subtree' } }).config.watchRoles.board.scope, 'subtree');
  });

  it('reports a bad time, a repeated time, a probe under the floor and a day the calendar lacks', () => {
    const { config, issues } = parseWatch({
      board: { schedule: { timesLocal: ['24:00'] }, pollSeconds: 10 },
      delivery: { schedule: { timesLocal: ['09:00', '09:00'], stopAt: '2026-02-30' } },
    });
    assert.deepEqual(paths(issues), [
      'watchRoles.board.schedule.timesLocal[0]',
      'watchRoles.board.pollSeconds',
      'watchRoles.delivery.schedule.timesLocal',
      'watchRoles.delivery.schedule.stopAt',
    ]);
    assert.equal(config.watchRoles.board.pollSeconds, DEFAULT_WATCH_ROLES.board.pollSeconds);
    assert.equal(config.watchRoles.delivery.schedule.stopAt, undefined);
  });

  it('reports a scope that is not one word or one non-empty list, and reads it as mine', () => {
    const cases: readonly unknown[] = ['everyone', 7, { teams: ['web'] }, { repos: ['a/b'], projects: ['Web'] }, { repos: [] }, { repos: ['not a repo'] }];
    for (const scope of cases) {
      const { config, issues } = parseWatch({ board: { scope } });
      assert.equal(issues.length, 1, `one issue for ${JSON.stringify(scope)}`);
      assert.match(issues[0]?.path ?? '', /^watchRoles\.board\.scope/);
      assert.equal(config.watchRoles.board.scope, 'mine');
    }
  });
});

describe('roles.boardKeeper and roles.deliveryWatcher', () => {
  it('reads a session of the team', () => {
    const { config, issues } = parseConfig({ ...ROSTER, roles: { lead: 'alpha', boardKeeper: 'bravo', deliveryWatcher: 'alpha' } });
    assert.deepEqual(issues, []);
    assert.equal(config.roles.boardKeeper, 'bravo');
    assert.equal(config.roles.deliveryWatcher, 'alpha');
  });

  it('reports a session the team lacks, as every role does, and refuses one on another team', () => {
    const { config, issues } = parseConfig({ ...ROSTER, roles: { lead: 'alpha', boardKeeper: 'zed', deliveryWatcher: 'root/po' } });
    assert.deepEqual(paths(issues).sort(), ['roles.boardKeeper', 'roles.deliveryWatcher']);
    assert.equal(config.roles.boardKeeper, 'zed');
    assert.equal(config.roles.deliveryWatcher, undefined);
  });
});
