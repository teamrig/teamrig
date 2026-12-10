import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { folderKeySource, folderKeysOf, keyOf, openedPathOf, realKeyOf, segmentPattern, suffixPattern, unheldAliasOf, type PlaceKeyEnv } from './place-keys.ts';

/** The real path of each spelling the fake filesystem knows, keyed by one slash and any case. */
const REAL: Readonly<Record<string, string>> = {
  'c:/': 'C:/',
  'c:/u': 'C:/u',
  'c:/w': 'C:/w',
  'c:/u/.teamrig': 'C:/u/.teamrig',
  'c:/w/kit': 'C:/u/.teamrig',
};

const ENV: PlaceKeyEnv = {
  cwd: 'C:/w',
  platform: 'win32',
  canonical: (path) => Promise.resolve(REAL[path.replaceAll('\\', '/').toLowerCase()]),
};

describe('segmentPattern', () => {
  it('matches a name, its 8.3 short name and its trailing dots, nothing longer', () => {
    const match = (name: string, text: string): boolean => new RegExp(`^${segmentPattern(name)}$`, 'i').test(text);
    assert.ok(match('.teamrig', 'TEAMRI~1'));
    assert.ok(match('current.json', 'CURREN~1.JSO'));
    assert.ok(match('current.json', 'current.json..'));
    assert.ok(match('config.toml', 'CONFIG~2.TOM'));
    assert.ok(!match('current.json', 'CURREN~1'));
    assert.ok(!match('current', 'current.bak'));
    assert.ok(!match('.teamrig', '.teamrig-old'));
  });
});

describe('suffixPattern', () => {
  it('matches any one segment with the end, its 8.3 short names and trailing dots, nothing past the end (T5542 S1)', () => {
    const match = (text: string): boolean => new RegExp(`^${suffixPattern('.config.toml')}$`, 'i').test(text);
    assert.ok(match('p.config.toml'));
    assert.ok(match('P.CONFIG.TOML'));
    assert.ok(match('a.b.config.toml'));
    assert.ok(match('PCONFI~1.TOM'));
    assert.ok(match('p.config.toml..'));
    assert.ok(!match('PCONFI~1.TOMX'));
    assert.ok(!match('p.config.toml.bak'));
    assert.ok(!match('sessions/p.config.toml'));
    assert.ok(!match('p.toml'));
  });
});

describe('keyOf', () => {
  it('reads a path as Windows compares it: from the cwd, one slash, any case, no trailing dots or slash', () => {
    assert.equal(keyOf('C:\\U\\.teamrig.\\Teams\\', ENV), 'c:/u/.teamrig/teams');
    assert.equal(keyOf('kit/a.md', ENV), 'c:/w/kit/a.md');
    assert.equal(keyOf('/c/u/x', ENV), 'c:/u/x');
    assert.equal(keyOf('/srv/U/x/', { cwd: '/w', platform: 'linux' }), '/srv/U/x');
  });
});

describe('folderKeySource', () => {
  it('matches the folder by each segment or its short name, the drive as written', () => {
    const folder = new RegExp(`^${folderKeySource('c:/u/.teamrig')}$`, 'i');
    assert.ok(folder.test('c:/u/.teamrig'));
    assert.ok(folder.test('c://u/teamri~1'));
    assert.ok(!folder.test('c:/u/.teamrig-old'));
  });
});

describe('folderKeysOf', () => {
  it('gives the folder as written and its real path, once each', async () => {
    assert.deepEqual(await folderKeysOf('C:/w/kit', ENV), ['c:/w/kit', 'c:/u/.teamrig']);
    assert.deepEqual(await folderKeysOf('C:/u/.teamrig', ENV), ['c:/u/.teamrig']);
    assert.deepEqual(await folderKeysOf('C:/none', ENV), ['c:/none']);
  });
});

describe('realKeyOf', () => {
  it('resolves the deepest existing folder and keeps the rest as written', async () => {
    assert.equal(await realKeyOf('C:/w/kit/teams/T/a.md', ENV), 'c:/u/.teamrig/teams/t/a.md');
    assert.equal(await realKeyOf('D:/x', ENV), undefined);
  });
});

describe('unheldAliasOf and openedPathOf', () => {
  it('names a device or share path, and holds a stream to its file', () => {
    assert.equal(unheldAliasOf('\\\\?\\C:\\u\\a.md', 'win32'), 'a device path');
    assert.equal(unheldAliasOf('\\\\host\\share\\a.md', 'win32'), 'a network share path');
    assert.equal(unheldAliasOf('C:/u/a.md:s', 'win32'), undefined);
    assert.equal(unheldAliasOf('//host/share/a.md', 'linux'), undefined);
    assert.equal(openedPathOf('C:/u/a.md:s', 'win32'), 'C:/u/a.md');
    assert.equal(openedPathOf('/u/a.md:s', 'linux'), '/u/a.md:s');
  });
});
