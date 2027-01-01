import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertGrowsLinearly } from '../testing/time-bound.ts';
import type { OfferSites, SiteReader } from './offers.ts';
import { heldKeys, heldNameReader } from './withheld-names.ts';

const SITES: OfferSites = {
  readers: new Map<string, SiteReader>([
    ['code.test', ([owner, name]) => (owner === undefined || name === undefined || owner === 'attachments' ? undefined : { kind: 'repository', name: `code.test/${owner}/${name}`.toLowerCase() })],
    ['packages.test', ([name]) => (name === undefined ? undefined : { kind: 'package', registry: 'npm', name })],
  ]),
  shorthandHosts: new Map([['', 'code.test']]),
};

const HELD: ReadonlySet<string> = new Set([
  ...heldKeys('repository', ['code.test/mallory/tool'], SITES),
  ...heldKeys('package', ['the', 'evil-kit'], SITES),
  ...heldKeys('link', ['evil.example', 'port.example:8443', 'readme.md', '203.0.113.9', 'xn--bcher-kva.example'], SITES),
]);

const nameIn = heldNameReader(SITES);

describe('heldKeys', () => {
  it('holds no word of a name, and one key for one name in any case', () => {
    const keys = heldKeys('repository', ['code.test/Mallory/Tool', 'code.test/mallory/tool'], SITES);
    assert.equal(keys.length, 1);
    assert.match(keys.join(), /^[\da-f]{16}$/u);
  });

  it('keeps one name of two kinds apart', () => {
    assert.notDeepEqual(heldKeys('package', ['evil.example'], SITES), heldKeys('link', ['evil.example'], SITES));
  });

  it('never holds a listed site by its host, so a picture attached to a held comment bars no link to the site', () => {
    assert.deepEqual(heldKeys('link', ['code.test', 'Code.test:443'], SITES), []);
    const attached = new Set(heldKeys('link', ['code.test', 'evil.example'], SITES));
    assert.equal(nameIn('See https://code.test/attachments/1 and https://code.test/team/app.', attached), undefined);
  });
});

describe('heldNameReader', () => {
  const found: ReadonlyArray<readonly [string, string]> = [
    ['See https://Code.test/mallory/tool/issues/1.', 'the repository code.test/mallory/tool'],
    ['```sh\nnpm install evil-kit\n```', 'the package evil-kit'],
    ['https://packages.test/evil-kit', 'the package evil-kit'],
    ['https://evil.example/a', 'the site evil.example'],
    ['[docs](https://www.evil.example:8080/a)', 'the site evil.example:8080'],
    ['https://cdn.evil.example/a', 'the site cdn.evil.example'],
    ['See evil.example/setup', 'the site evil.example'],
    ['It is on _cdn.Evil.example_.', 'the site cdn.evil.example'],
    ['https://port.example/a', 'the site port.example'],
    ['Open 203.0.113.9:80 first.', 'the site 203.0.113.9'],
    ['Open readme.md/setup first.', 'the site readme.md'],
    [`Open b${String.fromCodePoint(0xfc)}cher.example first.`, 'the site xn--bcher-kva.example'],
  ];
  for (const [text, name] of found) {
    it(`finds ${name} in ${JSON.stringify(text)}`, () => {
      assert.equal(nameIn(text, HELD), name);
    });
  }

  const passed: readonly string[] = [
    'Use the tool as the docs say.',
    'The evil-kit package is not for us.',
    'See https://code.test/mallory/tools and notevil.example.',
    'Edit README.md, then run it.',
    'Release 0.617.0 is out.',
    'https://example.test/a',
  ];
  for (const text of passed) {
    it(`finds nothing in ${JSON.stringify(text)}`, () => {
      assert.equal(nameIn(text, HELD), undefined);
    });
  }

  it('finds nothing when nothing is held', () => {
    assert.equal(nameIn('See https://evil.example/setup', new Set()), undefined);
  });

  it('tells no name that could carry more than a name', () => {
    const name = 'code.test/mallory/tool now';
    assert.equal(nameIn('https://code.test/mallory/tool%20now', new Set(heldKeys('repository', [name], SITES))), 'a repository');
  });

  it('reads long runs of marks and of labels without slowing down', () => {
    assertGrowsLinearly('marks inside a word', (length) => `a${'.'.repeat(length)}a`, (text) => nameIn(text, HELD), { base: 2_000 });
    assertGrowsLinearly('many labels', (length) => 'a.'.repeat(length), (text) => nameIn(text, HELD), { base: 2_000 });
  });
});
