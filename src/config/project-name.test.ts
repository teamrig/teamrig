import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { testConfig } from '../testing/config.ts';
import { isProjectName, resolveProjectNames } from './project-name.ts';

describe('isProjectName (T5943)', () => {
  it('takes a delivery.repos name, never a path a project key takes', () => {
    for (const name of ['app', 'web-2', 'my.app', 'a_b']) {
      assert.equal(isProjectName(name), true, name);
    }
    for (const path of ['/srv/app', 'D:\\app', '\\\\host\\app', '~', '~/app', 'web/app', 'App', '.app', '']) {
      assert.equal(isProjectName(path), false, path);
    }
  });
});

describe('resolveProjectNames (T5943)', () => {
  it("reads the team's and each session's project naming a repository as its main checkout, any other value as written", () => {
    const config = testConfig({
      team: { id: 'app', project: 'app' },
      launch: { alpha: { project: 'web' }, bravo: { project: '/srv/bravo' }, lead: { model: 'opus' } },
      delivery: { repos: { app: { mainCheckout: '/u/work/app' }, web: { mainCheckout: '/srv/web' } } },
    });
    const resolved = resolveProjectNames(config);
    assert.deepEqual(resolved.team, { id: 'app', project: '/u/work/app' });
    assert.deepEqual(resolved.launch, { alpha: { project: '/srv/web' }, bravo: { project: '/srv/bravo' }, lead: { model: 'opus' } });
  });
});
