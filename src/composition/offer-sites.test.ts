import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Known } from '../outside-text/flags.ts';
import { offerReader } from '../outside-text/offers.ts';
import { OFFER_SITES } from './offer-sites.ts';

const NOTHING_KNOWN: Known = { repository: () => false, package: () => false, link: () => false };
const read = offerReader(OFFER_SITES);

function offered(text: string): readonly string[] {
  return read(text, NOTHING_KNOWN).map((offer) => {
    if (offer.kind === 'piped-download') {
      return offer.kind;
    }
    return offer.kind === 'package' ? `${offer.registry} ${offer.name}` : `${offer.kind} ${offer.name ?? 'unread'}`;
  });
}

function assertOffers(cases: ReadonlyArray<readonly [string, string]>): void {
  for (const [link, name] of cases) {
    assert.deepEqual(offered(`https://${link}`), [name], link);
  }
}

const SHA = '0123456789abcdef0123456789abcdef01234567';

describe('OFFER_SITES', () => {
  it('names one repository by one name on every host that serves it', () => {
    assertOffers([
      ['github.com/Owner/Name', 'repository github.com/owner/name'],
      ['github.com/owner/name.git', 'repository github.com/owner/name'],
      ['github.com/owner/name/pull/3/files', 'repository github.com/owner/name'],
      ['github.com/owner/name/archive/refs/tags/v1.zip', 'repository github.com/owner/name'],
      ['raw.githubusercontent.com/owner/name/main/install.sh', 'repository github.com/owner/name'],
      ['codeload.github.com/owner/name/zip/refs/heads/main', 'repository github.com/owner/name'],
      ['api.github.com/repos/owner/name/releases', 'repository github.com/owner/name'],
      ['gist.github.com/owner/123', 'repository gist.github.com/owner/123'],
      ['gist.githubusercontent.com/owner/123/raw/x.sh', 'repository gist.github.com/owner/123'],
      ['gitlab.com/group/sub/name/-/issues', 'repository gitlab.com/group/sub/name'],
      ['bitbucket.org/owner/name/src', 'repository bitbucket.org/owner/name'],
      ['codeberg.org/owner/name', 'repository codeberg.org/owner/name'],
    ]);
  });

  it('names no repository for content a commenter or a fork could have put under it', () => {
    assertOffers([
      ['github.com/owner/name/files/12/x.zip', 'link github.com'],
      [`github.com/owner/name/raw/${SHA}/x.sh`, 'link github.com'],
      [`github.com/owner/name/archive/${SHA}.zip`, 'link github.com'],
      [`raw.githubusercontent.com/owner/name/${SHA}/x.sh`, 'link raw.githubusercontent.com'],
      ['raw.githubusercontent.com/owner/name/refs/pull/3/head/x.sh', 'link raw.githubusercontent.com'],
      [`codeload.github.com/owner/name/zip/${SHA}`, 'link codeload.github.com'],
      [`api.github.com/repos/owner/name/tarball/${SHA}`, 'link api.github.com'],
      ['api.github.com/repos/owner/name/contents/x', 'link api.github.com'],
    ]);
  });

  it('names no repository for the pages of the site itself', () => {
    assertOffers([
      ['github.com/owner', 'link github.com'],
      ['github.com/user-attachments/files/1/x.zip', 'link github.com'],
      ['github.com/advisories/GHSA-1', 'link github.com'],
      ['gitlab.com/-/project/1/uploads/x', 'link gitlab.com'],
    ]);
  });

  it('names the package of each package page', () => {
    assertOffers([
      ['www.npmjs.com/package/@scope/one/v/1.0.0', 'npm @scope/one'],
      ['www.npmjs.com/package/one', 'npm one'],
      ['registry.npmjs.org/@scope%2Fone', 'npm @scope/one'],
      ['registry.npmjs.org/one/-/one-1.0.0.tgz', 'npm one'],
      ['pypi.org/project/Foo_Bar/', 'pypi foo-bar'],
      ['crates.io/crates/one', 'crates one'],
      ['pkg.go.dev/example.com/one/two@v1.0.0', 'go example.com/one/two'],
      ['pkg.go.dev/github.com/owner/name/sub', 'repository github.com/owner/name'],
      ['pkg.go.dev/net/http', 'link pkg.go.dev'],
      ['rubygems.org/gems/one', 'rubygems one'],
      ['hub.docker.com/r/owner/image', 'docker owner/image'],
      ['hub.docker.com/_/image', 'docker image'],
    ]);
  });

  it('reads a short repository name on the host its prefix means', () => {
    assert.deepEqual(offered('npm install owner/name'), ['repository github.com/owner/name']);
    assert.deepEqual(offered('npm install github:owner/name'), ['repository github.com/owner/name']);
    assert.deepEqual(offered('npx github:owner/name'), ['repository github.com/owner/name']);
    assert.deepEqual(offered('npm install gitlab:owner/name'), ['repository gitlab.com/owner/name']);
  });
});
