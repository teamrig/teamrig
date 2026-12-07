import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { projectNames } from './project-names.ts';

describe('projectNames', () => {
  const core = resolve('/teams/core');
  const web = resolve('/teams/web');

  it("names each project by its repo, at its main checkout resolved against the team's folder", () => {
    const projects = projectNames([{ team: 'core', folder: core, repos: { api: { mainCheckout: '../../src/api' } } }]);
    assert.deepEqual([...projects], [['api', resolve(core, '../../src/api')]]);
  });

  it('names one repo of two teams at one folder once', () => {
    const projects = projectNames([
      { team: 'core', folder: core, repos: { api: { mainCheckout: resolve('/src/api') } } },
      { team: 'web', folder: web, repos: { api: { mainCheckout: resolve('/src/api') } } },
    ]);
    assert.deepEqual([...projects], [['api', resolve('/src/api')]]);
  });

  it("keeps a second folder of one repo name under its team's name", () => {
    const projects = projectNames([
      { team: 'core', folder: core, repos: { api: { mainCheckout: resolve('/src/api') } } },
      { team: 'web', folder: web, repos: { api: { mainCheckout: resolve('/other/api') } } },
    ]);
    assert.deepEqual(
      [...projects],
      [
        ['api', resolve('/src/api')],
        ['web.api', resolve('/other/api')],
      ],
    );
  });

  it('names no project for a team with no repos', () => {
    assert.equal(projectNames([{ team: 'core', folder: core, repos: {} }]).size, 0);
  });
});
