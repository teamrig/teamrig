import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { githubPlaces, githubRefs } from './refs.ts';

/** Texts that are no repository: a missing part, one part too many, a path step, a space, another tool's place. */
const NO_REPOS = ['', 'acme', 'acme/', '/web', 'acme/web/x', 'acme/..', 'acme/.', 'ac me/web', ' acme/web', 'acme/web ', 'acme.evil/web', 'acme/web#7'];

describe('the refs of GitHub items (T7831)', () => {
  it('writes an item as its repository, in lowercase, and number after gh:, and reads it back', () => {
    for (const [repo, ref] of [['acme/web', 'gh:acme/web#7'], ['Acme/Web.site_2', 'gh:acme/web.site_2#7']] as const) {
      assert.equal(githubRefs.refOf({ repo, number: 7 }), ref);
      assert.deepEqual(githubRefs.parseRef(ref), { repo: repo.toLowerCase(), number: 7 });
    }
  });

  it('writes no ref and gives no page for a place that is no repository, nor for a number no item has', () => {
    for (const repo of NO_REPOS) {
      assert.equal(githubRefs.refOf({ repo, number: 7 }), undefined, repo);
      assert.equal(githubRefs.pageOf({ repo, number: 7 }), undefined, repo);
    }
    for (const number of [0, -7, 1.5, Number.NaN]) {
      assert.equal(githubRefs.refOf({ repo: 'acme/web', number }), undefined, String(number));
      assert.equal(githubRefs.pageOf({ repo: 'acme/web', number }), undefined, String(number));
    }
  });

  it("reads no item from another connector's ref, a free-text ref, a bare target, or a place's address", () => {
    for (const ref of ['jira:ENG-12', 'local: kept here', 'T12', 'acme/web#7', 'https://github.com/acme/web/issues/7', 'gh:', 'gh:acme/web', 'gh:acme/web#0', 'gh:acme/web#07', 'gh:acme/..#7', 'GH:acme/web#7', '']) {
      assert.equal(githubRefs.parseRef(ref), undefined, ref);
    }
  });

  it("gives an item's page on GitHub", () => {
    assert.equal(githubRefs.pageOf({ repo: 'Acme/Web', number: 7 }), 'https://github.com/acme/web/issues/7');
  });
});

describe('the addresses of GitHub repositories (T7831)', () => {
  it('writes a repository, in lowercase, after gh:, and reads it back in any case', () => {
    assert.equal(githubPlaces.addressOf('acme/web'), 'gh:acme/web');
    assert.equal(githubPlaces.addressOf('Acme/Web.site_2'), 'gh:acme/web.site_2');
    assert.equal(githubPlaces.parseAddress('gh:acme/web'), 'acme/web');
    assert.equal(githubPlaces.parseAddress('gh:Acme/Web.site_2'), 'acme/web.site_2');
  });

  it('writes and reads no address for a text that is no repository', () => {
    for (const repo of NO_REPOS) {
      assert.equal(githubPlaces.addressOf(repo), undefined, repo);
      assert.equal(githubPlaces.parseAddress(`gh:${repo}`), undefined, repo);
    }
  });

  it("reads no place from another connector's address, a bare repository or a prefix in capitals", () => {
    for (const address of ['jira:ENG', 'acme/web', 'GH:acme/web', ' gh:acme/web', 'https://github.com/acme/web', '']) {
      assert.equal(githubPlaces.parseAddress(address), undefined, address);
    }
  });
});
