import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { expandConfigHomePaths, expandHomePath, isHomePath } from './home-path.ts';
import { parseConfig } from './parse.ts';

const HOME = '/u';

describe('isHomePath', () => {
  it('takes ~ alone and ~ before a slash of either kind', () => {
    assert.deepEqual(['~', '~/notes', '~\\notes'].map(isHomePath), [true, true, true]);
  });

  it("leaves another user's home, a ~ inside a name and a full path alone", () => {
    assert.deepEqual(['~dev/notes', 'notes~/x', '/srv/~', 'C:\\work', ''].map(isHomePath), [false, false, false, false, false]);
  });
});

describe('expandHomePath', () => {
  it('reads a leading ~ as the home folder, keeping the rest as written', () => {
    assert.equal(expandHomePath('~', HOME), HOME);
    assert.equal(expandHomePath('~/work/app', HOME), '/u/work/app');
    assert.equal(expandHomePath('~\\work\\app', 'D:\\u'), 'D:\\u\\work\\app');
  });

  it('drops a trailing slash of the home folder, so the path has no doubled one', () => {
    assert.equal(expandHomePath('~/work', '/u/'), '/u/work');
    assert.equal(expandHomePath('~\\work', 'D:\\u\\'), 'D:\\u\\work');
  });

  it('returns any other path unchanged', () => {
    for (const text of ['/srv/app', 'C:\\work', 'repos/web', '~dev/app']) {
      assert.equal(expandHomePath(text, HOME), text);
    }
  });
});

describe('expandConfigHomePaths', () => {
  const raw = {
    sessions: ['alpha', 'bravo'],
    roles: { lead: 'alpha' },
    team: { id: 'web', project: '~/work/web' },
    launch: { alpha: { project: '~/work/alpha' }, bravo: { project: '/srv/bravo' } },
    alerts: { pageWebhookFile: '~/.secrets/hook.txt' },
    budget: { statusSnapshotDir: '~/snapshots' },
    refresh: { handoverDir: '~/handover' },
    pluginDirs: ['~/plugins/teamrig', '/opt/plugins/pane'],
    delivery: {
      dir: '~/deploys',
      queue: { lockPath: '~/locks/host.lock' },
      repos: { web: { mainCheckout: '~/src/web', docsFolder: '~/src/web/docs', worktreeFolder: '~/src/.worktrees' }, api: { mainCheckout: '/srv/api' } },
    },
  };

  it('accepts ~ in every path key it expands', () => {
    assert.deepEqual(parseConfig(raw).issues, []);
  });

  it('reads each ~ key from the home folder and keeps full paths and other keys as they are', () => {
    const { config } = parseConfig(raw);
    const expanded = expandConfigHomePaths(config, HOME);
    assert.equal(expanded.team?.project, '/u/work/web');
    assert.equal(expanded.team?.id, 'web');
    assert.deepEqual(
      Object.fromEntries(Object.entries(expanded.launch).map(([id, entry]) => [id, entry.project])),
      { alpha: '/u/work/alpha', bravo: '/srv/bravo' },
    );
    assert.equal(expanded.alerts.pageWebhookFile, '/u/.secrets/hook.txt');
    assert.equal(expanded.budget.statusSnapshotDir, '/u/snapshots');
    assert.equal(expanded.refresh.handoverDir, '/u/handover');
    assert.deepEqual(expanded.pluginDirs, ['/u/plugins/teamrig', '/opt/plugins/pane']);
    assert.equal(expanded.delivery.dir, '/u/deploys');
    assert.equal(expanded.delivery.queue.lockPath, '/u/locks/host.lock');
    const { web, api } = expanded.delivery.repos;
    assert.deepEqual([web?.mainCheckout, web?.docsFolder, web?.worktreeFolder], ['/u/src/web', '/u/src/web/docs', '/u/src/.worktrees']);
    assert.equal(api?.mainCheckout, '/srv/api');
  });

  it('leaves a config with no ~ equal to itself, and the parsed config unchanged', () => {
    const plain = parseConfig({ sessions: ['alpha'], roles: { lead: 'alpha' }, team: { id: 'web', project: '/srv/web' } }).config;
    assert.deepEqual(expandConfigHomePaths(plain, HOME), plain);
    const { config } = parseConfig(raw);
    expandConfigHomePaths(config, HOME);
    assert.equal(config.team?.project, '~/work/web');
  });
});
