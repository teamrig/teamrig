import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { lockedPackagesOf } from './npm-lock.ts';

describe('lockedPackagesOf', () => {
  it("lists every installed copy with its entry: a nested one, an optional one and a workspace's own", () => {
    const entries = {
      'node_modules/a': { version: '1.0.0', license: 'MIT' },
      'node_modules/a/node_modules/@b/c': { version: '2.0.0' },
      'node_modules/d': { version: '3.0.0', optional: true },
      'packages/web/node_modules/e': { version: '4.0.0' },
    };
    assert.deepEqual(lockedPackagesOf(JSON.stringify({ lockfileVersion: 3, packages: entries })), [
      { path: 'node_modules/a', name: 'a', version: '1.0.0', entry: entries['node_modules/a'] },
      { path: 'node_modules/a/node_modules/@b/c', name: '@b/c', version: '2.0.0', entry: entries['node_modules/a/node_modules/@b/c'] },
      { path: 'node_modules/d', name: 'd', version: '3.0.0', entry: entries['node_modules/d'] },
      { path: 'packages/web/node_modules/e', name: 'e', version: '4.0.0', entry: entries['packages/web/node_modules/e'] },
    ]);
  });

  it("goes by an aliased package's own name, and keeps an entry with no version", () => {
    const packages = { 'node_modules/old': { name: 'lodash', version: '3.0.0' }, 'node_modules/bare': {} };
    assert.deepEqual(
      lockedPackagesOf(JSON.stringify({ packages }))?.map(({ name, version }) => [name, version]),
      [['lodash', '3.0.0'], ['bare', undefined]],
    );
  });

  it("leaves out the project's own code: the root, a workspace folder and a link to one", () => {
    const packages = { '': { name: 'app' }, 'packages/web': { version: '1.0.0' }, 'node_modules/web': { resolved: 'packages/web', link: true }, 'node_modules/odd': 'text' };
    assert.deepEqual(lockedPackagesOf(JSON.stringify({ packages })), []);
  });

  it('reads nothing from a text that is no lockfile or lists no packages', () => {
    for (const text of ['', '{ not json', '[]', 'null', JSON.stringify({ lockfileVersion: 1, dependencies: { a: { version: '1.0.0' } } })]) {
      assert.equal(lockedPackagesOf(text), undefined, text);
    }
  });
});
