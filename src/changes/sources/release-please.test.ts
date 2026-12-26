import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { changelogPathOf, readReleasePlease, readReleasePleaseManifest } from './release-please.ts';

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

describe('readReleasePleaseManifest', () => {
  it('reads each package path with its version', () => {
    const manifest = readReleasePleaseManifest('{".": "1.0.0", "packages/api": "2.1.0"}');
    assert.deepEqual([...manifest.packages], [['.', '1.0.0'], ['packages/api', '2.1.0']]);
    assert.deepEqual(manifest.warnings, []);
  });

  it('leaves out a path outside the repository or a version that is no text, with a warning', () => {
    const manifest = readReleasePleaseManifest('{"../elsewhere": "1.0.0", "/abs": "1.0.0", "pkg": 2}');
    assert.equal(manifest.packages.size, 0);
    assert.equal(manifest.warnings.length, 3);
  });

  it('leaves out a path parted by a backslash, which release-please never writes', () => {
    const manifest = readReleasePleaseManifest(JSON.stringify({ 'packages\\api': '1.0.0' }));
    assert.equal(manifest.packages.size, 0);
    assert.equal(manifest.warnings.length, 1);
  });

  it('warns on a file that is not JSON or not an object, and reads no changelog', () => {
    assert.match(readReleasePleaseManifest('{').warnings[0] ?? '', /^\.release-please-manifest\.json: not JSON \(/);
    assert.deepEqual(readReleasePleaseManifest('[]').warnings, ['.release-please-manifest.json: not an object of package paths and versions, so no release-please changelog is read']);
  });
});

describe('changelogPathOf', () => {
  it('puts the root changelog at CHANGELOG.md and a package one in its folder', () => {
    assert.equal(changelogPathOf('.'), 'CHANGELOG.md');
    assert.equal(changelogPathOf('./'), 'CHANGELOG.md');
    assert.equal(changelogPathOf('packages/api/'), 'packages/api/CHANGELOG.md');
  });
});

describe('readReleasePlease', () => {
  it('reads each package changelog the manifest names, its entries naming the package; the root names none', () => {
    const manifest = readReleasePleaseManifest('{".": "2.1.0", "packages/api": "2.1.0"}');
    const text = fixture('release-please.md');
    const read = readReleasePlease(manifest, new Map([['CHANGELOG.md', text], ['packages/api/CHANGELOG.md', text]]));
    assert.equal(read.changes.length, 6);
    assert.deepEqual(read.changes.filter((change) => change.origin === 'CHANGELOG.md').map((change) => change.packages.length), [0, 0, 0]);
    assert.ok(read.changes.filter((change) => change.origin !== 'CHANGELOG.md').every((change) => change.packages.join() === 'packages/api'));
    assert.deepEqual(read.warnings, []);
  });

  it('warns on a package whose changelog is missing and reads the rest', () => {
    const manifest = readReleasePleaseManifest('{".": "2.1.0", "packages/web": "0.1.0"}');
    const read = readReleasePlease(manifest, new Map([['CHANGELOG.md', fixture('release-please.md')]]));
    assert.equal(read.changes.length, 3);
    assert.deepEqual(read.warnings, ['packages/web/CHANGELOG.md: the manifest names packages/web but its changelog is missing, so it is left out']);
  });
});
