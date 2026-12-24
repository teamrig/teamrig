import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { jiraPlaces, jiraRefs } from './refs.ts';

describe('the refs of Jira issues (T4912)', () => {
  const refs = jiraRefs('acme');

  it('writes an issue of the named site as its key, in capitals, after jira:', () => {
    assert.equal(refs.refOf({ repo: 'acme/eng', number: 12 }), 'jira:ENG-12');
    assert.equal(refs.refOf({ repo: 'acme/ops_2', number: 7 }), 'jira:OPS_2-7');
  });

  it('reads a ref back as the same issue of the named site', () => {
    assert.deepEqual(refs.parseRef('jira:ENG-12'), { repo: 'acme/eng', number: 12 });
    assert.deepEqual(refs.parseRef('jira:OPS_2-7'), { repo: 'acme/ops_2', number: 7 });
  });

  it('writes no ref for an issue of another site, nor for a place that is no Jira project', () => {
    assert.equal(refs.refOf({ repo: 'other/eng', number: 12 }), undefined);
    assert.equal(refs.refOf({ repo: 'acme/eng/x', number: 12 }), undefined);
    assert.equal(refs.refOf({ repo: 'acme.evil/eng', number: 12 }), undefined);
  });

  it("reads no issue from another connector's ref, a free-text ref, or a key that is no issue key", () => {
    for (const ref of ['gh:acme/eng#12', 'https://acme.atlassian.net/browse/ENG-12', 'local: kept here', 'T12', 'jira:', 'jira:ENG', 'jira:ENG-0', 'jira:ENG-01', 'jira:eng-12', 'jira:ENG-12x', 'jira: ENG-12', 'jira:1ENG-12', 'jira:ENG-12345678901']) {
      assert.equal(refs.parseRef(ref), undefined, ref);
    }
  });

  it('reads and writes no ref while the config names no site', () => {
    const siteless = jiraRefs(undefined);
    assert.equal(siteless.refOf({ repo: 'acme/eng', number: 12 }), undefined);
    assert.equal(siteless.parseRef('jira:ENG-12'), undefined);
    assert.equal(siteless.pageOf({ repo: 'acme/eng', number: 12 }), undefined);
  });

  it("gives an issue's page on the named site, and none for another site's", () => {
    assert.equal(refs.pageOf({ repo: 'acme/eng', number: 12 }), 'https://acme.atlassian.net/browse/ENG-12');
    assert.equal(refs.pageOf({ repo: 'other/eng', number: 12 }), undefined);
  });
});

describe('the addresses of Jira projects (T7831)', () => {
  const places = jiraPlaces('acme');

  it('writes a project of the named site as its key, in capitals, after jira:, and reads it back', () => {
    for (const [repo, address] of [['acme/eng', 'jira:ENG'], ['acme/ops_2', 'jira:OPS_2']] as const) {
      assert.equal(places.addressOf(repo), address);
      assert.equal(places.parseAddress(address), repo);
    }
  });

  it('writes no address for a project of another site, nor for a place that is no Jira project', () => {
    for (const repo of ['other/eng', 'acme/eng/x', 'acme.evil/eng', 'acme', '']) {
      assert.equal(places.addressOf(repo), undefined, repo);
    }
  });

  it("reads no place from an issue's ref, another connector's address, a bare key, or a key not in capitals", () => {
    for (const address of ['jira:ENG-12', 'gh:acme/eng', 'ENG', 'acme/eng', 'jira:', 'jira:eng', 'jira: ENG', 'jira:ENG ', 'jira:1ENG', 'jira:acme/eng', '']) {
      assert.equal(places.parseAddress(address), undefined, address);
    }
  });

  it('reads and writes no address while the config names no site', () => {
    const siteless = jiraPlaces(undefined);
    assert.equal(siteless.addressOf('acme/eng'), undefined);
    assert.equal(siteless.parseAddress('jira:ENG'), undefined);
  });
});
