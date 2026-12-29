import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { posix, resolve, win32 } from 'node:path';
import { absoluteDir, bashDrivePath, bashNativeWord, driveOf, resolveDir } from './folder-paths.ts';
import type { ShellWord } from './tokenizer.ts';

const CWD = '/work/app';
const HOME = '/u';

const word = (text: string, dynamic = false): ShellWord => ({ text, dynamic });

describe('resolveDir', () => {
  it("puts a Windows path rooted without a drive on the current folder's drive, not the guard process's", () => {
    assert.equal(resolveDir('D:\\work', '\\x', 'C:/u', win32), 'D:\\x');
    assert.equal(resolveDir('D:\\work', '/c/x', 'C:/u', win32), 'D:\\c\\x');
    assert.equal(resolveDir('D:\\work', 'E:\\y', 'C:/u', win32), 'E:\\y');
  });

  it('resolves relative, absolute and home targets', () => {
    assert.equal(resolveDir(CWD, 'sub', HOME), resolve(CWD, 'sub'));
    assert.equal(resolveDir(CWD, '~', HOME), resolve(HOME));
    assert.equal(resolveDir(CWD, '~/x', HOME), resolve(HOME, 'x'));
    assert.equal(resolveDir(undefined, '/abs', HOME), resolve('/abs'));
    assert.equal(resolveDir(undefined, 'sub', HOME), undefined);
  });

  it('resolves a path with a drive letter by Windows rules on every host', () => {
    assert.equal(resolveDir(CWD, 'D:\\x', HOME), 'D:\\x');
    assert.equal(resolveDir('C:\\work', 'sub', HOME), 'C:\\work\\sub');
    assert.equal(resolveDir('C:\\work', '..\\other', HOME), 'C:\\other');
    assert.equal(resolveDir(CWD, '~/x', 'C:/u'), 'C:\\u\\x');
  });

  it('keeps a path in the \\\\ share a drive folder led to by Windows rules, never under the guard\'s own folder, on every host', () => {
    const share = resolveDir('C:/w', '//host/share', 'C:/u', posix);
    assert.equal(share, '\\\\host\\share\\');
    assert.equal(resolveDir(share, 'x.sh', 'C:/u', posix), '\\\\host\\share\\x.sh');
    assert.equal(resolveDir(undefined, '\\\\?\\UNC\\host\\share', 'C:/u', posix), '\\\\?\\UNC\\host\\share');
  });
});

describe('bashDrivePath', () => {
  it('names a Git Bash drive path as Windows does only on a host whose home names a drive, and any other path as it is', () => {
    assert.equal(bashDrivePath('/c/kit/bin/teamrig', 'C:/u'), 'C:/kit/bin/teamrig');
    assert.equal(bashDrivePath('/d', 'C:/u'), 'D:/');
    assert.equal(bashDrivePath('/usr/bin/git', 'C:/u'), '/usr/bin/git');
    assert.equal(bashDrivePath('kit/bin/teamrig', 'C:/u'), 'kit/bin/teamrig');
    assert.equal(bashDrivePath('/c/kit', '/u'), '/c/kit', 'a POSIX host has no drives');
  });
});

describe('bashNativeWord', () => {
  it('turns a /c/x word or an option value into C:/x on a Windows home, as MSYS hands it to git', () => {
    assert.deepEqual(bashNativeWord(word('/c/x'), 'C:/u'), word('C:/x'));
    assert.deepEqual(bashNativeWord(word('--git-dir=/d/r/.git'), 'C:/u'), word('--git-dir=D:/r/.git'));
    assert.deepEqual(bashNativeWord(word('t1-x'), 'C:/u'), word('t1-x'));
    assert.deepEqual(bashNativeWord(word('/c/x', true), 'C:/u'), word('/c/x', true));
    assert.deepEqual(bashNativeWord(word('/c/x'), '/u'), word('/c/x'));
  });
});

describe('absoluteDir', () => {
  it('normalises a folder by the rules its own path names, on every host', () => {
    assert.equal(absoluteDir('/work/app/', posix), '/work/app');
    assert.equal(absoluteDir('C:/work/', posix), 'C:\\work');
  });
});

describe('driveOf', () => {
  it('gives the drive letter in lower case, and none for a path that names no drive', () => {
    assert.equal(driveOf('D:\\x'), 'd');
    assert.equal(driveOf('/d/x'), undefined);
    assert.equal(driveOf(undefined), undefined);
  });
});
