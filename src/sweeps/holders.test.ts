import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { testConfig } from '../testing/config.ts';
import { boardKeeperOf, deliveryWatcherOf, watchRoleHolderOf } from './holders.ts';

describe('boardKeeperOf', () => {
  it('takes roles.boardKeeper first', () => {
    const config = testConfig({ roles: { lead: 'lead', boardKeeper: 'alpha' }, github: { watcher: 'bravo' } });
    assert.equal(boardKeeperOf(config), 'alpha');
  });

  it('falls back to the GitHub watcher, then the lead', () => {
    assert.equal(boardKeeperOf(testConfig({ github: { watcher: 'bravo' } })), 'bravo');
    assert.equal(boardKeeperOf(testConfig()), 'lead');
  });
});

describe('deliveryWatcherOf', () => {
  it('takes roles.deliveryWatcher first', () => {
    assert.equal(deliveryWatcherOf(testConfig({ roles: { lead: 'lead', deliveryWatcher: 'alpha', deliveryOwner: 'bravo' } })), 'alpha');
  });

  it('falls back to a delivery owner of this team, then the lead', () => {
    assert.equal(deliveryWatcherOf(testConfig({ roles: { lead: 'lead', deliveryOwner: 'bravo' } })), 'bravo');
    assert.equal(deliveryWatcherOf(testConfig()), 'lead');
  });

  it('skips a delivery owner on a team above, whose register a sweep does not write', () => {
    const config = testConfig({ team: { id: 'web', parent: 'root' }, roles: { lead: 'lead', deliveryOwner: 'root/po' } });
    assert.equal(deliveryWatcherOf(config), 'lead');
  });
});

describe('watchRoleHolderOf', () => {
  it('names each role by its own holder', () => {
    const config = testConfig({ roles: { lead: 'lead', boardKeeper: 'alpha', deliveryWatcher: 'bravo' } });
    assert.equal(watchRoleHolderOf(config, 'board'), 'alpha');
    assert.equal(watchRoleHolderOf(config, 'delivery'), 'bravo');
  });
});
